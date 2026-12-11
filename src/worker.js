import { DurableObject } from 'cloudflare:workers';
import { changeGames, maxGames, normalizeGame } from '../public/games.js';
import { DemoCatalog, demoRefreshInterval, demoSource, recommendDemos } from './demos.js';
import { TeamLobby } from './lobby.js';
import { serveSteamCover } from './steam-covers.js';

export { DemoCatalog };

const defaultPreferences = { enabled: false, mode: 'any', preferChinese: true, notes: '' };
const modes = ['any', 'coop', 'multiplayer', 'solo'];
const inferenceCooldown = 20 * 60 * 1000;
const noCache = { 'Cache-Control': 'no-store' };

function json(data, status = 200) {
  return Response.json(data, { status, headers: noCache });
}

async function readJson(request) {
  if (request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') return null;
  if (Number(request.headers.get('content-length')) > 32_768) return null;
  const body = await request.text();
  if (body.length > 32_768) return null;
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}

function readTeam(board) {
  if (!board) return null;
  return { name: '开黑团队', preferences: defaultPreferences, preferenceVersion: 0, ...board };
}

function teamName(value) {
  if (typeof value !== 'string') return null;
  const name = value.trim();
  return name && name.length <= 40 ? name : null;
}

function teamSettings(body) {
  const name = teamName(body?.name);
  const { enabled, mode, preferChinese, notes } = body?.preferences ?? {};
  if (!name || typeof enabled !== 'boolean' || !modes.includes(mode) ||
      typeof preferChinese !== 'boolean' || typeof notes !== 'string' || notes.length > 250) return null;
  return { name, preferences: { enabled, mode, preferChinese, notes: notes.trim() } };
}

export class GameRoom extends DurableObject {
  demoRefresh;
  lobby = new TeamLobby(this.ctx);

  async fetch() {
    if (!await this.getBoard()) return json({ error: '找不到这个团队。' }, 404);
    return this.lobby.connect();
  }

  async webSocketMessage(socket, message) {
    try {
      await this.lobby.message(socket, message);
    } catch (error) {
      console.error('Team lobby message failed', error);
      if (socket.readyState === WebSocket.OPEN) socket.close(1011, 'Lobby update failed');
    }
  }

  webSocketClose(socket) {
    this.lobby.disconnected(socket);
  }

  webSocketError(socket) {
    if (socket.readyState === WebSocket.OPEN) socket.close(1011, 'Lobby connection failed');
    this.lobby.disconnected(socket);
  }

  async create(games, name = '开黑团队') {
    const board = { name, revision: 0, preferenceVersion: 0, preferences: defaultPreferences, games };
    await this.ctx.storage.put('board', board);
    return board;
  }

  async getBoard() {
    return readTeam(await this.ctx.storage.get('board'));
  }

  async change(method, game, appId) {
    return this.ctx.storage.transaction(async (storage) => {
      const board = readTeam(await storage.get('board'));
      if (!board) return { status: 404, error: '找不到这个共享游戏库。' };

      const result = changeGames(board.games, method, game, appId);
      if (result.error) return result;

      const updated = { ...board, revision: board.revision + 1, games: result.games };
      await storage.put('board', updated);
      return { board: updated };
    });
  }

  async saveSettings(settings) {
    return this.ctx.storage.transaction(async (storage) => {
      const board = readTeam(await storage.get('board'));
      if (!board) return null;

      const preferencesChanged = JSON.stringify(board.preferences) !== JSON.stringify(settings.preferences);
      const updated = {
        ...board, ...settings, revision: board.revision + 1,
        preferenceVersion: board.preferenceVersion + (preferencesChanged ? 1 : 0),
      };
      await storage.put('board', updated);
      if (settings.preferences.enabled) {
        if (preferencesChanged || await storage.getAlarm() === null) {
          await storage.setAlarm(Date.now() + 2_000);
        }
      } else {
        await storage.deleteAlarm();
      }
      return updated;
    });
  }

  async getDemos(manual = false) {
    const board = await this.getBoard();
    if (!board) return null;
    if (!board.preferences.enabled) return { enabled: false, picks: [] };
    const saved = await this.ctx.storage.get('demos');
    const now = Date.now();
    const samePreferences = saved?.preferenceVersion === board.preferenceVersion;
    if (!manual && samePreferences &&
        now - saved.generatedAt < (saved.retrySoon ? 30 * 60 * 1000 : demoRefreshInterval)) {
      return this.visibleRecommendations(board, saved);
    }
    const feed = this.env.DEMO_CATALOG.getByName('steam-demo-catalog-v1');
    const { catalog, checked } = await feed.getLatest(manual);
    const source = demoSource(catalog);
    const sameCatalog = samePreferences && (saved.sourceVersion ?? saved.sourceUpdatedAt ?? null) === source.sourceVersion;
    const keepRanking = manual && sameCatalog && (saved.method === 'ai' || now - saved.generatedAt < inferenceCooldown);
    const results = keepRanking
      ? await this.saveRecommendations(board, { ...saved, ...source, retrySoon: saved.method !== 'ai' || source.sourceStale })
      : await this.rankDemos(board, catalog, feed, source.sourceVersion);
    if (!manual || !results.enabled || results.pending) return results;
    return { ...results, refreshStatus: results.sourceStale ? 'unavailable' : checked ? 'checked' : 'recent' };
  }

  async rankDemos(board, catalog, feed, sourceVersion) {
    const key = `${board.preferenceVersion}:${sourceVersion}`;
    while (this.demoRefresh && this.demoRefresh.key !== key) await this.demoRefresh.task;
    if (!this.demoRefresh) {
      const task = this.refreshDemos(board, catalog, feed).finally(() => { this.demoRefresh = null; });
      this.demoRefresh = { key, task };
    }
    return this.demoRefresh.task;
  }

  visibleRecommendations(board, saved) {
    const gameIds = new Set(board.games.map((game) => game.appId));
    return { enabled: true, ...saved, picks: saved.picks.filter((demo) => !gameIds.has(demo.appId)) };
  }

  async refreshDemos(board, catalog, feed) {
    let generate;
    const now = Date.now();
    const lastAttempt = (await this.ctx.storage.get('lastAiAttempt')) ?? 0;
    if (catalog.items.some((demo) => !board.games.some((game) => game.appId === demo.appId)) &&
        this.env.AI && now - lastAttempt >= inferenceCooldown && await feed.reserveInference()) {
      await this.ctx.storage.put('lastAiAttempt', now);
      generate = (model, input) => this.env.AI.run(model, input);
    }
    const result = await recommendDemos(board, catalog, generate);
    result.retrySoon = result.method !== 'ai' || result.sourceStale;
    return this.saveRecommendations(board, result);
  }

  async saveRecommendations(board, result) {
    return this.ctx.storage.transaction(async (storage) => {
      const latest = readTeam(await storage.get('board'));
      if (!latest?.preferences.enabled) return { enabled: false, picks: [] };
      if (latest.preferenceVersion !== board.preferenceVersion) {
        return { enabled: true, pending: true, picks: [] };
      }
      const current = await storage.get('demos');
      const currentVersion = current?.sourceVersion ?? current?.sourceUpdatedAt ?? 0;
      const newVersion = result.sourceVersion ?? 0;
      if (current?.preferenceVersion === result.preferenceVersion &&
          (currentVersion > newVersion || (currentVersion === newVersion &&
           (current.generatedAt > result.generatedAt || (current.sourceCheckedAt ?? 0) > (result.sourceCheckedAt ?? 0))))) {
        return this.visibleRecommendations(latest, current);
      }
      await storage.put('demos', result);
      return this.visibleRecommendations(latest, result);
    });
  }

  async alarm() {
    const results = await this.getDemos();
    const interval = results?.pending ? 3_000 : results?.retrySoon ? 30 * 60 * 1000 : demoRefreshInterval;
    await this.ctx.storage.transaction(async (storage) => {
      const board = readTeam(await storage.get('board'));
      if (board?.preferences.enabled && await storage.getAlarm() === null) {
        await storage.setAlarm(Date.now() + interval);
      }
    });
  }
}

export default {
  async scheduled(_controller, env) {
    await env.DEMO_CATALOG.getByName('steam-demo-catalog-v1').getLatest();
  },

  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const { method } = request;

    const cover = /^\/api\/covers\/([1-9]\d{0,9})(?:\/(hero))?$/.exec(url.pathname);
    if (cover && method === 'GET') {
      const [, appId, variant] = cover;
      return serveSteamCover(request, appId, Boolean(variant), () => env.DEMO_CATALOG.getByName('steam-demo-catalog-v1').getCover(appId), ctx);
    }

    if (url.pathname === '/api/teams' && method === 'POST') {
      const body = await readJson(request);
      const name = teamName(body?.name);
      if (!name) return json({ error: '请填写 1–40 字的团队名称。' }, 400);
      const teamId = crypto.randomUUID().replaceAll('-', '');
      const board = await env.GAME_ROOMS.getByName(teamId).create([], name);
      return json({ teamId, ...board }, 201);
    }

    if (url.pathname === '/api/rooms' && method === 'POST') {
      const body = await readJson(request);
      if (!Array.isArray(body?.games) || body.games.length > maxGames) {
        return json({ error: '游戏库内容无效。' }, 400);
      }
      const games = body.games.map(normalizeGame);
      if (games.some((game) => !game) || new Set(games.map((game) => game.appId)).size !== games.length) {
        return json({ error: '游戏库里有无效或重复的游戏。' }, 400);
      }
      const roomId = crypto.randomUUID().replaceAll('-', '');
      const board = await env.GAME_ROOMS.getByName(roomId).create(games);
      return json({ roomId, ...board }, 201);
    }

    const match = /^\/api\/(?:teams|rooms)\/([a-f0-9]{32})(?:\/(games|settings|demos|lobby)(?:\/([1-9]\d{0,9}))?)?$/.exec(url.pathname);
    if (!match) return json({ error: '找不到这个页面。' }, 404);

    const [, roomId, section, appId] = match;
    const room = env.GAME_ROOMS.getByName(roomId);

    if (section === 'lobby' && !appId && method === 'GET') {
      if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
        return json({ error: '大厅需要 WebSocket 连接。' }, 426);
      }
      if (request.headers.get('Origin') !== url.origin) {
        return json({ error: '请从游戏中心页面进入大厅。' }, 403);
      }
      return room.fetch(request);
    }

    if (method === 'GET' && !section) {
      const board = await room.getBoard();
      return board ? json(board) : json({ error: '找不到这个共享游戏库。' }, 404);
    }

    if (section === 'settings' && !appId && method === 'PUT') {
      const settings = teamSettings(await readJson(request));
      if (!settings) return json({ error: '请检查团队名称和 Demo 偏好。' }, 400);
      const board = await room.saveSettings(settings);
      return board ? json(board) : json({ error: '找不到这个团队。' }, 404);
    }

    if (section === 'demos' && !appId && (method === 'GET' || method === 'POST')) {
      const results = await room.getDemos(method === 'POST');
      return results ? json(results) : json({ error: '找不到这个团队。' }, 404);
    }

    if (section === 'games' && ((!appId && method === 'POST') || (appId && ['PUT', 'DELETE'].includes(method)))) {
      const game = method === 'DELETE' ? null : normalizeGame(await readJson(request));
      if (method !== 'DELETE' && (!game || (appId && appId !== game.appId))) {
        return json({ error: '请填写游戏名和有效的 Steam 链接或 AppID。' }, 400);
      }
      const result = await room.change(method, game, appId);
      return result.error ? json({ error: result.error }, result.status) : json(result.board);
    }

    return json({ error: '该操作不可用。' }, 405);
  },
};
