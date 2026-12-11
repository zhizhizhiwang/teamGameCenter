const roundKey = 'lobby:round';
const historyKey = 'lobby:history';
const historyLimit = 50;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

function send(socket, event) {
  if (socket.readyState !== WebSocket.OPEN) return;
  try {
    socket.send(JSON.stringify(event));
  } catch {
    // A peer can disconnect while a broadcast is in progress.
  }
}

function readEvent(raw) {
  if (typeof raw !== 'string' || raw.length > 2_048) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export class TeamLobby {
  constructor(state) {
    this.state = state;
  }

  connect() {
    if (this.state.getWebSockets().length >= 32) {
      return new Response('Lobby is full', { status: 503 });
    }

    const { 0: client, 1: server } = new WebSocketPair();
    this.state.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
    this.state.acceptWebSocket(server);
    return new Response(null, { status: 101, webSocket: client });
  }

  peers(excluded) {
    return this.state.getWebSockets().filter((socket) => socket !== excluded && socket.readyState === WebSocket.OPEN);
  }

  members(excluded) {
    return this.peers(excluded).flatMap((socket) => {
      const member = socket.deserializeAttachment();
      if (!member) return [];
      const { id, name, readyFor } = member;
      return [{ id, name, readyFor }];
    });
  }

  broadcast(event, excluded) {
    for (const socket of this.peers(excluded)) {
      if (socket.deserializeAttachment()) send(socket, event);
    }
  }

  async message(socket, raw) {
    const event = readEvent(raw);
    const member = socket.deserializeAttachment();
    if (!member) {
      const name = typeof event?.name === 'string' ? event.name.trim() : '';
      if (event?.type !== 'join' || !name || name.length > 24 || /[\x00-\x1f\x7f]/.test(name)) {
        socket.close(1008, 'Invalid nickname');
        return;
      }

      const saved = await this.state.storage.get([roundKey, historyKey]);
      if (socket.readyState !== WebSocket.OPEN) return;
      const self = { id: crypto.randomUUID(), name, readyFor: null, lastChatAt: 0, lastSelectionAt: 0 };
      socket.serializeAttachment(self);
      const members = this.members();
      send(socket, {
        type: 'snapshot', selfId: self.id, members,
        round: saved.get(roundKey) ?? null, messages: saved.get(historyKey) ?? [],
      });
      this.broadcast({ type: 'members', members }, socket);
      return;
    }

    if (event?.type === 'chat') {
      const text = typeof event.text === 'string' ? event.text.trim() : '';
      if (!text || text.length > 300 || typeof event.id !== 'string' || !uuid.test(event.id)) {
        return send(socket, { type: 'error', action: 'chat', message: '请填写 1–300 字的消息。' });
      }
      const now = Date.now();
      if (now - member.lastChatAt < 800) {
        return send(socket, { type: 'error', action: 'chat', message: '发得有点快，请稍后再试。' });
      }
      socket.serializeAttachment({ ...member, lastChatAt: now });
      const message = { id: event.id, name: member.name, text, time: now };
      const existing = await this.state.storage.transaction(async (storage) => {
        const history = (await storage.get(historyKey)) ?? [];
        const existing = history.find((item) => item.id === message.id);
        if (existing) return existing;
        await storage.put(historyKey, [...history, message].slice(-historyLimit));
        return null;
      });
      if (existing) send(socket, { type: 'chat', message: existing });
      else this.broadcast({ type: 'chat', message });
      return;
    }

    if (event?.type === 'select' && typeof event.appId === 'string') {
      const now = Date.now();
      if (now - member.lastSelectionAt < 800) {
        return send(socket, { type: 'error', message: '切换得有点快，请稍后再试。' });
      }
      socket.serializeAttachment({ ...member, lastSelectionAt: now });
      const saved = await this.state.storage.get(['board', roundKey]);
      const game = saved.get('board')?.games.find((game) => game.appId === event.appId);
      if (event.appId && !game) return send(socket, { type: 'error', message: '这款游戏已不在团队游戏库中。' });
      const previous = saved.get(roundKey);
      if ((previous?.appId ?? '') === event.appId) return;
      const round = game ? { id: crypto.randomUUID(), appId: game.appId, name: game.name } : null;
      await this.state.storage.put(roundKey, round);
      this.broadcast({ type: 'round', round });
      return;
    }

    if (event?.type === 'ready' && typeof event.ready === 'boolean') {
      const round = await this.state.storage.get(roundKey);
      if (!round || round.id !== event.roundId) {
        return send(socket, { type: 'error', message: '本局游戏已经更新，请重新准备。' });
      }
      const readyFor = event.ready ? round.id : null;
      if (member.readyFor === readyFor) return;
      socket.serializeAttachment({ ...member, readyFor });
      this.broadcast({ type: 'members', members: this.members() });
      return;
    }

    send(socket, { type: 'error', message: '大厅无法处理这条消息。' });
  }

  disconnected(socket) {
    this.broadcast({ type: 'members', members: this.members(socket) }, socket);
  }
}
