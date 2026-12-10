'use strict';
// Root reads the protected key once. No socket is opened before dropping UID.
const fs=require('node:fs'),http=require('node:http'),crypto=require('node:crypto');
const digest=value=>crypto.createHash('sha256').update(value).digest();
function protectedFile(file){
  const st=fs.lstatSync(file);
  if(!st.isFile()||st.uid!==0||(st.mode&0o077))throw Error('Unprotected gateway input');
  return fs.readFileSync(file);
}
function createGateway(config,key){
  if(key.length<12||key.length>4096||/[\x00-\x20\x7f]/.test(key.toString()))throw Error('Invalid administrator key');
  const keyHash=digest(key);key.fill(0);
  const hosts=new Set(config.hosts.map(v=>v.toLowerCase()));
  const hostname=authority=>{try{return new URL('http://'+authority).hostname}catch{return ''}};
  const publicNames=new Set([...hosts].map(hostname));
  const loopback=address=>address==='127.0.0.1'||address==='::1'||address==='::ffff:127.0.0.1';
  const trustedPeers=new Set(config.proxyPeers||[]);
  // Only the local Apps gateway (or the explicitly selected container bridge
  // peer) can supply an external origin. Browser-provided forwarded headers do
  // not change authentication, routing or cookie scope.
  function entry(req){
    if(req.dshEntry)return req.dshEntry;
    const peer=req.socket.remoteAddress||'';
    const trusted=loopback(peer)||trustedPeers.has(peer)||trustedPeers.has(peer.replace(/^::ffff:/,''));
    const prefix=req.headers['x-forwarded-prefix'];
    const forwarded=trusted&&prefix==='/apps/dsh';
    const host=String(forwarded?req.headers['x-forwarded-host']||'':req.headers.host||'').toLowerCase();
    const proto=forwarded?req.headers['x-forwarded-proto']:'http';
    const accepted=host&&!/[\s/@\\?#]/.test(host)&&(
      forwarded?publicNames.has(hostname(host)):(hosts.has(host)||hosts.has(hostname(host)))
    );
    return req.dshEntry={host,proto,prefix:forwarded?prefix+'/' : '/',accepted:!!accepted&&['http','https'].includes(proto),
      cookieName:'dsh_native_'+(config.cookiePort||config.port)+(forwarded?'_apps':'')};
  }
  const mounted=(req,path='/')=>entry(req).prefix+path.replace(/^\//,'');
  const cookieFlags=req=>'HttpOnly; SameSite=Strict; Path='+entry(req).prefix+(entry(req).proto==='https'?'; Secure':'');
  function route(req){
    const prefix=entry(req).prefix;
    if(prefix!=='/'&&req.url.startsWith(prefix))req.url=req.url.slice(prefix.length-1);
  }
  // The registered desktop embeds the workbench from another device port.
  // Restrict ancestors to the same trusted device names/addresses, while
  // allowing its LuCI and desktop ports to differ from the DSH port.
  const ancestors=new Set(["'self'"]);
  for(const authority of hosts){const hostname=new URL('http://'+authority).hostname;if(!hostname.startsWith('[')){ancestors.add('http://'+hostname+':*');ancestors.add('https://'+hostname+':*')}}
  const frameDirective='frame-ancestors '+[...ancestors].join(' ');
  const sameSiteFrame=req=>['same-origin','same-site'].includes(req?.headers['sec-fetch-site']);
  const framePolicy=(policy,req)=>{
    const rules=String(policy||'').split(';').map(v=>v.trim()).filter(v=>v&&!v.toLowerCase().startsWith('frame-ancestors'));
    // CSP host-source syntax cannot express IPv6 literals. For those iframe
    // responses, browser-controlled Fetch Metadata enforces the same IP site.
    if(!(req?.headers.host?.startsWith('[')&&req.headers['sec-fetch-dest']==='iframe'&&sameSiteFrame(req)))rules.push(frameDirective);
    return rules.join('; ');
  };
  const secret=crypto.randomBytes(32);
  const mac=v=>crypto.createHmac('sha256',secret).update(v).digest('base64url');
  const signed=()=>{const v=Date.now()+'.'+crypto.randomBytes(24).toString('hex');return v+'.'+mac(v)};
  const valid=v=>{
    if(typeof v!=='string'||v.length>256)return false;
    const parts=v.split('.'),body=parts.slice(0,2).join('.'),time=Number(parts[0]);
    if(parts.length!==3||!Number.isFinite(time)||time>Date.now()||Date.now()-time>12*3600000)return false;
    const expected=mac(body);return parts[2].length===expected.length&&crypto.timingSafeEqual(Buffer.from(parts[2]),Buffer.from(expected));
  };
  const cookie=(req,name)=>req.headers.cookie?.split(';').map(v=>v.trim()).find(v=>v.startsWith(name+'='))?.slice(name.length+1);
  function allowed(req,websocket=false){
    const {host,proto,accepted}=entry(req);
    if(!accepted)return 403;
    if(req.headers['sec-fetch-dest']==='iframe'&&!sameSiteFrame(req))return 403;
    if(req.headers.origin&&req.headers.origin!==proto+'://'+host)return 403;
    if((websocket||!['GET','HEAD'].includes(req.method))&&!req.headers.origin)return 403;
    if(!req.url.startsWith('/')||req.url.startsWith('//')||req.url.length>16384)return 400;
    try{if(new URL(req.url,'http://'+host).searchParams.has('token'))return 403}catch{return 400}
    return 0;
  }
  // Preserve a same-origin form's Origin header for CSRF validation. Browsers
  // can send Origin:null for POST navigation under no-referrer.
  const headers={'Cache-Control':'no-store','Referrer-Policy':'same-origin','X-Content-Type-Options':'nosniff'};
  function reply(res,status,body='',extra={}){res.writeHead(status,{...headers,'Content-Security-Policy':framePolicy("default-src 'none'; style-src 'unsafe-inline'; form-action 'self'",res.req),...extra});res.end(body)}
  function loginForm(req,res){
    // Tabs share cookies. Reuse their signed nonce instead of invalidating a
    // form whenever another tab opens. Root scope lets GET / see that nonce.
    const {cookieName}=entry(req);
    const existing=cookie(req,cookieName+'_csrf'),csrf=valid(existing)?existing:signed();
    reply(res,401,'<!doctype html><meta charset="utf-8"><title>DSH</title><h1>DSH</h1><form method="post" action="'+mounted(req,'/_dsh/login')+'"><input type="hidden" name="csrf" value="'+csrf+'"><label>Administrator key <input name="key" type="password" autocomplete="current-password" required maxlength="4096"></label><button>Sign in</button></form>',{'Content-Type':'text/html; charset=utf-8','Set-Cookie':[
      cookieName+'_csrf='+csrf+'; '+cookieFlags(req)+'; Max-Age=600',
      // Remove the earlier narrower cookie, which otherwise shadows Path=/
      // during POST /_dsh/login in browsers that used the previous version.
      cookieName+'_csrf=; HttpOnly; SameSite=Strict; Path='+mounted(req,'/_dsh/login')+'; Max-Age=0',
    ]});
  }
  let failures=0,windowStart=Date.now(),upstreamToken='',upstreamCookie='',exchange;
  async function coreCookie(){
    const launch=JSON.parse(fs.readFileSync(config.launchFile||config.home+'/.dsh/native-launch.json','utf8'));
    if(!/^[A-Za-z0-9_-]{16,512}$/.test(launch.token))throw Error('Core unavailable');
    if(upstreamToken===launch.token&&upstreamCookie)return upstreamCookie;
    if(exchange)return exchange;
    exchange=new Promise((resolve,reject)=>{
      const request=http.get({host:'127.0.0.1',port:config.corePort,path:'/?token='+launch.token,agent:false},response=>{
        response.resume();
        const cookies=response.headers['set-cookie'];
        if(response.statusCode!==303||!cookies?.length)return reject(Error('Core authentication failed'));
        upstreamCookie=cookies.map(v=>v.split(';')[0]).join('; ');upstreamToken=launch.token;resolve(upstreamCookie);
      });request.setTimeout(3000,()=>request.destroy(Error('Core timeout')));request.on('error',reject);
    }).finally(()=>{exchange=undefined});return exchange;
  }
  function proxyHeaders(req,auth){
    const out={...req.headers,host:'127.0.0.1:'+config.corePort,cookie:auth};
    for(const name of Object.keys(out))if(name.startsWith('x-forwarded-')||name==='forwarded'||name==='authorization')delete out[name];
    if(out.origin)out.origin='http://127.0.0.1:'+config.corePort;
    return out;
  }
  const targetPort=req=>config.desktopPort&&/^\/novnc-[A-Za-z0-9._-]+\//.test(req.url)?config.desktopPort:config.corePort;
  const sockets=new Set();
  const server=http.createServer(async(req,res)=>{
    route(req);
    const denied=allowed(req);if(denied)return reply(res,denied);
    const {cookieName}=entry(req);
    if(req.url==='/_dsh/login'&&req.method==='POST'){
      if(Date.now()-windowStart>60000){failures=0;windowStart=Date.now()}
      if(failures>=20)return reply(res,429);
      let body='',size=0;
      try{for await(const chunk of req){size+=chunk.length;if(size>16384){reply(res,413);return}body+=chunk.toString()}}catch{return}
      const fields=new URLSearchParams(body),csrf=fields.get('csrf');
      if(!valid(csrf)||csrf!==cookie(req,cookieName+'_csrf'))return reply(res,403,'<!doctype html><meta charset="utf-8"><title>DSH sign-in expired</title><h1>Sign-in page expired</h1><p>Reload the sign-in page and try again.</p><a href="'+mounted(req)+'">Reload sign-in</a>',{'Content-Type':'text/html; charset=utf-8'});
      if(!crypto.timingSafeEqual(digest(fields.get('key')||''),keyHash)){failures++;return reply(res,401,'Invalid administrator key')}
      // Keep the short-lived CSRF cookie so another open form remains usable.
      return reply(res,303,'',{'Location':mounted(req),'Set-Cookie':cookieName+'='+signed()+'; '+cookieFlags(req)+'; Max-Age=43200'});
    }
    if(!valid(cookie(req,cookieName))){
      if(req.method==='GET'&&(req.url==='/'||req.url==='/_dsh/login'))return loginForm(req,res);
      return reply(res,401,'Authentication required',{'Content-Type':'text/plain; charset=utf-8'});
    }
    if(req.url==='/_dsh/logout'&&req.method==='POST')return reply(res,303,'',{'Location':mounted(req),'Set-Cookie':cookieName+'=; '+cookieFlags(req)+'; Max-Age=0'});
    try{
      const auth=await coreCookie();
      const request=http.request({host:'127.0.0.1',port:targetPort(req),path:req.url,method:req.method,headers:proxyHeaders(req,auth),agent:false},response=>{
        const out={...response.headers,'cache-control':'no-store','referrer-policy':'no-referrer'};
        out['content-security-policy']=framePolicy(out['content-security-policy'],req);delete out['x-frame-options'];
        delete out['set-cookie'];
        if(out.location){try{const url=new URL(out.location,'http://127.0.0.1:'+config.corePort);out.location=url.searchParams.has('token')?mounted(req):mounted(req,url.pathname)+url.search+url.hash}catch{out.location=mounted(req)}}
        res.writeHead(response.statusCode,out);response.pipe(res);
      });request.setTimeout(120000,()=>request.destroy());request.on('error',()=>{if(!res.headersSent)reply(res,502);else res.destroy()});req.on('aborted',()=>request.destroy());req.pipe(request);
    }catch{reply(res,503)}
  });
  server.on('upgrade',async(req,socket,head)=>{
    route(req);
    const denied=allowed(req,true)||(!valid(cookie(req,entry(req).cookieName))?401:0);
    const reject=status=>socket.end('HTTP/1.1 '+status+' Rejected\r\nConnection: close\r\n\r\n');
    if(denied)return reject(denied);
    try{
      const auth=await coreCookie();if(socket.destroyed)return;
      const request=http.request({host:'127.0.0.1',port:targetPort(req),path:req.url,headers:proxyHeaders(req,auth),agent:false});
      request.setTimeout(5000,()=>request.destroy());
      request.on('upgrade',(response,upstream,initial)=>{
        request.setTimeout(0);sockets.add(upstream);upstream.on('close',()=>sockets.delete(upstream));
        let responseHead='HTTP/1.1 101 Switching Protocols\r\n';
        for(const [name,value]of Object.entries(response.headers))if(name!=='set-cookie')responseHead+=name+': '+value+'\r\n';
        socket.write(responseHead+'\r\n');if(initial.length)socket.write(initial);if(head.length)upstream.write(head);
        upstream.on('error',()=>socket.destroy());socket.on('error',()=>upstream.destroy());socket.on('close',()=>upstream.destroy());upstream.on('close',()=>socket.destroy());socket.pipe(upstream).pipe(socket);
      });request.on('response',response=>{response.resume();reject(response.statusCode)});request.on('error',()=>reject(502));request.end();
    }catch{reject(503)}
  });
  server.maxHeadersCount=100;server.headersTimeout=10000;server.requestTimeout=30000;
  server.on('connection',socket=>{sockets.add(socket);socket.on('close',()=>sockets.delete(socket));if(sockets.size>256)socket.destroy()});
  server.on('clientError',(_,socket)=>socket.destroy());
  server.stop=()=>{server.close();for(const socket of sockets)socket.destroy()};
  server.once('error',error=>{
    if(error.code==='EAFNOSUPPORT'||error.code==='EADDRNOTAVAIL')server.listen(config.port,'0.0.0.0',()=>console.log('DSH Native gateway ready'));
    else{console.error('DSH Native gateway listener failed');process.exitCode=1}
  });
  server.listen({port:config.port,host:config.listenHost||'::',ipv6Only:false},()=>console.log('DSH gateway ready'));
  return server;
}
function main(){
  if(process.getuid()!==0)throw Error('Administrator bootstrap required');
  const config=JSON.parse(protectedFile(process.argv[2]));
  const key=protectedFile(config.keyFile||'/etc/dsh/admin.key');
  if(!Number.isInteger(config.uid)||config.uid<=0||!Number.isInteger(config.gid)||config.gid<=0)throw Error('Invalid application identity');
  process.setgroups([]);process.setgid(config.gid);process.setuid(config.uid);
  if(process.getuid()===0||process.getgroups().includes(0))throw Error('Privilege drop failed');
  process.chdir(config.workspace);process.env.HOME=config.home;
  const server=createGateway(config,key);
  const stop=()=>{server.stop();process.exit(0)};
  process.on('SIGTERM',stop);process.on('SIGINT',stop);
}
module.exports={createGateway};
if(require.main===module)try{main()}catch{console.error('DSH gateway failed');process.exitCode=1}
