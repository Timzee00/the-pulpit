const {test,afterEach}=require("node:test");
const assert=require("node:assert/strict");
const {discoverSources,synthesize}=require("../netlify/functions/_shared/pedia-research.mjs");
const originalFetch=global.fetch;
const originalEnv={...process.env};

afterEach(()=>{
  global.fetch=originalFetch;
  for(const key of Object.keys(process.env)) if(!(key in originalEnv)) delete process.env[key];
  Object.assign(process.env,originalEnv);
});

test("Pulpitpedia discovery mixes scholarly metadata and archival reference indexes",async()=>{
  const requests=[];
  global.fetch=async url=>{
    const address=String(url);
    requests.push(address);
    if(address.startsWith("https://api.openalex.org/works")){
      return new Response(JSON.stringify({results:[{
        id:"https://openalex.org/W100",
        title:"Early Christian history",
        publication_year:2022,
        cited_by_count:30,
        primary_location:{source:{display_name:"History Journal"}},
        authorships:[{author:{display_name:"A. Historian"}}],
        abstract_inverted_index:{Early:[0],Christian:[1],history:[2],involved:[3],many:[4],communities:[5]}
      }]}));
    }
    if(address.startsWith("https://api.crossref.org/works")){
      return new Response(JSON.stringify({message:{items:[{
        DOI:"10.5678/church.history",
        title:["Church history in late antiquity"],
        author:[{given:"B.",family:"Scholar"}],
        published:{"date-parts":[[2021]]},
        publisher:"Academic Press",
        abstract:"<jats:p>Historical study of early church communities.</jats:p>"
      }]}}));
    }
    if(address.startsWith("https://www.loc.gov/search/")){
      return new Response(JSON.stringify({results:[{
        title:"Church history archival collection",
        description:["Archival item on early Christianity"],
        id:"https://www.loc.gov/item/100/"
      }]}));
    }
    if(address.startsWith("https://archive.org/advancedsearch.php")){
      return new Response(JSON.stringify({response:{docs:[{
        identifier:"early-church-archive",
        title:"Early church digitized sources",
        description:"Historical source collection"
      }]}}));
    }
    if(address.startsWith("https://en.wikipedia.org/w/api.php")){
      return new Response(JSON.stringify({query:{search:[{
        title:"Early Christianity",
        snippet:"Overview of early Christianity"
      }]}}));
    }
    throw new Error("Unexpected source host: "+address);
  };

  const sources=await discoverSources("early church history",10,1000);
  assert.ok(sources.length >= 5);
  assert.equal(sources[0].type,"Scholarly work metadata");
  assert.equal(sources[0].year,2022);
  assert.match(sources[0].description,/Early Christian history/);
  assert.ok(sources.some(s=>s.type==="Scholarly publication metadata"));
  assert.ok(sources.some(s=>s.type==="Library / archival record"));
  assert.ok(sources.some(s=>s.type==="Digital library record"));
  assert.ok(sources.some(s=>s.publisher==="Wikimedia / Wikipedia"));
  assert.ok(sources.some(s=>s.type==="Curated Pulpitpedia entry"));
  assert.ok(requests.some(url=>url.startsWith("https://api.openalex.org/works")));
  assert.ok(requests.some(url=>url.startsWith("https://api.crossref.org/works")));
});

test("Pulpitpedia prefers Groq synthesis when configured",async()=>{
  process.env.GROQ_API_KEY="groq-test";
  process.env.OPENROUTER_API_KEY="router-test";
  process.env.PULPITPEDIA_GROQ_MODEL="openai/gpt-oss-120b";
  let calls=0;
  global.fetch=async(url,options)=>{
    calls++;
    assert.equal(String(url),"https://api.groq.com/openai/v1/chat/completions");
    assert.equal(options.headers.Authorization,"Bearer groq-test");
    return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({
      summary:"A source-supported summary.",
      distinctions:[],
      caution:"Check the original publication.",
      sourceCitations:[1]
    })}}]}));
  };
  const answer=await synthesize("Early church history",[{
    title:"A scholarly work",
    publisher:"History Journal",
    type:"Scholarly work metadata",
    url:"https://openalex.org/W1",
    description:"Abstract about early church history."
  }]);
  assert.equal(calls,1);
  assert.equal(answer.model,"Groq/openai/gpt-oss-120b");
  assert.deepEqual(answer.sourceCitations,[1]);
});

test("Pulpitpedia falls back to OpenRouter when Groq synthesis fails",async()=>{
  process.env.GROQ_API_KEY="groq-test";
  process.env.OPENROUTER_API_KEY="router-test";
  process.env.PULPITPEDIA_RESEARCH_MODEL="openrouter/free";
  const calls=[];
  global.fetch=async(url,options)=>{
    calls.push(String(url));
    if(String(url).includes("groq.com")) return new Response("unavailable",{status:503});
    assert.equal(options.headers.Authorization,"Bearer router-test");
    return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({
      summary:"A fallback source-supported summary.",
      distinctions:[],
      caution:"Check the original publication.",
      sourceCitations:[1]
    })}}]}));
  };
  const answer=await synthesize("Early church history",[{
    title:"A scholarly work",
    publisher:"History Journal",
    type:"Scholarly work metadata",
    url:"https://openalex.org/W1",
    description:"Abstract about early church history."
  }]);
  assert.deepEqual(calls,[
    "https://api.groq.com/openai/v1/chat/completions",
    "https://openrouter.ai/api/v1/chat/completions"
  ]);
  assert.equal(answer.model,"OpenRouter/openrouter/free");
  assert.deepEqual(answer.sourceCitations,[1]);
});
