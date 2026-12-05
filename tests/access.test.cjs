const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');

test('browser reuses the server session before invoking Turnstile',()=>{
  const code=fs.readFileSync('public/access.js','utf8');
  const reuse=code.indexOf('const current=await existingSession()');
  const challenge=code.indexOf('await runTurnstile(cfg)');
  assert.ok(reuse>=0);
  assert.ok(challenge>reuse);
});

test('managed Turnstile appears only when Cloudflare requires visitor interaction',()=>{
  const code=fs.readFileSync('public/access.js','utf8');
  assert.match(code,/appearance:'interaction-only'/);
  assert.doesNotMatch(code,/<dialog|showModal\(/);
});

test('verification panel stays within the visible bottom area and adapts for phones',()=>{
  const code=fs.readFileSync('public/access.js','utf8');
  assert.match(code,/bottom:calc\(16px \+ env\(safe-area-inset-bottom\)\)/);
  assert.match(code,/size:window\.matchMedia\('\(max-width: 420px\)'\)\.matches\?'compact':'normal'/);
  assert.match(code,/heading\.textContent='Security check'/);
  assert.doesNotMatch(code,/position:fixed;top:16px/);
});

test('verification session is refreshed by the server status endpoint, not a page-local timer',()=>{
  const code=fs.readFileSync('public/access.js','utf8');
  assert.match(code,/originalFetch\('\/api\/session',\s*\{\s*method:'GET'/);
  assert.match(code,/verifiedUntil=Math\.max\(Date\.now\(\),current\.expiresAt-60000\)/);
});
