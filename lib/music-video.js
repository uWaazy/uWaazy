const videoId = /^[\w-]{11}$/;
export const words = text => String(text || '').toLowerCase().normalize('NFKD')
  .replace(/\p{M}/gu, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

const channelKey = text => words(text).replaceAll(' ', '');
const officialTag = /\b(?:official (?:(?:hd|uhd|4k|8k|remastered) )?(?:music )?(?:video|mv|clip)|music video|videoclipe oficial|clipe oficial|video(?:clip)? oficial|clip officiel|video ufficiale|mv)\b/;

function creditMatch(text, artists, owner) {
  if (!text) return true;
  const exact = artists.find(artist => artist.key === channelKey(text));
  if (exact) return !owner || exact === owner;
  const credits = text.replace(/\b(?:ft|feat|featuring|with|and|x)\b/g, ' ').replaceAll(' ', '');
  const remaining = new Set(artists);
  let rest = credits;
  while (rest) {
    let best = '';
    let matched;
    for (const artist of remaining) {
      for (const name of artist.aliases) {
        if (name.length > best.length && rest.startsWith(name)) {
          best = name;
          matched = artist;
        }
      }
    }
    if (!matched) return false;
    remaining.delete(matched);
    rest = rest.slice(best.length);
  }
  return !owner || !remaining.has(owner);
}

function titleMatch(label, song, artists, owner, communityPick) {
  const base = (' ' + label.replace(officialTag, ' ').replace(/\b(?:hd|4k|clean version|clean edit)\b/g, ' ')
    .replace(/\s+/g, ' ').trim() + ' ');
  const token = ' ' + song + ' ';
  const at = base.indexOf(token);
  if (at < 0) return false;
  const before = base.slice(0, at).trim();
  const after = base.slice(at + token.length).trim();
  if (!before && after && creditMatch(after, artists, owner || artists[0])) return true;
  if (!owner && (!before || !creditMatch(before, artists, artists[0]))) return false;
  if (!creditMatch(before, artists, owner)) return false;
  if (!after) return true;
  if (!/^(?:ft|feat|featuring|with) /.test(after)) return false;
  if (creditMatch(after, artists)) return true;
  return communityPick && artists.length === 1 && !!before &&
    /^(?:ft|feat|featuring) [\p{L}\p{N} ]{1,60}$/u.test(after) &&
    !/\b(?:audio|lyrics?|visuali[sz]er|remix|cover|live|performance|teaser|trailer|slowed|sped|reaction|version|edit|instrumental|karaoke)\b/.test(after);
}

function medleyMatch(item, artists, owner, title, communityPick) {
  const { title: headline, description, categoryId } = item.snippet;
  if (!owner || categoryId !== '10' || !(communityPick || item.contentDetails?.licensedContent)) return false;
  const parts = headline.split(/\s*\/\s*/);
  if (parts.length !== 2 || !parts.every(part => words(part))) return false;
  if (/\b(?:audio|live|lyrics?|visuali[sz]er|remix|cover|performance|teaser|trailer|reaction|instrumental|karaoke|sped|slowed)\b/.test(words(headline))) return false;
  const intro = words(description).slice(0, 350);
  if (!officialTag.test(words(headline)) && !(officialTag.test(intro) && (' ' + intro + ' ').includes(' ' + title + ' '))) return false;
  const credits = parts[0].split(/\s+[-–—]\s+/);
  if (credits.length > 1 && !creditMatch(words(credits[0]), artists, owner)) return false;
  return parts.some(part => titleMatch(words(part), title, artists, owner, communityPick));
}

function officialMatch(item, artists, song, communityPick) {
  const { snippet, status } = item;
  if (status?.privacyStatus !== 'public' || !snippet?.title || !snippet.channelTitle) return false;
  const channel = channelKey(snippet.channelTitle);
  const owner = artists.find(({ key }) => [key, key + 'vevo', key + 'official', key + 'oficial',
    'official' + key, key + 'music', key + 'officialchannel'].includes(channel));
  if (!owner && /\b(?:topic|fans?|fanpage|covers?|lyrics?|letras|karaoke|reuploads?|reaction|traducao|legendado)\b/.test(words(snippet.channelTitle))) return false;
  const [headline, promo] = snippet.title.split(/\s+[|–—-]\s+(?=[^|]*\bout now\b)/i);
  const rawTitle = promo && officialTag.test(words(headline)) ? headline : snippet.title;
  const eventSong = /\s*[(\[]the official \d{4} [^()[\]]{1,60} song[)\]]$/i;
  const licensed = item.contentDetails?.licensedContent === true;
  const anthem = owner && licensed && eventSong.test(rawTitle);
  const soundtrack = owner && licensed && !/\b(?:live|remix|lyrics?|audio|visualizer|cover|teaser|trailer)\b/i.test(rawTitle)
    ? rawTitle.replace(/(\[official (?:music )?video\]|\(official (?:music )?video\))\s+[^()[\]|]{1,65} soundtrack$/i, '$1')
    : rawTitle;
  const danceFilm = owner && licensed && /^\s*director\s*:/im.test(snippet.description) &&
    /^\s*choreograph(?:er|y)\s*:/im.test(snippet.description) &&
    !/\b(?:practice|tutorial|audio|lyrics?|cover|live|remix|teaser|trailer|behind|rehearsal)\b/i.test(rawTitle);
  const headlineTitle = danceFilm ? soundtrack.replace(/\s+\([^():]{1,45}:[^():]{1,45}\)$/, '') : soundtrack;
  const label = words(anthem ? rawTitle.replace(eventSong, '') : headlineTitle.replace(/\bM\/V$/i, 'MV'))
    .replace(/\b(?:(?:hd|uhd|4k|8k) (?:upgrade|remaster(?:ed)?)|remastered in (?:hd|uhd|4k|8k))\b/g, ' ')
    .replace(/\b(official (?:music )?video) remaster(?:ed)?\b/g, '$1');
  const description = words(snippet.description);
  if (/\b(?:provided to youtube by|auto generated by youtube|official audio|audio only|lyrics? video|visuali[sz]er|static video|audio oficial|fan made|unofficial video|reupload)\b/.test(description.slice(0, 180)) ||
      description.endsWith('auto generated by youtube')) return false;
  let title = words(song);
  if (!title) return false;
  if (!titleMatch(label, title, artists, owner, communityPick)) {
    if (medleyMatch(item, artists, owner, title, communityPick)) return true;
    const subtitle = /^(.+?)\s+\(([^()]+)\)$/.exec(song);
    if (!subtitle || /\b(?:remix|mix|version|edit|live|acoustic|instrumental|remaster\w*|sped|slowed|demo|cover|clean|reprise|radio|extended|dub|feat|ft)\b/.test(words(subtitle[2]))) return false;
    title = words(subtitle[1]);
    if (!title || !titleMatch(label, title, artists, owner, communityPick)) return false;
  }
  const intro = description.slice(0, 350).replace(/^remastered (?:in )?(?:hd|4k) /, '');
  const invitation = /^(?:watch|see|check out) (?:the )?official (?:music )?video\b/.test(intro);
  const performance = /\bmusic video by (.{1,150}?) performing (.+)/.exec(description);
  const legacyCredit = owner && licensed && channel === owner.key + 'vevo' &&
    label.startsWith(words(owner.name) + ' ' + title) && performance?.[1].endsWith(' ' + words(owner.name));
  const credit = performance && (legacyCredit || creditMatch(performance[1], artists, owner || artists[0])) &&
    (' ' + performance[2] + ' ').startsWith(' ' + title + ' ');
  const vevoCredit = owner && channel === owner.key + 'vevo' &&
    (intro + ' ').startsWith(title + ' by ' + words(owner.name) + ' ');
  const production = /\b(?:directed by|video director|director of photography|dirigido por|direcao de fotografia|direcao por|realise par|regia di)\b/.test(description) ||
    /^\s*(?:directors?|video produced by)\s*:/im.test(snippet.description);
  if (invitation && !credit && !officialTag.test(label) && !(anthem && intro.includes(' for ' + title + ' '))) return false;
  const announced = /^(?:the )?official (?:music )?video\b/.test(intro) && (' ' + intro + ' ').includes(' ' + title + ' ');
  const explicit = officialTag.test(label) || announced || credit || (anthem && invitation);
  if (snippet.categoryId !== '10' && !(explicit && (communityPick || licensed || production))) return false;
  if (owner) return explicit || production || communityPick || vevoCredit;
  const attributed = (' ' + description + ' ').includes(' ' + words(artists[0].name) + ' ');
  return (explicit && (licensed || (attributed && (communityPick || production)))) ||
    (production && (licensed || communityPick) && attributed);
}

function durationGap(item, durationMs) {
  const duration = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(item.contentDetails?.duration);
  if (!duration || !durationMs) return Infinity;
  const seconds = Number(duration[1] || 0) * 3600 + Number(duration[2] || 0) * 60 + Number(duration[3] || 0);
  return Math.abs(seconds - durationMs / 1000);
}

export async function officialVideos(track, cleanTitle, candidates, getJson, communityIds = new Set()) {
  const key = process.env.YOUTUBE_API_KEY?.trim();
  if (!key) return null;
  const names = track.artists.map(a => a?.name).filter(Boolean);
  const artists = names.map(name => ({
    name, key: channelKey(name),
    aliases: [channelKey(name), channelKey(words(name).replace(/^the /, '')), 'the' + channelKey(name)]
  })).filter(a => a.key);
  const song = cleanTitle.replace(/\s*(?:-\s*|\()Kendu Mix\)?$/i, '').trim();
  if (!song || !artists.length) return [];
  const request = (path, params) => getJson('https://www.googleapis.com/youtube/v3/' + path +
    '?' + new URLSearchParams({ ...params, key }), 3000);
  async function verify(list, fromSearch = false) {
    if (!list.length) return [];
    const result = await request('videos', {
      part: 'snippet,status,contentDetails', id: list.map(v => v.id).join(','),
      fields: 'items(id,snippet(title,description,channelTitle,categoryId),status(embeddable,privacyStatus),contentDetails(duration,licensedContent,contentRating(ytRating)))'
    });
    if (!Array.isArray(result?.items)) return null;
    const items = new Map(result.items.map(item => [item.id, item]));
    const confidence = v => {
      const item = items.get(v.id);
      const explicit = Number(officialTag.test(words(item.snippet.title)));
      if (!fromSearch) return explicit;
      const channel = channelKey(item.snippet.channelTitle);
      const artistChannel = artists.some(a => channel === a.key || channel === a.key + 'vevo');
      return explicit + 2 * Number(artistChannel) + Number(item.contentDetails?.licensedContent === true);
    };
    const gap = v => fromSearch ? durationGap(items.get(v.id), track.durationMs) : 0;
    return list.filter(v => items.has(v.id) && officialMatch(items.get(v.id), artists, song, communityIds.has(v.id)))
      .sort((a, b) => confidence(b) - confidence(a) || gap(a) - gap(b)).map(v => {
        const item = items.get(v.id);
        if (item.contentDetails?.contentRating?.ytRating === 'ytAgeRestricted') return { ...v, externalOnly: 'age' };
        return item.status.embeddable ? v : { ...v, externalOnly: 'embed' };
      });
  }
  const verified = await verify(candidates);
  const approved = verified || [];
  if (approved.some(v => !v.externalOnly)) return approved;
  const search = await request('search', {
    part: 'snippet', type: 'video', order: 'relevance',
    q: names.slice(0, 2).join(' ') + ' ' + song, maxResults: 50, fields: 'items(id/videoId)'
  });
  if (!Array.isArray(search?.items)) return approved.length ? approved : null;
  const ids = new Set(verified ? candidates.map(v => v.id) : []);
  const original = new Map(candidates.map(v => [v.id, v]));
  const found = [];
  for (const item of search.items) {
    const id = item.id?.videoId;
    if (typeof id !== 'string' || !videoId.test(id) || ids.has(id)) continue;
    ids.add(id);
    found.push(original.get(id) || { id, start: 0, skips: [] });
  }
  const results = await verify(found, true);
  if (!results) return approved.length ? approved : null;
  return [...results.filter(v => !v.externalOnly), ...approved, ...results.filter(v => v.externalOnly)];
}
