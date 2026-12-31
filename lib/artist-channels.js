import { hasRedis, rcmd } from './redis.js';

const userAgent = 'uWaazy-HUB/2.0 (https://github.com/uWaazy/uWaazy)';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
let nextRequest = 0;
let queue = Promise.resolve();

async function musicBrainz(path, retry = true) {
  const slot = queue.then(async () => {
    await sleep(Math.max(0, nextRequest - Date.now()));
    if (hasRedis()) {
      for (let attempt = 0; attempt < 3; attempt++) {
        const lock = await rcmd(['SET', 'hub:mb:rate', '1', 'NX', 'PX', 1100]);
        if (!lock) return null;
        if (lock[0] === 'OK') break;
        if (attempt === 2) return null;
        await sleep(1100);
      }
    }
    nextRequest = Date.now() + 1050;
    const response = await fetch('https://musicbrainz.org/ws/2/' + path, {
      headers: { 'User-Agent': userAgent }, signal: AbortSignal.timeout(2200)
    });
    if (response.status === 503 && retry) return 'busy';
    if (response.status === 404) return { relations: [] };
    return response.ok ? response.json() : null;
  });
  queue = slot.catch(() => null);
  const result = await queue;
  return result === 'busy' ? musicBrainz(path, false) : result;
}

export async function channelLinks(spotifyId, getJson) {
  const resource = encodeURIComponent('https://open.spotify.com/artist/' + spotifyId);
  const match = await musicBrainz('url?fmt=json&inc=artist-rels&resource=' + resource);
  if (!match) return null;
  const ids = new Set(match.relations.filter(r => !r.ended && r.artist).map(r => r.artist.id));
  if (ids.size !== 1) return [];
  const artist = await musicBrainz('artist/' + [...ids][0] + '?inc=url-rels&fmt=json');
  if (!artist) return null;
  const channels = new Set();
  for (const rel of artist.relations) {
    if (rel.ended || !rel.url?.resource) continue;
    const url = new URL(rel.url.resource);
    if (!/^(?:www\.|music\.|m\.)?youtube\.com$/.test(url.hostname)) continue;
    const [, type, value] = url.pathname.split('/');
    if (type === 'channel' && /^UC[\w-]{22}$/.test(value)) channels.add(value);
    const filter = type.startsWith('@') ? { forHandle: decodeURIComponent(type) }
      : type === 'user' && value ? { forUsername: decodeURIComponent(value) } : null;
    if (!filter || !process.env.YOUTUBE_API_KEY) continue;
    const query = new URLSearchParams({ ...filter, part:'id', key:process.env.YOUTUBE_API_KEY.trim() });
    const result = await getJson('https://www.googleapis.com/youtube/v3/channels?' + query, 2000);
    if (result?.items?.[0]?.id) channels.add(result.items[0].id);
  }
  return [...channels];
}

export async function excludeTopicChannels(channelIds, getJson) {
  if (!Array.isArray(channelIds) || !channelIds.length || !process.env.YOUTUBE_API_KEY) return channelIds;
  const query = new URLSearchParams({
    part: 'snippet',
    id: channelIds.join(','),
    fields: 'items(id,snippet/title)',
    key: process.env.YOUTUBE_API_KEY.trim()
  });
  const result = await getJson('https://www.googleapis.com/youtube/v3/channels?' + query, 2500);
  if (!Array.isArray(result?.items)) return channelIds;
  const titles = new Map(result.items.map(item => [item.id, String(item.snippet?.title || '')]));
  return channelIds.filter(id => !/\s*-\s*topic$/i.test(titles.get(id) || ''));
}
