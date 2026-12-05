const {test,afterEach}=require("node:test");
const assert=require("node:assert/strict");
const {discoverSources}=require("../netlify/functions/_shared/pedia-research.mjs");
const originalFetch=global.fetch;

afterEach(()=>{global.fetch=originalFetch;});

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

  const sources=await discoverSources("early church history",5,1000);
  assert.equal(sources.length,5);
  assert.equal(sources[0].type,"Scholarly work metadata");
  assert.equal(sources[0].year,2022);
  assert.match(sources[0].description,/Early Christian history/);
  assert.ok(sources.some(s=>s.type==="Scholarly publication metadata"));
  assert.ok(sources.some(s=>s.type==="Library / archival record"));
  assert.ok(sources.some(s=>s.type==="Digital library record"));
  assert.ok(sources.some(s=>s.publisher==="Wikimedia / Wikipedia"));
  assert.ok(requests.some(url=>url.startsWith("https://api.openalex.org/works")));
  assert.ok(requests.some(url=>url.startsWith("https://api.crossref.org/works")));
});
