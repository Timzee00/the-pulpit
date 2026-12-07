const { test, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const { run: handler } = require("../netlify/functions/_shared/generate-sermon.mjs");

const originalFetch = global.fetch;
const originalEnv = { ...process.env };
const config = {
  PUBLIC_SITE_URL: "https://pulpit.test",
  UPSTASH_REDIS_REST_URL: "https://redis.test",
  UPSTASH_REDIS_REST_TOKEN: "test-token",
  PULPIT_RATE_LIMIT_SECRET: "a".repeat(64),
  GROQ_API_KEY: "test-key",
  AZURE_TRANSLATOR_KEY: "test-azure-key",
  AZURE_TRANSLATOR_REGION: "global",
  BIBLE_LICENSE_CONFIRMED: "false",
};

beforeEach(() => {
  delete process.env.TURNSTILE_SITE_KEY;
  delete process.env.TURNSTILE_SECRET_KEY;
  delete process.env.SESSION_SIGNING_SECRET;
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

function translatedSermon(title = "Ore-ofe") {
  return {
    title,
    theme_verse: { reference: "John 3:16", text: "Ọlọrun fẹ́ ayé..." },
    introduction: {
      hook: "Ẹ̀yin ará, ẹ gbọ́ ọ̀rọ̀ yìí.",
      problem_statement: "Ọ̀pọ̀ ènìyàn ń dojú kọ ìbànújẹ.",
      thesis: "Ọlọrun kì í kọ ẹni tí ó wá sí ọ̀dọ̀ Rẹ̀.",
      estimated_minutes: 5,
    },
    background_context: {
      historical: "Àyíká ìtàn Bíbélì.",
      why_it_matters_today: "Ọ̀rọ̀ yìí ṣì ṣe pàtàkì lónìí.",
      estimated_minutes: 4,
    },
    main_points: [{
      number: 1,
      title: "Ìfẹ́ Ọlọrun",
      scripture: { reference: "John 3:16", text: "Ọlọrun fẹ́ ayé." },
      exposition: "Ọlọrun fi ìfẹ́ Rẹ̀ hàn.",
      illustration: "Àpẹẹrẹ ìfẹ́.",
      application: "Fi ìfẹ́ hàn sí ẹlòmíràn.",
      estimated_minutes: 7,
    }],
    supporting_verses: [],
    conclusion: {
      summary: "Ọlọrun fẹ́ wa.",
      call_to_action: "Gbé ìgbésẹ̀ ìgbàgbọ́.",
      closing_illustration: "Àpẹẹrẹ ìparí.",
      estimated_minutes: 3,
    },
    altar_call: "Ẹ wá sí ọ̀dọ̀ Ọlọrun.",
    closing_prayer: "Olúwa, ràn wá lọ́wọ́.",
    preacher_notes: ["Sọ̀rọ̀ pẹ̀lú ìfẹ́."],
    total_estimated_minutes: 20,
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

test("translation UI reports failures and keeps controls aligned with the language actually rendered", () => {
  const fs = require("node:fs");
  const html = fs.readFileSync("public/index.html", "utf8");
  assert.match(html, /Translation service returned HTTP/);
  assert.match(html, /pulpit_translation_v3_/);
  assert.match(html, /renderSermon\(translated \|\| sourceSermon, currentTimeMins, null, translated \? lang : 'en'\)/);
  assert.match(html, /renderSermon\(translated \|\| currentSermon, currentTimeMins, entry\.model, translated \? lang : 'en'\)/);
  assert.match(html, /const ui = UI_STRINGS\[renderedLang\] \|\| UI_STRINGS\.en/);
  assert.match(html, /renderedLang = lang \|\| 'en'/);
  assert.match(html, /isCompleteTranslatedSermon/);
});
test("Azure credential rejection falls back to Groq with a complete translation budget", async () => {
  let azureCalls = 0;
  let groqBody;
  global.fetch = async (url, options = {}) => {
    const address = String(url);
    if (address === "https://redis.test/") return redisMock()(address, options);
    if (address.startsWith("https://api.cognitive.microsofttranslator.com/")) {
      azureCalls++;
      return new Response(JSON.stringify({
        error: { code: 401001, message: "Credentials are missing or invalid." }
      }), { status: 401 });
    }
    assert.equal(address, "https://api.groq.com/openai/v1/chat/completions");
    groqBody = JSON.parse(options.body);
    return new Response(JSON.stringify({
      choices: [{ message: { content: JSON.stringify(translatedSermon()) } }],
      usage: { total_tokens: 3200, completion_tokens: 1800 }
    }));
  };

  const source = translatedSermon("Grace");
  source.theme_verse.text = "God so loved the world.";
  const response = await handler(event({
    ...translationRequest(),
    sermon: source
  }));

  assert.equal(response.statusCode, 200);
  const result = JSON.parse(response.body);
  assert.equal(result.model, "groq/openai/gpt-oss-120b");
  assert.equal(result.sermon.title, "Ore-ofe");
  assert.equal(azureCalls, 1);
  assert.equal(groqBody.model, "openai/gpt-oss-120b");
  assert.equal(groqBody.max_completion_tokens, 12000);
  assert.equal(groqBody.reasoning_effort, "low");
});

test("retired Groq fallback is replaced by GPT-OSS 20B when the primary model returns 404", async () => {
  process.env.AZURE_TRANSLATOR_KEY = "";
  const attemptedModels = [];
  global.fetch = async (url, options = {}) => {
    const address = String(url);
    if (address === "https://redis.test/") return redisMock()(address, options);
    assert.equal(address, "https://api.groq.com/openai/v1/chat/completions");
    const request = JSON.parse(options.body);
    attemptedModels.push(request.model);
    if (request.model === "openai/gpt-oss-120b") {
      return new Response(JSON.stringify({
        error: { message: "Model not found.", code: "model_not_found" }
      }), { status: 404 });
    }
    return new Response(JSON.stringify({
      choices: [{ message: { content: JSON.stringify(translatedSermon("Amin")) } }],
      usage: { total_tokens: 2500, completion_tokens: 1200 }
    }));
  };

  const source = translatedSermon("Grace");
  source.theme_verse.text = "God so loved the world.";
  const response = await handler(event({
    ...translationRequest(),
    sermon: source
  }));

  assert.equal(response.statusCode, 200);
  const result = JSON.parse(response.body);
  assert.equal(result.model, "groq/openai/gpt-oss-20b");
  assert.equal(result.sermon.title, "Amin");
  assert.deepEqual(attemptedModels, ["openai/gpt-oss-120b", "openai/gpt-oss-20b"]);
  assert.ok(!attemptedModels.includes("llama-3.3-70b-versatile"));
});
