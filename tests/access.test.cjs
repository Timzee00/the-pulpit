const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

test('visitor verification and browser fetch interception are retired', () => {
  const access = fs.readFileSync('public/access.js', 'utf8');
  const pages = [
    fs.readFileSync('public/index.html', 'utf8'),
    fs.readFileSync('public/versiah.html', 'utf8'),
    fs.readFileSync('public/setup.html', 'utf8'),
  ].join('\n');

  assert.doesNotMatch(access, /turnstile|challenge|verification/i);
  assert.doesNotMatch(access, /window\.fetch\s*=/);
  assert.doesNotMatch(pages, /<script[^>]+src=["']\/access\.js["']/i);
});

test('mode navigation remains horizontally scrollable when tabs exceed the viewport', () => {
  const html = fs.readFileSync('public/index.html', 'utf8');
  assert.match(html, /\.mode-tabs\s*\{[^}]*overflow-x:\s*auto/s);
  assert.match(html, /\.mode-tabs\s*\{[^}]*flex-wrap:\s*nowrap/s);
  assert.match(html, /\.mode-tab\s*\{[^}]*flex:\s*0 0 auto/s);
  assert.match(html, /\.mode-tab\s*\{[^}]*white-space:\s*nowrap/s);
  assert.match(html, /overscroll-behavior-x:\s*contain/);
});

test('mobile language controls retain touch scrolling and a visible scrollbar', () => {
  const html = fs.readFileSync('public/index.html', 'utf8');
  assert.match(html, /\.lang-bar\s*\{[^}]*overflow-x:\s*auto/s);
  assert.match(html, /scrollbar-width:\s*thin/);
  assert.match(html, /-webkit-overflow-scrolling:\s*touch/);
});
