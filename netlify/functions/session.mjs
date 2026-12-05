import access from './_shared/access.mjs';

export default async function(req,context) {
 if(!['GET','POST'].includes(req.method)) {
  return access.web(access.reply(405,{error:'Method not allowed.'},{allow:'GET, POST'}));
 }

 let event;
 try{event=await access.toEvent(req,context,4096);}
 catch{return access.web(access.reply(413,{error:'Request too large.'}));}

 // A cheap read-only check lets the browser reuse an existing signed cookie
 // after refresh/reopen without running Turnstile again.
 if(req.method==='GET') {
  const info=access.sessionInfo(event);
  return access.web(access.reply(200,{
   valid:Boolean(info),
   expiresAt:info?.expiresAt||null
  }));
 }

 const denied=await access.protect(event,{session:true,maxBytes:4096});
 if(denied)return access.web(denied);

 let body;
 try{body=JSON.parse(event.body);}
 catch{return access.web(access.reply(400,{error:'Invalid JSON.'}));}
 if(!body || typeof body.token!=='string' || body.token.length>2048) {
  return access.web(access.reply(400,{error:'Verification token required.'}));
 }

 try {
  const verified=await access.timedJson(
   'https://challenges.cloudflare.com/turnstile/v0/siteverify',
   {
    method:'POST',
    headers:{'content-type':'application/json'},
    body:JSON.stringify({
     secret:access.env('TURNSTILE_SECRET_KEY'),
     response:body.token,
     remoteip:event.trustedIp
    })
   }
  );
  const requestOrigin=event.headers?.origin||'';
  let expectedHostname='';
  try{expectedHostname=new URL(requestOrigin).hostname;}catch{}
  if(!verified.success || !expectedHostname || !access.originAllowed(requestOrigin) || verified.hostname!==expectedHostname || verified.action!=='pulpit_access') {
   return access.web(access.reply(403,{error:'Verification expired or failed. Please try again.'}));
  }
  const expiresAt=Date.now()+access.SESSION_TTL_MS;
  return access.web(access.reply(200,{ok:true,valid:true,expiresAt},{
   'set-cookie':access.issueSession()
  }));
 } catch {
  return access.web(access.reply(503,{error:'Verification service unavailable. Please try later.'}));
 }
}
