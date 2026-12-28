const videoId = /^[\w-]{11}$/;
export const words = text => String(text || '').toLowerCase().normalize('NFKD')
  .replace(/\p{M}/gu, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

const channelKey = text => words(text).replaceAll(' ', '');
const officialSuffix = / (?:official music video|official video|official mv|videoclipe oficial|video oficial|clip officiel|mv)$/;

function officialMatch(item, timing, artists, song, durationMs) {
  const { snippet, status, contentDetails } = item;
  if (!status?.embeddable || status.privacyStatus !== 'public' || snippet?.categoryId !== '10') return false;
  const channel = channelKey(snippet.channelTitle);
  const owner = artists.find(name => [name, name + 'vevo', name + 'official'].includes(channel));
  if (!owner) return false;
  const label = words(snippet.title);
  const base = label.replace(officialSuffix, '');
  const title = words(song);
  if (!title || !(base === title || (base.endsWith(' ' + title) &&
      channelKey(base.slice(0, -title.length)) === owner))) return false;
  if (base === label) {
    const description = words(snippet.description?.slice(0, 350));
    if (!/\b(?:official (?:music )?video|music video by)\b/.test(description) ||
        !description.includes(title)) return false;
  }
  const duration = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(contentDetails?.duration);
  if (!duration) return false;
  const seconds = Number(duration[1] || 0) * 3600 + Number(duration[2] || 0) * 60 + Number(duration[3] || 0);
  const extra = timing.skips.reduce((sum, s) => sum + s.end - s.start, timing.start);
  const delta = seconds - extra - durationMs / 1000;
  return delta >= -6 && delta <= 45;
}

export async function officialVideos(track, cleanTitle, candidates, getJson) {
  const key = process.env.YOUTUBE_API_KEY?.trim();
  if (!key) return null;
  const names = track.artists.map(a => a?.name).filter(Boolean);
  const artists = names.map(channelKey).filter(Boolean);
  const song = cleanTitle.replace(/\s*(?:-\s*|\()Kendu Mix\)?$/i, '').trim();
  if (!song || !artists.length) return [];
  const request = (path, params) => getJson('https://www.googleapis.com/youtube/v3/' + path +
    '?' + new URLSearchParams({ ...params, key }), 3000);
  async function verify(list) {
    if (!list.length) return [];
    const result = await request('videos', {
      part: 'snippet,status,contentDetails', id: list.map(v => v.id).join(','),
      fields: 'items(id,snippet(title,description,channelTitle,categoryId),status(embeddable,privacyStatus),contentDetails(duration))'
    });
    if (!Array.isArray(result?.items)) return null;
    const items = new Map(result.items.map(item => [item.id, item]));
    return list.filter(v => items.has(v.id) && officialMatch(items.get(v.id), v, artists, song, track.durationMs));
  }
  const approved = await verify(candidates);
  if (!approved || approved.length) return approved;
  const search = await request('search', {
    part: 'snippet', type: 'video', videoEmbeddable: 'true', videoCategoryId: '10',
    q: names[0] + ' ' + song + ' official music video', maxResults: 8, fields: 'items(id/videoId)'
  });
  if (!Array.isArray(search?.items)) return null;
  const ids = new Set(candidates.map(v => v.id));
  const found = [];
  for (const item of search.items) {
    const id = item.id?.videoId;
    if (typeof id !== 'string' || !videoId.test(id) || ids.has(id)) continue;
    ids.add(id);
    found.push({ id, start: 0, skips: [] });
  }
  return verify(found);
}
