import { changeGames, normalizeGame, starterGames } from './games.js';
import { createLobby } from './lobby.js';

const storageKey = 'game-center:games:v1';
const teamsKey = 'game-center:teams:v1';
const hosted = location.protocol !== 'file:';
const invitePattern = /(?:^|#)(?:team|room)=([a-f0-9]{32})$/;
const steamImages = 'https://shared.fastly.steamstatic.com/store_item_assets/steam/apps';
const legacySteamImages = 'https://cdn.cloudflare.steamstatic.com/steam/apps';
const knownCovers = {
  548430: `${steamImages}/548430/2e3c0c2ba6b6262eed4bca508314158815b5623b/header_alt_assets_31.jpg`,
  620: 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/620/faffc0f560786e2f05104a8d2fac837c6969bf13/header.jpg',
};

const select = (id) => document.getElementById(id);
const grid = select('grid');
const search = select('search');
const addButton = select('add-button');
const randomButton = select('random-button');
const shareButton = select('share-button');
const gameDialog = select('game-dialog');
const shareDialog = select('share-dialog');
const pickDialog = select('pick-dialog');
const form = select('game-form');
const formError = select('form-error');
const shareError = select('share-error');
const toast = select('toast');
const lobby = createLobby(steamLaunch);

let localGames = readLocalGames();
let knownTeams = readKnownTeams();
let roomId = null;
let roomBoard = null;
let roomError = '';
let editingAppId = null;
let pickedAppId = null;
let toastTimeout;
let syncing = false;
let currentDemos = null;
let demoError = '';
let demoRequest = null;

function readLocalGames() {
  try {
    const stored = JSON.parse(localStorage.getItem(storageKey) ?? 'null');
    if (Array.isArray(stored)) return stored.map(normalizeGame).filter(Boolean);
  } catch {
    // The starter library is usable when browser storage is unavailable.
  }
  return [...starterGames];
}

function readKnownTeams() {
  try {
    const saved = JSON.parse(localStorage.getItem(teamsKey) ?? '[]');
    return Array.isArray(saved) ? saved.filter((team) => /^[a-f0-9]{32}$/.test(team?.id) && typeof team.name === 'string') : [];
  } catch {
    return [];
  }
}

function rememberTeam(id, name) {
  if (knownTeams[0]?.id === id && knownTeams[0]?.name === name) return;
  knownTeams = [{ id, name }, ...knownTeams.filter((team) => team.id !== id)].slice(0, 30);
  try {
    localStorage.setItem(teamsKey, JSON.stringify(knownTeams));
  } catch {
    // The invitation link still works without browser storage.
  }
}

function currentGames() {
  return roomId ? roomBoard?.games ?? [] : localGames;
}

function element(tag, className, value) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (value) node.textContent = value;
  return node;
}

function setError(node, message = '') {
  node.textContent = message;
  node.hidden = !message;
}

function showToast(message) {
  clearTimeout(toastTimeout);
  toast.textContent = message;
  toast.hidden = false;
  toastTimeout = setTimeout(() => { toast.hidden = true; }, 3600);
}

function steamLaunch(game) {
  return `steam://run/${game.appId}`;
}

function loadArtwork(image, sources) {
  let index = 0;
  image.addEventListener('load', () => image.setAttribute('data-loaded', ''), { once: true });
  image.addEventListener('error', () => {
    index += 1;
    if (index < sources.length) image.src = sources[index];
    else image.remove();
  });
  image.src = sources[0];
}

function gameCover(game) {
  const cover = element('div', 'game-cover');
  const fallback = element('span', 'cover-fallback', [...game.name][0]?.toUpperCase());
  fallback.setAttribute('aria-hidden', 'true');
  cover.append(fallback);

  const image = document.createElement('img');
  image.alt = '';
  image.loading = 'lazy';
  image.decoding = 'async';
  loadArtwork(image, [
    hosted ? `/api/covers/${game.appId}` : null,
    `${legacySteamImages}/${game.appId}/header.jpg`,
    knownCovers[game.appId] ?? `${steamImages}/${game.appId}/header.jpg`,
  ].filter(Boolean));
  cover.append(image);
  return cover;
}

function gameCard(game) {
  const card = element('article', 'game-card');
  const launch = element('a', 'game-launch');
  launch.href = steamLaunch(game);
  launch.setAttribute('aria-label', `在 Steam 启动 ${game.name}`);
  launch.addEventListener('click', () => showToast(`已请求 Steam 启动 ${game.name}`));
  const detail = element('div', 'game-details');
  const title = element('strong', 'game-title', game.name);
  title.title = game.name;
  const note = element('span', 'game-note', game.note || 'Steam');
  note.title = game.note || 'Steam';
  detail.append(title, note);

  const play = element('span', 'card-play');
  play.setAttribute('aria-hidden', 'true');
  play.append(element('span', 'icon icon-play'));
  launch.append(gameCover(game), detail, play);

  const edit = element('button', 'button card-edit', '⋯');
  edit.type = 'button';
  edit.setAttribute('aria-label', `编辑 ${game.name}`);
  edit.addEventListener('click', () => openGameDialog(game));
  card.append(launch, edit);
  return card;
}

function render() {
  const games = currentGames();
  const query = search.value.trim().toLocaleLowerCase();
  const shown = games.filter((game) => `${game.name} ${game.note} ${game.appId}`.toLocaleLowerCase().includes(query));
  const waiting = Boolean(roomId && !roomBoard);
  select('teams-section').hidden = !hosted || Boolean(roomId);
  select('teams-button').hidden = !hosted;
  shareButton.hidden = !hosted;
  select('hero-create-team').hidden = !hosted || Boolean(roomId);
  randomButton.hidden = hosted && !roomId;
  select('hero-name').textContent = roomBoard?.name ?? '今晚玩什么';
  select('hero-question').hidden = Boolean(roomBoard);
  select('hero-description').textContent = roomBoard
    ? '与队友一起维护游戏库，挑一款直接在 Steam 启动。'
    : hosted ? '和队友一起维护游戏库，找下一款想玩的 Demo。' : '挑一款游戏，直接在 Steam 启动。';
  select('library-title').textContent = roomId ? '团队游戏库' : hosted ? '本机试玩库' : '游戏库';
  if (hosted && !roomId) renderTeams();
  grid.replaceChildren(...shown.map(gameCard));
  select('game-count').textContent = waiting ? '' : query ? `${shown.length} / ${games.length} 款游戏` : `${games.length} 款游戏`;
  addButton.disabled = waiting;
  randomButton.disabled = !games.length;

  const mode = select('library-mode');
  mode.toggleAttribute('data-error', Boolean(roomError));
  mode.lastElementChild.textContent = roomError ? '团队连接异常' : roomId ? '团队游戏库' : '本机游戏库';
  shareButton.lastElementChild.textContent = roomId ? '邀请队友' : '创建团队';

  const message = select('library-message');
  const reason = waiting ? roomError || '正在连接团队游戏库…' : query ? '没有找到匹配的游戏。' : '还没有游戏。';
  message.hidden = Boolean(shown.length);
  message.textContent = reason;
  if (!waiting && !query && !games.length) {
    const row = element('div');
    const add = element('button', 'button button-primary', '添加第一款游戏');
    add.type = 'button';
    add.addEventListener('click', () => openGameDialog());
    row.append(add);
    message.append(row);
  }
  if (waiting && roomError) {
    const row = element('div');
    const retry = element('button', 'button button-quiet', '重新连接');
    retry.type = 'button';
    retry.addEventListener('click', () => void syncRoom());
    row.append(retry);
    message.append(row);
  }
  renderDemos();
}

function renderTeams() {
  const links = knownTeams.map((team) => {
    const link = element('a', 'button button-quiet', team.name);
    link.href = '#team=' + team.id;
    return link;
  });
  select('team-list').replaceChildren(...(links.length ? links : [element('p', 'team-list-empty', '还没有团队。可以创建一个，或者用队友发来的链接加入。')]));
}

function showBoard(board) {
  const preferenceChanged = roomBoard?.preferenceVersion !== board.preferenceVersion || roomBoard?.preferences?.enabled !== board.preferences?.enabled;
  roomBoard = board;
  lobby.setTeam(roomId, board.games);
  rememberTeam(roomId, board.name);
  if (preferenceChanged) {
    currentDemos = null;
    demoError = '';
    demoRequest = null;
  }
  render();
  if (preferenceChanged) void refreshDemos();
}

async function api(path, method = 'GET', body) {
  const request = { method, signal: AbortSignal.timeout(path.endsWith('/demos') ? 30_000 : 12_000) };
  if (body !== undefined) {
    request.headers = { 'Content-Type': 'application/json' };
    request.body = JSON.stringify(body);
  }
  let response;
  try {
    response = await fetch(path, request);
  } catch {
    throw new Error('暂时连不上游戏中心，请重试。');
  }
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) throw new Error(data?.error || '共享服务暂时不可用，请重试。');
  return data;
}

async function syncRoom() {
  if (!roomId || syncing) return;
  const requested = roomId;
  syncing = true;
  try {
    const board = await api(`/api/teams/${requested}`);
    if (requested !== roomId) return;
    const hadError = Boolean(roomError);
    roomError = '';
    if (!roomBoard || board.revision > roomBoard.revision) {
      showBoard(board);
    } else if (hadError) {
      render();
    }
  } catch (error) {
    if (requested === roomId && roomError !== error.message) {
      roomError = error.message;
      render();
    }
  } finally {
    syncing = false;
    if (roomId && requested !== roomId) void syncRoom();
  }
}

function openLibrary() {
  roomId = hosted ? invitePattern.exec(location.hash)?.[1] ?? null : null;
  lobby.setTeam(null);
  roomBoard = null;
  roomError = '';
  currentDemos = null;
  demoError = '';
  demoRequest = null;
  search.value = '';
  render();
  if (roomId) void syncRoom();
}

function openGameDialog(game) {
  editingAppId = game?.appId ?? null;
  form.reset();
  setError(formError);
  select('game-dialog-title').textContent = game ? '编辑游戏' : '添加游戏';
  select('game-name').value = game?.name ?? '';
  select('game-app-id').value = game?.appId ?? '';
  select('game-app-id').readOnly = Boolean(game);
  select('game-note').value = game?.note ?? '';
  select('remove-game').hidden = !game;
  select('save-game').textContent = game ? '保存修改' : '添加游戏';
  gameDialog.showModal();
}

async function saveChange(method, game, appId) {
  if (roomId) {
    const currentRoom = roomId;
    const path = `/api/teams/${currentRoom}/games${appId ? '/' + appId : ''}`;
    const board = await api(path, method, game ?? undefined);
    if (currentRoom === roomId && (!roomBoard || board.revision >= roomBoard.revision)) showBoard(board);
    return true;
  }

  const result = changeGames(localGames, method, game, appId);
  if (result.error) throw new Error(result.error);
  localGames = result.games;
  try {
    localStorage.setItem(storageKey, JSON.stringify(localGames));
    return true;
  } catch {
    return false;
  }
}

async function finishChange(method, game, appId) {
  const save = select('save-game');
  const remove = select('remove-game');
  setError(formError);
  save.disabled = remove.disabled = true;
  try {
    const persisted = await saveChange(method, game, appId);
    gameDialog.close();
    if (method === 'POST') search.value = '';
    render();
    if (method === 'DELETE') addButton.focus();
    if (method === 'POST') {
      const newCard = [...grid.querySelectorAll('.game-launch')].find((link) => link.getAttribute('href') === steamLaunch(game));
      newCard?.focus();
    }
    const done = { POST: '游戏已添加。', PUT: '游戏卡片已更新。', DELETE: '已移除游戏卡片。' }[method];
    showToast(persisted ? done : '已更新当前页面，浏览器存储不可用。');
  } catch (error) {
    setError(formError, error.message);
  } finally {
    save.disabled = remove.disabled = false;
  }
}

function openTeamDialog(action) {
  setError(shareError);
  select('share-title').textContent = { create: '创建团队', join: '加入团队', invite: '邀请队友' }[action];
  select('share-description').textContent = {
    create: '每个团队有独立的游戏库和 Demo 偏好。',
    join: '已有团队？用队友发来的邀请链接加入。',
    invite: '拿到链接的人可以一起维护游戏库和团队偏好。',
  }[action];
  select('create-team-form').hidden = action !== 'create';
  select('join-team-form').hidden = action !== 'join';
  select('share-link-field').hidden = action !== 'invite';
  select('create-room').hidden = action !== 'create';
  select('join-room').hidden = action !== 'join';
  select('copy-room').hidden = action !== 'invite';
  select('share-link').value = action === 'invite' ? new URL('#team=' + roomId, location.href).href : '';
  shareDialog.showModal();
  if (action === 'create') select('team-name').focus();
  if (action === 'join') select('team-invite').focus();
}

function renderDemos() {
  const section = select('demos-section');
  section.hidden = !roomId || !roomBoard;
  if (section.hidden) return;
  const enabled = roomBoard.preferences.enabled;
  const button = select('refresh-demos');
  button.hidden = !enabled;
  button.disabled = Boolean(demoRequest);
  button.textContent = demoRequest?.manual ? '正在检查…' : '查看最新';
  const status = select('demos-status');
  const grid = select('demos-grid');
  if (!enabled) {
    status.textContent = '在团队设置里开启推荐，告诉 AI 你们通常想玩什么。';
    grid.replaceChildren();
    return;
  }
  if (!currentDemos?.sourceUpdatedAt) {
    status.textContent = demoError || (demoRequest || currentDemos?.pending ? '正在查找 Steam Demo…' : '暂时读不到 Steam Demo，稍后会重试。');
    grid.replaceChildren();
    return;
  }
  const saved = new Set(currentGames().map((game) => game.appId));
  const picks = currentDemos.picks.filter((item) => !saved.has(item.appId));
  const prefix = currentDemos.method === 'ai' ? '按团队偏好推荐' : '按 Steam 资料排序';
  const date = new Date(currentDemos.sourceUpdatedAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  status.textContent = [prefix, `Steam 数据 ${date}`, currentDemos.sourceStale ? '暂用上次抓取结果' : '', !picks.length ? '暂时没有新候选' : '', demoError].filter(Boolean).join(' · ');
  grid.replaceChildren(...picks.map(demoCard));
}

function demoCard(demo) {
  const card = element('article', 'demo-card');
  const details = element('div', 'demo-details');
  const mode = demo.modes?.includes('coop') ? '支持合作'
    : demo.modes?.includes('multiplayer') ? '支持多人' : demo.modes?.includes('solo') ? '支持单人 · 联机待确认' : '联机待确认';
  const meta = [demo.releasedAt, mode, demo.chinese === true ? '支持简中' : ''].filter(Boolean).join(' · ');
  details.append(element('strong', 'game-title', demo.name), element('span', 'game-note', meta), element('p', 'demo-reason', demo.reason));
  const actions = element('div', 'demo-card-actions');
  const link = element('a', 'button button-quiet', 'Steam 商店');
  link.href = 'https://store.steampowered.com/app/' + demo.appId + '/';
  link.target = '_blank';
  link.rel = 'noreferrer';
  const add = element('button', 'button button-primary', '加入团队游戏库');
  add.type = 'button';
  add.addEventListener('click', async () => {
    add.disabled = true;
    try {
      const game = normalizeGame({ appId: demo.appId, name: [...demo.name].slice(0, 32).join(''), note: 'Steam Demo' });
      if (!game) throw new Error('这款 Demo 的商店资料不完整。');
      await saveChange('POST', game, null);
      showToast('已加入团队游戏库。');
    } catch (error) {
      showToast(error.message);
    } finally {
      add.disabled = false;
    }
  });
  actions.append(link, add);
  card.append(gameCover(demo), details, actions);
  return card;
}

async function refreshDemos(manual = false) {
  if (!roomId || !roomBoard?.preferences?.enabled || demoRequest) return;
  const request = { manual };
  demoRequest = request;
  demoError = '';
  renderDemos();
  try {
    const results = await api('/api/teams/' + roomId + '/demos', manual ? 'POST' : 'GET');
    if (demoRequest === request) {
      currentDemos = results;
      const notice = {
        checked: '已检查 Steam 的最新 Demo。',
        recent: 'Steam 刚刚检查过，正在显示最近的结果。',
        unavailable: results.sourceUpdatedAt ? 'Steam 暂不可用，已保留上次结果。' : '暂时读不到 Steam Demo，请稍后重试。',
      }[results.refreshStatus];
      if (manual && notice) showToast(notice);
    }
  } catch (error) {
    if (demoRequest === request) demoError = error.message;
  } finally {
    if (demoRequest === request) {
      demoRequest = null;
      renderDemos();
    }
  }
}

function pickGame() {
  const games = currentGames();
  const choices = games.length > 1 ? games.filter((game) => game.appId !== pickedAppId) : games;
  const pick = choices[Math.floor(Math.random() * choices.length)];
  if (!pick) return;

  pickedAppId = pick.appId;
  const result = select('picked-game');
  const details = element('div', 'game-details');
  details.append(element('strong', 'game-title', pick.name), element('span', 'game-note', pick.note || 'Steam'));
  result.className = 'game-card';
  result.replaceChildren(gameCover(pick), details);
  select('launch-pick').href = steamLaunch(pick);
  if (!pickDialog.open) pickDialog.showModal();
}

search.addEventListener('input', render);
addButton.addEventListener('click', () => openGameDialog());
randomButton.addEventListener('click', pickGame);
select('reroll-button').addEventListener('click', pickGame);
select('launch-pick').addEventListener('click', () => pickDialog.close());
form.addEventListener('submit', (event) => {
  event.preventDefault();
  const game = normalizeGame(Object.fromEntries(new FormData(form)));
  if (!game) {
    setError(formError, '请填写游戏名和有效的 Steam 商店链接或数字 AppID。');
    return;
  }
  void finishChange(editingAppId ? 'PUT' : 'POST', game, editingAppId);
});
select('remove-game').addEventListener('click', () => {
  if (editingAppId && window.confirm('从当前游戏库移除这张卡片？')) {
    void finishChange('DELETE', null, editingAppId);
  }
});
shareButton.addEventListener('click', () => openTeamDialog(roomId ? 'invite' : 'create'));
select('hero-create-team').addEventListener('click', () => openTeamDialog('create'));
select('join-team').addEventListener('click', () => openTeamDialog('join'));
select('teams-button').addEventListener('click', () => {
  if (roomId) {
    history.pushState(null, '', location.pathname + location.search);
    openLibrary();
  }
  select('teams-section').scrollIntoView({ block: 'start' });
});
select('create-team-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = select('create-room');
  const name = select('team-name').value.trim();
  button.disabled = true;
  setError(shareError);
  try {
    const board = await api('/api/teams', 'POST', { name });
    roomId = board.teamId;
    roomBoard = null;
    roomError = '';
    history.pushState(null, '', `#team=${roomId}`);
    showBoard(board);
    shareDialog.close();
    select('team-name').value = '';
    showToast('团队已创建。');
  } catch (error) {
    setError(shareError, error.message);
  } finally {
    button.disabled = false;
  }
});
select('join-team-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const id = invitePattern.exec(select('team-invite').value.trim())?.[1];
  if (!id) {
    setError(shareError, '请粘贴一个有效的游戏中心团队邀请链接。');
    return;
  }
  shareDialog.close();
  location.hash = 'team=' + id;
});
select('copy-room').addEventListener('click', async () => {
  const input = select('share-link');
  try {
    await navigator.clipboard.writeText(input.value);
    shareDialog.close();
    showToast('共享链接已复制。');
  } catch {
    input.focus();
    input.select();
    setError(shareError, '链接已选中，可以手动复制。');
  }
});
const preferencesForm = select('preferences-form');
select('edit-preferences').addEventListener('click', () => {
  if (!roomBoard) return;
  const { preferences, name } = roomBoard;
  const fields = preferencesForm.elements;
  fields.namedItem('name').value = name;
  fields.namedItem('enabled').checked = preferences.enabled;
  fields.namedItem('mode').value = preferences.mode;
  fields.namedItem('preferChinese').checked = preferences.preferChinese;
  fields.namedItem('notes').value = preferences.notes;
  setError(select('preferences-error'));
  select('preferences-dialog').showModal();
});
preferencesForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const save = select('save-preferences');
  const form = new FormData(preferencesForm);
  const id = roomId;
  save.disabled = true;
  setError(select('preferences-error'));
  try {
    const board = await api('/api/teams/' + id + '/settings', 'PUT', {
      name: form.get('name'),
      preferences: {
        enabled: form.has('enabled'),
        mode: form.get('mode'),
        preferChinese: form.has('preferChinese'),
        notes: form.get('notes'),
      },
    });
    if (roomId === id) showBoard(board);
    select('preferences-dialog').close();
    showToast('团队设置已保存。');
  } catch (error) {
    setError(select('preferences-error'), error.message);
  } finally {
    save.disabled = false;
  }
});
select('refresh-demos').addEventListener('click', () => void refreshDemos(true));
for (const button of document.querySelectorAll('[data-close]')) {
  button.addEventListener('click', () => button.closest('dialog').close());
}
window.addEventListener('hashchange', openLibrary);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    void syncRoom();
    void refreshDemos();
  }
});
setInterval(() => {
  if (!document.hidden) void syncRoom();
}, 15_000);
setInterval(() => {
  if (!document.hidden) void refreshDemos();
}, 5 * 60_000);

loadArtwork(select('hero-art'), [
  hosted ? '/api/covers/548430/hero' : null,
  `${steamImages}/548430/library_hero.jpg`,
  `${legacySteamImages}/548430/library_hero.jpg`,
].filter(Boolean));
openLibrary();
