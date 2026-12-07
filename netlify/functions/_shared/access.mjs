import { createHmac } from 'node:crypto';

function env(name) {
  return String(globalThis.Netlify?.env?.get(name) || process.env[name] || '').trim();
}
function reply(statusCode, body, extra = {}) {
  return {
    statusCode,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      ...extra,
    },
    body: JSON.stringify(body),
  };
}
function site() {
  try {
    const url = new URL(env('PUBLIC_SITE_URL'));
    return url.protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
}
// This is an Origin allowlist, not an identity or visitor-verification gate.
function originAllowed(origin) {
  if (!origin) return true;
  let candidate;
  try { candidate = new URL(origin); } catch { return false; }
  if (candidate.protocol !== 'https:' || candidate.origin !== origin ||
      candidate.username || candidate.password || candidate.port) return false;
  const canonical = site();
  if (canonical && candidate.origin === canonical.origin) return true;
  return /^deploy-preview-\d+--the-pulpit\.netlify\.app$/i.test(candidate.hostname);
}
// Prefer the dedicated salt; retain the old variable as a no-change migration path.
function rateLimitSecret() {
  return env('PULPIT_RATE_LIMIT_SECRET') || env('SESSION_SIGNING_SECRET');
}
function missing() {
  const absent = ['PUBLIC_SITE_URL', 'UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN']
    .filter((name) => !env(name));
  const secret = rateLimitSecret();
  if (!secret) absent.push('PULPIT_RATE_LIMIT_SECRET');
  else if (secret.length < 32) absent.push('PULPIT_RATE_LIMIT_SECRET (minimum 32 characters)');
  if (!site() && !absent.includes('PUBLIC_SITE_URL')) absent.push('PUBLIC_SITE_URL');
  try {
    if (new URL(env('UPSTASH_REDIS_REST_URL')).protocol !== 'https:' &&
        !absent.includes('UPSTASH_REDIS_REST_URL')) absent.push('UPSTASH_REDIS_REST_URL');
  } catch {
    if (!absent.includes('UPSTASH_REDIS_REST_URL')) absent.push('UPSTASH_REDIS_REST_URL');
  }
  return absent;
}
async function timedJson(url, options = {}, ms = 4000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    const response = await fetch(url, { ...options, signal: controller.signal });
    if (!response.ok) throw new Error('Upstream unavailable');
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}
async function redis(command) {
  const url = new URL(env('UPSTASH_REDIS_REST_URL'));
  if (url.protocol !== 'https:') throw new Error('Invalid Redis URL');
  const result = await timedJson(url.href, {
    method: 'POST',
    headers: {
      authorization: 'Bearer ' + env('UPSTASH_REDIS_REST_TOKEN'),
      'content-type': 'application/json',
    },
    body: JSON.stringify(command),
  });
  if (result.error) throw new Error('Redis command failed');
  return result.result;
}
function limitValue(name, fallback, max) {
  const value = Number(env(name));
  return Number.isInteger(value) && value > 0 ? Math.min(value, max) : fallback;
}
function ip(event) {
  return String(event.trustedIp || '').trim();
}
function clientHash(value) {
  return createHmac('sha256', rateLimitSecret()).update(value).digest('hex');
}
// Shared, atomic per-client request and daily budgets remain active without a browser challenge.
async function quota(event, cost = 1) {
  const now = Date.now();
  const hash = clientHash(ip(event));
  const minute = Math.floor(now / 60000);
  const day = Math.floor(now / 86400000);
  const script = [
    "local a=tonumber(redis.call('GET',KEYS[1]) or '0')",
    "local b=tonumber(redis.call('GET',KEYS[2]) or '0')",
    "if a>=tonumber(ARGV[1]) or b+tonumber(ARGV[3])>tonumber(ARGV[2]) then return 0 end",
    "redis.call('INCR',KEYS[1])",
    "redis.call('EXPIRE',KEYS[1],120)",
    "redis.call('INCRBY',KEYS[2],ARGV[3])",
    "redis.call('EXPIRE',KEYS[2],172800)",
    "return 1",
  ].join('; ');
  const perMinute = limitValue('PULPIT_REQUESTS_PER_MINUTE', 10, 60);
  const dailyBudget = limitValue('PULPIT_DAILY_BUDGET', 100, 10000);
  const allowed = await redis([
    'EVAL', script, '2',
    'pulpit:ai:' + hash + ':' + minute,
    'pulpit:budget:' + day,
    String(perMinute), String(dailyBudget), String(cost),
  ]);
  return Number(allowed) === 1;
}
async function protect(event, { cost = 1, maxBytes = 50000 } = {}) {
  const headers = event.headers || {};
  if (event.isBase64Encoded || Buffer.byteLength(event.body || '', 'utf8') > maxBytes) {
    return reply(413, { error: 'Request too large.' });
  }
  if (event.httpMethod === 'POST' &&
      !/^application\/json(?:;|$)/i.test(headers['content-type'] || '')) {
    return reply(415, { error: 'Use a JSON request.' });
  }
  if (missing().length) return reply(503, { error: 'Public AI access is not configured yet.' });
  if (!ip(event)) return reply(503, { error: 'Client network information is unavailable.' });
  if (headers.origin && !originAllowed(headers.origin)) {
    return reply(403, { error: 'Request origin is not allowed.' });
  }
  try {
    if (!await quota(event, cost)) {
      return reply(429, { error: 'Usage limit reached. Please try later.' }, { 'retry-after': '60' });
    }
  } catch {
    return reply(503, { error: 'Access protection is temporarily unavailable. Please try later.' });
  }
  return null;
}
async function toEvent(req, context, max = 50000) {
  let body = '';
  if (req.body) {
    const reader = req.body.getReader();
    let size = 0;
    const chunks = [];
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > max) {
        await reader.cancel();
        throw new Error('body_limit');
      }
      chunks.push(Buffer.from(value));
    }
    body = Buffer.concat(chunks).toString('utf8');
  }
  return {
    httpMethod: req.method,
    headers: Object.fromEntries(req.headers),
    body,
    isBase64Encoded: false,
    trustedIp: context?.ip,
    deployId: context?.deploy?.id,
    queryStringParameters: Object.fromEntries(new URL(req.url).searchParams),
  };
}
function web(result) {
  return new Response(
    [204, 304].includes(result.statusCode) ? null
      : result.isBase64Encoded ? Buffer.from(result.body, 'base64') : result.body,
    {
      status: result.statusCode,
      headers: {
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
        ...result.headers,
      },
    },
  );
}
export { env, reply, site, originAllowed, missing, timedJson, redis, protect, toEvent, web };
export default { env, reply, site, originAllowed, missing, timedJson, redis, protect, toEvent, web };
