import test from 'node:test';
import assert from 'node:assert/strict';
import lyrics, { parseLrc, selectLyrics } from '../api/lyrics.js';
import { lineAt, lyricPosition } from '../lyrics.js';

test('visible clip supplies the clock including intro and overlapping cuts', () => {
  let time = 1;
  const video = {
    ready: true, wrap: { classList: { contains: name => name === 'on' } },
    player: { getCurrentTime: () => time },
    timing: { start: 4.9, skips: [{ start: 8, end: 12 }, { start: 11, end: 13 }] }
  };
  for (const [seconds, expected] of [[1,-1],[4.9,0],[7,2100],[8,-1],[12,-1],[13,3100],[14,4100],[5,100]]) {
    time = seconds;
    assert.equal(lyricPosition(video, 55000), expected);
  }
  assert.equal(lyricPosition({ ...video, blocked: true }, 55000), 55000);
  assert.equal(lyricPosition({ ...video, wrap: null }, 55000), 55000);
  assert.equal(lyricPosition({ ...video, timing: null }, 55000), 5000);
});

const track = { title: 'Example', artist: 'Example Artist', album: 'Album', durationMs: 90000 };
const row = { trackName: track.title, artistName: track.artist, albumName: track.album, duration: 90,
  syncedLyrics: '[00:01.12]Today we are testing the new translation software.\n[00:05.00]Please place the blue box on the table.' };

test('LRC fractions, offset, repeated timestamps and silent breaks', () => {
  const lines = parseLrc('[offset:+100]\n[00:07.001][00:01.1]One\n[00:03.55]Two\n[00:06.00]\n[04:30]End', 90000);
  assert.deepEqual(lines, [[1000,'One'],[3450,'Two'],[5900,''],[6901,'One']]);
  assert.deepEqual([0,1000,5900,7100,3600].map(t => lineAt(lines,t)), [-1,0,2,3,1]);
});

test('rejects different artists, versions, duration and unsynchronized text', () => {
  for (const change of [{ artistName: 'Other' }, { duration: 95 }, { trackName: 'Example (Remix)' },
    { instrumental: true }, { syncedLyrics: 'untimed' }]) {
    assert.equal(selectLyrics([{ ...row, ...change }], track), null);
  }
  const selected = selectLyrics([{ ...row, albumName:'Compilation', syncedLyrics:'[00:01]Other' }, row], track);
  assert.equal(selected.language, 'en');
  assert.equal(selected.lines[0][0], 1120);
});

test('only looks up the active song and caches its lines across requests', async t => {
  let lookups = 0;
  t.mock.method(globalThis, 'fetch', async url => {
    if (url.endsWith('/current')) return Response.json({ item: { isPlaying:true, progressMs:1000,
      track: { name:track.title, artists:[{name:track.artist}], durationMs:track.durationMs, externalIds:{spotify:['fixture']} } } });
    lookups++;
    return Response.json([row]);
  });
  const request = key => lyrics({ method:'GET', query:{key} }, {
    setHeader(){}, status(n){this.code=n;return this;}, json(data){return {code:this.code,data};}
  });
  assert.equal((await request('old')).code,409);
  const [first, second] = await Promise.all([request('fixture'), request('fixture')]);
  assert.deepEqual(first,second);
  assert.equal(first.data.lines.length,2);
  assert.equal((await request('fixture')).code,200);
  assert.equal(lookups,1);
});

test('browser language starts translation before the first timestamp without a click', async t => {
  const { startLyrics } = await import('../lyrics.js');
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) elements.set(id, { setAttribute() {} });
    return elements.get(id);
  };
  let tick, position = 0, minimized = false;
  const requests = [];
  const globals = {
    document: { getElementById: element, addEventListener() {} },
    navigator: { languages: ['pt-BR'] },
    Translator: {
      availability: async () => 'available',
      create: async options => {
        assert.equal(options.targetLanguage, 'pt');
        return { translate: async text => { requests.push(text); return 'PT ' + text; }, destroy() {} };
      }
    }
  };
  for (const [key, value] of Object.entries(globals)) {
    const prior = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => prior ? Object.defineProperty(globalThis, key, prior) : delete globalThis[key]);
  }
  t.mock.method(globalThis, 'setInterval', fn => { tick = fn; });
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    key: 'fixture', language: 'en', lines: [[20000, 'First'], [30000, 'Second'],
      [40000,'A'], [50000,'B'], [60000,'C'], [70000,'D'], [80000,'First'], [90000,'Last']]
  }));
  startLyrics('pt', () => ({ key: 'fixture', position, minimized }));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(element('lyric-panel').hidden, true);
  assert.deepEqual(requests, ['First','Second','A','B','C','D','Last']);
  position = 20000;
  tick();
  assert.equal(element('lyric-line').textContent, 'First');
  assert.equal(element('lyric-translation').hidden, true);
  assert.equal(element('lyric-toggle').hidden, true);
  minimized = true;
  tick();
  assert.equal(element('lyric-toggle').hidden, false);
  assert.equal(element('lyric-line').textContent, 'First');
  assert.equal(element('lyric-translation').textContent, 'PT First');
  position = 30000;
  tick();
  assert.equal(element('lyric-translation').textContent, 'PT Second');
  minimized = false;
  tick();
  assert.equal(element('lyric-translation').textContent, '');
  assert.equal(element('lyric-line').textContent, 'Second');
  minimized = true;
  position = 90000;
  tick();
  assert.equal(element('lyric-line').textContent, 'Last');
  assert.equal(element('lyric-translation').textContent, 'PT Last');
  element('lyric-toggle').onclick();
  assert.equal(element('lyric-translation').hidden, true);
  element('lyric-toggle').onclick();
  assert.equal(element('lyric-translation').textContent, 'PT Last');
  assert.equal(requests.length, 7);
});

test('Musixmatch requires matching locale, territory and timestamps and keeps the key server-side', async t => {
  const { musixmatch } = await import('../api/lyrics.js');
  const song = { ...track, spotifyId: 'a'.repeat(22) };
  const tr = { selected_language:'pt', subtitle_body:'[00:01]Um\n[00:03]Dois', pixel_tracking_url:'https://tracking.musixmatch.com/tr' };
  const subtitle = { subtitle_body:'[00:01]One\n[00:03]Two', subtitle_translated:tr, subtitle_language:'en',
    lyrics_copyright:'Example', subtitle_length:90, region_restriction:{allowed:['XW'], blocked:['IT']},
    pixel_tracking_url:'https://tracking.musixmatch.com/original' };
  t.mock.method(globalThis, 'fetch', async url => {
    const query = new URL(url).searchParams;
    assert.equal(query.get('track_spotify_id'), song.spotifyId);
    assert.equal(query.get('apikey'), 'test-only');
    const body = url.includes('track.get?') ? {track:{track_share_url:'https://www.musixmatch.com/lyrics/example'}} : {subtitle};
    return Response.json({message:{header:{status_code:200},body}});
  });
  const original = process.env.MUSIXMATCH_API_KEY;
  t.after(() => { if (original === undefined) delete process.env.MUSIXMATCH_API_KEY; else process.env.MUSIXMATCH_API_KEY = original; });
  delete process.env.MUSIXMATCH_API_KEY;
  assert.equal(await musixmatch(song,'pt','BR'),null);
  process.env.MUSIXMATCH_API_KEY='test-only';
  const result = await musixmatch(song,'pt','BR');
  assert.deepEqual(result.lines, [[1000,'One','Um'],[3000,'Two','Dois']]);
  assert.ok(!JSON.stringify(result).includes('test-only'));
  assert.equal(await musixmatch(song,'pt','IT'),null);
  assert.equal(await musixmatch(song,'es','BR'),null);
  tr.restricted=1;
  assert.equal(await musixmatch(song,'pt','BR'),null);
  tr.restricted=0;
  tr.subtitle_body='[00:02]Um\n[00:03]Dois';
  assert.equal(await musixmatch(song,'pt','BR'),null);
});
