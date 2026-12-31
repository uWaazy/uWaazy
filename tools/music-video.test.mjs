import assert from 'node:assert/strict';
import test from 'node:test';
import { officialVideos } from '../lib/music-video.js';

const track = { name: 'Test Song', artists: [{ name: 'Test Artist' }], durationMs: 90000 };
const candidate = { id: 'abcdefghijk', start: 2, skips: [{ start: 8, end: 12 }] };
const metadata = {
  id: candidate.id,
  snippet: { title: 'Test Artist - Test Song (Official Music Video)', channelTitle: 'TestArtistVEVO', categoryId: '10' },
  status: { embeddable: true, privacyStatus: 'public' },
  contentDetails: { duration: 'PT1M36S' }
};
process.env.YOUTUBE_API_KEY = 'fixture';

test('unlisted publishers, independent artists and localized credits use metadata without audience metrics', async () => {
  const indie = { name: 'Poeira Azul', artists: [{ name: 'Maré Norte' }], durationMs: 204000 };
  for (const [channelTitle, title, description, licensedContent, categoryId, expected] of [
    ['Selo Novo', 'Maré Norte - Poeira Azul (Clipe Oficial)', '', true, '10', true],
    ['Estúdio Local', 'Maré Norte - Poeira Azul (Clipe Oficial)', 'Maré Norte • Direção de fotografia por Ana', false, '22', true],
    ['Maré Norte Oficial', 'Poeira Azul', 'Dirigido por Ana', false, '10', true],
    ['Maré Norte', 'Poeira Azul - Maré Norte (Music Video)', '', false, '10', true],
    ['Selo Novo', 'Maré Norte - Poeira Azul (Official Audio)', '', true, '10', false],
    ['Selo Novo', 'Outra Banda - Poeira Azul (Official Video)', '', true, '10', false],
    ['Maré Norte Fans', 'Maré Norte - Poeira Azul (Official Video)', '', true, '10', false],
    ['Estúdio Local', 'Maré Norte - Poeira Azul (Official Video)', 'Fan made', true, '10', false]
  ]) {
    const result = await officialVideos(indie, indie.name, [], async url => {
      const req = new URL(url);
      if (req.pathname.endsWith('/search')) {
        assert.equal(req.searchParams.get('order'), 'relevance');
        assert.equal(req.searchParams.get('maxResults'), '50');
        assert.equal(req.searchParams.has('videoCategoryId'), false);
        return { items: [{ id: { videoId: candidate.id } }] };
      }
      return { items: [{ ...metadata, snippet: { title, channelTitle, description, categoryId }, contentDetails: { licensedContent } }] };
    });
    assert.equal(result.length, Number(expected), title);
  }
});

test('Shawty keeps the community offset for licensed uploads with matching artist credits', async () => {
  const song = { artists: [{ name: 'Plies' }, { name: 'T-Pain' }], durationMs: 255413 };
  const video = { id: 'RW4ms8fZDfU', start: 4.9, skips: [] };
  for (const [licensedContent, title, valid] of [
    [true, 'Plies - Shawty (feat. T-Pain) [Official Video]', true],
    [false, 'Plies - Shawty (feat. T-Pain) [Official Video]', false],
    [true, 'Shawty [Official Video]', false],
    [true, 'Other - Shawty [Official Video]', false]
  ]) {
    const item = { ...metadata, id: video.id, contentDetails: { licensedContent },
      snippet: { title, channelTitle: 'Atlantic Records', categoryId: '10' } };
    const result = await officialVideos(song, 'Shawty', [video], async url =>
      ({ items: new URL(url).pathname.endsWith('/videos') ? [item] : [] }), new Set([video.id]));
    assert.deepEqual(result, valid ? [video] : []);
  }
});

test('Day N Nite matches the artist original without the subtitle, excluding the remix', async () => {
  const song = { artists: [{ name: 'Kid Cudi' }], durationMs: 221000 };
  const item = { ...metadata, id: 'VrDfSZ_6f4U', snippet: { categoryId: '10', channelTitle: 'KidCudiVEVO',
    title: "Kid Cudi - Day 'N' Nite", description: "REMASTERED IN HD! Official Music Video for Day 'N' Nite performed by Kid Cudi." } };
  const remix = { ...metadata, id: 'qguIE70C4c4', snippet: { categoryId: '10', channelTitle: 'Ministry of Sound',
    title: "Kid Cudi Vs Crookers - Day 'N' Nite (Uncut Version)" } };
  for (const [subtitle, valid] of [['Nightmare', true], ['Crookers Remix', false], ['Live', false]]) {
    const result = await officialVideos(song, "Day 'N' Nite (" + subtitle + ')', [{ ...candidate, id: remix.id }], async url =>
      ({ items: new URL(url).pathname.endsWith('/search') ? [{ id: { videoId: item.id } }] : [item, remix] }), new Set([remix.id]));
    assert.deepEqual(result.map(v => v.id), valid ? [item.id] : []);
  }
});

for (const [name, changes, accepted] of [
  ['official', {}, true],
  ['official HD', { title: 'Test Artist - Test Song (Official HD Video)' }, true],
  ['official 4K', { title: 'Test Artist - Test Song (Official 4K Music Video)' }, true],
  ['description', { title: 'Test Artist - Test Song', description: 'The official music video for Test Song by Test Artist' }, true],
  ['unmarked', { title: 'Test Artist - Test Song' }, false],
  ['album art with video link', { title: 'Test Artist - Test Song', description: 'Watch the official music video for Test Song' }, false],
  ['auto generated single', { description: 'Provided to YouTube by Example Records' }, false],
  ['single audio', { description: 'Official audio of Test Song' }, false],
  ['audio', { title: 'Test Artist - Test Song (Official Audio)' }, false],
  ['lyrics', { title: 'Test Artist - Test Song (Lyrics)' }, false],
  ['visualizer', { title: 'Test Artist - Test Song (Visualizer)' }, false],
  ['wrong artist', { channelTitle: 'Test Artist Covers' }, false],
  ['topic', { channelTitle: 'Test Artist - Topic' }, false],
  ['different song', { title: 'Test Artist - Test Song II (Official Video)' }, false],
  ['other category', { categoryId: '24' }, false]
]) {
  test(name, async () => {
    const item = { ...metadata, snippet: { ...metadata.snippet, ...changes } };
    const result = await officialVideos(track, track.name, [candidate], async url =>
      ({ items: new URL(url).pathname.endsWith('/videos') ? [item] : [] }));
    assert.deepEqual(result, accepted ? [candidate] : []);
  });
}

for (const [name, patch, externalOnly] of [
  ['not embeddable', { status: { embeddable: false, privacyStatus: 'public' } }, 'embed'],
  ['age restricted', { contentDetails: { duration: 'PT1M36S', contentRating: { ytRating: 'ytAgeRestricted' } } }, 'age'],
  ['private', { status: { embeddable: true, privacyStatus: 'private' } }],
  ['short teaser', { snippet: { ...metadata.snippet, title: 'Test Artist - Test Song (Official Video Teaser)' }, contentDetails: { duration: 'PT34S' } }]
]) {
  test(name, async () => {
    const result = await officialVideos(track, track.name, [candidate], async url =>
      ({ items: new URL(url).pathname.endsWith('/videos') ? [{ ...metadata, ...patch }] : [] }));
    assert.deepEqual(result, externalOnly ? [{ ...candidate, externalOnly }] : []);
  });
}

test('Unforgettable accepts shorter and longer official edits but rejects unrelated channels', async () => {
  const song = { name: 'Unforgettable', durationMs: 233902, artists: [{ name: 'French Montana' }, { name: 'Swae Lee' }] };
  const video = { id: 'CTFtOOh47oo', start: 0, skips: [] };
  for (const [channelTitle, duration, accepted] of [
    ['FrenchMontanaVEVO', 'PT4M47S', true],
    ['FrenchMontanaVEVO', 'PT8M', true],
    ['FrenchMontanaVEVO', 'PT2M40S', true],
    ['Other', 'PT4M47S', false]
  ]) {
    const item = { ...metadata, id: video.id, contentDetails: { duration },
      snippet: { categoryId: '10', channelTitle, title: 'French Montana - Unforgettable ft. Swae Lee',
        description: 'Official Video for “Unforgettable” by French Montana feat. Swae Lee' } };
    for (const candidates of [[video], []]) {
      const result = await officialVideos(song, song.name, candidates, async url =>
        ({ items: new URL(url).pathname.endsWith('/search') ? [{ id: { videoId: video.id } }] : [item] }));
      assert.deepEqual(result, accepted ? [video] : []);
    }
  }
});

test('No Limit accepts the credited ivLyrics VEVO clip and excludes the audio upload', async () => {
  const song = { name: 'No Limit (feat. Young Thug)', durationMs: 228613, artists: [{ name: 'Young Thug' }, { name: 'USHER' }] };
  const video = { ...candidate, id: '3w0yqAdJ1iY' };
  const audio = { ...candidate, id: '2MgDVZeAQK8' };
  const snippet = { categoryId: '10', channelTitle: 'UsherVEVO', title: 'Usher - No Limit ft. Young Thug',
    description: '"No Limit" by Usher feat. Young Thug' };
  const items = [{ ...metadata, id: video.id, snippet, contentDetails: { duration: 'PT3M56S' } },
    { ...metadata, id: audio.id, snippet: { ...snippet, title: 'Usher - No Limit (Audio) ft. Young Thug' } }];
  const lookup = async url => ({ items: new URL(url).pathname.endsWith('/search')
    ? items.map(v => ({ id: { videoId: v.id } })) : items });
  assert.deepEqual(await officialVideos(song, 'No Limit', [audio, video], lookup), [video]);
  assert.equal((await officialVideos(song, 'No Limit', [], lookup))[0].id, video.id);
});

test('unmarked clips require community evidence or video credits on the artist channel', async () => {
  for (const [channelTitle, description, community, accepted] of [
    ['Test Artist', '', true, true],
    ['TestArtistVEVO', '', true, true],
    ['Test Artist', '', false, false],
    ['Test Artist', 'Directed by Example', false, true],
    ['Test Artist', 'Official audio', true, false],
    ['Test Artist', 'Watch the official music video for Test Song', true, false],
    ['Test Artist - Topic', '', true, false],
    ['Fan', 'Directed by Example', true, false]
  ]) {
    const item = { ...metadata, snippet: { ...metadata.snippet, channelTitle, description, title: 'Test Artist - Test Song' } };
    const result = await officialVideos(track, track.name, [candidate], async url =>
      ({ items: new URL(url).pathname.endsWith('/videos') ? [item] : [] }), new Set(community ? [candidate.id] : []));
    assert.equal(result.length, Number(accepted));
  }
});

test('artist promos and incomplete community credits', async () => {
  for (const [artist, title, label, community, accepted] of [
    ['BigXthaPlug', 'Mmhmm', 'BigXthaPlug - Mmhmm (Official Music Video) | BETTER OVER TIME OUT NOW', true, true],
    ['BigXthaPlug', 'Mmhmm', 'BigXthaPlug - Mmhmm (Official Visualizer) | ALBUM OUT NOW', true, false],
    ['Jeezy', 'Soul Survivor', 'Jeezy - Soul Survivor ft. Akon', true, true],
    ['Jeezy', 'Soul Survivor', 'Jeezy - Soul Survivor ft. Akon', false, false],
    ['Jeezy', 'Soul Survivor', 'Jeezy - Soul Survivor ft. Akon (Audio)', true, false],
    ['Jeezy', 'Soul Survivor', 'Other - Soul Survivor ft. Akon', true, false]
  ]) {
    const item = { ...metadata, snippet: { ...metadata.snippet, channelTitle: artist + 'VEVO', title: label } };
    const song = { ...track, artists: [{ name: artist }] };
    const result = await officialVideos(song, title, [candidate], async url =>
      ({ items: new URL(url).pathname.endsWith('/videos') ? [item] : [] }), new Set(community ? [candidate.id] : []));
    assert.equal(result.length, Number(accepted), label);
  }
});

test('duration breaks search ties without reordering community suggestions', async () => {
  const longer = { ...candidate, id: '12345678901' };
  const lookup = async url => ({ items: new URL(url).pathname.endsWith('/search')
    ? [longer, candidate].map(v => ({ id: { videoId: v.id } }))
    : [{ ...metadata, id: longer.id, contentDetails: { duration: 'PT4M' } }, metadata] });
  const searched = await officialVideos(track, track.name, [], lookup);
  assert.deepEqual(searched.map(v => v.id), [candidate.id, longer.id]);
  assert.deepEqual(await officialVideos(track, track.name, [longer, candidate], lookup), [longer, candidate]);
});

test('Pot Of Gold matches VEVO and credited guests without accepting another performer', async () => {
  const song = { name: 'Pot Of Gold', durationMs: 201093, artists: [{ name: 'Chris Brown' }, { name: 'The Game' }] };
  const item = { ...metadata, contentDetails: { duration: 'PT3M39S' },
    snippet: { ...metadata.snippet, channelTitle: 'TheGameVEVO', title: 'Game - Pot Of Gold ft. Chris Brown',
      description: 'Album promotion\nMusic video by The Game performing Pot Of Gold.' } };
  for (const [title, channelTitle, accepted] of [
    [item.snippet.title, 'TheGameVEVO', true],
    ['Game - Pot Of Gold ft. Unknown', 'TheGameVEVO', false],
    ['Akon - Pot Of Gold (Official Video)', 'AkonVEVO', false],
    ['The Game feat. Chris Brown - Pot Of Gold (Official Music Video) HD', 'TheGameVEVO', true]
  ]) {
    const result = await officialVideos(song, song.name, [], async url =>
      ({ items: new URL(url).pathname.endsWith('/search') ? [{ id: { videoId: candidate.id } }] :
        [{ ...item, snippet: { ...item.snippet, title, channelTitle } }] }));
    assert.equal(result.length, Number(accepted));
  }
});

test('search another official version when the community choice requires sign-in', async () => {
  const alternate = { ...metadata, id: '12345678901', snippet: { ...metadata.snippet,
    title: 'Test Artist - Test Song (Clean Version) (Official Video)' } };
  const restricted = { ...metadata, contentDetails: { duration: 'PT1M36S', contentRating: { ytRating: 'ytAgeRestricted' } } };
  const result = await officialVideos(track, track.name, [candidate], async url => {
    const request = new URL(url);
    if (request.pathname.endsWith('/search')) return { items: [{ id: { videoId: alternate.id } }] };
    return { items: [request.searchParams.get('id') === candidate.id ? restricted : alternate] };
  });
  assert.deepEqual(result, [{ id: alternate.id, start: 0, skips: [] }, { ...candidate, externalOnly: 'age' }]);
});

test('prefer an explicitly labeled video over a match from the description', async () => {
  const alternate = { ...candidate, id: '12345678901' };
  const item = { ...metadata, id: alternate.id, snippet: { ...metadata.snippet,
    title: 'Test Artist - Test Song', description: 'Music video by Test Artist performing Test Song' } };
  const result = await officialVideos(track, track.name, [alternate, candidate], async () => ({ items: [item, metadata] }));
  assert.deepEqual(result, [candidate, alternate]);
});

test('skip an unrelated first search result, verify the next one', async () => {
  const result = await officialVideos(track, track.name, [], async url => {
    if (new URL(url).pathname.endsWith('/search')) return { items: [
      { id: { videoId: '12345678901' } }, { id: { videoId: candidate.id } }
    ] };
    return { items: [{ ...metadata, id: '12345678901', snippet: { ...metadata.snippet, channelTitle: 'Other' } }, metadata] };
  });
  assert.deepEqual(result, [{ id: candidate.id, start: 0, skips: [] }]);
});

for (const mode of ['community', 'empty', 'decoy', 'wrong ISRC', 'invalid id', 'no ISRC']) {
  test('clip startup - ' + mode, async t => {
    const { default: handler } = await import('../api/music.js?case=' + encodeURIComponent(mode));
    const paths = [];
    const isrc = 'USABC1234567';
    const song = { ...track, name: 'Test Song - Kendu Mix', externalIds: { spotify: ['test'] } };
    t.mock.method(globalThis, 'fetch', async url => {
      const { pathname: path, hostname, searchParams } = new URL(url);
      paths.push(path.split('/').pop());
      if (path.endsWith('/current')) return Response.json({ item: { isPlaying: true, progressMs: 12345, track: song } });
      if (hostname === 'api.deezer.com') return Response.json({ data: mode === 'no ISRC' ? [] :
        [{ title: 'Test Song (Kendu Mix)', artist: song.artists[0], duration: 90, isrc }] });
      if (path.endsWith('/community')) return Response.json({ success: true, data: { videos: mode === 'empty' || mode === 'decoy' ? [] : [{
        isrc: mode === 'wrong ISRC' ? 'USABC1234568' : isrc,
        youtubeVideoId: mode === 'invalid id' ? 'bad' : candidate.id, startTime: 2, skipSegments: candidate.skips
      }] } });
      if (path.endsWith('/youtube')) return Response.json({ success: true, data: { youtubeVideoId: candidate.id } },
        { headers: { 'X-ivLyrics-Decoy': '1' } });
      if (path.endsWith('/search')) {
        paths.push(searchParams.get('q'));
        return Response.json({ items: [{ id: { videoId: candidate.id } }] });
      }
      if (path.endsWith('/videos')) return Response.json({ items: [mode === 'community'
        ? { ...metadata, snippet: { ...metadata.snippet, title: 'Test Artist - Test Song', channelTitle: 'Test Artist' } }
        : metadata] });
      return Response.json({});
    });
    const response = await handler({ method: 'GET', query: { clip: '1' } }, {
      setHeader() {}, status(code) { assert.equal(code, 200); return this; }, json(body) { return body; }
    });
    assert.equal(response.lastfm.current.progressMs, 12345);
    assert.equal(paths.includes('Test Artist Test Song'), mode !== 'community');
    assert.deepEqual(response.lastfm.current.timings, [mode === 'community' ? candidate : { id: candidate.id, start: 0, skips: [] }]);
    assert(!paths.includes('recent'));
  });
}
test('official two-song videos accept the exact second title and keep community sync', async () => {
  const song = { artists: [{ name: 'T.I.' }, { name: 'Justin Timberlake' }], durationMs: 276000 };
  const title = 'Justin Timberlake - Let Me Talk To You/My Love ft. T.I.';
  const snippet = { title, channelTitle: 'justintimberlakeVEVO', categoryId: '10',
    description: 'Official HD Video for Medley: Let Me Talk To You / My Love by Justin Timberlake' };
  for (const [fields, expected] of [
    [{}, true], [{ title: title + ' (Live)' }, false], [{ title: title + ' (Audio)' }, false],
    [{ channelTitle: 'Random' }, false], [{ title: title.replace('My Love', 'My Love Story') }, false],
    [{ title: title.replace('T.I.', 'Another Artist') }, false]
  ]) {
    const item = { ...metadata, snippet: { ...snippet, ...fields }, contentDetails: { licensedContent: true, duration: 'PT6M11S' } };
    const lookup = async url => url.includes('/search?') ? { items: [{ id: { videoId: candidate.id } }] } : { items: [item] };
    assert.deepEqual(await officialVideos(song, 'My Love', [candidate], lookup), expected ? [candidate] : []);
    assert.equal((await officialVideos(song, 'My Love', [], lookup)).length, Number(expected));
  }
});

test('search recovers when community metadata lookup fails', async () => {
  const recovered = { id: 'zyxwvutsrqp', start: 0, skips: [] };
  const item = { ...metadata, id: recovered.id };
  const result = await officialVideos(track, track.name, [candidate], async url => {
    const request = new URL(url);
    if (request.pathname.endsWith('/search')) return { items: [{ id: { videoId: recovered.id } }] };
    if (request.searchParams.get('id') === candidate.id) return null;
    return { items: [item] };
  });
  assert.deepEqual(result, [recovered]);
});

test('catalog credits, remasters and artist name changes require matching recordings', async () => {
  const promotion = 'Album announcement. '.repeat(24);
  for (const [title, description, accepted] of [
    ['Test Artist - Test Song (Official Video Remastered)', '', true],
    ['Test Song (Official Music Video) [4K UPGRADE] - Test Artist', '', true],
    ['Test Artist - Test Song (Official Video) (4K Remaster)', '', true],
    ['Test Artist - Test Song', promotion + 'Music video by Test Artist performing Test Song.', true],
    ['Test Artist - Test Song', promotion + 'Music video by Young Test Artist performing Test Song.', true],
    ['Test Artist - Test Song', promotion + 'Music video by Young Test Artist performing Another Song.', false],
    ['Test Artist - Test Song (Official Audio)', promotion + 'Directors: Someone', false],
    ['Test Artist - Test Song (Lyric Video) [4K UPGRADE]', '', false],
    ['Test Artist - Test Song (Official Video) (Live)', '', false]
  ]) {
    const item = { ...metadata, snippet: { ...metadata.snippet, title, description }, contentDetails: { licensedContent: true } };
    const result = await officialVideos(track, track.name, [candidate], async url =>
      ({ items: url.includes('/videos?') ? [item] : [] }));
    assert.equal(result.length, Number(accepted), title);
  }
});

test('recovering the same video from search keeps the community intro and cuts', async () => {
  let attempts = 0;
  const result = await officialVideos(track, track.name, [candidate], async url => {
    if (url.includes('/search?')) return { items: [{ id: { videoId: candidate.id } }] };
    return ++attempts === 1 ? null : { items: [metadata] };
  });
  assert.deepEqual(result, [candidate]);
});

const artistId = 'UC' + 'A'.repeat(22);
const foreignId = 'UC' + 'B'.repeat(22);
function upload(channelTitle, title = metadata.snippet.title, licensedContent = true, channelId = foreignId) {
  return { ...metadata, snippet: { ...metadata.snippet, title, channelTitle, channelId,
    description: 'Official music video for Test Song by Test Artist. Directed by Example.' },
    contentDetails: { ...metadata.contentDetails, licensedContent } };
}
function fixtureLookup(items, search = []) {
  return async url => {
    const request = new URL(url);
    if (request.pathname.endsWith('/search')) return { items: search.map(videoId => ({ id: { videoId } })) };
    const ids = request.searchParams.get('id').split(',');
    return { items: items.filter(item => ids.includes(item.id)) };
  };
}

test('a third party community video cannot preempt an artist upload', async () => {
  const artist = { ...upload('Test Artist', undefined, true, artistId), id:'12345678901' };
  const list = await officialVideos(track, track.name, [candidate],
    fixtureLookup([upload('Example Records'),artist],[artist.id]), new Set([candidate.id]));
  assert.deepEqual(list[0], {id:artist.id,start:0,skips:[]});
});
for (const name of ['Test Artist Brasil','TestArtistFans']) {
  test('reject regional fan channel ' + name, async () => {
    assert.deepEqual(await officialVideos(track, track.name, [candidate], fixtureLookup([upload(name)]), new Set([candidate.id])), []);
  });
}
test('reject unlicensed copy of official description', async () => {
  assert.deepEqual(await officialVideos(track, track.name, [candidate], fixtureLookup([upload('Archive',undefined,false)]),new Set([candidate.id])),[]);
});
for (const suffix of [' - 2011 Remaster',' - Radio Edit']) {
  test('match recording suffix' + suffix, async () => {
    assert.deepEqual(await officialVideos(track,track.name+suffix,[candidate],fixtureLookup([metadata])),[candidate]);
  });
}
for (const suffix of [' | Álbum',' (Example Records)']) {
  test('match official title suffix'+suffix, async () => {
    const item = upload('Example Records', metadata.snippet.title + suffix);
    assert.deepEqual(await officialVideos(track,track.name,[candidate],fixtureLookup([item])),[candidate]);
  });
}
for (const alias of ['테스트','テスト','测试']) {
  test('bilingual artist credit '+alias, async () => {
    const item = upload('Test Artist','Test Artist ('+alias+') - Test Song (Official Video)');
    assert.deepEqual(await officialVideos(track,track.name,[candidate],fixtureLookup([item])),[candidate]);
  });
}

test('verified channel wins under a different name, conflicting impersonator is excluded', async () => {
  const artist = { name: 'Test Artist', channelIds: [artistId] };
  const actual = { ...upload('Artist Studio', undefined, true, artistId), id:'12345678901' };
  const result = await officialVideos({ ...track, artists:[artist] },track.name,[candidate],
    fixtureLookup([upload('Test Artist'),actual],[actual.id]),new Set([candidate.id]));
  assert.deepEqual(result,[{id:actual.id,start:0,skips:[]}]);
});

test('manual suppression and replacement do not consume searches or leak timings', async t => {
  const { corrections } = await import('../lib/clip-corrections.js');
  const key = 'test artist - test song';
  t.after(()=>corrections.delete(key));
  corrections.set(key,null);
  assert.deepEqual(await officialVideos(track,track.name,[candidate],()=>assert.fail()),[]);
  const alternate = { ...metadata,id:'12345678901' };
  corrections.set(key,alternate.id);
  const result = await officialVideos(track,track.name,[candidate],async url=>{
    assert.ok(url.includes('/videos?'));
    return {items:[alternate]};
  });
  assert.deepEqual(result,[{id:alternate.id,start:0,skips:[]}]);
  corrections.set(key,candidate.id);
  assert.deepEqual(await officialVideos(track,track.name,[candidate],fixtureLookup([metadata])),[candidate]);
});

test('MusicBrainz follows the exact Spotify resource and throttles artist URLs', async t => {
  const { channelLinks } = await import('../lib/artist-channels.js');
  const calls = [];
  const id = 'a'.repeat(22);
  t.mock.method(globalThis,'fetch',async (url,opts)=>{
    calls.push(Date.now());
    assert.match(opts.headers['User-Agent'],/github.com/);
    if (url.includes('/url?')) {
      assert.equal(new URL(url).searchParams.get('resource'),'https://open.spotify.com/artist/'+id);
      return Response.json({relations:[{artist:{id:'mbid'}}]});
    }
    assert.match(url,/artist\/mbid/);
    return Response.json({relations:[
      {url:{resource:'https://www.youtube.com/channel/'+artistId}},
      {ended:true,url:{resource:'https://youtube.com/channel/'+foreignId}},
      {url:{resource:'https://example.org/channel/'+foreignId}}
    ]});
  });
  assert.deepEqual(await channelLinks(id,()=>assert.fail()),[artistId]);
  assert.ok(calls[1]-calls[0]>=1000);
});

test('excludeTopicChannels drops auto-generated Topic channels so official artist channels are not blocked', async () => {
  const { excludeTopicChannels } = await import('../lib/artist-channels.js');
  const filtered = await excludeTopicChannels([foreignId, artistId], async () => ({
    items: [
      { id: foreignId, snippet: { title: 'Test Artist - Topic' } },
      { id: artistId, snippet: { title: 'Test Artist' } }
    ]
  }));
  assert.deepEqual(filtered, [artistId]);
});

test('orderArtists puts primary artist before featured artist and accepts director credits and verified label IDs', async () => {
  const { orderArtists } = await import('../lib/music-video.js');
  const ordered = orderArtists([{ name: 'Drake' }, { name: 'The Game' }], '100 (feat. Drake)');
  assert.deepEqual(ordered.map(a => a.name), ['The Game', 'Drake']);
  const wshh = {
    ...upload('WORLDSTARHIPHOP', 'Test Artist - Test Song (WSHH Exclusive - Official Music Video) (Dir. by Cole)', false, 'UC-yXuc1__OzjwpsJPlxYUCQ')
  };
  assert.deepEqual(await officialVideos(track, track.name, [candidate], fixtureLookup([wshh])), [candidate]);
});
