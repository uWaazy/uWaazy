export const envClean = v => String(v || '').trim().replace(/^["'`]+|["'`]+$/g, '').trim();

let R_URL = envClean(process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL);
if (R_URL && !/^https?:\/\//i.test(R_URL)) R_URL = 'https://' + R_URL;
R_URL = R_URL.replace(/\/+$/, '');
const R_TOK = envClean(process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN);

export const hasRedis = () => Boolean(R_URL && R_TOK);

export async function rcmd(...cmds) {
  if (!R_URL || !R_TOK) return null;
  try {
    const r = await fetch(R_URL + '/pipeline', {
      method: 'POST',
      headers: { Authorization: `Bearer ${R_TOK}` },
      body: JSON.stringify(cmds),
      signal: AbortSignal.timeout(3500)
    });
    return r.ok ? (await r.json()).map(x => x.result) : null;
  } catch {
    return null;
  }
}
