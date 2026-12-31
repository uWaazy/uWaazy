import { hasRedis, rcmd } from '../lib/redis.js';
import { officialVideos, words, correctionFor, recordingTitle, orderArtists } from '../lib/music-video.js';
import { channelLinks, excludeTopicChannels } from '../lib/artist-channels.js';

const LASTFM_USER = (process.env.LASTFM_USER || process.env.LASTFM_USERNAME || 'WagnerSilva17').trim();
const LASTFM_KEY = (process.env.LASTFM_API_KEY || '').trim();
const LB_USER = (process.env.LISTENBRAINZ_USER || 'wagnersilva17').trim();
const LB_TOKEN = (process.env.LISTENBRAINZ_TOKEN || '').trim();
const MUSIC_PROVIDER = (process.env.MUSIC_PROVIDER || '').trim().toLowerCase();
const STAT_USER = (process.env.STATSFM_USER_ID || 'uwaazy').trim();
const LASTFM_URL = 'https://ws.audioscrobbler.com/2.0/';
const LB_BASE = 'https://api.listenbrainz.org/1';
const STATSFM_BASE = 'https://api.stats.fm/api/v1';
const UA = 'uWaazy-hub/1.6';
const LF_COOLDOWN_MS = 30 * 60e3;
let lfDownUntil = 0;

const memCache = new Map();
async function withCache(key, ttlMs, fn) {
  const hit = memCache.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.value;
  const value = await fn();
  memCache.set(key, { at: Date.now(), value });
  return value;
}

async function withSharedCache(key, ttlMs, fn, isValid = v => !!v) {
  const hit = memCache.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.value;
  const rkey = `hub:music:${key}`;
  const [raw] = (await rcmd(['GET', rkey])) || [];
  if (raw && typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      if (isValid(parsed)) {
        memCache.set(key, { at: Date.now(), value: parsed });
        return parsed;
      }
    } catch {}
  }
  const value = await fn();
  if (isValid(value)) {
    memCache.set(key, { at: Date.now(), value });
    rcmd(['SET', rkey, JSON.stringify(value), 'EX', Math.max(30, Math.round(ttlMs / 1000))]).catch(() => {});
    return value;
  }
  return hit?.value || value;
}

const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '');

async function fetchJson(url, timeoutMs = 7000) {
  const response = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

async function safeJson(url, timeoutMs = 6500) {
  try { return await fetchJson(url, timeoutMs); } catch { return null; }
}

async function lastfm(method, extra = {}) {
  if (!LASTFM_KEY) throw new Error('LASTFM_API_KEY missing in Vercel');
  const url = new URL(LASTFM_URL);
  for (const [key, value] of Object.entries({ method, user: LASTFM_USER, api_key: LASTFM_KEY, format: 'json', ...extra })) {
    url.searchParams.set(key, String(value));
  }
  const response = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(7000) });
  if (!response.ok) throw new Error(`Last.fm HTTP ${response.status}`);
  const data = await response.json();
  if (data?.error) throw new Error(`Last.fm ${data.error}: ${data.message || 'API error'}`);
  return data;
}

async function safeLastfm(method, extra = {}) {
  try { return await lastfm(method, extra); } catch { return null; }
}

const PLACEHOLDER_RE = /2a96cbd8b46e442fc41c2b86b821562f|4128a6eb29f94943c9d206c08e625904|818148bf682d429dc215c1705eb27b98/i;

const lastImage = images => {
  if (!Array.isArray(images)) return null;
  const candidates = [...images].reverse().map(x => x?.['#text']).filter(Boolean);
  return candidates.find(url => !PLACEHOLDER_RE.test(url)) || null;
};

const artistName = artist => typeof artist === 'string' ? artist : artist?.name || artist?.['#text'] || '';

function pickImage(value) {
  if (!value) return null;
  if (typeof value === 'string') return value.startsWith('http') ? value : null;
  if (Array.isArray(value)) {
    for (const item of value) { const found = pickImage(item); if (found) return found; }
    return null;
  }
  for (const key of ['url', 'src', 'href', 'large', 'medium', 'small', 'image']) {
    const found = pickImage(value[key]);
    if (found) return found;
  }
  return null;
}

async function searchStatsfm(query) {
  if (!query) return null;
  return withCache(`sf-search:${norm(query)}`, 30 * 60e3, async () => {
    const u = `${STATSFM_BASE}/search?query=${encodeURIComponent(query)}`;
    const d = await safeJson(u, 5000);
    return d?.items || null;
  });
}

async function resolveItunesMeta(title, artist = '') {
  if (!title) return null;
  return withCache(`itunes-meta:${norm(artist)}|${norm(title)}`, 6 * 3600e3, async () => {
    const q = [artist, title].filter(Boolean).join(' ');
    const d = await safeJson(`https://itunes.apple.com/search?term=${encodeURIComponent(q)}&entity=song&limit=5`, 4000);
    const list = Array.isArray(d?.results) ? d.results : [];
    const nArtist = norm(artist);
    const nTitle = norm(title);
    const hit = list.find(x => (!nArtist || norm(x.artistName).includes(nArtist) || nArtist.includes(norm(x.artistName))) && (norm(x.trackName).includes(nTitle) || nTitle.includes(norm(x.trackName))))
      || list.find(x => !nArtist || norm(x.artistName).includes(nArtist) || nArtist.includes(norm(x.artistName)))
      || list[0];
    if (!hit) return null;
    return {
      cover: hit.artworkUrl100 ? hit.artworkUrl100.replace(/\/\d+x\d+bb\./i, '/300x300bb.') : null,
      previewUrl: typeof hit.previewUrl === 'string' && hit.previewUrl.startsWith('https://') ? hit.previewUrl : null
    };
  });
}

async function resolveItunesCover(title, artist = '') {
  const m = await resolveItunesMeta(title, artist);
  return m?.cover || null;
}

async function resolveMediaImage(kind, title, artist = '') {
  if (!title) return null;
  const items = await searchStatsfm(title);
  const nTitle = norm(title);
  const nArtist = norm(artist);
  if (kind === 'artist') {
    const list = items?.artists || [];
    const hit = list.find(a => norm(a.name) === nTitle) || list[0];
    return hit?.image || null;
  }
  if (kind === 'track') {
    const list = items?.tracks || [];
    const hit = list.find(t => (!nArtist || t.artists?.some(a => norm(a.name).includes(nArtist) || nArtist.includes(norm(a.name))))) || list[0];
    return hit?.albums?.[0]?.image || hit?.artists?.[0]?.image || await resolveItunesCover(title, artist);
  }
  if (kind === 'album') {
    const list = items?.albums || [];
    const hit = list.find(a => (!nArtist || a.artists?.some(ar => norm(ar.name).includes(nArtist)))) || list[0];
    return hit?.image || await resolveItunesCover(title, artist);
  }
  return null;
}

function normalizeRecent(recentData) {
  const raw = recentData?.recenttracks?.track;
  const tracks = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const live = tracks.find(track => track?.['@attr']?.nowplaying === 'true' || track?.nowplaying === true || track?.nowplaying === 'true') || null;
  const latest = tracks.find(track => track !== live) || tracks[0] || null;
  const mapTrack = track => track ? ({
    title: track.name || '',
    artist: artistName(track.artist),
    album: track.album?.['#text'] || track.album?.name || '',
    image: lastImage(track.image),
    url: track.url || null,
    date: track.date?.uts ? Number(track.date.uts) : null
  }) : null;
  return { live: !!live, current: mapTrack(live), lastTrack: mapTrack(live || latest) };
}

let spotifyAccess;
let spotifyRetryAt = 0;
async function spotifyPlayback() {
  const id = process.env.SPOTIFY_CLIENT_ID?.trim();
  const secret = process.env.SPOTIFY_CLIENT_SECRET?.trim();
  const refresh = process.env.SPOTIFY_REFRESH_TOKEN?.trim();
  if (!id || !secret || !refresh || Date.now() < spotifyRetryAt) return null;
  try {
    if (!spotifyAccess || Date.now() >= spotifyAccess.until) {
      const auth = Buffer.from(id + ':' + secret).toString('base64');
      const response = await fetch('https://accounts.spotify.com/api/token', {
        method: 'POST', headers: { Authorization: 'Basic ' + auth },
        body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refresh }),
        signal: AbortSignal.timeout(1800)
      });
      const token = response.ok && await response.json();
      if (!token?.access_token) {
        spotifyRetryAt = Date.now() + 60000;
        return null;
      }
      spotifyAccess = { value: token.access_token, until: Date.now() + (token.expires_in - 60) * 1000 };
    }
    const response = await fetch('https://api.spotify.com/v1/me/player/currently-playing', {
      headers: { Authorization: 'Bearer ' + spotifyAccess.value }, signal: AbortSignal.timeout(1800)
    });
    if (response.status === 401) spotifyAccess = null;
    if (response.status === 429) spotifyRetryAt = Date.now() + 1000 * (Number(response.headers.get('retry-after')) || 60);
    if (response.status === 204) return { item: null, sampledAt: Date.now(), source: 'spotify' };
    if (!response.ok) return null;
    const data = await response.json();
    const song = data.item;
    const sampledAt = Date.now();
    if (!song?.id || song.type !== 'track' || !Number.isFinite(data.progress_ms)) return { item: null, sampledAt, source: 'spotify' };
    return { sampledAt, source: 'spotify', item: {
      isPlaying: data.is_playing, progressMs: data.progress_ms,
      track: {
        name: song.name, artists: song.artists.map(a => ({ name: a.name, spotifyId: a.id })),
        albums: [{ name: song.album?.name, image: song.album?.images?.[1]?.url || song.album?.images?.[0]?.url }],
        durationMs: song.duration_ms, externalIds: { spotify: [song.id] }, isrc: song.external_ids?.isrc
      }
    } };
  } catch { spotifyRetryAt = Date.now() + 15000; return null; }
}

let streamRequest;
function currentStream() {
  if (streamRequest) return streamRequest;
  streamRequest = withCache('sf-current', 1200, async () => {
    const spotify = await spotifyPlayback();
    if (spotify) return spotify;
    const data = await safeJson(`${STATSFM_BASE}/users/${encodeURIComponent(STAT_USER)}/streams/current`, 2800);
    return { item: data?.item, sampledAt: Date.now(), source: 'statsfm', failed: !data };
  }).finally(() => { streamRequest = null; });
  return streamRequest;
}

async function findStatsfmTrack(title, artist) {
  const nTitle = norm(title);
  const nArtist = norm(artist);
  if (!nTitle) return null;
  if (STAT_USER) {
    const [cur, rec] = await Promise.all([
      currentStream(),
      safeJson(`${STATSFM_BASE}/users/${encodeURIComponent(STAT_USER)}/streams/recent?limit=12`, 4500)
    ]);
    const candidates = [
      cur?.item?.track,
      ...(Array.isArray(rec?.items) ? rec.items.map(x => x?.track) : [])
    ].filter(Boolean);
    const direct = candidates.find(t => {
      const tMatch = norm(t.name) === nTitle || norm(t.name).includes(nTitle) || nTitle.includes(norm(t.name));
      const aMatch = !nArtist || (t.artists || []).some(a => norm(a.name) === nArtist || norm(a.name).includes(nArtist) || nArtist.includes(norm(a.name)));
      return tMatch && aMatch;
    });
    if (direct) return direct;
  }
  const searched = await searchStatsfm(title);
  const tracks = searched?.tracks || [];
  return tracks.find(t => !nArtist || (t.artists || []).some(a => norm(a.name) === nArtist || norm(a.name).includes(nArtist) || nArtist.includes(norm(a.name)))) || tracks[0] || null;
}

async function resolveCanvasUrl(spotifyId, title = '', artist = '') {
  const key = spotifyId ? `canvas:id:${spotifyId}` : `canvas:q:${norm(artist)}|${norm(title)}`;
  if (!spotifyId && !title) return null;
  return withCache(key, 30000, async () => {
    let tid = spotifyId || null;
    if (!tid && title) {
      const qs = new URLSearchParams({ title, artist });
      const s = await safeJson(`https://canvas.nowplaying.site/api/search?${qs}`, 3000);
      tid = typeof s?.trackId === 'string' && s.trackId ? s.trackId : null;
    }
    if (!tid) return null;
    const c = await safeJson(`https://canvas.nowplaying.site/api/canvas/${encodeURIComponent(tid)}`, 3000);
    return c?.canvasesList?.find(item => /^https:\/\/canvaz\.scdn\.co\/[^?#]+\.mp4(?:\?|$)/i.test(item?.canvasUrl))?.canvasUrl || null;
  });
}

async function getTrackContext(track, isLive = false) {
  if (!track || !track.title) return null;
  const cacheKey = `ctx:${norm(track.artist)}|${norm(track.title)}`;
  return withCache(cacheKey, 120e3, async () => {
    const [lfTrackRes, sfTrack] = await Promise.all([
      LASTFM_KEY ? safeLastfm('track.getInfo', { artist: track.artist, track: track.title, username: LASTFM_USER, autocorrect: 1 }) : null,
      findStatsfmTrack(track.title, track.artist)
    ]);

    const lfTrack = lfTrackRes?.track || null;
    const loved = lfTrack?.userloved === '1' || lfTrack?.userloved === 1 || lfTrack?.userloved === true;
    const lfTrackPlays = Number(lfTrack?.userplaycount || 0) || 0;
    const albumName = track.album || lfTrack?.album?.title || sfTrack?.albums?.[0]?.name || '';
    const coverImg = track.image || lastImage(lfTrack?.album?.image) || sfTrack?.albums?.[0]?.image || await resolveItunesCover(track.title, track.artist) || null;

    const sfTrackId = sfTrack?.id || null;
    const sfAlbumId = sfTrack?.albums?.[0]?.id || null;
    const sfArtistId = sfTrack?.artists?.[0]?.id || null;
    const spTrackId = sfTrack?.externalIds?.spotify?.[0] || null;
    const uEnc = encodeURIComponent(STAT_USER);

    const [tAsc, tStats, alStats, arAsc, lfAlbumRes, canvasUrl, itunesMeta] = await Promise.all([
      sfTrackId && STAT_USER ? safeJson(`${STATSFM_BASE}/users/${uEnc}/streams/tracks/${sfTrackId}?order=asc&limit=1`, 5000) : null,
      sfTrackId && STAT_USER ? safeJson(`${STATSFM_BASE}/users/${uEnc}/streams/tracks/${sfTrackId}/stats`, 5000) : null,
      sfAlbumId && STAT_USER ? safeJson(`${STATSFM_BASE}/users/${uEnc}/streams/albums/${sfAlbumId}/stats`, 5000) : null,
      sfArtistId && STAT_USER ? safeJson(`${STATSFM_BASE}/users/${uEnc}/streams/artists/${sfArtistId}?order=asc&limit=1`, 5000) : null,
      LASTFM_KEY && Date.now() >= lfDownUntil && albumName && track.artist ? safeLastfm('album.getInfo', { artist: track.artist, album: albumName, username: LASTFM_USER, autocorrect: 1 }) : null,
      resolveCanvasUrl(spTrackId, track.title, track.artist),
      (sfTrack?.spotifyPreview || sfTrack?.appleMusicPreview) ? null : resolveItunesMeta(track.title, track.artist)
    ]);

    const sfTrackPlays = Number(tStats?.items?.count ?? tStats?.item?.count ?? 0) || 0;
    const sfAlbumPlays = Number(alStats?.item?.count ?? alStats?.items?.count ?? 0) || 0;
    const lfAlbumPlays = Number(lfAlbumRes?.album?.userplaycount || 0) || 0;

    const firstTrackIso = tAsc?.items?.[0]?.endTime || (track.date ? new Date(track.date * 1000).toISOString() : null);
    const firstArtistIso = arAsc?.items?.[0]?.endTime || null;
    const trackPlays = Math.max(lfTrackPlays, sfTrackPlays, isLive ? 1 : 0);
    const albumPlays = Math.max(lfAlbumPlays, sfAlbumPlays);
    const previewUrl = sfTrack?.spotifyPreview || sfTrack?.appleMusicPreview || itunesMeta?.previewUrl || null;

    return {
      title: track.title,
      artist: track.artist,
      album: albumName || null,
      image: coverImg || itunesMeta?.cover || null,
      canvasUrl: canvasUrl || null,
      previewUrl,
      loved,
      firstListenAt: firstTrackIso,
      trackPlays,
      albumPlays,
      showAlbum: Boolean(albumName && albumPlays > 20),
      artistFirstListenAt: firstArtistIso,
      urls: {
        track: sfTrackId ? `https://stats.fm/track/${sfTrackId}` : (track.url || `https://www.last.fm/user/${encodeURIComponent(LASTFM_USER)}`),
        album: sfAlbumId ? `https://stats.fm/album/${sfAlbumId}` : (albumName ? `https://www.last.fm/music/${encodeURIComponent(track.artist)}/${encodeURIComponent(albumName)}` : null),
        artist: sfArtistId ? `https://stats.fm/artist/${sfArtistId}` : `https://www.last.fm/music/${encodeURIComponent(track.artist)}`,
        loved: `https://www.last.fm/user/${encodeURIComponent(LASTFM_USER)}/loved`
      }
    };
  });
}

const lbCover = (caaMbid, caaId) => (caaMbid && caaId ? `https://archive.org/download/mbid-${caaMbid}/mbid-${caaMbid}-${caaId}_thumb250.jpg` : null);
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function lbJson(url, timeoutMs = 6500) {
  const headers = { 'User-Agent': UA, ...(LB_TOKEN ? { Authorization: `Token ${LB_TOKEN}` } : {}) };
  for (let i = 0; i < 2; i++) {
    try {
      const r = await fetch(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
      if (r.status === 429 || r.status === 503) {
        if (i === 0) {
          const reset = Number(r.headers.get('x-ratelimit-reset-in'));
          await sleep(Math.min(2200, Math.max(400, (Number.isFinite(reset) && reset > 0 ? reset : 1) * 1000)));
          continue;
        }
        return null;
      }
      if (!r.ok) return null;
      return await r.json();
    } catch {
      if (i === 0) await sleep(350);
    }
  }
  return null;
}

async function getListenBrainzRecent() {
  if (!LB_USER) return null;
  const uEnc = encodeURIComponent(LB_USER);
  const [npRes, recRes] = await Promise.all([
    lbJson(`${LB_BASE}/user/${uEnc}/playing-now`, 5500),
    lbJson(`${LB_BASE}/user/${uEnc}/listens?count=2`, 5500)
  ]);
  const mapLb = item => {
    const md = item?.track_metadata;
    if (!md?.track_name) return null;
    const mm = md.mbid_mapping || {};
    const title = md.track_name || '';
    const artist = md.artist_name || '';
    const album = md.release_name || '';
    const img = lbCover(mm.caa_release_mbid || mm.release_mbid, mm.caa_id);
    return {
      title,
      artist,
      album,
      image: img,
      url: `https://listenbrainz.org/user/${uEnc}`,
      date: item.listened_at ? Number(item.listened_at) : null
    };
  };
  const npItem = npRes?.payload?.listens?.[0] || null;
  const recItem = recRes?.payload?.listens?.[0] || null;
  const current = npItem ? mapLb(npItem) : null;
  const latest = recItem ? mapLb(recItem) : null;
  if (!current && !latest) return null;
  return { live: !!current, current, lastTrack: current || latest, provider: 'listenbrainz' };
}

async function getListenBrainzAggregates() {
  if (!LB_USER) throw new Error('LISTENBRAINZ_USER missing');
  return withSharedCache(`lb-agg:${LB_USER}`, 10 * 60e3, async () => {
    const uEnc = encodeURIComponent(LB_USER);
    const profileBase = `https://listenbrainz.org/user/${uEnc}`;
    const [countRes, tr7dRes, al7dRes, ar7dRes, al6mRes] = await Promise.all([
      lbJson(`${LB_BASE}/user/${uEnc}/listen-count`),
      lbJson(`${LB_BASE}/stats/user/${uEnc}/recordings?range=week&count=1`),
      lbJson(`${LB_BASE}/stats/user/${uEnc}/releases?range=week&count=1`),
      lbJson(`${LB_BASE}/stats/user/${uEnc}/artists?range=week&count=1`),
      lbJson(`${LB_BASE}/stats/user/${uEnc}/releases?range=half_yearly&count=1`)
    ]);
    const [alAllRes, trAllRes, ar1yRes, arAllRes, lovedRes, sfUser] = await Promise.all([
      lbJson(`${LB_BASE}/stats/user/${uEnc}/releases?range=all_time&count=1`),
      lbJson(`${LB_BASE}/stats/user/${uEnc}/recordings?range=all_time&count=1`),
      lbJson(`${LB_BASE}/stats/user/${uEnc}/artists?range=year&count=1`),
      lbJson(`${LB_BASE}/stats/user/${uEnc}/artists?range=all_time&count=1`),
      lbJson(`${LB_BASE}/feedback/user/${uEnc}/get-feedback?score=1&count=1&metadata=true`),
      STAT_USER ? safeJson(`${STATSFM_BASE}/users/${encodeURIComponent(STAT_USER)}`, 5000) : null
    ]);

    const totalScrobbles = Number(countRes?.payload?.count || 0) || 0;
    const profileImg = sfUser?.item?.image || 'assets/logo.webp';
    const topTrack7d = tr7dRes?.payload?.recordings?.[0] || null;
    const topAlbum7d = al7dRes?.payload?.releases?.[0] || null;
    const topArtist7d = ar7dRes?.payload?.artists?.[0] || null;
    const topAlbum = al6mRes?.payload?.releases?.[0] || null;
    const topAlbumAll = alAllRes?.payload?.releases?.[0] || null;
    const topTrack = trAllRes?.payload?.recordings?.[0] || null;
    const topArtist1y = ar1yRes?.payload?.artists?.[0] || null;
    const topArtistAll = arAllRes?.payload?.artists?.[0] || null;
    const lovedTotal = Number(lovedRes?.total_count || 0) || 0;
    const lastLovedMd = lovedRes?.feedback?.[0]?.track_metadata || null;

    const [tr7dImg, al7dImg, ar7dImg, albumImg, alAllImg, trackImg, art1yImg, artAllImg, lovedImg] = await Promise.all([
      topTrack7d ? (lbCover(topTrack7d.caa_release_mbid, topTrack7d.caa_id) || resolveMediaImage('track', topTrack7d.track_name, topTrack7d.artist_name)) : null,
      topAlbum7d ? (lbCover(topAlbum7d.caa_release_mbid, topAlbum7d.caa_id) || resolveMediaImage('album', topAlbum7d.release_name, topAlbum7d.artist_name)) : null,
      topArtist7d ? resolveMediaImage('artist', topArtist7d.artist_name) : null,
      topAlbum ? (lbCover(topAlbum.caa_release_mbid, topAlbum.caa_id) || resolveMediaImage('album', topAlbum.release_name, topAlbum.artist_name)) : null,
      topAlbumAll ? (lbCover(topAlbumAll.caa_release_mbid, topAlbumAll.caa_id) || resolveMediaImage('album', topAlbumAll.release_name, topAlbumAll.artist_name)) : null,
      topTrack ? (lbCover(topTrack.caa_release_mbid, topTrack.caa_id) || resolveMediaImage('track', topTrack.track_name, topTrack.artist_name)) : null,
      topArtist1y ? resolveMediaImage('artist', topArtist1y.artist_name) : null,
      topArtistAll ? resolveMediaImage('artist', topArtistAll.artist_name) : null,
      lastLovedMd?.track_name ? resolveMediaImage('track', lastLovedMd.track_name, lastLovedMd.artist_name) : null
    ]);

    const slides = [];
    if (totalScrobbles > 0) {
      slides.push({ kind: 'total', title: LB_USER, subtitle: `@${LB_USER}`, plays: totalScrobbles, image: profileImg, url: profileBase });
    }
    if (topTrack7d) {
      slides.push({ kind: 'track7d', title: topTrack7d.track_name || '', artist: topTrack7d.artist_name || '', plays: Number(topTrack7d.listen_count || 0), image: tr7dImg || profileImg, url: `${profileBase}/reports/?range=week` });
    }
    if (topAlbum7d) {
      slides.push({ kind: 'album7d', title: topAlbum7d.release_name || '', artist: topAlbum7d.artist_name || '', plays: Number(topAlbum7d.listen_count || 0), image: al7dImg || profileImg, url: `${profileBase}/reports/?range=week` });
    }
    if (topArtist7d) {
      slides.push({ kind: 'artist7d', title: topArtist7d.artist_name || '', artist: '', plays: Number(topArtist7d.listen_count || 0), image: ar7dImg || profileImg, url: `${profileBase}/reports/?range=week` });
    }
    if (topAlbum) {
      slides.push({ kind: 'album6m', title: topAlbum.release_name || '', artist: topAlbum.artist_name || '', plays: Number(topAlbum.listen_count || 0), image: albumImg || profileImg, url: `${profileBase}/reports/?range=half_yearly` });
    }
    if (topAlbumAll) {
      slides.push({ kind: 'albumAll', title: topAlbumAll.release_name || '', artist: topAlbumAll.artist_name || '', plays: Number(topAlbumAll.listen_count || 0), image: alAllImg || profileImg, url: `${profileBase}/reports/?range=all_time` });
    }
    if (topTrack) {
      slides.push({ kind: 'trackAll', title: topTrack.track_name || '', artist: topTrack.artist_name || '', plays: Number(topTrack.listen_count || 0), image: trackImg || profileImg, url: `${profileBase}/reports/?range=all_time` });
    }
    if (topArtist1y) {
      slides.push({ kind: 'artist1y', title: topArtist1y.artist_name || '', artist: '', plays: Number(topArtist1y.listen_count || 0), image: art1yImg || profileImg, url: `${profileBase}/reports/?range=year` });
    }
    if (topArtistAll) {
      slides.push({ kind: 'artistAll', title: topArtistAll.artist_name || '', artist: '', plays: Number(topArtistAll.listen_count || 0), image: artAllImg || profileImg, url: `${profileBase}/reports/?range=all_time` });
    }
    if (lovedTotal > 0 || totalScrobbles > 0) {
      slides.push({ kind: 'loved', title: lastLovedMd?.track_name || LB_USER, artist: lastLovedMd?.artist_name || '', lovedCount: lovedTotal, plays: totalScrobbles, image: lovedImg || profileImg, url: `${profileBase}/taste` });
    }

    return {
      provider: 'listenbrainz',
      totalScrobbles,
      lovedTotal,
      profileImage: profileImg,
      album: topAlbum ? { title: topAlbum.release_name || '', artist: topAlbum.artist_name || '', plays: Number(topAlbum.listen_count || 0), image: albumImg || profileImg, url: `${profileBase}/reports/?range=half_yearly` } : null,
      slides,
      profile: profileBase
    };
  }, v => Boolean(v && (v.slides?.length > 0 || v.totalScrobbles > 0)));
}

async function getStatsfmRecent(currentOnly = false, resolveVideo = true) {
  if (!STAT_USER) return null;
  const uEnc = encodeURIComponent(STAT_USER);
  const [cur, rec] = await Promise.all([
    currentStream(),
    currentOnly ? null : safeJson(`${STATSFM_BASE}/users/${uEnc}/streams/recent?limit=1`, 4500)
  ]);
  const curTr = cur?.item?.track;
  const recItem = rec?.items?.[0];
  const recTr = recItem?.track || curTr;
  const joinArtists = t => (Array.isArray(t?.artists) && t.artists.length ? t.artists.slice(0, 3).map(a => a?.name).filter(Boolean).join(', ') : '');
  const mapSf = (t, endIso, extra = {}) => t ? ({
    title: t.name || '',
    artist: joinArtists(t),
    previewUrl: t.spotifyPreview || t.appleMusicPreview || null,
    album: t.albums?.[0]?.name || '',
    image: t.albums?.[0]?.image || t.artists?.[0]?.image || null,
    url: t.id ? `https://stats.fm/track/${t.id}` : null,
    date: endIso ? Math.floor(new Date(endIso).getTime() / 1000) : null,
    ...extra
  }) : null;
  const curTs = cur?.item?.date ? Date.parse(cur.item.date) : 0;
  const live = Boolean(cur?.item?.isPlaying && curTr && (!curTs || Date.now() - curTs < 10 * 60e3));
  const progExtra = live && Number.isFinite(cur.item.progressMs) ? {
    progressMs: Math.max(0, cur.item.progressMs),
    durationMs: Math.max(0, Number(curTr?.durationMs) || 0),
    sampledAt: cur.sampledAt
  } : {};
  const current = live ? mapSf(curTr, cur?.item?.date, progExtra) : null;
  if (currentOnly) {
    if (cur.failed) return { failed: true };
    if (!live && cur.source === 'spotify') return { stopped: true };
    if (!current || !current.durationMs || !current.sampledAt) return null;
    current.spotifyId = curTr.externalIds?.spotify?.[0];
    current.isrc = curTr.isrc;
    current.source = cur.source;
    return { current, timings: resolveVideo ? communityTimings(curTr).catch(() => null) : null };
  }
  const lastTrack = mapSf(live ? curTr : recTr, live ? cur?.item?.date : recItem?.endTime, progExtra);
  if (!current && !lastTrack) return null;
  return { live, current, lastTrack, provider: 'statsfm' };
}

const sameText = (a, b) => Boolean(a && b) && a.trim().normalize().toLowerCase() === b.trim().normalize().toLowerCase();

const stripFeat = s => String(s || '').replace(/\s*[\(\[]\s*(?:feat|ft|with)\.?\s+[^\)\]]+[\)\]]/gi, '').replace(/\s*-\s*remaster(?:ed)?(?:\s+\d{4})?/gi, '').trim();

async function videoMetadata(route, query) {
  try {
    const response = await fetch('https://ivlis.kr/ivLyrics/openvideo/' + route + '?' + query, {
      headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(3500)
    });
    if (!response.ok || response.headers.get('X-ivLyrics-Decoy') === '1') return null;
    const result = await response.json();
    if (!result?.success || !result.data) return null;
    if (result.data.isrc && result.data.isrc !== query.get('isrc')) return null;
    return result;
  } catch { return null; }
}

const videoRequests = new Map();
let searchRetryAt = 0;

async function videoJson(url, timeoutMs) {
  const query = new URL(url);
  if (!query.pathname.endsWith('/search')) return safeJson(url, timeoutMs);
  const key = 'video-search-v3:' + words(query.searchParams.get('q'));
  if (videoRequests.has(key)) return videoRequests.get(key);
  const pending = withSharedCache(key, 14 * 86400e3, async () => {
    if (Date.now() < searchRetryAt) return null;
    if (hasRedis()) {
      const lock = await rcmd(['SET', 'hub:search-lock:' + key, '1', 'NX', 'EX', 60]);
      if (lock && !lock[0]) return null;
    }
    try {
      const data = await fetchJson(url, timeoutMs);
      return { items: data.items?.slice(0, 50) };
    } catch (error) {
      if (['HTTP 429','HTTP 403'].includes(error.message)) searchRetryAt = Date.now() + 60000;
      return null;
    }
  }, data => Array.isArray(data?.items)).finally(() => videoRequests.delete(key));
  videoRequests.set(key, pending);
  return pending;
}

const channelRetry = new Map();
async function artistChannels(artist, cache = withSharedCache) {
  let spotifyId = artist.spotifyId || artist.externalIds?.spotify?.[0];
  if (!spotifyId && /^\d+$/.test(artist.id)) {
    spotifyId = await cache('sf-artist:' + artist.id, 90 * 86400e3, async () => {
      const data = await safeJson(STATSFM_BASE + '/artists/' + artist.id, 2000);
      return data?.item?.externalIds?.spotify?.[0] || null;
    });
  }
  if (!/^[a-zA-Z0-9]{22}$/.test(spotifyId)) return artist;
  const key = 'mb-channels-v2:' + spotifyId;
  if (channelRetry.get(key) > Date.now()) return artist;
  if (!videoRequests.has(key)) {
    const lookup = cache(key, 60 * 86400e3, async () => {
      const ids = await channelLinks(spotifyId, safeJson);
      return ids ? excludeTopicChannels(ids, safeJson) : null;
    }).finally(() => videoRequests.delete(key));
    videoRequests.set(key, lookup);
  }
  const channelIds = await videoRequests.get(key);
  if (!channelIds) channelRetry.set(key, Date.now() + 60000);
  else channelRetry.delete(key);
  return { ...artist, spotifyId, channelIds: channelIds || [] };
}

export async function communityTimings(track, audit) {
  const orderedArtists = orderArtists(track.artists || [], track.name);
  const artists = orderedArtists.map(a => a?.name).filter(Boolean);
  if (!artists.length || !track.name) return [];
  const artist = artists[0];
  const spotifyId = track.externalIds?.spotify?.[0];
  const manual = correctionFor(track);
  if (manual === null) { audit?.report({reason:'manual suppression'}); return []; }
  const key = 'official-v12:' + JSON.stringify([spotifyId, artists, track.name, track.durationMs, manual]);
  if (videoRequests.has(key)) return videoRequests.get(key);
  async function resolve() {
    const cleanTitle = recordingTitle(stripFeat(recordingTitle(track.name)));
    const channels = Promise.all(orderedArtists.map(async artist => {
      if (manual) return artist;
      const lookup = artistChannels(artist, audit?.cache).catch(() => artist);
      if (audit) return lookup;
      let timer;
      const timeout = new Promise(done => { timer = setTimeout(() => done(artist), 5200); });
      try { return await Promise.race([lookup, timeout]); }
      finally { clearTimeout(timer); }
    }));
    const queries = [...new Set([
      `artist:"${artist}" track:"${track.name}"`,
      ...artists.slice(0, 3).map(name => `artist:"${name}" track:"${cleanTitle}"`),
      `${artist} ${cleanTitle}`
    ].filter(Boolean))];
    const recording = String(track.isrc || '').toUpperCase();
    const isrcSet = new Set();
    if (/^[A-Z]{2}[A-Z0-9]{3}\d{7}$/.test(recording)) isrcSet.add(recording);
    const searches = isrcSet.size ? [] : await Promise.all(queries.map(q => {
      const params = new URLSearchParams({ q, limit: 10 });
      return safeJson('https://api.deezer.com/search?' + params, 3000);
    }));
    for (const results of searches) {
      const matches = (results?.data || []).filter(row => {
        const titleOk = words(recordingTitle(stripFeat(row.title))) === words(cleanTitle);
        const artistOk = artists.some(name => sameText(row.artist?.name, name));
        return titleOk && artistOk && Math.abs(row.duration * 1000 - track.durationMs) < 3500 && /^[A-Z]{2}[A-Z0-9]{3}\d{7}$/.test(row.isrc);
      });
      for (const m of matches) isrcSet.add(m.isrc);
      if (isrcSet.size >= 4) break;
    }
    const isrcs = [...isrcSet].slice(0, 4);
    const communityIds = new Set();
    const lookups = await Promise.all(isrcs.map(async (isrc, index) => {
      const query = new URLSearchParams({ isrc });
      if (spotifyId) query.set('trackId', spotifyId);
      const lookup = new URLSearchParams(query);
      lookup.set('useCommunity', 'true');
      lookup.set('trackName', track.name);
      lookup.set('trackArtists', artists.join(', '));
      if (track.albums?.[0]?.name) lookup.set('album', track.albums[0].name);
      const [community, match] = await Promise.all([
        videoMetadata('community', query),
        index === 0 && spotifyId ? videoMetadata('youtube', lookup) : null
      ]);
      const best = community?.data.bestVideo;
      const videos = Array.isArray(community?.data.videos) ? [...community.data.videos] : [];
      if (best && !videos.some(v => v?.youtubeVideoId === best.youtubeVideoId)) videos.push(best);
      if (Array.isArray(match?.communityVideos)) videos.push(...match.communityVideos);
      for (const v of videos) {
        if (v?.youtubeVideoId && (!v.isrc || v.isrc === isrc)) communityIds.add(v.youtubeVideoId);
      }
      if (match?.data.youtubeVideoId && !videos.some(v => v?.youtubeVideoId === match.data.youtubeVideoId)) {
        videos.push(match.data);
      }
      return videos
        .filter(v => v && (!v.isrc || v.isrc === isrc))
        .filter(v => typeof v?.youtubeVideoId === 'string' && /^[\w-]{11}$/.test(v.youtubeVideoId))
        .map(v => ({
          id: v.youtubeVideoId,
          start: Math.max(0, Math.min(3600, Number(v.startTime ?? v.captionStartTime) || 0)),
          best: v.youtubeVideoId === best?.youtubeVideoId ? 1 : 0,
          score: Number(v.score ?? (Number(v.likes || 0) - Number(v.dislikes || 0))) || 0,
          skips: Array.isArray(v.skipSegments) ? v.skipSegments.slice(0, 10).map(s => ({
            start: Number(s?.start), end: Number(s?.end)
          })).filter(s => s.start >= 0 && s.end > s.start && s.end <= 3600).sort((a, b) => a.start - b.start) : []
        }));
    }));
    const seen = new Set();
    const merged = lookups.flat().sort((a, b) => b.best - a.best || b.score - a.score).filter(v => {
      if (seen.has(v.id)) return false;
      seen.add(v.id);
      return true;
    });
    const candidates = merged.slice(0, 20).map(({ id, start, skips }) => ({ id, start, skips }));
    const enriched = { ...track, artists: await channels };
    return officialVideos(enriched, cleanTitle, candidates, audit?.getJson || videoJson, communityIds, audit?.report);
  }
  if (audit) return resolve();
  const request = withCache('recent:' + key, 10e3, () => withSharedCache(key, 30 * 60e3, resolve,
    videos => Array.isArray(videos) && videos.length > 0)).finally(() => videoRequests.delete(key));
  videoRequests.set(key, request);
  return request;
}

async function getClipSync(current) {
  const { item, sampledAt } = await currentStream();
  const track = item?.track;
  if (!sameText(track?.name, current.title) || !Array.isArray(track.artists)) return null;
  const artistNames = track.artists.map(artist => artist.name);
  if (!sameText(artistNames[0], current.artist) && !sameText(artistNames.slice(0, 3).join(', '), current.artist)) return null;
  if (item.date && Date.now() - Date.parse(item.date) > 600000) return null;
  if (!Number.isFinite(item.progressMs) || item.progressMs < 0 || !track.durationMs) return null;
  const timings = await communityTimings(track).catch(() => null);
  return { progressMs: item.progressMs, durationMs: track.durationMs, sampledAt, paused: item.isPlaying === false, timings, spotifyId: track.externalIds?.spotify?.[0] };
}

async function getLastfmRecent({ forceLb = false, sync = false } = {}) {
  let recent = { live: false, current: null, lastTrack: null, provider: 'lastfm' };
  let failed = forceLb || MUSIC_PROVIDER === 'listenbrainz' || !LASTFM_KEY || Date.now() < lfDownUntil;
  if (!failed) {
    try {
      const recentData = await lastfm('user.getRecentTracks', { limit: 2 });
      recent = { ...normalizeRecent(recentData), provider: 'lastfm' };
    } catch {
      lfDownUntil = Date.now() + LF_COOLDOWN_MS;
      failed = true;
    }
  }
  if (failed) {
    const [sfRecent, lbRecent] = await Promise.all([
      getStatsfmRecent().catch(() => null),
      getListenBrainzRecent().catch(() => null)
    ]);
    if (sfRecent?.live) recent = sfRecent;
    else if (lbRecent?.live) recent = lbRecent;
    else if (sfRecent && lbRecent) {
      recent = (sfRecent.lastTrack?.date || 0) >= (lbRecent.lastTrack?.date || 0) ? sfRecent : lbRecent;
    } else if (sfRecent || lbRecent) {
      recent = sfRecent || lbRecent;
    } else {
      throw new Error('Last.fm, stats.fm and ListenBrainz unavailable');
    }
  }
  const track = recent.lastTrack;
  const [trackInfo, clipSync] = await Promise.all([
    getTrackContext(track, recent.live),
    sync && recent.live && recent.current ? getClipSync(recent.current).catch(() => null) : null
  ]);
  if (clipSync) Object.assign(recent.current, clipSync);
  if (track) {
    if (!track.image) {
      track.image = trackInfo?.image || await resolveMediaImage('track', track.title, track.artist);
      if (recent.current && !recent.current.image) recent.current.image = track.image;
    }
    if (trackInfo?.canvasUrl) {
      track.canvasUrl = trackInfo.canvasUrl;
      if (recent.current) recent.current.canvasUrl = trackInfo.canvasUrl;
    }
    if (trackInfo?.previewUrl) {
      track.previewUrl = trackInfo.previewUrl;
      if (recent.current) recent.current.previewUrl = trackInfo.previewUrl;
    }
  }
  return { ...recent, trackInfo };
}

const firstEntry = v => Array.isArray(v) ? v[0] : v || null;

async function getLastfm({ forceLb = false, sync = false } = {}) {
  const useLb = forceLb || MUSIC_PROVIDER === 'listenbrainz' || !LASTFM_KEY || Date.now() < lfDownUntil;
  const recentPromise = getLastfmRecent({ forceLb: useLb, sync });
  const aggregatesPromise = useLb
    ? getListenBrainzAggregates()
    : withSharedCache(`lf-agg:${LASTFM_USER}`, 10 * 60e3, async () => {
    const [userData, tracks7d, albums7d, artists7d, albums6m, albumsAll, tracksAll, artists1y, artistsAll, lovedData, sfUser] = await Promise.all([
      safeLastfm('user.getInfo'),
      safeLastfm('user.getTopTracks', { period: '7day', limit: 1 }),
      safeLastfm('user.getTopAlbums', { period: '7day', limit: 1 }),
      safeLastfm('user.getTopArtists', { period: '7day', limit: 1 }),
      safeLastfm('user.getTopAlbums', { period: '6month', limit: 1 }),
      safeLastfm('user.getTopAlbums', { period: 'overall', limit: 1 }),
      safeLastfm('user.getTopTracks', { period: 'overall', limit: 1 }),
      safeLastfm('user.getTopArtists', { period: '12month', limit: 1 }),
      safeLastfm('user.getTopArtists', { period: 'overall', limit: 1 }),
      safeLastfm('user.getLovedTracks', { limit: 1 }),
      STAT_USER ? safeJson(`${STATSFM_BASE}/users/${encodeURIComponent(STAT_USER)}`, 5000) : null
    ]);

    if (!userData && !tracks7d && !albums6m && !artistsAll && LB_USER) {
      return getListenBrainzAggregates();
    }

    const u = userData?.user || {};
    const totalScrobbles = Number(u.playcount || 0) || 0;
    const profileImg = lastImage(u.image) || sfUser?.item?.image || 'assets/logo.webp';
    const profileBase = `https://www.last.fm/user/${encodeURIComponent(LASTFM_USER)}`;

    const topTrack7d = firstEntry(tracks7d?.toptracks?.track);
    const topAlbum7d = firstEntry(albums7d?.topalbums?.album);
    const topArtist7d = firstEntry(artists7d?.topartists?.artist);
    const topAlbum = firstEntry(albums6m?.topalbums?.album);
    const topAlbumAll = firstEntry(albumsAll?.topalbums?.album);
    const topTrack = firstEntry(tracksAll?.toptracks?.track);
    const topArtist1y = firstEntry(artists1y?.topartists?.artist);
    const topArtistAll = firstEntry(artistsAll?.topartists?.artist);

    const lovedTotal = Number(lovedData?.lovedtracks?.['@attr']?.total || 0) || 0;
    const lastLoved = firstEntry(lovedData?.lovedtracks?.track);

    const [tr7dImg, al7dImg, ar7dImg, albumImg, alAllImg, trackImg, art1yImg, artAllImg, lovedImg] = await Promise.all([
      topTrack7d ? (lastImage(topTrack7d.image) || resolveMediaImage('track', topTrack7d.name, artistName(topTrack7d.artist))) : null,
      topAlbum7d ? (lastImage(topAlbum7d.image) || resolveMediaImage('album', topAlbum7d.name, artistName(topAlbum7d.artist))) : null,
      topArtist7d ? (lastImage(topArtist7d.image) || resolveMediaImage('artist', topArtist7d.name)) : null,
      topAlbum ? (lastImage(topAlbum.image) || resolveMediaImage('album', topAlbum.name, artistName(topAlbum.artist))) : null,
      topAlbumAll ? (lastImage(topAlbumAll.image) || resolveMediaImage('album', topAlbumAll.name, artistName(topAlbumAll.artist))) : null,
      topTrack ? (lastImage(topTrack.image) || resolveMediaImage('track', topTrack.name, artistName(topTrack.artist))) : null,
      topArtist1y ? (lastImage(topArtist1y.image) || resolveMediaImage('artist', topArtist1y.name)) : null,
      topArtistAll ? (lastImage(topArtistAll.image) || resolveMediaImage('artist', topArtistAll.name)) : null,
      lastLoved ? (lastImage(lastLoved.image) || resolveMediaImage('track', lastLoved.name, artistName(lastLoved.artist))) : null
    ]);

    const slides = [];
    if (totalScrobbles > 0) {
      slides.push({
        kind: 'total',
        title: u.realname || u.name || LASTFM_USER,
        subtitle: `@${u.name || LASTFM_USER}`,
        plays: totalScrobbles,
        image: profileImg,
        url: `${profileBase}/library`
      });
    }
    if (topTrack7d) {
      slides.push({
        kind: 'track7d',
        title: topTrack7d.name || '',
        artist: artistName(topTrack7d.artist),
        plays: Number(topTrack7d.playcount || 0),
        image: tr7dImg || profileImg,
        url: `${profileBase}/library/tracks?date_preset=LAST_7_DAYS`
      });
    }
    if (topAlbum7d) {
      slides.push({
        kind: 'album7d',
        title: topAlbum7d.name || '',
        artist: artistName(topAlbum7d.artist),
        plays: Number(topAlbum7d.playcount || 0),
        image: al7dImg || profileImg,
        url: `${profileBase}/library/albums?date_preset=LAST_7_DAYS`
      });
    }
    if (topArtist7d) {
      slides.push({
        kind: 'artist7d',
        title: topArtist7d.name || '',
        artist: '',
        plays: Number(topArtist7d.playcount || 0),
        image: ar7dImg || profileImg,
        url: `${profileBase}/library/artists?date_preset=LAST_7_DAYS`
      });
    }
    if (topAlbum) {
      slides.push({
        kind: 'album6m',
        title: topAlbum.name || '',
        artist: artistName(topAlbum.artist),
        plays: Number(topAlbum.playcount || 0),
        image: albumImg || profileImg,
        url: `${profileBase}/library/albums?date_preset=LAST_180_DAYS`
      });
    }
    if (topAlbumAll) {
      slides.push({
        kind: 'albumAll',
        title: topAlbumAll.name || '',
        artist: artistName(topAlbumAll.artist),
        plays: Number(topAlbumAll.playcount || 0),
        image: alAllImg || profileImg,
        url: `${profileBase}/library/albums?date_preset=ALL`
      });
    }
    if (topTrack) {
      slides.push({
        kind: 'trackAll',
        title: topTrack.name || '',
        artist: artistName(topTrack.artist),
        plays: Number(topTrack.playcount || 0),
        image: trackImg || profileImg,
        url: `${profileBase}/library/tracks?date_preset=ALL`
      });
    }
    if (topArtist1y) {
      slides.push({
        kind: 'artist1y',
        title: topArtist1y.name || '',
        artist: '',
        plays: Number(topArtist1y.playcount || 0),
        image: art1yImg || profileImg,
        url: `${profileBase}/library/artists?date_preset=LAST_365_DAYS`
      });
    }
    if (topArtistAll) {
      slides.push({
        kind: 'artistAll',
        title: topArtistAll.name || '',
        artist: '',
        plays: Number(topArtistAll.playcount || 0),
        image: artAllImg || profileImg,
        url: `${profileBase}/library/artists?date_preset=ALL`
      });
    }
    if (lovedTotal > 0 || totalScrobbles > 0) {
      slides.push({
        kind: 'loved',
        title: lastLoved?.name || (u.realname || LASTFM_USER),
        artist: lastLoved ? artistName(lastLoved.artist) : '',
        lovedCount: lovedTotal,
        plays: totalScrobbles,
        image: lovedImg || profileImg,
        url: `${profileBase}/loved`
      });
    }

    return {
      totalScrobbles,
      lovedTotal,
      profileImage: profileImg,
      album: topAlbum ? {
        title: topAlbum.name || '',
        artist: artistName(topAlbum.artist),
        plays: Number(topAlbum.playcount || 0),
        image: albumImg || profileImg,
        url: `${profileBase}/library/albums?date_preset=LAST_180_DAYS`
      } : null,
      slides,
      profile: profileBase
    };
  });

  const [recent, agg] = await Promise.all([recentPromise, aggregatesPromise]);
  if (agg.album && !agg.album.image && recent.lastTrack?.image) agg.album.image = recent.lastTrack.image;

  return {
    ...agg,
    live: recent.live,
    current: recent.current,
    lastTrack: recent.lastTrack,
    trackInfo: recent.trackInfo
  };
}

async function getTopPlaylist4w(uEnc, profileUrl) {
  try {
    const fourWeeksAgo = Date.now() - 28 * 86400 * 1000;
    const s1 = await safeJson(`${STATSFM_BASE}/users/${uEnc}/streams?after=${fourWeeksAgo}&limit=1000`, 6000);
    const items = Array.isArray(s1?.items) ? s1.items : [];
    const counts = new Map();
    const durations = new Map();
    for (const st of items) {
      const ctx = st?.contextId;
      if (typeof ctx === 'string' && ctx.startsWith('spotify:playlist:')) {
        counts.set(ctx, (counts.get(ctx) || 0) + 1);
        durations.set(ctx, (durations.get(ctx) || 0) + (Number(st?.playedMs) || 0));
      }
    }
    if (!counts.size) return null;
    const [topCtx, plays] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
    const plId = topCtx.split(':').pop();
    const oembed = await safeJson(`https://open.spotify.com/oembed?url=https://open.spotify.com/playlist/${encodeURIComponent(plId)}`, 5000);
    return {
      kind: 'playlist',
      title: oembed?.title || 'Spotify Playlist',
      artist: 'Spotify',
      streams: plays,
      durationMs: durations.get(topCtx) || null,
      image: oembed?.thumbnail_url || null,
      url: `${profileUrl}/streams`,
      spotifyUrl: `https://open.spotify.com/playlist/${encodeURIComponent(plId)}`
    };
  } catch {
    return null;
  }
}

function formatGenreTitle(tag) {
  return String(tag || '').split('/').map(part =>
    part.trim().replace(/\b\w/g, c => c.toUpperCase())
  ).join(' / ');
}

function mapSfAlbum(alItem, profileImage) {
  const alObj = alItem?.album || alItem;
  if (!alObj) return null;
  return {
    title: alObj.name || alObj.title || 'Unknown album',
    artist: alObj.artist?.name || alObj.artists?.[0]?.name || '',
    image: pickImage(alObj.image) || pickImage(alObj.images) || profileImage,
    streams: Number(alItem?.streams ?? alItem?.playCount ?? 0) || null,
    durationMs: Number(alItem?.playedMs ?? alItem?.durationMs ?? 0) || null
  };
}

function mapSfTrack(trItem, profileImage) {
  const trObj = trItem?.track || trItem;
  if (!trObj) return null;
  return {
    title: trObj.name || trObj.title || 'Unknown track',
    artist: trObj.artists?.[0]?.name || trObj.artist?.name || '',
    image: pickImage(trObj.albums?.[0]?.image) || pickImage(trObj.image) || profileImage,
    streams: Number(trItem?.streams ?? 0) || null,
    durationMs: Number(trItem?.playedMs ?? 0) || null
  };
}

function mapSfArtist(arItem, profileImage) {
  const arObj = arItem?.artist || arItem;
  if (!arObj) return null;
  return {
    title: arObj.name || 'Unknown artist',
    artist: Array.isArray(arObj.genres) && arObj.genres.length ? formatGenreTitle(arObj.genres[0]) : '',
    image: pickImage(arObj.image) || profileImage,
    streams: Number(arItem?.streams ?? 0) || null,
    durationMs: Number(arItem?.playedMs ?? 0) || null
  };
}

async function getStatsfm() {
  const profileUrl = `https://stats.fm/${encodeURIComponent(STAT_USER || 'uwaazy')}`;
  if (!STAT_USER) return { configured: false, album: null, slides: [], profile: profileUrl };

  return withSharedCache(`sf-agg:${STAT_USER}`, 10 * 60e3, async () => {
    const uEnc = encodeURIComponent(STAT_USER);
    const dayAgo = Date.now() - 86400 * 1000;
    const sevenDaysAgo = Date.now() - 7 * 86400 * 1000;
    const [
      userRes,
      statsRes,
      stats24hRes,
      stats7dRes,
      track24hRes,
      tracks7dRes,
      albums7dRes,
      artists7dRes,
      albumsRes,
      tracksRes,
      artistsRes,
      tracks6mRes,
      albums6mRes,
      artists6mRes,
      tracksAllRes,
      albumsAllRes,
      artistsAllRes,
      genresRes,
      topPlaylist
    ] = await Promise.all([
      safeJson(`${STATSFM_BASE}/users/${uEnc}`),
      safeJson(`${STATSFM_BASE}/users/${uEnc}/streams/stats`),
      safeJson(`${STATSFM_BASE}/users/${uEnc}/streams/stats?after=${dayAgo}`),
      safeJson(`${STATSFM_BASE}/users/${uEnc}/streams/stats?after=${sevenDaysAgo}`),
      safeJson(`${STATSFM_BASE}/users/${uEnc}/top/tracks?after=${dayAgo}&limit=1`),
      safeJson(`${STATSFM_BASE}/users/${uEnc}/top/tracks?after=${sevenDaysAgo}&limit=1`),
      safeJson(`${STATSFM_BASE}/users/${uEnc}/top/albums?after=${sevenDaysAgo}&limit=1`),
      safeJson(`${STATSFM_BASE}/users/${uEnc}/top/artists?after=${sevenDaysAgo}&limit=1`),
      safeJson(`${STATSFM_BASE}/users/${uEnc}/top/albums?range=weeks&limit=1`),
      safeJson(`${STATSFM_BASE}/users/${uEnc}/top/tracks?range=weeks&limit=1`),
      safeJson(`${STATSFM_BASE}/users/${uEnc}/top/artists?range=weeks&limit=1`),
      safeJson(`${STATSFM_BASE}/users/${uEnc}/top/tracks?range=months&limit=1`),
      safeJson(`${STATSFM_BASE}/users/${uEnc}/top/albums?range=months&limit=1`),
      safeJson(`${STATSFM_BASE}/users/${uEnc}/top/artists?range=months&limit=1`),
      safeJson(`${STATSFM_BASE}/users/${uEnc}/top/tracks?range=lifetime&limit=1`),
      safeJson(`${STATSFM_BASE}/users/${uEnc}/top/albums?range=lifetime&limit=1`),
      safeJson(`${STATSFM_BASE}/users/${uEnc}/top/artists?range=lifetime&limit=1`),
      safeJson(`${STATSFM_BASE}/users/${uEnc}/top/genres?range=weeks&limit=1`),
      getTopPlaylist4w(uEnc, profileUrl)
    ]);

    const userItem = userRes?.item || {};
    const profileImage = userItem.image || 'assets/logo.webp';
    const displayName = userItem.displayName || userItem.customId || STAT_USER;
    const statsObj = statsRes?.items || statsRes?.item || {};
    const totalStreams = Number(statsObj.count || 0) || null;
    const totalDurationMs = Number(statsObj.durationMs || 0) || null;
    const st24Obj = stats24hRes?.items || stats24hRes?.item || {};
    const st7dObj = stats7dRes?.items || stats7dRes?.item || {};

    const track24hData = mapSfTrack(track24hRes?.items?.[0], profileImage);
    const track7dData = mapSfTrack(tracks7dRes?.items?.[0], profileImage);
    const album7dData = mapSfAlbum(albums7dRes?.items?.[0], profileImage);
    const artist7dData = mapSfArtist(artists7dRes?.items?.[0], profileImage);
    const albumData = mapSfAlbum(albumsRes?.items?.[0], profileImage);
    const trackData = mapSfTrack(tracksRes?.items?.[0], profileImage);
    const artistData = mapSfArtist(artistsRes?.items?.[0], profileImage);
    const track6mData = mapSfTrack(tracks6mRes?.items?.[0], profileImage);
    const album6mData = mapSfAlbum(albums6mRes?.items?.[0], profileImage);
    const artist6mData = mapSfArtist(artists6mRes?.items?.[0], profileImage);
    const trackAllData = mapSfTrack(tracksAllRes?.items?.[0], profileImage);
    const albumAllData = mapSfAlbum(albumsAllRes?.items?.[0], profileImage);
    const artistAllData = mapSfArtist(artistsAllRes?.items?.[0], profileImage);

    const geItem = genresRes?.items?.[0] || null;
    const geTag = geItem?.genre?.tag || geItem?.tag || '';
    const geTopArtist = geItem?.previewArtists?.[0]?.artist || null;
    const gePreviewNames = (geItem?.previewArtists || []).slice(0, 2).map(x => x?.artist?.name).filter(Boolean).join(', ');
    const genreData = geTag ? {
      title: formatGenreTitle(geTag),
      artist: gePreviewNames,
      image: pickImage(geTopArtist?.image) || artistData?.image || profileImage,
      streams: Number(geItem?.streams ?? 0) || null,
      durationMs: Number(geItem?.playedMs ?? 0) || null
    } : null;

    const slides = [];
    if (totalStreams) {
      slides.push({
        kind: 'total',
        title: displayName,
        artist: `@${userItem.customId || STAT_USER}`,
        streams: totalStreams,
        durationMs: totalDurationMs,
        image: profileImage,
        url: profileUrl
      });
    }
    if (Number(st24Obj.count) > 0) {
      slides.push({
        kind: 'hours24h',
        title: displayName,
        artist: `@${userItem.customId || STAT_USER}`,
        streams: Number(st24Obj.count),
        durationMs: Number(st24Obj.durationMs || 0) || null,
        image: profileImage,
        url: `${profileUrl}/streams`
      });
    }
    if (Number(st7dObj.count) > 0) {
      slides.push({
        kind: 'hours7d',
        title: displayName,
        artist: `@${userItem.customId || STAT_USER}`,
        streams: Number(st7dObj.count),
        durationMs: Number(st7dObj.durationMs || 0) || null,
        image: profileImage,
        url: `${profileUrl}/streams`
      });
    }
    if (track24hData) {
      slides.push({
        kind: 'track24h',
        ...track24hData,
        url: `${profileUrl}/tracks`
      });
    }
    if (track7dData) {
      slides.push({
        kind: 'track7d',
        ...track7dData,
        url: `${profileUrl}/tracks`
      });
    }
    if (album7dData) {
      slides.push({
        kind: 'album7d',
        ...album7dData,
        url: `${profileUrl}/albums`
      });
    }
    if (artist7dData) {
      slides.push({
        kind: 'artist7d',
        ...artist7dData,
        url: `${profileUrl}/artists`
      });
    }
    if (albumData) {
      slides.push({
        kind: 'album',
        ...albumData,
        url: `${profileUrl}/albums?range=weeks`
      });
    }
    if (trackData) {
      slides.push({
        kind: 'track',
        ...trackData,
        url: `${profileUrl}/tracks?range=weeks`
      });
    }
    if (artistData) {
      slides.push({
        kind: 'artist',
        ...artistData,
        url: `${profileUrl}/artists?range=weeks`
      });
    }
    if (track6mData) {
      slides.push({
        kind: 'track6m',
        ...track6mData,
        url: `${profileUrl}/tracks?range=months`
      });
    }
    if (album6mData) {
      slides.push({
        kind: 'album6m',
        ...album6mData,
        url: `${profileUrl}/albums?range=months`
      });
    }
    if (artist6mData) {
      slides.push({
        kind: 'artist6m',
        ...artist6mData,
        url: `${profileUrl}/artists?range=months`
      });
    }
    if (trackAllData) {
      slides.push({
        kind: 'trackAll',
        ...trackAllData,
        url: `${profileUrl}/tracks?range=lifetime`
      });
    }
    if (albumAllData) {
      slides.push({
        kind: 'albumAll',
        ...albumAllData,
        url: `${profileUrl}/albums?range=lifetime`
      });
    }
    if (artistAllData) {
      slides.push({
        kind: 'artistAll',
        ...artistAllData,
        url: `${profileUrl}/artists?range=lifetime`
      });
    }
    if (genreData) {
      slides.push({
        kind: 'genre',
        ...genreData,
        url: `${profileUrl}/genres?range=weeks`
      });
    }
    if (topPlaylist) {
      slides.push({
        ...topPlaylist,
        image: topPlaylist.image || albumData?.image || profileImage
      });
    }

    return {
      configured: true,
      profileImage,
      totalStreams,
      totalDurationMs,
      album: albumData,
      slides,
      profile: profileUrl
    };
  });
}

export { getTrackContext, getStatsfm, getLastfm, getStatsfmRecent };
export const getHubPlayback = (video = true) => getStatsfmRecent(true, video).catch(() => ({ failed: true }));
export default async function handler(req, res) {
  if (req.method !== 'GET') return res.status(405).end();
  res.setHeader('Cache-Control', 'no-store, max-age=0, must-revalidate');
  res.setHeader('CDN-Cache-Control', 'no-store');
  res.setHeader('Vercel-CDN-Cache-Control', 'no-store');
  const forceLb = String(req.query?.provider || '').toLowerCase() === 'listenbrainz';
  const sync = req.query?.sync === '1';
  if (req.query?.canvas === '1') {
    const { current, failed } = await getHubPlayback(false) || {};
    if (failed) return res.status(503).json({ canvasUrl: null });
    const canvasUrl = current && await resolveCanvasUrl(current.spotifyId, current.title, current.artist);
    return res.status(200).json({ spotifyId: current?.spotifyId, canvasUrl: canvasUrl || null });
  }
  if (req.query?.clip === '1' || req.query?.position === '1') {
    const playback = await getHubPlayback(req.query?.position !== '1');
    if (playback?.failed) return res.status(503).json({ lastfm: null });
    if (playback?.stopped) return res.status(200).json({ lastfm: null, stopped: true });
    if (!playback) return res.status(200).json({ lastfm: null });
    const current = { ...playback.current, timings: await playback.timings };
    return res.status(200).json({ lastfm: { live: true, current, lastTrack: current, provider: current.source } });
  }
  if (req.query?.recent === '1') {
    try {
      const recent = await getLastfmRecent({ forceLb, sync });
      return res.status(200).json({ lastfm: recent });
    } catch (error) {
      return res.status(502).json({ lastfm: { error: error?.message || 'Last.fm unavailable' } });
    }
  }
  const [lastfmResult, statsfmResult] = await Promise.allSettled([getLastfm({ forceLb, sync }), getStatsfm()]);
  return res.status(200).json({
    lastfm: lastfmResult.status === 'fulfilled' ? lastfmResult.value : { error: lastfmResult.reason?.message || 'Last.fm unavailable' },
    statsfm: statsfmResult.status === 'fulfilled' ? statsfmResult.value : { error: statsfmResult.reason?.message || 'stats.fm unavailable' }
  });
}
