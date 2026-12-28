import assert from 'node:assert/strict';
import test from 'node:test';

const cases = [
  ['community', 'Test Artist - Test Song', true],
  ['official', 'Test Artist - Test Song (Official Music Video)', true],
  ['lyrics', 'Test Artist - Test Song (Lyrics)', false],
  ['audio', 'Test Artist - Test Song (Official Audio)', false],
  ['visualizer', 'Test Artist - Test Song (Visualizer)', false],
  ['other song', 'Test Artist - Test Song II (Official Video)', false],
  ['other channel', 'Test Artist - Test Song (Official Video)', false],
  ['missing metadata', '', false],
  ['decoy', 'Test Artist - Test Song (Official Video)', false],
  ['wrong ISRC', 'Test Artist - Test Song (Official Video)', false],
  ['unlinked', 'Test Artist - Test Song', false]
];

for (const [mode, title, accepted] of cases) {
  test(mode, async t => {
    const { default: handler } = await import('../api/music.js?case=' + encodeURIComponent(mode));
    const track = {
      name: 'Test Song', isrc: 'USABC1234567', artists: [{ name: 'Test Artist' }],
      durationMs: 90000, externalIds: { spotify: ['test'] }
    };
    const video = {
      youtubeVideoId: 'abcdefghijk', youtubeTitle: title, startTime: 2,
      skipSegments: [{ start: 8, end: 12 }], isrc: track.isrc,
      spotifyTrackId: mode === 'unlinked' ? 'other' : 'test'
    };
    t.mock.method(globalThis, 'fetch', async url => {
      const path = new URL(url).pathname;
      if (path.endsWith('/current')) return Response.json({ item: {
        date: new Date().toISOString(), isPlaying: true, progressMs: 5000, track
      } });
      if (path.endsWith('/community')) return Response.json({
        success: true, data: { videos: ['community', 'unlinked'].includes(mode) ? [video] : [] }
      });
      if (path.endsWith('/youtube')) return Response.json({
        success: true, data: {
          isrc: mode === 'wrong ISRC' ? 'USABC1234568' : track.isrc,
          youtubeVideoId: video.youtubeVideoId, captionStartTime: 3
        }
      }, { headers: { 'X-ivLyrics-Decoy': mode === 'decoy' ? '1' : '0' } });
      if (path.endsWith('/oembed')) return Response.json({
        title, author_name: mode === 'other channel' ? 'Random' : 'Test Artist',
        author_url: 'https://www.youtube.com/@testartist'
      });
      return Response.json({});
    });
    const response = await handler({ method: 'GET', query: { recent: '1', sync: '1' } }, {
      setHeader() {}, status(code) { assert.equal(code, 200); return this; }, json(body) { return body; }
    });
    const timings = response.lastfm.current.timings;
    assert.deepEqual(timings, accepted ? [{
      id: video.youtubeVideoId, start: mode === 'community' ? 2 : 3,
      skips: mode === 'community' ? video.skipSegments : []
    }] : []);
  });
}
