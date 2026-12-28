import assert from 'node:assert/strict';
import test from 'node:test';

const cases = [
  ['community', 'Test Artist - Test Song', true],
  ['second credited artist', 'Test Song (Audio)', true],
  ['uncredited artist', 'Test Song (Audio)', false],
  ['official', 'Test Artist - Test Song (Official Music Video)', true],
  ['lyrics', 'Test Artist - Test Song (Lyrics)', true],
  ['audio', 'Test Artist - Test Song (Official Audio)', true],
  ['visualizer', 'Test Artist - Test Song (Visualizer)', true],
  ['missing title', '', true],
  ['invalid id', 'Test Artist - Test Song', false],
  ['wrong community ISRC', 'Test Artist - Test Song', false],
  ['negative score', 'Alternate video', true],
  ['decoy', 'Test Artist - Test Song (Official Video)', false],
  ['wrong ISRC', 'Test Artist - Test Song (Official Video)', false],
  ['same recording across albums', 'Test Artist - Test Song', true]
];

test('clip startup only requests the current stream and its video metadata', async t => {
  const { default: handler } = await import('../api/music.js?case=startup');
  const paths = [];
  t.mock.method(globalThis, 'fetch', async url => {
    const path = new URL(url).pathname;
    paths.push(path);
    if (path.endsWith('/current')) return Response.json({ item: {
      isPlaying: true, progressMs: 12345,
      track: { name: 'Song', artists: [{ name: 'Artist' }], durationMs: 90000,
        isrc: 'USABC1234567', externalIds: { spotify: ['test'] } }
    } });
    if (path.endsWith('/community')) return Response.json({
      success: true, data: { videos: [{ youtubeVideoId: 'abcdefghijk', startTime: 3 }] }
    });
    return Response.json({});
  });
  const response = await handler({ method: 'GET', query: { clip: '1' } }, {
    setHeader() {}, status(code) { assert.equal(code, 200); return this; }, json(body) { return body; }
  });
  assert.equal(response.lastfm.current.progressMs, 12345);
  assert.equal(response.lastfm.current.timings[0].start, 3);
  assert.deepEqual(paths.map(path => path.split('/').pop()).sort(), ['community', 'current', 'youtube']);
});

for (const [mode, title, accepted] of cases) {
  test(mode, async t => {
    const { default: handler } = await import('../api/music.js?case=' + encodeURIComponent(mode));
    const track = {
      name: 'Test Song', isrc: 'USABC1234567', artists: [{ name: 'Test Artist' }],
      durationMs: 90000, externalIds: { spotify: ['test'] }
    };
    const search = mode.endsWith('artist');
    if (search) {
      delete track.isrc;
      track.artists.push({ name: 'Guest' });
    }
    const community = !['official', 'decoy', 'wrong ISRC'].includes(mode);
    let oembedCalls = 0;
    const video = {
      youtubeVideoId: mode === 'invalid id' ? 'bad' : 'abcdefghijk', youtubeTitle: title, startTime: 2,
      skipSegments: [{ start: 8, end: 12 }], isrc: mode === 'wrong community ISRC' ? 'USABC1234568' : track.isrc,
      dislikes: mode === 'negative score' ? 1 : 0,
      spotifyTrackId: mode === 'same recording across albums' ? 'other' : 'test'
    };
    t.mock.method(globalThis, 'fetch', async url => {
      const path = new URL(url).pathname;
      if (path === '/search' && new URL(url).hostname === 'api.deezer.com') return Response.json({
        data: [{ title: track.name, artist: { name: mode === 'uncredited artist' ? 'Other' : 'Guest' },
          duration: 90, isrc: 'USABC1234567' }]
      });
      if (path.endsWith('/current')) return Response.json({ item: {
        date: new Date().toISOString(), isPlaying: true, progressMs: 5000, track
      } });
      if (path.endsWith('/community')) return Response.json({
        success: true, data: { videos: community ? [video] : [] }
      });
      if (!community && path.endsWith('/youtube')) return Response.json({
        success: true, data: {
          isrc: mode === 'wrong ISRC' ? 'USABC1234568' : track.isrc,
          youtubeVideoId: video.youtubeVideoId, captionStartTime: 3
        }
      }, { headers: { 'X-ivLyrics-Decoy': mode === 'decoy' ? '1' : '0' } });
      if (path.endsWith('/oembed')) oembedCalls++;
      return Response.json({});
    });
    const response = await handler({ method: 'GET', query: { recent: '1', sync: '1' } }, {
      setHeader() {}, status(code) { assert.equal(code, 200); return this; }, json(body) { return body; }
    });
    const timings = response.lastfm.current.timings;
    assert.equal(oembedCalls, 0);
    assert.deepEqual(timings, accepted ? [{
      id: video.youtubeVideoId, start: community ? 2 : 3,
      skips: community ? video.skipSegments : []
    }] : []);
  });
}
