import { corrections } from './clip-corrections.js';

const videoId = /^[\w-]{11}$/;
const trustedLabels = new Set([
  'UC-yXuc1__OzjwpsJPlxYUCQ',
  'UCBY8aDToI-OBq2fe7NbwoqA',
  'UC3rQdmWlTWyk_dGRHuV0_GA',
  'UCC__WoKv4iEtqw2Lr22ffWg',
  'UC4qS0t2wmHLhSmlkYtaMG5A',
  'UCCLZfZNgKxUQsCbPod7iVpw',
  'UCoHV8LxUFKeIvifJsB3c7Ww',
  'UCNUQK9mQoqi4yNXw2_Rj6SA',
  'UCqrFwa5vueOTzGZ7NSlnvlQ',
  'UCqTwKvjbTENZDGbz2si47ag',
  'UC2Qw1dzXDBAZPwS7zm37g8g',
  'UCffDXn7ycAzwL2LDlbyWOTw',
  'UClO3VS7C-pHAoRh6fYddbLQ',
  'UCe4LM_eKc9ywRmVuBm5pjQg',
  'UCE4pdOAge35Ylr-DJgvllbQ',
  'UCIkHMyzLEdBZegdAJDQSumw',
  'UCJjRC819c6wYhTHJn-gGLoQ'
]);
export const recordingTitle = title => title.replace(/\s+[-–—]\s+(?:(?:\d{4}\s+)?remaster(?:ed)?(?:\s+\d{4})?|radio edit|kendu mix|audio)$|\s*\(Kendu Mix\)$/i, '').trim();
export function orderArtists(artists, title) {
  if (!Array.isArray(artists) || artists.length < 2 || !title) return artists || [];
  const m = /[\(\[]\s*(?:feat|ft|with)\.?\s+([^\)\]]+)[\)\]]/i.exec(title);
  if (!m) return artists;
  const feat = words(m[1]);
  if (!feat) return artists;
  const inFeat = a => {
    const k = words(a?.name);
    return Boolean(k && (' ' + feat + ' ').includes(' ' + k + ' '));
  };
  if (!inFeat(artists[0])) return artists;
  const primary = artists.filter(a => !inFeat(a));
  if (!primary.length) return artists;
  return [...primary, ...artists.filter(inFeat)];
}
export function correctionFor(track) {
  for (const artist of track.artists) {
    const key = (artist.name + ' - ' + track.name).normalize('NFC').toLowerCase().trim();
    if (corrections.has(key)) return corrections.get(key);
  }
}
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
  const base = (' ' + label.replace(officialTag, ' ').replace(/\b(?:hd|4k|clean version|clean edit|explicit version|explicit)\b/g, ' ')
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

function officialMatch(item, artists, song, communityPick, evidence) {
  const { snippet, status } = item;
  evidence.reason = 'unavailable or private';
  if (status?.privacyStatus !== 'public' || !snippet?.title || !snippet.channelTitle) return false;
  const channel = channelKey(snippet.channelTitle);
  const verified = artists.find(a => a.channels.includes(snippet.channelId));
  const named = artists.find(({ key }) => [key, key + 'vevo', key + 'official', key + 'oficial',
    'official' + key, key + 'music', key + 'officialchannel', 'iam' + key + 'vevo'].includes(channel));
  const owner = verified || named;
  evidence.reason = 'fan channel or conflicting channel ID';
  const licensedVevo = named && channel === named.key + 'vevo' && item.contentDetails?.licensedContent === true;
  if (!verified && named?.channels.length && snippet.channelId && !licensedVevo) return false;
  if (!owner && (/\b(?:topic|fans?|fanpage|covers?|lyrics?|letras|karaoke|reuploads?|reaction|traducao|legendado|brasil|brazil)\b/.test(words(snippet.channelTitle)) ||
      /(?:fans?|fanpage|lyrics|brasil|brazil|reuploads?)$/.test(channel))) return false;
  const trustedLabel = Boolean(snippet.channelId && trustedLabels.has(snippet.channelId));
  const publisher = trustedLabel || /\b(?:records?|recordings|music|entertainment|vevo|distribuidora|gravadora|selo|estudio|productions|producoes|label)\b/.test(words(snippet.channelTitle));
  evidence.rank = verified ? 4 : (owner || trustedLabel) ? 3 : publisher ? 2 : 1;
  evidence.reason = 'unlicensed third party';
  if (!owner && !item.contentDetails?.licensedContent && !publisher) return false;
  const [headline, promo] = snippet.title.split(/\s+[|–—-]\s+(?=[^|]*\bout now\b)/i);
  let rawTitle = promo && officialTag.test(words(headline)) ? headline : snippet.title;
  evidence.reason = 'excluded version or format';
  const extra = words(rawTitle).replace(words(song), ' ');
  if (/\b(?:audio|lyrics?|visuali[sz]er|karaoke|remix|cover|slowed|sped up|reaction|teaser|trailer|reupload|fan made|live|instrumental|performance|unofficial)\b/.test(extra)) return false;
  rawTitle = rawTitle
    .replace(/\s*[\(\[]\s*(?:dir(?:ected)?\.?\s*by|shot\s+by|prod(?:uced)?\.?\s*by|wshh\s+exclusive)[^()[\]]{0,65}[\)\]]/gi, '')
    .replace(/\s*[-–—|]\s*(?:dir(?:ected)?\.?\s*by|shot\s+by|prod(?:uced)?\.?\s*by|wshh\s+exclusive)\b[^|]{0,55}$/i, '');
  if (officialTag.test(words(rawTitle))) {
    const parts = rawTitle.split(/\s*\|\s*/);
    if (officialTag.test(words(parts[0])) && parts.length === 2 &&
        (/^(?:album|álbum|from the album)\b/i.test(parts[1]) || channelKey(parts[1]) === channel)) rawTitle = parts[0];
    rawTitle = rawTitle.replace(/\s*\(([^()]+)\)$/, (full, name) =>
      channelKey(name) === channel || (owner && /\b(?:records|entertainment|gravadora|recordings)\b/.test(words(name))) ? '' : full);
  }
  rawTitle = rawTitle.replace(/^(.{1,100}?)\s*[(（]([^()（）]+)[)）](?=\s*[-–—])/u, (full, left, right) => {
    const cjk = /[\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
    if (!cjk.test(left + right)) return full;
    return [left, right].find(name => artists.some(a => a.key === channelKey(name))) || full;
  });
  if (verified) rawTitle = rawTitle.replace(/^([\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana} ]+)\s*[-–—]\s*/u,
    (_, name) => channelKey(name) === channel ? verified.name + ' - ' : _);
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
  evidence.reason = 'title or artist mismatch';
  let title = words(song);
  if (!title) return false;
  if (!titleMatch(label, title, artists, owner, communityPick)) {
    if (medleyMatch(item, artists, owner, title, communityPick)) return true;
    const subtitle = /^(.+?)\s+\(([^()]+)\)$/.exec(song);
    if (!subtitle || /\b(?:remix|mix|version|edit|live|acoustic|instrumental|remaster\w*|sped|slowed|demo|cover|clean|reprise|radio|extended|dub|feat|ft)\b/.test(words(subtitle[2]))) return false;
    title = words(subtitle[1]);
    if (!title || !titleMatch(label, title, artists, owner, communityPick)) return false;
  }
  evidence.reason = 'insufficient video credits';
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
  evidence.description = Boolean(production || announced || credit || vevoCredit);
  if (snippet.categoryId !== '10' && !(explicit && (communityPick || licensed || production))) return false;
  if (owner) return explicit || production || communityPick || vevoCredit;
  const attributed = (' ' + description + ' ').includes(' ' + words(artists[0].name) + ' ');
  if (!licensed) return (trustedLabel && explicit) || (/\b(?:studio|estudio|producoes|productions)\b/.test(words(snippet.channelTitle)) &&
    explicit && production && attributed && !communityPick);
  return (publisher && explicit) || (production && attributed && (explicit || communityPick));
}

function durationGap(item, durationMs) {
  const duration = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(item.contentDetails?.duration);
  if (!duration || !durationMs) return Infinity;
  const seconds = Number(duration[1] || 0) * 3600 + Number(duration[2] || 0) * 60 + Number(duration[3] || 0);
  return Math.abs(seconds - durationMs / 1000);
}

export async function officialVideos(track, cleanTitle, candidates, getJson, communityIds = new Set(), report = () => {}) {
  const key = process.env.YOUTUBE_API_KEY?.trim();
  const manual = correctionFor(track);
  if (manual === null) { report({reason:'manual suppression'}); return []; }
  if (!key) { report({reason:'missing YouTube API key'}); return null; }
  const artists = orderArtists(track.artists.filter(a => a?.name), track.name).map(a => ({
    name:a.name, key:channelKey(a.name), channels:a.channelIds || [],
    aliases:[channelKey(a.name), channelKey(words(a.name).replace(/^the /, '')), 'the' + channelKey(a.name)]
  })).filter(a => a.key);
  const song = recordingTitle(cleanTitle);
  if (!song || !artists.length) return [];
  const request = (path, params) => getJson('https://www.googleapis.com/youtube/v3/' + path +
    '?' + new URLSearchParams({ ...params, key }), 3000);
  const original = new Map(candidates.map(v => [v.id, v]));
  const timing = id => original.get(id) || { id, start:0, skips:[] };
  const seen = new Set();
  const ranked = [];
  const minimum = 55;
  function reject(id, reason) {
    console.debug('[clip:reject]', id, reason);
    report({id,reason});
  }
  async function verify(list) {
    if (!list.length) return true;
    const result = await request('videos', {
      part: 'snippet,status,contentDetails', id: list.map(v => v.id).join(','),
      fields: 'items(id,snippet(title,description,channelId,channelTitle,categoryId),status(embeddable,privacyStatus),contentDetails(duration,licensedContent,contentRating(ytRating)))'
    });
    if (!Array.isArray(result?.items)) {
      for (const v of list) reject(v.id,'metadata unavailable');
      return false;
    }
    const items = new Map(result.items.map(item => [item.id,item]));
    for (const v of list) {
      seen.add(v.id);
      const item = items.get(v.id);
      if (!item?.snippet || item.status?.privacyStatus !== 'public') { reject(v.id,'missing or private'); continue; }
      const community = communityIds.has(v.id);
      const evidence = {};
      if (!manual && !officialMatch(item, artists, song, community, evidence)) { reject(v.id,evidence.reason); continue; }
      const gap = original.has(v.id) ? Infinity : durationGap(item, track.durationMs);
      const rank = manual ? 5 : evidence.rank;
      const score = rank * 30 + 5 + (officialTag.test(words(item.snippet.title)) ? 8 : 0) + (evidence.description ? 6 : 0) +
        (item.contentDetails?.licensedContent ? 8 : 0) + (community ? 3 : 0) + (gap <= 10 ? 3 : gap <= 60 ? 1 : 0);
      if (score < minimum) { reject(v.id,'score below threshold ' + score); continue; }
      const externalOnly = item.contentDetails?.contentRating?.ytRating === 'ytAgeRestricted' ? 'age' :
        item.status.embeddable ? null : 'embed';
      const reason = ['','other','publisher','artist name','MusicBrainz ID','manual'][rank] + ' (' + score + ')';
      ranked.push({ video:externalOnly ? {...v,externalOnly} : v, rank, score, gap, reason, snippet:item.snippet });
    }
    return true;
  }
  if (manual !== undefined && !videoId.test(manual)) { reject('override','invalid manual ID'); return []; }
  let available = await verify(manual ? [timing(manual)] : candidates);
  const trusted = ranked.some(x => !x.video.externalOnly && x.rank >= 3 &&
    (x.rank >= 4 || !artists.some(a => a.channels.length)));
  if (!manual && !trusted) {
    const search = await request('search', {
      part:'snippet', type:'video', order:'relevance', maxResults:50, fields:'items(id/videoId)',
      q: artists.slice(0,2).map(a => a.name).join(' ') + ' ' + song
    });
    if (Array.isArray(search?.items)) {
      const ids = new Set(search.items.map(x => x.id?.videoId).filter(id => videoId.test(id) && !seen.has(id)));
      available = await verify([...ids].map(timing));
    } else {
      available = false;
      report({reason:'search unavailable'});
    }
  }
  ranked.sort((a,b) => Number(!!a.video.externalOnly) - Number(!!b.video.externalOnly) ||
    b.rank - a.rank || b.score - a.score || a.gap - b.gap);
  const best = ranked[0];
  if (!best) return available ? [] : null;
  report({id:best.video.id, channel:best.snippet.channelTitle, title:best.snippet.title,
    reason:best.reason + (best.video.externalOnly ? ' external only: ' + best.video.externalOnly : '')});
  return ranked.map(x => x.video);
}
