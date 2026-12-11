export function createLobby(steamLaunch) {
  const select = (id) => document.getElementById(id);
  const section = select('lobby-section');
  const jump = select('lobby-jump');
  const status = select('lobby-status');
  const joinForm = select('lobby-join');
  const nameInput = select('lobby-name');
  const panels = select('lobby-panels');
  const gameSelect = select('lobby-game');
  const launch = select('lobby-launch');
  const readyButton = select('lobby-ready');
  const roster = select('lobby-members');
  const messages = select('lobby-messages');
  const empty = select('lobby-empty');
  const chatInput = select('lobby-chat-input');
  const sendButton = select('lobby-send');
  const error = select('lobby-error');
  const nicknameKey = 'game-center:lobby-nickname:v1';
  const clock = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit' });

  let teamId = null;
  let games = [];
  let socket;
  let nickname = '';
  let selfId = null;
  let members = [];
  let round = null;
  let history = [];
  let pendingChat;
  let heartbeat;
  let handshake;
  let retryTimer;
  let retries = 0;
  let connectionText = '';

  function item(tag, className, text) {
    const node = document.createElement(tag);
    node.className = className;
    node.textContent = text;
    return node;
  }

  function setError(text = '') {
    error.textContent = text;
    error.hidden = !text;
  }

  function renderMembers() {
    const ready = (member) => Boolean(round && member?.readyFor === round.id);
    const myself = members.find((member) => member.id === selfId);
    const isReady = ready(myself);
    readyButton.textContent = isReady ? '取消准备' : '准备好了';
    readyButton.disabled = !selfId || !round;
    select('lobby-count').textContent = `${members.length} 人在线` +
      (round ? ` · ${members.filter(ready).length} 人已准备` : '');
    roster.replaceChildren(...members.map((member) => {
      const row = item('li', 'lobby-member', '');
      const name = item('span', 'lobby-member-name', member.name + (member.id === selfId ? '（你）' : ''));
      const label = item('span', 'lobby-member-state', ready(member) ? '已准备' : round ? '未准备' : '在线');
      label.toggleAttribute('data-ready', ready(member));
      row.append(name, label);
      return row;
    }));
  }

  function renderRound() {
    const options = [...games];
    if (round && !games.some((game) => game.appId === round.appId)) options.push(round);
    gameSelect.replaceChildren(new Option('暂未选择游戏', ''),
      ...options.map((game) => new Option(game.name, game.appId)));
    gameSelect.value = round?.appId ?? '';
    gameSelect.disabled = !selfId || options.length === 0;
    launch.hidden = !round;
    if (round) launch.href = steamLaunch(round);
    else launch.removeAttribute('href');
    renderMembers();
  }

  function renderControls() {
    joinForm.hidden = Boolean(nickname);
    panels.hidden = !nickname;
    status.hidden = !nickname;
    status.textContent = connectionText;
    status.toggleAttribute('data-connected', Boolean(selfId));
    sendButton.disabled = !selfId || Boolean(pendingChat);
    gameSelect.disabled = !selfId || gameSelect.options.length < 2;
    readyButton.disabled = !selfId || !round;
  }

  function renderChat(scroll = false) {
    const atBottom = messages.scrollHeight - messages.scrollTop - messages.clientHeight < 36;
    messages.replaceChildren(...history.map((message) => {
      const line = item('li', 'lobby-message', '');
      const meta = item('div', 'lobby-message-meta', '');
      meta.append(item('strong', '', message.name), item('time', '', clock.format(message.time)));
      line.append(meta, item('p', '', message.text));
      return line;
    }));
    empty.hidden = history.length > 0;
    messages.hidden = !history.length;
    if (scroll || atBottom) messages.scrollTop = messages.scrollHeight;
  }

  function finishChat() {
    if (pendingChat && history.some((message) => message.id === pendingChat.id) &&
        chatInput.value.trim() === pendingChat.text) chatInput.value = '';
    pendingChat = null;
    renderControls();
  }

  function receive(raw) {
    if (raw === 'pong') return;
    const event = JSON.parse(raw);
    if (event.type === 'snapshot') {
      clearTimeout(handshake);
      selfId = event.selfId;
      members = event.members;
      round = event.round;
      history = event.messages;
      retries = 0;
      connectionText = '实时连接';
      setError();
      finishChat();
      renderRound();
      renderChat(true);
    } else if (event.type === 'members') {
      members = event.members;
      renderMembers();
    } else if (event.type === 'round') {
      round = event.round;
      renderRound();
    } else if (event.type === 'chat') {
      if (!history.some((message) => message.id === event.message.id)) {
        history = [...history, event.message].slice(-50);
        renderChat(event.message.id === pendingChat?.id);
      }
      if (event.message.id === pendingChat?.id) finishChat();
    } else if (event.type === 'error') {
      if (event.action === 'chat') finishChat();
      setError(event.message);
    }
  }

  function disconnected(text) {
    clearInterval(heartbeat);
    clearTimeout(handshake);
    clearTimeout(retryTimer);
    retryTimer = undefined;
    const previous = socket;
    socket = null;
    previous?.close();
    selfId = null;
    members = [];
    connectionText = text;
    renderControls();
    renderMembers();
  }

  function connect() {
    if (!teamId || !nickname || socket) return;
    if (!navigator.onLine) {
      disconnected('网络离线');
      return;
    }

    clearTimeout(retryTimer);
    retryTimer = undefined;
    connectionText = retries ? '正在重新连接…' : '正在连接…';
    renderControls();
    const url = new URL(`/api/teams/${teamId}/lobby`, location.href);
    url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const connection = new WebSocket(url);
    socket = connection;
    let lastReceived = Date.now();
    handshake = setTimeout(() => connection.close(), 12_000);
    connection.addEventListener('open', () => {
      if (socket !== connection) return;
      connection.send(JSON.stringify({ type: 'join', name: nickname }));
      heartbeat = setInterval(() => {
        if (connection.readyState !== WebSocket.OPEN) return;
        if (Date.now() - lastReceived > 115_000) connection.close();
        else connection.send('ping');
      }, 50_000);
    });
    connection.addEventListener('message', ({ data }) => {
      if (socket !== connection) return;
      lastReceived = Date.now();
      receive(data);
    });
    connection.addEventListener('close', ({ code }) => {
      if (socket !== connection) return;
      if (code === 1008) {
        nickname = '';
        disconnected('');
        setError('请填写 1–24 字的昵称。');
        return;
      }
      disconnected(navigator.onLine ? '连接中断，正在重试' : '网络离线');
      if (navigator.onLine) retryTimer = setTimeout(connect, Math.min(30_000, 1000 * 2 ** retries++));
    });
  }

  function send(event) {
    if (!selfId || socket?.readyState !== WebSocket.OPEN) return false;
    setError();
    socket.send(JSON.stringify(event));
    return true;
  }

  function setTeam(id, teamGames = []) {
    if (id !== teamId) {
      disconnected('');
      teamId = id;
      round = null;
      history = [];
      pendingChat = null;
      nickname = '';
      retries = 0;
      chatInput.value = '';
      setError();
      renderChat();
      try {
        const saved = localStorage.getItem(nicknameKey);
        if (saved?.trim() && saved.length <= 24) nickname = saved;
      } catch {
        // The lobby works without a saved nickname.
      }
      nameInput.value = nickname;
    }
    games = teamGames;
    section.hidden = !id;
    jump.hidden = !id;
    renderRound();
    renderControls();
    if (id && !retryTimer) connect();
  }

  joinForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const name = nameInput.value.trim();
    if (!name || name.length > 24 || /[\x00-\x1f\x7f]/.test(name)) return setError('请填写 1–24 字的昵称。');
    nickname = name;
    try {
      localStorage.setItem(nicknameKey, name);
    } catch {
      // Keep using the nickname for this visit.
    }
    setError();
    connect();
  });

  select('lobby-leave').addEventListener('click', () => {
    nickname = '';
    disconnected('');
    round = null;
    history = [];
    pendingChat = null;
    retries = 0;
    setError();
    renderRound();
    renderChat();
    nameInput.focus();
  });

  gameSelect.addEventListener('change', () => {
    send({ type: 'select', appId: gameSelect.value });
    gameSelect.value = round?.appId ?? '';
  });

  readyButton.addEventListener('click', () => {
    if (!round) return;
    const myself = members.find((member) => member.id === selfId);
    send({ type: 'ready', roundId: round.id, ready: myself?.readyFor !== round.id });
  });

  select('lobby-chat').addEventListener('submit', (event) => {
    event.preventDefault();
    const text = chatInput.value.trim();
    if (!text || pendingChat) return;
    const chat = { id: crypto.randomUUID(), text };
    if (send({ type: 'chat', ...chat })) {
      pendingChat = chat;
      renderControls();
    }
  });

  jump.addEventListener('click', () => {
    section.scrollIntoView({ block: 'start' });
    (nickname ? chatInput : nameInput).focus({ preventScroll: true });
  });
  window.addEventListener('online', connect);
  window.addEventListener('offline', () => disconnected('网络离线'));
  window.addEventListener('pagehide', () => disconnected(''));
  window.addEventListener('pageshow', (event) => { if (event.persisted) connect(); });

  return { setTeam };
}
