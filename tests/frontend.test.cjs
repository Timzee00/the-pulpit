const {test}=require('node:test');const assert=require('node:assert/strict');const vm=require('node:vm');const fs=require('node:fs');
function ui(saved){const elements=new Map();const store=new Map(Object.entries(saved||{}));function el(id){if(!elements.has(id))elements.set(id,{id,value:'',textContent:'',innerHTML:'',disabled:false,checked:false,classList:{toggle(){}},setAttribute(){},addEventListener(){},querySelectorAll(){return[];},appendChild(child){elements.set(child.id,child);},remove(){elements.delete(this.id);},focus(){}});return elements.get(id);}const html=fs.readFileSync('public/versiah.html','utf8');const code=[...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map(m=>m[1]).join('\n');const ctx={document:{getElementById:el,querySelectorAll(){return[];},createElement(){return el('dynamic');},body:{scrollHeight:0}},localStorage:{getItem:k=>store.get(k)||null,setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k)},location:{search:''},window:{scrollTo(){}},confirm:()=>true,setTimeout,clearTimeout,AbortController,URLSearchParams,Blob,URL,fetch:async()=>new Response('{}',{status:503})};vm.createContext(ctx);vm.runInContext(code,ctx);return {ctx,el,store,eval:code=>vm.runInContext(code,ctx)};}
test('failed requests preserve the draft and do not save conversation without opt-in',async()=>{const page=ui();page.el('message').value='Help me pray';await page.eval('sendMessage()');assert.equal(page.el('message').value,'Help me pray');assert.equal(page.eval('state.messages.length'),0);assert.equal(page.store.has('pulpit_versiah_conversation_v1'),false);});
test('clearing cannot race an active reply',async()=>{const page=ui();let finish;page.ctx.fetch=()=>new Promise(resolve=>finish=resolve);page.el('message').value='Help me pray';const request=page.eval('sendMessage()');page.eval('newConversation()');assert.equal(page.eval('state.messages.length'),1);assert.equal(page.el('clearBtn').disabled,true);finish(new Response(JSON.stringify({answer:'A response.',scriptures:[]})));await request;assert.equal(page.eval('state.messages.length'),2);page.eval('newConversation()');assert.equal(page.eval('state.messages.length'),0);});
test('saved malformed passage data does not crash startup; saving off erases saved history',()=>{const page=ui({pulpit_versiah_settings_v1:JSON.stringify({remember:true}),pulpit_versiah_conversation_v1:JSON.stringify([{role:'assistant',text:'Hello',data:{scriptures:[null,{reference:'John',verses:[null]}],plan:[null]}}])});assert.equal(page.eval('state.messages.length'),1);page.eval('state.remember=false;saveState()');assert.equal(page.store.has('pulpit_versiah_conversation_v1'),false);});
test('message text is escaped before insertion',()=>{const page=ui();page.eval('state.messages=[{role:"user",text:"<script>bad</script>"}];renderMessages()');assert.ok(page.el('conversation').innerHTML.includes('&lt;script&gt;'));assert.ok(!page.el('conversation').innerHTML.includes('<script>'));});
test('widget links to the whole site and refuses executable URL schemes',()=>{const code=fs.readFileSync('public/versiah-widget.js','utf8');for(const override of [null,'javascript:alert(1)']){const root={innerHTML:''};const target={attachShadow:()=>root};const script={src:'https://pulpit.test/versiah-widget.js',getAttribute:n=>n==='data-target'?'#feature':n==='data-url'?override:null};const ctx={document:{currentScript:script,querySelector:()=>target},URL};vm.createContext(ctx);vm.runInContext(code,ctx);if(override)assert.equal(root.innerHTML,'');else{assert.match(root.innerHTML,/https:\/\/pulpit.test\/\?source=featured/);assert.match(root.innerHTML,/Explore The Pulpit/);}}});

test('Versiah assistant replies expose read-aloud controls',()=>{
  const page=ui();
  page.eval('state.messages=[{role:"assistant",text:"A grounded answer.",language:"en",data:{answer:"A grounded answer."}}];renderMessages()');
  assert.match(page.el('conversation').innerHTML,/data-speech-action="toggle"/);
  assert.match(page.el('conversation').innerHTML,/Read aloud/);
});

test('Versiah speech text includes the answer, reflection, prayer and retrieved verses',()=>{
  const page=ui();
  const spoken=page.eval('buildSpeechText({role:"assistant",text:"Answer",language:"en",data:{answer:"Answer",reflection:"Reflect on grace.",prayer:"Lord, help me.",scriptures:[{reference:"John 3:16",verses:[{text:"For God so loved the world."}]}]}})');
  assert.match(spoken,/Answer/);
  assert.match(spoken,/Reflect on grace/);
  assert.match(spoken,/Lord, help me/);
  assert.match(spoken,/John 3:16/);
  assert.match(spoken,/For God so loved the world/);
});

test('Versiah speech chunking normalizes line breaks and keeps all words',()=>{
  const page=ui();
  const chunks=page.eval('splitSpeechText("alpha\\n\\nbeta gamma",10)');
  assert.equal(chunks.join(" "), "alpha beta gamma");
  assert.ok(chunks.every(chunk=>chunk.length<=10));
});

test('Versiah attempts ElevenLabs before falling back to device speech',()=>{
  const page=ui();
  const source=require('node:fs').readFileSync('public/versiah.html','utf8');
  const remote=source.indexOf('await startRemoteSpeech(text, languageBase, runId)');
  const fallback=source.indexOf('ElevenLabs unavailable. Switching to your phone');
  assert.ok(remote >= 0 && fallback > remote);
});

test('Versiah displays Pulpitpedia sources separately from Scripture passages',()=>{
  const page=ui();
  page.eval('state.messages=[{role:"assistant",text:"Historical context.",language:"en",data:{answer:"Historical context.",researchStatus:"sources_found",researchSources:[{title:"Athens in the Roman period",description:"A scholarly source description.",publisher:"History Journal",authors:"A. Researcher",year:2018,type:"Scholarly work metadata",url:"https://example.org/athens"}],scriptures:[{reference:"Acts 17:22",verses:[{verse:22,text:"Verified text."}]}]}}];renderMessages()');
  const html=page.el('conversation').innerHTML;
  assert.match(html,/Pulpitpedia research context/);
  assert.match(html,/Athens in the Roman period/);
  assert.match(html,/History Journal/);
  assert.match(html,/2018/);
  assert.match(html,/https:\\/\\/example\\.org\\/athens/);
  assert.match(html,/not Bible passages/);
  assert.match(html,/Acts 17:22/);
});
