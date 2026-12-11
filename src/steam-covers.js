const steamStore = 'https://store.steampowered.com';
const imageHosts = new Set([
  'shared.fastly.steamstatic.com',
  'shared.akamai.steamstatic.com',
  'cdn.cloudflare.steamstatic.com',
  'cdn.akamai.steamstatic.com',
  'cdn.fastly.steamstatic.com',
]);
const rasterTypes = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/avif']);
const maxImageBytes = 5 * 1024 * 1024;

export function steamImageUrl(value, appId) {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value.startsWith('//') ? 'https:' + value : value);
    if (url.protocol !== 'https:' || !imageHosts.has(url.hostname) || url.port || url.username || url.password) return null;
    const prefix = '/steam/apps/' + appId + '/';
    const path = url.pathname.replace(/^\/store_item_assets(?=\/steam\/)/, '');
    if (!path.startsWith(prefix) || !/^(?:[a-z\d_-]+\/)?[a-z\d_-]+\.(?:jpe?g|png|webp|avif)$/i.test(path.slice(prefix.length))) return null;
    return url.href;
  } catch {
    return null;
  }
}

async function fetchImage(url, appId, redirectCount = 0) {
  if (!steamImageUrl(url, appId)) throw new Error('Invalid Steam image URL');
  const response = await fetch(url, {
    redirect: 'manual',
    signal: AbortSignal.timeout(4_500),
    cf: { cacheEverything: true, cacheTtlByStatus: { '200-299': 86_400, '400-599': 0 } },
  });
  if (response.status >= 300 && response.status < 400 && redirectCount < 1) {
    const target = response.headers.get('location');
    if (target) return fetchImage(new URL(target, url).href, appId, redirectCount + 1);
  }
  const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (!response.ok || !response.body || !rasterTypes.has(type) ||
      Number(response.headers.get('content-length')) > maxImageBytes) {
    await response.body?.cancel();
    throw new Error('Steam image unavailable');
  }
  return new Response(response.body, {
    headers: {
      'Content-Type': type,
      'Cache-Control': 'public, max-age=86400',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

async function storeCover(appId, hero) {
  const url = new URL('/api/appdetails', steamStore);
  url.search = new URLSearchParams({ appids: appId, l: 'english' });
  const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(4_000) });
  if (!response.ok) throw new Error('Steam app details unavailable');
  const result = (await response.json())[appId]?.data;
  const image = hero ? result?.background_raw : result?.header_image;
  return fetchImage(image, appId);
}

export async function serveSteamCover(request, appId, hero, getDemoImage, ctx) {
  const url = new URL(request.url);
  url.search = '';
  const key = new Request(url);
  const cached = await caches.default.match(key).catch(() => undefined);
  if (cached) return cached;

  const filename = hero ? 'library_hero.jpg' : 'header.jpg';
  const sources = [
    fetchImage(`https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${appId}/${filename}`, appId),
    fetchImage(`https://cdn.cloudflare.steamstatic.com/steam/apps/${appId}/${filename}`, appId),
    (async () => {
      const demoImage = !hero ? await getDemoImage().catch(() => null) : null;
      if (demoImage) {
        try {
          return await fetchImage(demoImage, appId);
        } catch {
          return storeCover(appId, hero);
        }
      }
      return storeCover(appId, hero);
    })(),
  ];
  try {
    const image = await Promise.any(sources);
    sources.forEach((source) => {
      ctx.waitUntil(source.then((response) => response === image ? undefined : response.body?.cancel(), () => {}));
    });
    ctx.waitUntil(caches.default.put(key, image.clone()).catch(() => {}));
    return image;
  } catch {
    return new Response(null, { status: 404, headers: { 'Cache-Control': 'public, max-age=60' } });
  }
}
