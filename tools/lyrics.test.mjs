import test from 'node:test';
import assert from 'node:assert/strict';
import lyrics, { parseLrc, selectLyrics } from '../api/lyrics.js';
import { lineAt } from '../lyrics.js';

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
  let tick, position = 0;
  const globals = {
    document: { getElementById: element, addEventListener() {} },
    navigator: { languages: ['pt-BR'] },
    Translator: {
      availability: async () => 'available',
      create: async options => {
        assert.equal(options.targetLanguage, 'pt');
        return { translate: async text => 'PT ' + text, destroy() {} };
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
    key: 'fixture', language: 'en', lines: [[20000, 'First'], [30000, 'Second']]
  }));
  startLyrics('pt', () => ({ key: 'fixture', position }));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(element('lyric-panel').hidden, true);
  position = 20000;
  tick();
  assert.equal(element('lyric-translation').textContent, 'PT First');
  position = 30000;
  tick();
  assert.equal(element('lyric-translation').textContent, 'PT Second');
});
