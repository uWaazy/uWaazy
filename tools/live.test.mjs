import test from 'node:test';
import assert from 'node:assert/strict';

test('live detection, simulcast priority, chat isolation, platform changes and shutdown', async t => {
  Object.assign(process.env, {
    LIVE_YT_HANDLES:'one,two', LIVE_TWITCH:'one', LIVE_TIKTOK:'one', LIVE_KICK:'one', LIVE_OWN_NAMES:'one,two',
    YOUTUBE_API_KEY:'fixture', TWITCH_CLIENT_ID:'fixture', TWITCH_CLIENT_SECRET:'fixture',
    KICK_CLIENT_ID:'fixture', KICK_CLIENT_SECRET:'fixture'
  });
  const { default: handler } = await import('../api/live.js');
  let now = Date.now(), active = [];
  t.mock.method(Date,'now',()=>now);
  t.mock.method(globalThis,'fetch',async url=>{
    const { hostname, pathname } = new URL(url);
    const json = data=>Response.json(data);
    const start = new Date(now-3000).toISOString();
    if(hostname==='www.youtube.com'){
      const channel=pathname.split('/')[1].slice(1);
      const videoDetails={channelId:channel,title:channel,videoId:'abcdefghijk',isLive:active.includes(channel)};
      return new Response('ytInitialPlayerResponse = '+JSON.stringify({videoDetails})+';');
    }
    if(pathname.endsWith('/videos'))return json({items:[{liveStreamingDetails:{activeLiveChatId:'chat'}}]});
    if(pathname.endsWith('/messages'))return json({items:['one','viewer'].map(displayName=>({
      authorDetails:{displayName},snippet:{type:'textMessageEvent',publishedAt:start,displayMessage:'test'}
    }))});
    if(pathname.endsWith('/token'))return json({access_token:'fixture',expires_in:3600});
    if(hostname==='api.twitch.tv')return json({data:active.includes('twitch')?[{type:'live',title:'Game',viewer_count:42,started_at:start}]:[]});
    if(hostname==='recent-messages.robotty.de')return json({messages:[90000,1000].map(age=>
      '@display-name=Viewer;tmi-sent-ts='+(now-age)+' :viewer!viewer@host PRIVMSG #one :message-'+age)});
    if(hostname==='api.kick.com')return json({data:[{stream_title:'Session',stream:{is_live:active.includes('kick'),viewer_count:23,start_time:start}}]});
    if(hostname==='www.tiktok.com')return json({data:{user:{status:active.includes('tiktok')?2:4},liveRoom:{title:'Test'}}});
    throw Error('unexpected mock request');
  });
  async function check(...channels){
    active=channels;
    now+=60000;
    return handler({method:'GET',query:{debug:'1'}},{setHeader(){},status(){return this},json(value){return value}});
  }
  assert.equal((await check()).live,false);
  const all=await check('two','twitch','kick','tiktok');
  assert.equal(all.featured.channel,'two');
  assert.deepEqual(all.others.map(x=>x.platform),['twitch','kick','tiktok']);
  assert.deepEqual(all.comments.map(x=>x.text),['test','message-1000']);
  assert.equal((await check('twitch','kick')).featured.viewers,42);
  assert.equal((await check('kick','tiktok')).featured.platform,'kick');
  assert.equal((await check('tiktok')).featured.platform,'tiktok');
  assert.equal((await check('one')).featured.channel,'one');
  const end=await check();
  assert.equal(end.featured,null);
  assert.deepEqual(end.comments,[]);
});
