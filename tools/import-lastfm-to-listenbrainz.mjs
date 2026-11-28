import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const env = { ...process.env };
for (const name of ['.env', '.env.local', '.env.production']) {
  const file = resolve(root, name);
  if (!existsSync(file)) continue;
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*(?:export\s+)?([A-Za-z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!m || m[1].startsWith('#')) continue;
    const v = m[2].trim().replace(/^["'`]+|["'`]+$/g, '').trim();
    if (v && !env[m[1]]) env[m[1]] = v;
  }
}

const args = new Set(process.argv.slice(2));
const DRY_RUN = args.has('--dry-run');
const FULL_MODE = args.has('--full');
const WINDOW_SEC = 180;
const BATCH_SIZE = 100;

const LF_KEY = (env.LASTFM_API_KEY || '').trim();
const LF_USER = (env.LASTFM_USER || env.LASTFM_USERNAME || 'WagnerSilva17').trim();
const LB_USER = (env.LISTENBRAINZ_USER || 'wagnersilva17').trim();
const LB_TOKEN = (env.LISTENBRAINZ_TOKEN || '').trim();
const LB_BASE = 'https://api.listenbrainz.org/1';
const UA = 'uWaazy-lb-importer/1.0';

if (!LF_KEY) {
  console.error('Faltando LASTFM_API_KEY no .env local.');
  process.exit(1);
}
if (!DRY_RUN && !LB_TOKEN) {
  console.error('Faltando LISTENBRAINZ_TOKEN no .env local (pegue em https://listenbrainz.org/settings/). Use --dry-run para simular sem token.');
  process.exit(1);
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '');
const trackKey = (artist, track) => `${norm(artist)}|${norm(track)}`;

async function fetchJson(url, opts = {}, retries = 4) {
  for (let i = 0; i < retries; i++) {
    try {
      const r = await fetch(url, { ...opts, headers: { 'User-Agent': UA, ...(opts.headers || {}) }, signal: AbortSignal.timeout(20000) });
      const rem = Number(r.headers.get('x-ratelimit-remaining'));
      const resetIn = Number(r.headers.get('x-ratelimit-reset-in'));
      if (r.status === 429) {
        const waitMs = (Number.isFinite(resetIn) && resetIn > 0 ? resetIn + 1 : 5) * 1000;
        console.log(`Rate limit atingido; aguardando ${Math.ceil(waitMs / 1000)}s...`);
        await sleep(waitMs);
        continue;
      }
      const text = await r.text();
      if (!r.ok) throw new Error(`HTTP ${r.status}: ${text.slice(0, 180)}`);
      const json = JSON.parse(text);
      if (Number.isFinite(rem) && rem <= 1 && Number.isFinite(resetIn) && resetIn > 0) {
        await sleep((resetIn + 0.5) * 1000);
      }
      return json;
    } catch (e) {
      if (i === retries - 1) throw e;
      await sleep(1500 * (i + 1));
    }
  }
}

async function fetchLbWindow(minTs) {
  const index = new Map();
  let maxTs = null;
  let total = 0;
  while (true) {
    const qs = new URLSearchParams({ count: '100' });
    if (maxTs != null) qs.set('max_ts', String(maxTs));
    const data = await fetchJson(`${LB_BASE}/user/${encodeURIComponent(LB_USER)}/listens?${qs}`);
    const list = data?.payload?.listens || [];
    if (!list.length) break;
    let oldest = Infinity;
    for (const item of list) {
      const ts = Number(item.listened_at);
      if (!Number.isFinite(ts)) continue;
      if (ts < oldest) oldest = ts;
      const md = item.track_metadata || {};
      const key = trackKey(md.artist_name, md.track_name);
      let arr = index.get(key);
      if (!arr) { arr = []; index.set(key, arr); }
      arr.push(ts);
      total++;
    }
    if (minTs != null && oldest < minTs - WINDOW_SEC) break;
    if (oldest >= (maxTs ?? Infinity)) break;
    maxTs = oldest;
    if (total % 2000 === 0) process.stdout.write(`\rLidos do ListenBrainz: ${total}...`);
    await sleep(180);
  }
  if (total >= 2000) console.log('');
  return { index, total };
}

function isDuplicate(index, artist, track, ts) {
  const arr = index.get(trackKey(artist, track));
  if (!arr) return false;
  for (let i = 0; i < arr.length; i++) {
    if (Math.abs(arr[i] - ts) <= WINDOW_SEC) return true;
  }
  return false;
}

async function fetchLastfmTracks(fromTs) {
  const out = [];
  let page = 1;
  let totalPages = 1;
  while (page <= totalPages) {
    const qs = new URLSearchParams({
      method: 'user.getRecentTracks',
      user: LF_USER,
      api_key: LF_KEY,
      format: 'json',
      limit: '200',
      page: String(page)
    });
    if (fromTs != null) qs.set('from', String(fromTs));
    const data = await fetchJson(`https://ws.audioscrobbler.com/2.0/?${qs}`);
    if (data?.error) throw new Error(`Last.fm ${data.error}: ${data.message}`);
    const attr = data?.recenttracks?.['@attr'] || {};
    totalPages = Number(attr.totalPages || 1);
    const raw = data?.recenttracks?.track;
    const tracks = Array.isArray(raw) ? raw : raw ? [raw] : [];
    for (const t of tracks) {
      if (t?.['@attr']?.nowplaying === 'true') continue;
      const ts = Number(t?.date?.uts);
      if (!Number.isFinite(ts) || !t?.name) continue;
      const artist = typeof t.artist === 'string' ? t.artist : (t.artist?.['#text'] || t.artist?.name || '');
      const album = t.album?.['#text'] || t.album?.name || '';
      if (!artist) continue;
      out.push({
        listened_at: ts,
        track_metadata: {
          artist_name: artist,
          track_name: t.name,
          ...(album ? { release_name: album } : {}),
          additional_info: {
            submission_client: 'uWaazy-lastfm-dedup-importer'
          }
        }
      });
    }
    if (page % 5 === 0 || page === totalPages) {
      process.stdout.write(`\rPaginas Last.fm: ${page}/${totalPages} (${out.length} scrobbles)...`);
    }
    page++;
    await sleep(220);
  }
  console.log('');
  return out;
}

async function submitBatch(batch) {
  await fetchJson(`${LB_BASE}/submit-listens`, {
    method: 'POST',
    headers: {
      Authorization: `Token ${LB_TOKEN}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ listen_type: 'import', payload: batch })
  });
}

console.log(`Modo: ${FULL_MODE ? 'COMPLETO (--full)' : 'INCREMENTAL (desde ultimo listen do ListenBrainz - 24h)'}${DRY_RUN ? ' [DRY-RUN]' : ''}`);
console.log(`Last.fm: ${LF_USER} -> ListenBrainz: ${LB_USER}`);

const latestRes = await fetchJson(`${LB_BASE}/user/${encodeURIComponent(LB_USER)}/listens?count=1`);
const latestLbTs = Number(latestRes?.payload?.latest_listen_ts || 0) || null;
const countRes = await fetchJson(`${LB_BASE}/user/${encodeURIComponent(LB_USER)}/listen-count`);
console.log(`ListenBrainz atual: ${Number(countRes?.payload?.count || 0).toLocaleString('pt-BR')} listens` + (latestLbTs ? ` (ultimo em ${new Date(latestLbTs * 1000).toISOString()})` : ''));

const fromTs = (!FULL_MODE && latestLbTs) ? Math.max(0, latestLbTs - 86400) : null;
console.log(fromTs ? `Buscando janela a partir de ${new Date(fromTs * 1000).toISOString()}...` : 'Buscando historico completo...');

const { index: lbIndex, total: lbChecked } = await fetchLbWindow(fromTs);
console.log(`Indexados ${lbChecked} listens existentes no ListenBrainz para deduplicacao (±${WINDOW_SEC}s).`);

const lfTracks = await fetchLastfmTracks(fromTs);
const toImport = [];
let skipped = 0;
const seenLocal = new Set();

for (const item of lfTracks) {
  const md = item.track_metadata;
  const localKey = `${trackKey(md.artist_name, md.track_name)}:${Math.round(item.listened_at / 60)}`;
  if (seenLocal.has(localKey) || isDuplicate(lbIndex, md.artist_name, md.track_name, item.listened_at)) {
    skipped++;
    continue;
  }
  seenLocal.add(localKey);
  toImport.push(item);
}

toImport.sort((a, b) => a.listened_at - b.listened_at);
console.log(`Analise concluida: ${lfTracks.length} no Last.fm | ${skipped} ja existentes (pulados) | ${toImport.length} novos para importar.`);

if (!toImport.length || DRY_RUN) {
  if (DRY_RUN) console.log('Dry-run finalizado. Rode sem --dry-run para importar.');
  process.exit(0);
}

const cpFile = resolve(root, 'tools/.lb-import-checkpoint.json');
let sent = 0;
for (let i = 0; i < toImport.length; i += BATCH_SIZE) {
  const batch = toImport.slice(i, i + BATCH_SIZE);
  await submitBatch(batch);
  sent += batch.length;
  writeFileSync(cpFile, JSON.stringify({ at: new Date().toISOString(), sent, total: toImport.length, lastTs: batch[batch.length - 1].listened_at }), 'utf8');
  process.stdout.write(`\rEnviados: ${sent}/${toImport.length}...`);
  await sleep(400);
}
console.log(`\nImportacao concluida: ${sent} listens novos enviados sem duplicatas.`);
