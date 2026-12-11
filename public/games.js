export const maxGames = 60;

export const starterGames = [
  { appId: '548430', name: 'Deep Rock Galactic', note: '合作射击' },
  { appId: '620', name: 'Portal 2', note: '双人解谜' },
  { appId: '105600', name: 'Terraria', note: '沙盒冒险' },
  { appId: '550', name: 'Left 4 Dead 2', note: '合作生存' },
];

export function parseAppId(input) {
  const value = typeof input === 'string' ? input.trim() : '';
  const storeMatch = /^(?:https?:\/\/)?store\.steampowered\.com\/app\/(\d+)(?:[/?#].*)?$/i.exec(value);
  const protocolMatch = /^steam:\/\/(?:run|rungameid)\/(\d+)\/?$/i.exec(value);
  const appId = storeMatch?.[1] ?? protocolMatch?.[1] ?? value;
  return /^[1-9]\d{0,9}$/.test(appId) && Number(appId) <= 4294967295 ? appId : null;
}

export function normalizeGame(input) {
  const appId = parseAppId(input?.appId);
  const name = typeof input?.name === 'string' ? input.name.trim() : '';
  const note = typeof input?.note === 'string' ? input.note.trim() : '';
  if (!appId || !name || name.length > 64 || note.length > 30) return null;
  return { appId, name, note };
}

export function changeGames(games, method, game, appId) {
  if (method === 'POST') {
    if (games.some((entry) => entry.appId === game.appId)) {
      return { status: 409, error: '这款游戏已经在库里了。' };
    }
    if (games.length >= maxGames) return { status: 409, error: '游戏库已满。' };
    return { games: [game, ...games] };
  }

  if (!games.some((entry) => entry.appId === appId)) {
    return { status: 404, error: '这张游戏卡片已不存在。' };
  }
  if (method === 'DELETE') return { games: games.filter((entry) => entry.appId !== appId) };
  return { games: games.map((entry) => entry.appId === appId ? game : entry) };
}
