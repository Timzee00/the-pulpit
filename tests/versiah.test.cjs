const {test,beforeEach,afterEach}=require('node:test');
const assert=require('node:assert/strict');
const access=require('../netlify/functions/_shared/access.mjs');
const {run:handler}=require('../netlify/functions/_shared/versiah.mjs');
const originalFetch=global.fetch;const originalEnv={...process.env};
const config={PUBLIC_SITE_URL:'https://pulpit.test',TURNSTILE_SITE_KEY:'test-site',TURNSTILE_SECRET_KEY:'test-secret',UPSTASH_REDIS_REST_URL:'https://redis.test',UPSTASH_REDIS_REST_TOKEN:'test-token',SESSION_SIGNING_SECRET:'a'.repeat(64),GROQ_API_KEY:'test-key'};
beforeEach(()=>Object.assign(process.env,config));afterEach(()=>{global.fetch=originalFetch;for(const k of Object.keys(process.env))if(!(k in originalEnv))delete process.env[k];Object.assign(process.env,originalEnv);});
const event=(body,method='POST',verified=true)=>{const e={httpMethod:method,body:JSON.stringify(body),trustedIp:'127.0.0.1',headers:{'content-type':'application/json',origin:'https://pulpit.test'}};if(verified)e.headers.cookie=access.issueSession(e).split(';')[0];return e;};
const decode=r=>JSON.parse(r.body);const model=data=>new Response(JSON.stringify({choices:[{message:{content:JSON.stringify(data)}}]}));
function mock(answer={answer:'A grounded answer.',reflection:'Reflect.',prayer:'A prayer.',note:'',citations:[1],plan:[]},refs=[{reference:'John 3:16'}]){let modelCalls=0;const urls=[];global.fetch=async(url,opts)=>{urls.push(url);if(url==='https://redis.test/'){const cmd=JSON.parse(opts.body);return new Response(JSON.stringify({result:cmd[0]==='GET'?null:cmd[0]==='SET'?'OK':1}));}if(url.startsWith('https://bible-api.com/'))return new Response(JSON.stringify({translation_id:'web',reference:'John 3:16',verses:[{chapter:3,verse:16,text:'Verified verse text.'}]}));assert.equal(opts.headers.authorization,'Bearer test-key');const prompt=JSON.parse(opts.body).messages[1].content;if(++modelCalls===1)return model({references:refs});assert.ok(refs.length===0||prompt.includes('Verified verse text.'));return model(answer);};return urls;}
test('rejects invalid methods, JSON, types and oversized messages',async()=>{assert.equal((await handler(event({},'GET'))).statusCode,405);assert.equal((await handler({...event({}),body:'{'})).statusCode,400);for(const b of [null,[],{}, {message:42},{message:'x'.repeat(2601)}])assert.equal((await handler(event(b))).statusCode,400);assert.equal((await handler(event({message:'x'.repeat(25000)}))).statusCode,413);});
test('urgent support works with all provider and access services unavailable',async()=>{global.fetch=()=>{throw Error('must not call upstream');};const r=await handler(event({message:'I want to kill myself'},'POST',false));assert.equal(r.statusCode,200);assert.equal(decode(r).safety,true);assert.match(decode(r).answer,/emergency/);});
test('unauthenticated direct requests cannot spend provider quota',async()=>{global.fetch=()=>{throw Error('no upstream expected');};const r=await handler(event({message:'Explain John'},'POST',false));assert.equal(r.statusCode,401);});
test('verified request returns WEB and known citation IDs',async()=>{const urls=mock();const r=await handler(event({message:'Explain John 3:16'}));assert.equal(r.statusCode,200);assert.deepEqual(decode(r).citations,['John 3:16']);assert.equal(decode(r).scriptures[0].verses[0].text,'Verified verse text.');assert.equal(urls.filter(u=>u.includes('groq.com')).length,2);});
test('empty routing does not request unrelated Scripture',async()=>{const urls=mock({answer:'Scripture does not directly answer this question.',citations:[],plan:[]},[]);const r=await handler(event({message:'Which phone should I buy?'}));assert.equal(r.statusCode,200);assert.deepEqual(decode(r).scriptures,[]);assert.ok(!urls.some(u=>u.includes('bible-api.com')));});
test('unknown citations and invented direct quotes are rejected',async()=>{for(const answer of [{answer:'A response.',citations:[99]},{answer:'Jesus said “this is invented”.',citations:[1]},{answer:'See Fiction 5:9.',citations:[1]}]){mock(answer);assert.equal((await handler(event({message:'Explain John'}))).statusCode,502);}});
test('study plans use only verified evidence and consecutive days',async()=>{mock({answer:'Study this passage.',citations:[1],plan:[{day:1,focus:'Reflect on grace.',citations:[1]}]});const r=await handler(event({message:'Give me a study plan.',mode:'study'}));assert.equal(r.statusCode,200);assert.deepEqual(decode(r).plan[0].references,['John 3:16']);mock({answer:'Study.',citations:[1],plan:[{day:1,focus:'Reflect.',citations:[4]}]});assert.equal((await handler(event({message:'Study'}))).statusCode,502);});
test('modern Netlify Request/Response entry point is executable',async()=>{mock();const {default:fn}=await import('../netlify/functions/versiah.mjs');const e=event({message:'Explain John'});const r=await fn(new Request('https://pulpit.test/api/versiah',{method:'POST',headers:e.headers,body:e.body}),{ip:e.trustedIp});assert.ok(r instanceof Response);assert.equal(r.status,200);});
test('shared quota denial and Redis outage fail closed',async()=>{for(const outage of [false,true]){global.fetch=async()=>{if(outage)throw Error('outage');return new Response(JSON.stringify({result:0}));};const r=await handler(event({message:'Explain John'}));assert.equal(r.statusCode,outage?503:429);}});
test('Origin, body format and tampered or differently-bound guest cookies are rejected',async()=>{const e=event({message:'Explain John'});assert.equal((await access.protect({...e,headers:{...e.headers,origin:'https://other.test'}})).statusCode,403);assert.equal((await access.protect({...e,headers:{...e.headers,'content-type':'text/plain'}})).statusCode,415);assert.equal(access.validSession({...e,trustedIp:'127.0.0.2'}),true);assert.equal(access.validSession({...e,headers:{...e.headers,cookie:e.headers.cookie+'x'}}),false);});
test('session validates Turnstile hostname against the exact allowed request origin',async()=>{
 const {default:fn}=await import('../netlify/functions/session.mjs');
 const cases=[
  {origin:'https://pulpit.test',hostname:'pulpit.test',expected:200},
  {origin:'https://deploy-preview-4--the-pulpit.netlify.app',hostname:'deploy-preview-4--the-pulpit.netlify.app',expected:200},
  {origin:'https://deploy-preview-4--the-pulpit.netlify.app',hostname:'pulpit.test',expected:403},
  {origin:'https://other.test',hostname:'other.test',expected:403}
 ];
 for(const item of cases){
  global.fetch=async(url)=>new Response(JSON.stringify(
   url.startsWith('https://redis.test')?{result:1}:{success:true,hostname:item.hostname,action:'pulpit_access'}
  ));
  const headers={'content-type':'application/json',origin:item.origin};
  const r=await fn(new Request(item.origin+'/api/session',{method:'POST',headers,body:JSON.stringify({token:'single-use'})}),{ip:'127.0.0.1'});
  assert.equal(r.status,item.expected,item.origin+' / '+item.hostname);
  if(item.expected===200)assert.match(r.headers.get('set-cookie'),/HttpOnly; Secure; SameSite=Strict/);
 }
});
test('health distinguishes incomplete configuration from live dependency verification',async()=>{const {run:health}=require('../netlify/functions/_shared/health.mjs');let r=await health({httpMethod:'GET'});assert.equal(r.statusCode,200);assert.equal(decode(r).liveProvidersVerified,false);delete process.env.SESSION_SIGNING_SECRET;r=await health({httpMethod:'GET'});assert.equal(r.statusCode,503);assert.ok(decode(r).missing.includes('SESSION_SIGNING_SECRET'));});
test('all paid API entry points enforce verified access before upstream calls',async()=>{global.fetch=()=>{throw Error('No upstream allowed');};for(const [name,method,body] of [['generate-sermon','POST',{title:'Grace'}],['text-to-speech','POST',{text:'Grace',lang:'yo'}],['pedia-research','GET',null]]){const {default:fn}=await import(`../netlify/functions/${name}.mjs`);const request=new Request('https://pulpit.test/api/'+name+'?q=grace',{method,headers:{'content-type':'application/json'},...(method==='POST'?{body:JSON.stringify(body)}:{})});const r=await fn(request,{ip:'127.0.0.1'});assert.equal(r.status,401,name);}});
test('optional copyrighted Bible lookup is disabled unless permissions confirmed',async()=>{global.fetch=()=>{throw Error('No upstream allowed');};const {default:fn}=await import('../netlify/functions/bible.mjs');const r=await fn(new Request('https://pulpit.test/api/bible?action=bibles'),{ip:'127.0.0.1'});assert.equal(r.status,200);const data=await r.json();assert.equal(data.disabled,true);assert.deepEqual(data.languages,{yo:[],ha:[],ig:[]});});
test('audio adapter decodes binary responses and handles no-content replies',()=>{const r=access.web({statusCode:200,isBase64Encoded:true,body:Buffer.from('audio').toString('base64'),headers:{'content-type':'audio/mpeg'}});assert.equal(r.headers.get('content-type'),'audio/mpeg');assert.ok(access.web({statusCode:204,body:'',headers:{}}) instanceof Response);return r.text().then(s=>assert.equal(s,'audio'));});
test('cached Scripture avoids the hobby API and shared allowance can stop upstream misses',async()=>{const {passage}=require('../netlify/functions/_shared/scripture.mjs');let count=0;global.fetch=async(url,opts)=>{count++;assert.equal(url,'https://redis.test/');return new Response(JSON.stringify({result:JSON.stringify({reference:'John 3:16',verses:[{verse:16,text:'Cached.'}]})}));};assert.equal((await passage('John 3:16',Date.now()+10000)).verses[0].text,'Cached.');assert.equal(count,1);global.fetch=async(url,opts)=>{assert.equal(url,'https://redis.test/');const cmd=JSON.parse(opts.body);return new Response(JSON.stringify({result:cmd[0]==='GET'?null:0}));};assert.equal(await passage('John 3:16',Date.now()+10000),null);});

test('historical context questions retrieve Pulpitpedia sources and cite them separately from Scripture', async () => {
  let modelCalls = 0;
  const requests = [];
  global.fetch = async (url, opts = {}) => {
    const address = String(url);
    requests.push(address);
    if (address === 'https://redis.test/') {
      const command = JSON.parse(opts.body);
      return new Response(JSON.stringify({
        result: command[0] === 'GET' ? null : command[0] === 'SET' ? 'OK' : 1
      }));
    }
    if (address.startsWith('https://bible-api.com/')) {
      return new Response(JSON.stringify({
        translation_id: 'web',
        reference: 'Acts 17:22',
        verses: [{chapter: 17, verse: 22, text: 'Verified Scripture text.'}]
      }));
    }
    if (address.startsWith('https://api.openalex.org/works')) {
      return new Response(JSON.stringify({results: [{
        id: 'https://openalex.org/W123',
        title: 'Athens in the Roman period',
        publication_year: 2018,
        cited_by_count: 20,
        primary_location: {source: {display_name: 'Journal of Ancient History'}},
        authorships: [{author: {display_name: 'A. Researcher'}}],
        abstract_inverted_index: {Athens: [0], "was": [1], "a": [2], "Roman": [3], "city": [4]}
      }]}));
    }
    if (address.startsWith('https://api.crossref.org/works')) {
      return new Response(JSON.stringify({message: {items: [{
        DOI: '10.1234/athens.2020',
        title: ['Paul and the city of Athens'],
        author: [{given: 'B.', family: 'Scholar'}],
        published: {'date-parts': [[2020]]},
        publisher: 'Academic Press',
        abstract: '<jats:p>Study of Athens in the first century.</jats:p>'
      }]}}));
    }
    if (address.startsWith('https://www.loc.gov/search/')) {
      return new Response(JSON.stringify({results: [{
        title: 'Athens historical collection',
        description: ['Archival record about Athens'],
        id: 'https://www.loc.gov/item/123/'
      }]}));
    }
    if (address.startsWith('https://archive.org/advancedsearch.php')) {
      return new Response(JSON.stringify({response: {docs: [{
        identifier: 'athens-archive',
        title: 'Athens archive collection',
        description: 'Digitized archival materials about Athens'
      }]}}));
    }
    if (address.startsWith('https://en.wikipedia.org/w/api.php')) {
      return new Response(JSON.stringify({query: {search: [{
        title: 'Athens',
        snippet: 'An ancient Greek city and later Roman provincial centre.'
      }]}}));
    }
    assert.equal(opts.headers.authorization, 'Bearer test-key');
    const prompt = JSON.parse(opts.body).messages[1].content;
    modelCalls++;
    if (modelCalls === 1) return model({
      references: [{reference: 'Acts 17:22'}],
      research: {needed: true, query: 'Athens in the first century Roman context'}
    });
    assert.match(prompt, /EXTERNAL PULPITPEDIA RESEARCH LEADS/);
    assert.match(prompt, /Athens in the Roman period/);
    return model({
      answer: 'Athens was a significant city in the Roman world.',
      reflection: 'Consider the setting.',
      prayer: '',
      note: '',
      citations: [1],
      researchCitations: [1],
      plan: []
    });
  };

  const response = await handler(event({message: 'What was Athens like when Paul visited it?'}));
  assert.equal(response.statusCode, 200);
  const result = decode(response);
  assert.deepEqual(result.citations, ['Acts 17:22']);
  assert.equal(result.researchStatus, 'sources_found');
  assert.ok(result.researchSources.length >= 1);
  assert.equal(result.researchSources[0].title, 'Athens in the Roman period');
  assert.match(result.researchSources[0].url, /^https:\/\//);
  assert.ok(requests.some(url => url.startsWith('https://api.openalex.org/works')));
  assert.ok(requests.some(url => url.startsWith('https://api.crossref.org/works')));
});

test('guest verification session remains valid for twelve hours without IP pinning',()=>{
  const e=event({message:'Check session'});
  const info=access.sessionInfo(e);
  assert.equal(info.version,2);
  assert.ok(info.expiresAt>Date.now()+11*60*60*1000);
  assert.equal(access.validSession({...e,trustedIp:'203.0.113.19'}),true);
});

test('GET /api/session reports a valid cookie without calling Turnstile again',async()=>{
  const {default:fn}=await import('../netlify/functions/session.mjs');
  const e=event({},'GET');
  global.fetch=()=>{throw Error('Session status must not call an upstream service');};
  const response=await fn(new Request('https://pulpit.test/api/session',{
    method:'GET',
    headers:e.headers
  }),{ip:e.trustedIp});
  assert.equal(response.status,200);
  const body=await response.json();
  assert.equal(body.valid,true);
  assert.ok(body.expiresAt>Date.now()+11*60*60*1000);
});
