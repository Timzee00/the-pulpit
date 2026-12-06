const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");

test("main Pulpit sermon reader attempts ElevenLabs before device speech",()=>{
  const html=fs.readFileSync("public/index.html","utf8");
  const start=html.indexOf("function startReading()");
  const end=html.indexOf("function getAudioEl()",start);
  const startBlock=html.slice(start,end);
  assert.ok(start>=0&&end>start);
  assert.match(startBlock,/speechBackend = 'elevenlabs'/);
  assert.match(startBlock,/playNextElevenLabsChunk\(\)/);
  assert.doesNotMatch(startBlock,/if \(currentLang === 'en'\)/);
});

test("main Pulpit uses the phone voice only after ElevenLabs fails",()=>{
  const html=fs.readFileSync("public/index.html","utf8");
  const start=html.indexOf("async function playNextElevenLabsChunk");
  const end=html.indexOf("function speakNextChunk",start);
  const block=html.slice(start,end);
  assert.match(block,/fetch\('\/api\/text-to-speech'/);
  assert.match(block,/switchToPhoneVoice\(err, runId\)/);
  assert.ok(block.indexOf("fetch('/api/text-to-speech'") < block.indexOf("switchToPhoneVoice(err, runId)"));
});

test("main Pulpit read-aloud ignores stale voice requests after Stop",()=>{
  const html=fs.readFileSync("public/index.html","utf8");
  assert.match(html,/let speechRunId\s*=\s*0/);
  assert.match(html,/if \(runId !== speechRunId \|\| speechBackend !== 'elevenlabs'/);
  assert.match(html,/function stopReading\(\) \{\s*speechRunId\+\+/);
});
