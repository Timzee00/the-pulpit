const { test, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const access = require("../netlify/functions/_shared/access.mjs");
const { run: handler } = require("../netlify/functions/_shared/generate-sermon.mjs");

const originalFetch = global.fetch;
const originalEnv = { ...process.env };
const config = {
  PUBLIC_SITE_URL: "https://pulpit.test",
  TURNSTILE_SITE_KEY: "test-site",
  TURNSTILE_SECRET_KEY: "test-secret",
  UPSTASH_REDIS_REST_URL: "https://redis.test",
  UPSTASH_REDIS_REST_TOKEN: "test-token",
  SESSION_SIGNING_SECRET: "a".repeat(64),
  GROQ_API_KEY: "test-key",
  AZURE_TRANSLATOR_KEY: "test-azure-key",
  AZURE_TRANSLATOR_REGION: "global",
  BIBLE_LICENSE_CONFIRMED: "false",
};

beforeEach(() => {
  Object.assign(process.env, config);
});

afterEach(() => {
  global.fetch = originalFetch;
  for (const key of Object.keys(process.env)) {
    if (!(key in originalEnv)) delete process.env[key];
  }
  Object.assign(process.env, originalEnv);
});

function event(body) {
  const request = {
    httpMethod: "POST",
    body: JSON.stringify(body),
    trustedIp: "127.0.0.1",
    headers: {
      "content-type": "application/json",
      origin: "https://pulpit.test",
    },
  };
  request.headers.cookie = access.issueSession(request).split(";")[0];
  return request;
}

function redisMock() {
  return async (url, options) => {
    assert.equal(url, "https://redis.test/");
    const command = JSON.parse(options.body);
    assert.equal(command[0], "EVAL");
    return new Response(JSON.stringify({ result: 1 }));
  };
}

function translationRequest() {
  return {
    tone: "translation",
    targetLang: "yo",
    sermon: { title: "Grace" },
  };
}

test("global Azure Translator resource omits the regional auth header", async () => {
  let azureHeaders;
  let azureUrl;
  global.fetch = async (url, options = {}) => {
    if (String(url) === "https://redis.test/") return redisMock()(url, options);
    azureUrl = String(url);
    azureHeaders = options.headers;
    const batch = JSON.parse(options.body);
    return new Response(JSON.stringify(
      batch.map(item => ({ translations: [{ text: "[yo] " + item.Text }] }))
    ));
  };

  const response = await handler(event(translationRequest()));
  assert.equal(response.statusCode, 200);
  const result = JSON.parse(response.body);
  assert.equal(result.model, "azure-translator");
  assert.equal(result.sermon.title, "[yo] Grace");
  assert.match(azureUrl, /to=yo/);
  assert.equal(azureHeaders["Ocp-Apim-Subscription-Key"], "test-azure-key");
  assert.equal(azureHeaders["Ocp-Apim-Subscription-Region"], undefined);
});

test("regional Azure Translator resource keeps its region auth header", async () => {
  process.env.AZURE_TRANSLATOR_REGION = "eastus";
  let azureHeaders;
  global.fetch = async (url, options = {}) => {
    if (String(url) === "https://redis.test/") return redisMock()(url, options);
    azureHeaders = options.headers;
    const batch = JSON.parse(options.body);
    return new Response(JSON.stringify(
      batch.map(item => ({ translations: [{ text: "[yo] " + item.Text }] }))
    ));
  };

  const response = await handler(event(translationRequest()));
  assert.equal(response.statusCode, 200);
  assert.equal(azureHeaders["Ocp-Apim-Subscription-Region"], "eastus");
});

test("translation page reports failure instead of claiming the English original was translated", () => {
  const fs = require("node:fs");
  const html = fs.readFileSync("public/index.html", "utf8");
  assert.match(html, /Translation could not be completed/);
  assert.match(html, /renderSermon\(translated \|\| currentSermon, currentTimeMins, null, translated \? currentLang : 'en'\)/);
  assert.match(html, /renderSermon\(translated \|\| currentSermon, currentTimeMins, data\.model, translated \? currentLang : 'en'\)/);
});
