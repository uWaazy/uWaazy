import { detect } from 'tinyld/light';
import { getHubPlayback } from './music.js';
import { words } from '../lib/music-video.js';

const results = new Map();
const pending = new Map();
const titleOf = title => words(title.replace(/\s*[(\[]\s*(?:feat|ft|featuring)\b.*?[)\]]/gi, ''));

export function parseLrc(text, durationMs) {
  const times = new Map();
  const offset = Number(text.match(/\[offset:([+-]?\d+)\]/i)?.[1] || 0);
  for (const row of text.split(/\r?\n/)) {
    const stamps = [...row.matchAll(/\[(\d{1,3}):([0-5]\d)(?:[.:](\d{1,3}))?\]/g)];
    const line = row.slice((stamps.at(-1)?.index || 0) + (stamps.at(-1)?.[0].length || 0)).trim();
    for (const [, minutes, seconds, fraction = ''] of stamps) {
      const at = Math.max(0, (Number(minutes) * 60 + Number(seconds)) * 1000 + Number(fraction.padEnd(3, '0')) - offset);
      if (at < durationMs && (line || !times.has(at))) times.set(at, line);
    }
  }
  return [...times].sort((a, b) => a[0] - b[0]);
}

export function selectLyrics(rows, track) {
  const credits = track.artist.split(', ').map(words);
  const candidates = rows.filter(r => {
    if (!r.trackName || !r.artistName || !r.syncedLyrics || r.instrumental) return false;
    if (titleOf(r.trackName) !== titleOf(track.title)) return false;
    const artists = r.artistName.split(/\s*(?:,|;| & | feat\.? )\s*/i).map(words);
    if (words(r.artistName) !== words(track.artist) && !credits.includes(artists[0])) return false;
    return Math.abs(r.duration * 1000 - track.durationMs) <= 2500;
  });
  const score = r => Math.abs(r.duration * 1000 - track.durationMs) +
    (words(r.albumName) === words(track.album) ? 0 : 3000) + (words(r.trackName) === words(track.title) ? 0 : 6000);
  for (const row of candidates.sort((a,b) => score(a) - score(b))) {
    const lines = parseLrc(row.syncedLyrics, track.durationMs);
    const sample = lines.map(([, line]) => line).join(' ').trim();
    if (sample) return { lines, language: detect(sample) || null };
  }
  return null;
}

function permitted(data, country) {
  if (!data || Number(data.restricted)) return false;
  const { allowed = [], blocked = [] } = data.region_restriction || {};
  if (!Array.isArray(allowed) || !Array.isArray(blocked)) return false;
  if (blocked.includes('XW') || blocked.includes(country) || (!country && blocked.length)) return false;
  return !allowed.length || allowed.includes('XW') || allowed.includes(country);
}

export async function musixmatch(track, target, country) {
  const apikey = process.env.MUSIXMATCH_API_KEY?.trim();
  if (!apikey || !/^[a-z]{2}$/.test(target)) return null;
  const id = /^[A-Z]{2}[A-Z0-9]{3}\d{7}$/.test(track.isrc) ? { track_isrc: track.isrc }
    : /^[a-zA-Z0-9]{22}$/.test(track.spotifyId) ? { track_spotify_id: track.spotifyId } : null;
  if (!id) return null;
  const signal = AbortSignal.timeout(2300);
  async function request(method, params) {
    const query = new URLSearchParams({ ...id, ...params, apikey });
    const response = await fetch('https://api.musixmatch.com/ws/1.1/' + method + '?' + query, { signal, redirect: 'error' });
    if (!response.ok) return null;
    const { message } = await response.json();
    return message?.header?.status_code === 200 ? message.body : null;
  }
  const body = await request('track.subtitle.translation.get', {
    selected_language: target, min_completed: '1',
    f_subtitle_length: Math.round(track.durationMs / 1000), f_subtitle_length_max_deviation: '3'
  });
  const sub = body?.subtitle;
  const tr = sub?.subtitle_translated;
  if (!permitted(sub, country) || !permitted(tr, country) || tr.selected_language !== target ||
      !sub.subtitle_language || sub.subtitle_language === target || !sub.lyrics_copyright ||
      !sub.subtitle_body || !tr.subtitle_body || Math.abs(sub.subtitle_length * 1000 - track.durationMs) > 3000) return null;
  const lines = parseLrc(sub.subtitle_body, track.durationMs);
  const translated = parseLrc(tr.subtitle_body, track.durationMs);
  if (!lines.length || lines.length !== translated.length || !lines.some(row => row[1])) return null;
  for (const [i, row] of lines.entries()) {
    if (row[0] !== translated[i][0] || (row[1] && !translated[i][1])) return null;
    row.push(translated[i][1]);
  }
  const info = (await request('track.get', {}))?.track;
  const link = info?.track_share_url;
  const pixels = [sub.pixel_tracking_url, tr.pixel_tracking_url];
  if (!permitted(info, country) || !/^https:\/\/(?:www\.)?musixmatch\.com\//.test(link) ||
      !pixels.every(url => /^https:\/\/tracking\.musixmatch\.com\//.test(url))) return null;
  return { lines, language: sub.subtitle_language, musixmatch: { link, pixels, copyright: sub.lyrics_copyright } };
}

async function lookup(track) {
  const title = track.title.replace(/\s*[(\[]\s*(?:feat|ft|featuring)\b.*?[)\]]/gi, '').trim();
  const signal = AbortSignal.timeout(6500);
  for (const artist of track.artist.split(', ').slice(0, 2)) {
    const params = new URLSearchParams({ track_name: title, artist_name: artist });
    const r = await fetch('https://lrclib.net/api/search?' + params, {
      headers: { 'User-Agent': 'uWaazy-HUB/1.0 (https://uwaazy.vercel.app)' }, signal
    });
    if (!r.ok) throw new Error('Lyrics unavailable');
    const selected = selectLyrics(await r.json(), track);
    if (selected) return selected;
  }
  return null;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'GET') return res.status(405).end();
  const { current, failed } = await getHubPlayback(false) || {};
  if (!current) return res.status(failed ? 503 : 200).json({ lines: [] });
  const key = current.spotifyId || current.title + '|' + current.artist;
  if (req.query?.key !== key) return res.status(409).json({ lines: [] });
  const local = await musixmatch(current, req.query.lang, req.headers?.['x-vercel-ip-country']).catch(() => null);
  if (local) return res.status(200).json({ key, ...local });
  try {
    const cached = results.get(key);
    if (cached?.until > Date.now()) return res.status(200).json(cached.data);
    if (!pending.has(key)) {
      pending.set(key, lookup(current).then(result => {
        const data = { key, lines: [], ...result };
        if (results.size >= 24) results.delete(results.keys().next().value);
        results.set(key, { data, until: Date.now() + (result ? 600000 : 60000) });
        return data;
      }).finally(() => pending.delete(key)));
    }
    return res.status(200).json(await pending.get(key));
  } catch {
    return res.status(503).json({ lines: [] });
  }
}
