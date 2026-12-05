(() => {
 'use strict';

 const originalFetch=window.fetch.bind(window);
 let verifiedUntil=0;
 let pending=null;
 let settings=null;
 let turnstileScriptPromise=null;

 async function config(){
  if(!settings){
   const response=await originalFetch('/api/health',{cache:'no-store',credentials:'same-origin'});
   settings=await response.json();
  }
  if(!settings.ok)throw new Error('AI access is not configured yet. Open Setup check for details.');
  return settings;
 }

 async function existingSession(){
  try{
   const response=await originalFetch('/api/session',{
    method:'GET',
    cache:'no-store',
    credentials:'same-origin',
    headers:{accept:'application/json'}
   });
   if(!response.ok)return null;
   const status=await response.json();
   if(status.valid===true && Number.isFinite(status.expiresAt) && status.expiresAt>Date.now()+15000){
    return status;
   }
  }catch{}
  return null;
 }

 function loadTurnstile(){
  if(window.turnstile)return Promise.resolve();
  if(turnstileScriptPromise)return turnstileScriptPromise;

  turnstileScriptPromise=new Promise((resolve,reject)=>{
   let script=document.querySelector('script[data-pulpit-turnstile]');
   const onLoad=()=>window.turnstile?resolve():reject(new Error('Verification could not initialize.'));
   const onError=()=>reject(new Error('Verification could not load. Check your connection and retry.'));

   if(script){
    script.addEventListener('load',onLoad,{once:true});
    script.addEventListener('error',onError,{once:true});
    return;
   }

   script=document.createElement('script');
   script.src='https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
   script.async=true;
   script.defer=true;
   script.dataset.pulpitTurnstile='true';
   script.addEventListener('load',onLoad,{once:true});
   script.addEventListener('error',onError,{once:true});
   document.head.appendChild(script);
  }).catch(error=>{
   turnstileScriptPromise=null;
   throw error;
  });

  return turnstileScriptPromise;
 }

 async function runTurnstile(cfg){
  await loadTurnstile();

  // Keep the verification panel inside the visible viewport, above the
  // mobile safe area and browser controls, rather than at the top edge.
  const panel=document.createElement('section');
  panel.setAttribute('role','status');
  panel.setAttribute('aria-label','Security verification');
  panel.style.cssText='position:fixed;left:50%;bottom:calc(16px + env(safe-area-inset-bottom));transform:translateX(-50%);z-index:2147483000;width:min(360px,calc(100vw - 24px));box-sizing:border-box;padding:12px 14px 10px;background:#fff;color:#202124;border:1px solid rgba(0,0,0,.14);border-radius:14px;box-shadow:0 8px 28px rgba(0,0,0,.24);display:grid;justify-items:center;gap:8px;text-align:center;';
  const heading=document.createElement('strong');
  heading.textContent='Security check';
  heading.style.cssText='font:600 15px/1.3 Arial,sans-serif;';
  const message=document.createElement('span');
  message.textContent='Checking your browser. Complete the check below if asked.';
  message.style.cssText='font:13px/1.4 Arial,sans-serif;';
  const host=document.createElement('div');
  host.setAttribute('aria-label','Human verification challenge');
  host.style.cssText='width:100%;display:flex;justify-content:center;align-items:center;min-height:65px;';
  panel.append(heading,message,host);
  document.body.appendChild(panel);

  await new Promise((resolve,reject)=>{
   let widget;
   let finished=false;
   const timer=setTimeout(()=>done(new Error('Verification timed out. Please try again.')),90000);

   function done(error){
    if(finished)return;
    finished=true;
    clearTimeout(timer);
    if(widget!==undefined && window.turnstile){
     try{window.turnstile.remove(widget);}catch{}
    }
    panel.remove();
    error?reject(error):resolve();
   }

   try{
    widget=window.turnstile.render(host,{
     sitekey:cfg.turnstileSiteKey,
     action:'pulpit_access',
     theme:'auto',
     appearance:'interaction-only',
     size:window.matchMedia('(max-width: 420px)').matches?'compact':'normal',
     callback:async token=>{
      try{
       const response=await originalFetch('/api/session',{
        method:'POST',
        credentials:'same-origin',
        headers:{'content-type':'application/json'},
        body:JSON.stringify({token}),
        signal:AbortSignal.timeout(15000)
       });
       const data=await response.json().catch(()=>({}));
       if(!response.ok || data.valid!==true || !Number.isFinite(data.expiresAt)){
        throw new Error(data.error||'Verification failed. Please retry.');
       }
       verifiedUntil=Math.max(Date.now(),data.expiresAt-60000);
       done();
      }catch(error){done(error);}
     },
     'error-callback':()=>done(new Error('Verification could not complete. Check your connection and retry.')),
     'expired-callback':()=>done(new Error('Verification expired. Please retry.'))
    });
   }catch(error){done(error);}
  });
 }

 async function verify(){
  if(verifiedUntil>Date.now())return;
  if(pending)return pending;

  pending=(async()=>{
   // Check the HttpOnly cookie first. This preserves a valid verification when
   // the visitor refreshes, opens another page, or returns in the same browser.
   const current=await existingSession();
   if(current){
    verifiedUntil=Math.max(Date.now(),current.expiresAt-60000);
    return;
   }

   const cfg=await config();
   await runTurnstile(cfg);
  })();

  try{await pending;}
  finally{pending=null;}
 }

 window.fetch=async(input,options={})=>{
  const url=new URL(typeof input==='string'?input:input.url,location.href);
  const protectedNames=['versiah','generate-sermon','text-to-speech','pedia-research','bible'];
  const name=url.pathname.split('/').pop();
  const guarded=url.origin===location.origin &&
   (url.pathname.startsWith('/api/')||url.pathname.startsWith('/.netlify/functions/')) &&
   protectedNames.includes(name);

  if(!guarded)return originalFetch(input,options);
  if(name==='session')return originalFetch(input,options);

  if(name==='bible'){
   const response=await originalFetch('/api/health',{cache:'no-store'});
   const cfg=await response.json();
   if(!cfg.features?.licensedBibles)return originalFetch(input,options);
  }

  await verify();
  let response=await originalFetch(input,options);
  if(response.status===401){
   verifiedUntil=0;
   await verify();
   response=await originalFetch(input,options);
  }
  return response;
 };

 document.addEventListener('DOMContentLoaded',()=>{
  const footer=document.createElement('p');
  footer.style.cssText='text-align:center;font:13px/1.6 Arial;padding:18px;color:#c9a84c';
  footer.innerHTML='<a href="/privacy.html" style="color:inherit">Privacy & AI limits</a> · <a href="/setup.html" style="color:inherit">Setup check</a>';
  document.body.appendChild(footer);
 });
})();
