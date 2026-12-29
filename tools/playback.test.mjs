import assert from 'node:assert/strict';
import test from 'node:test';

const track = { name: 'A & B', durationMs: 90000, artists: [{ name: 'Artist' }] };
const query = handler => handler({ method: 'GET', query: { position: '1' } }, {
  setHeader() {}, status(code) { this.code = code; return this; },
  json(body) { return { ...body, code: this.code }; }
});
const stats = () => Response.json({ item: { track, isPlaying: true, progressMs: 8000 } });

test('Canvas uses the playing Spotify ID, skips still images and avoids clip searches', async t => {
  const { default: handler } = await import('../api/music.js?canvas-test');
  const calls = [];
  const spotifyId = '3U4isOIWM3VvDubwSI3y7a';
  const canvasUrl = 'https://canvaz.scdn.co/upload/test.cnvs.mp4';
  t.mock.method(globalThis, 'fetch', async url => {
    calls.push(new URL(url).pathname);
    if (url.endsWith('/current')) return Response.json({ item: { isPlaying: true, progressMs: 10,
      track: { ...track, externalIds: { spotify: [spotifyId] } } } });
    return Response.json({ canvasesList: [{ canvasUrl: 'https://example.org/art.jpg' }, { canvasUrl }] });
  });
  const result = await handler({ method: 'GET', query: { canvas: '1' } }, {
    setHeader() {}, status() { return this; }, json(value) { return value; }
  });
  assert.deepEqual(result, { spotifyId, canvasUrl });
  assert.equal(calls.length, 2);
  assert.equal(calls[1], '/api/canvas/' + spotifyId);
});

test('position excludes rankings and video lookups, coalesces requests and updates after TTL', async t => {
  const { default: handler } = await import('../api/music.js?position');
  const calls = [];
  t.mock.timers.enable({ apis: ['Date'], now: 1800000000000 });
  t.mock.method(globalThis, 'fetch', async url => {
    calls.push(new URL(url).pathname);
    return stats();
  });
  const [a, b] = await Promise.all([query(handler), query(handler)]);
  assert.deepEqual(a, b);
  assert.equal(a.lastfm.current.progressMs, 8000);
  assert.equal(a.lastfm.current.timings, null);
  assert.equal(calls.length, 1);
  assert.match(calls[0], /streams\/current$/);
  t.mock.timers.tick(1500);
  await query(handler);
  assert.equal(calls.length, 2);
});

test('profile refresh gets new playback without embedding a player', async t => {
  const { default: render } = await import('../api/readme.js');
  t.mock.timers.enable({ apis: ['Date'], now: 1800000000000 });
  let available = true;
  t.mock.method(globalThis, 'fetch', async url => available && new URL(url).pathname.endsWith('/current') ? stats() : Response.json({}));
  const profile = () => render({ method: 'GET', query: {} }, {
    setHeader() {}, status() { return this; }, send(svg) { return svg; }
  });
  const first = await profile();
  assert.match(first, /A &amp; B/);
  assert.match(first, /0:08 \/ 1:30/);
  assert.doesNotMatch(first, /<(script|video|iframe)\b/i);
  t.mock.timers.tick(2500);
  track.name = 'Second';
  const second = await profile();
  assert.match(second, /Second/);
  assert.doesNotMatch(second, /A &amp; B/);
  available = false;
  t.mock.timers.tick(2500);
  const offline = await profile();
  assert.match(offline, /Second/);
  assert.match(offline, /ÚLTIMA MÚSICA/);
  assert.doesNotMatch(offline, /OUVINDO AGORA/);
});

test('Spotify changes, seek, stop and rate limit fallback', async t => {
  for (const key of ['SPOTIFY_CLIENT_ID', 'SPOTIFY_CLIENT_SECRET', 'SPOTIFY_REFRESH_TOKEN']) process.env[key] = 'fixture';
  const { default: handler } = await import('../api/music.js?direct');
  t.mock.timers.enable({ apis: ['Date'], now: 1800000000000 });
  const states = [42000, 0, 204, 429];
  let tokenCalls = 0;
  t.mock.method(globalThis, 'fetch', async url => {
    const host = new URL(url).hostname;
    if (host === 'accounts.spotify.com') {
      tokenCalls++;
      return Response.json({ access_token: 'fixture', expires_in: 3600 });
    }
    if (host !== 'api.spotify.com') return stats();
    const progress = states.shift();
    if (progress === 204 || progress === 429) return new Response(null, { status: progress });
    return Response.json({ is_playing: true, progress_ms: progress,
      item: { ...track, id: 'id', type: 'track', duration_ms: 90000 } });
  });
  const poll = () => { t.mock.timers.tick(2500); return query(handler); };
  assert.equal((await poll()).lastfm.current.progressMs, 42000);
  assert.equal((await poll()).lastfm.current.progressMs, 0);
  assert.equal((await poll()).stopped, true);
  assert.equal((await poll()).lastfm.provider, 'statsfm');
  assert.equal(tokenCalls, 1);
});
