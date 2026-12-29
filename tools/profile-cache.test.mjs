import assert from 'node:assert/strict';
import test from 'node:test';

test('profile restores both rankings and the last song after a cold start with unavailable providers', async t => {
  process.env.UPSTASH_REDIS_REST_URL = 'https://profile-cache.invalid';
  process.env.UPSTASH_REDIS_REST_TOKEN = 'fixture';
  const stored = {
    lastfm: { slides: [{ kind: 'album6m', title: 'Last saved album' }] },
    statsfm: { slides: [{ kind: 'album', title: 'Stats saved album' }] },
    track: { title: 'Last confirmed song', artist: 'Artist' }
  };
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    if (new URL(url).hostname !== 'profile-cache.invalid') return Response.json({}, { status: 503 });
    return Response.json(JSON.parse(opts.body).map(([op, key]) => ({
      result: op === 'GET' && key.startsWith('hub:profile:v2:') ? JSON.stringify(stored[key.split(':').pop()]) : null
    })));
  });
  const { default: render } = await import('../api/readme.js');
  const svg = await render({ method: 'GET', query: {} }, {
    setHeader() {}, status() { return this; }, send(value) { return value; }
  });
  assert.match(svg, /Last saved album/);
  assert.match(svg, /Stats saved album/);
  assert.match(svg, /Last confirmed song/);
  assert.doesNotMatch(svg, /OUVINDO AGORA/);
});
