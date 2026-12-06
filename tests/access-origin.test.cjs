const {test,before,after}=require('node:test');
const assert=require('node:assert/strict');
const {originAllowed}=require('../netlify/functions/_shared/access.mjs');

const originalSite=process.env.PUBLIC_SITE_URL;
before(()=>{process.env.PUBLIC_SITE_URL='https://the-pulpit.netlify.app';});
after(()=>{
  if(originalSite===undefined)delete process.env.PUBLIC_SITE_URL;
  else process.env.PUBLIC_SITE_URL=originalSite;
});

test('origin guard accepts the canonical production hostname',()=>{
  assert.equal(originAllowed('https://the-pulpit.netlify.app'),true);
});

test('origin guard accepts numbered previews for this Netlify site only',()=>{
  assert.equal(originAllowed('https://deploy-preview-4--the-pulpit.netlify.app'),true);
  assert.equal(originAllowed('https://deploy-preview-123--the-pulpit.netlify.app'),true);
});

test('origin guard rejects unrelated or lookalike origins',()=>{
  for(const origin of [
    'https://deploy-preview-4--another-site.netlify.app',
    'https://deploy-preview-4--the-pulpit.netlify.app.attacker.example',
    'https://branch--the-pulpit.netlify.app',
    'http://deploy-preview-4--the-pulpit.netlify.app',
    'https://deploy-preview-x--the-pulpit.netlify.app',
    'https://deploy-preview-4--the-pulpit.netlify.app:8443',
    'not-an-origin'
  ]) assert.equal(originAllowed(origin),false,origin);
});
