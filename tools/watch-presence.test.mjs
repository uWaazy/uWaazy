import test from 'node:test';
import assert from 'node:assert/strict';

test('Nuvio requires recent playback evidence across start, exit, resume, pause and idle', async t => {
  const secret = 'local-test-credential';
  Object.assign(process.env, { UPSTASH_REDIS_REST_URL: 'https://redis.invalid', UPSTASH_REDIS_REST_TOKEN: secret,
    SIMKL_CLIENT_ID: 'fixture', SIMKL_TOKEN: secret, TMDB_API_KEY: 'fixture', NUVIO_ADDON_TOKEN: secret, TRAKT_USER: '' });
  const { default: watch } = await import('../api/simkl.js');
  const { default: addon } = await import('../api/nuvio.js');
  t.mock.timers.enable({ apis: ['Date'], now: 1800000000000 });
  const db = new Map();
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    const u = new URL(url);
    if (u.hostname === 'redis.invalid') return Response.json(JSON.parse(opts.body).map(([op, key, value]) => {
      if (op === 'SET') db.set(key, value);
      if (op === 'DEL') db.delete(key);
      return { result: db.get(key) ?? null };
    }));
    if (u.hostname === 'api.themoviedb.org') return Response.json(u.pathname.includes('/find/')
      ? { movie_results: [{ id: 1 }] } : { title: 'Example', runtime: 120 });
    return Response.json({}, { status: 401 });
  });
  const response = { setHeader() {}, status() { return this; }, json(v) { this.body = v; } };
  const get = async (body = null) => {
    response.body = null;
    await watch({ method: body ? 'POST' : 'GET', body, query: { force: '1' },
      headers: { authorization: 'Bearer ' + secret } }, response);
    return response.body;
  };
  const ping = async kind => {
    await addon({ method: 'GET', query: { p: [secret, kind, 'movie', 'tt1234567.json'] } }, response);
    await new Promise(resolve => setImmediate(resolve));
  };
  await ping('subtitles');
  const start = await get();
  assert.equal(start.live, true);
  assert.equal(start.liveUntil, Date.now() + 120000);
  t.mock.timers.tick(90000);
  await ping('stream');
  assert.equal((await get()).liveUntil, start.liveUntil);
  t.mock.timers.tick(31000);
  assert.equal((await get()).live, false);
  await ping('subtitles');
  assert.equal((await get()).live, true);
  t.mock.timers.tick(70000);
  await ping('subtitles');
  const continuing = await get();
  assert.equal(continuing.elapsedSec, 70);
  db.set('hub:simkl:state', JSON.stringify({ paused: { imdbId: 'tt1234567', watchedAt: new Date().toISOString(), progress: 50 } }));
  assert.equal((await get()).paused, true);
  t.mock.timers.tick(121000);
  assert.equal((await get()).live, false);
  await get({ state: 'watching', item: { title: 'Example', startedAt: Date.now(), durationSec: 7200 } });
  assert.equal((await get()).live, true);
  t.mock.timers.tick(151000);
  assert.equal((await get()).live, false);
  await get({ state: 'idle', lastItem: { title: 'Example' } });
  assert.equal((await get()).live, false);
});
