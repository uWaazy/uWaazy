import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: {
  limit: { type: 'string', default: '10' },
  searches: { type: 'string', default: '5' },
  user: { type: 'string' },
  score: { type: 'string' }
} });
const limit = Number(values.limit);
const budget = Number(values.searches);
if (![limit,budget].every(Number.isInteger) || limit < 1 || limit > 100 || budget < 0 || budget > 100)
  throw Error('Use --limit 1..100 and --searches 0..100');
const dir = 'clip-audit';
const output = dir + '/review-' + Date.now() + '.csv';
const columns = ['artista','musica','canal','titulo','url','motivo','tem_clipe_oficial','certo_ou_errado'];
const csv = value => '"' + String(value ?? '').replace(/[\r\n]+/g,' ').replace(/^([=+@-])/,"'$1").replaceAll('"','""') + '"';
const write = row => appendFileSync(output,row.map(csv).join(';')+'\r\n');

function score(file) {
  const rows = readFileSync(file,'utf8').trim().split(/\r?\n/).slice(1);
  let eligible = 0, correct = 0, shown = 0, wrong = 0;
  for (const row of rows) {
    const cells = row.split(/;(?=(?:[^"]*"[^"]*")*[^"]*$)/).map(s => s.trim().replace(/^"|"$/g,'').toLowerCase());
    const [, , , , url, reason, has, verdict] = cells;
    if (cells.length !== columns.length || !['sim','não','nao'].includes(has) ||
        (url && !['certo','errado'].includes(verdict)) || (!url && verdict) ||
        (verdict === 'certo' && has !== 'sim') || reason.startsWith('incomplete'))
      throw Error('Incomplete or inconsistent review at line ' + (rows.indexOf(row)+2));
    if (has === 'sim') eligible++;
    if (url) shown++;
    if (verdict === 'certo') correct++;
    if (verdict === 'errado') wrong++;
  }
  const ratio = (n,d) => d ? n + '/' + d + ' (' + (100*n/d).toFixed(1) + '%)' : 'n/a';
  console.log('Coverage',ratio(correct,eligible),'Wrong among shown',ratio(wrong,shown));
}

async function run() {
  if (existsSync('.env')) process.loadEnvFile('.env');
  if (!process.env.YOUTUBE_API_KEY) throw Error('Missing YOUTUBE_API_KEY');
  const { communityTimings } = await import('../api/music.js');
  const { words, recordingTitle } = await import('../lib/music-video.js');
  const user = values.user || process.env.STATSFM_USER_ID || 'uwaazy';
  const response = await fetch('https://api.stats.fm/api/v1/users/' + encodeURIComponent(user) +
    '/top/tracks?range=lifetime&limit=' + Math.min(100,limit*2), {signal:AbortSignal.timeout(12000)});
  if (!response.ok) throw Error('stats.fm HTTP ' + response.status);
  const { items } = await response.json();
  if (!items?.length) throw Error('No stats.fm tracks');
  mkdirSync(dir, {recursive:true});
  const path = dir + '/search.json';
  const cache = new Map(existsSync(path) ? JSON.parse(readFileSync(path,'utf8')).map(([key,value]) =>
    [key.includes(':') ? key : words(key),value]) : []);
  async function cached(key, ttl, load) {
    const hit = cache.get(key);
    if (hit?.until > Date.now()) return hit.data;
    const data = await load();
    if (data) {
      cache.set(key,{until:Date.now()+ttl,data});
      writeFileSync(path,JSON.stringify([...cache]));
    }
    return data;
  }
  let searches = 0;
  writeFileSync(output,'\uFEFF');
  write(columns);
  const seen = new Set();
  for (const { track } of items) {
    if (seen.size >= limit) break;
    const identity = words(track.artists[0].name) + '|' + words(recordingTitle(track.name).replace(/\s*\(feat\..+?\)/ig,''));
    if (seen.has(identity)) continue;
    seen.add(identity);
    let selected, failure;
    const videos = await communityTimings(track, {
      cache: cached,
      report: event => { if (event.channel) selected = event; else failure ||= event.reason; },
      getJson: async (url, timeout) => {
        const request = new URL(url);
        const query = words(request.searchParams.get('q'));
        if (query) {
          const hit = cache.get(query);
          if (hit?.until > Date.now()) return hit.data;
          if (searches >= budget) return null;
          searches++;
        }
        try {
          const r = await fetch(url, {signal:AbortSignal.timeout(timeout)});
          if (!r.ok) return null;
          const data = await r.json();
          if (query && Array.isArray(data.items)) {
            cache.set(query,{until:Date.now()+14*86400e3,data:{items:data.items.map(x=>({id:x.id}))}});
            writeFileSync(path,JSON.stringify([...cache]));
          }
          return data;
        } catch { return null; }
      }
    });
    const video = videos?.find(v => !v.externalOnly);
    const reason = !videos ? 'incomplete - ' + (failure || 'lookup failed') : selected?.reason || failure || 'no candidates';
    write([track.artists.map(a=>a.name).join(', '), track.name, selected?.channel, selected?.title,
      video ? 'https://www.youtube.com/watch?v='+video.id : '',reason,'','']);
  }
  console.log(output, 'search.list calls', searches);
}

if (values.score) score(values.score);
else await run();
