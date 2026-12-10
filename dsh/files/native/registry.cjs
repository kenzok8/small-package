// Pull the pinned OCI carrier as data, without a Docker daemon or container.
// The mirror is transport only: manifest, config, every layer and the inner
// payload all retain independent digest/size checks from the installed policy.
const fs=require('node:fs'),crypto=require('node:crypto'),path=require('node:path');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const sha=bytes=>'sha256:'+crypto.createHash('sha256').update(bytes).digest('hex');
function manifestOf(bytes,artifact){
  if(sha(bytes)!==artifact.reference.split('@')[1])throw Error('Manifest digest mismatch');
  const m=JSON.parse(bytes);
  if(m.schemaVersion!==2||m.config?.digest!==artifact.config_id||!Array.isArray(m.layers)||m.layers.length<1||m.layers.length>16)throw Error('Unexpected OCI manifest');
  for(const d of [m.config,...m.layers])if(!/^sha256:[a-f0-9]{64}$/.test(d.digest)||!Number.isSafeInteger(d.size)||d.size<1||d.size>artifact.wire_bytes)throw Error('Invalid OCI descriptor');
  if(m.layers.reduce((n,d)=>n+d.size,0)>artifact.wire_bytes)throw Error('OCI wire budget exceeded');
  for(const d of m.layers)if(!['application/vnd.oci.image.layer.v1.tar+gzip','application/vnd.docker.image.rootfs.diff.tar.gzip'].includes(d.mediaType))throw Error('Unsupported OCI layer encoding');
  return m;
}
async function pull(artifact,directory,registry){
  const origin=new URL(registry);
  if(origin.pathname!=='/'||origin.username||origin.password||origin.search||origin.hash||!(origin.protocol==='https:'||origin.protocol==='http:'&&['127.0.0.1','localhost','[::1]'].includes(origin.hostname)))throw Error('Use an HTTPS registry or a local HTTP mirror');
  if(!/^linkease\/dsh-native-deps@sha256:[a-f0-9]{64}$/.test(artifact.reference))throw Error('Invalid payload repository');
  const repository='linkease/dsh-native-deps';let token;
  async function response(route,accept){
    const url=new URL('/v2/'+repository+'/'+route,origin);
    const headers={accept:accept||'application/octet-stream',...(token?{authorization:'Bearer '+token}:{})};
    let r=await fetch(url,{headers,signal:AbortSignal.timeout(600000)});
    if(r.status===401&&!token){
      await r.body?.cancel();
      const challenge=r.headers.get('www-authenticate')||'';
      const realm=challenge.match(/realm="([^"]+)"/)?.[1],service=challenge.match(/service="([^"]+)"/)?.[1];
      const auth=new URL(realm||'');
      if(auth.origin!=='https://auth.docker.io')throw Error('Unsupported registry authentication realm');
      auth.searchParams.set('service',service||'registry.docker.io');auth.searchParams.set('scope','repository:'+repository+':pull');
      const ticket=await fetch(auth,{signal:AbortSignal.timeout(30000)});if(!ticket.ok)throw Error('Registry authentication failed');
      token=(await ticket.json()).token;if(typeof token!=='string'||token.length>16384)throw Error('Invalid registry token');
      return response(route,accept);
    }
    if(!r.ok)throw Error('Registry request failed: HTTP '+r.status);
    return r;
  }
  async function bytes(route,limit){
    const r=await response(route,'application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json');
    const chunks=[];let count=0;
    for await(const chunk of r.body){count+=chunk.length;if(count>limit)throw Error('Registry metadata too large');chunks.push(chunk)}
    return Buffer.concat(chunks);
  }
  const manifest=manifestOf(await bytes('manifests/'+artifact.reference.split('@')[1],2*1024**2),artifact);
  const config=await bytes('blobs/'+manifest.config.digest,4*1024**2);
  if(sha(config)!==artifact.config_id||config.length!==manifest.config.size)throw Error('Config digest or size mismatch');
  const identity=JSON.parse(config);if(identity.os!=='linux'||identity.architecture!==artifact.arch)throw Error('Wrong payload platform');
  let found=false;
  const result=path.join(directory,'payload.tar.gz');
  for(let i=0;i<manifest.layers.length;i++){
    const layer=manifest.layers[i],file=path.join(directory,'layer-'+i+'.gz');
    const hash=crypto.createHash('sha256'),fd=fs.openSync(file,'wx',0o600);let size=0;
    try{const r=await response('blobs/'+layer.digest);for await(const chunk of r.body){size+=chunk.length;if(size>layer.size)throw Error('Layer exceeds declared size');hash.update(chunk);fs.writeSync(fd,chunk)}}finally{fs.closeSync(fd)}
    if(size!==layer.size||'sha256:'+hash.digest('hex')!==layer.digest)throw Error('Layer digest or size mismatch');
    // tar only writes stdout for this one exact name. No archive path or link
    // is ever extracted to the filesystem, including the carrier's base layer.
    const tar=spawn('/usr/libexec/tar-gnu',['-xzOf',file,'--no-wildcards','--no-recursion','payload/dsh-native.tar.gz'],{stdio:['ignore','pipe','ignore']});
    const done=once(tar,'exit');let length=0;const payloadHash=crypto.createHash('sha256');
    const output=path.join(directory,'payload-'+i+'.part'),out=fs.openSync(output,'wx',0o600);
    try{for await(const chunk of tar.stdout){length+=chunk.length;if(length>artifact.archive_bytes){tar.kill();throw Error('Payload exceeds size policy')}payloadHash.update(chunk);fs.writeSync(out,chunk)}}finally{fs.closeSync(out)}
    const [code]=await done;fs.unlinkSync(file);
    if(length){
      if(found||code!==0||length!==artifact.archive_bytes||payloadHash.digest('hex')!==artifact.archive_sha256)throw Error('Inner payload mismatch');
      found=true;fs.renameSync(output,result);
    }else fs.unlinkSync(output);
  }
  if(!found)throw Error('Missing carrier payload');
  console.log(JSON.stringify({transport:'oci-registry',arch:artifact.arch,manifest:artifact.reference.split('@')[1],archive_sha256:artifact.archive_sha256,verified:true}));
}
module.exports={manifestOf,pull};
if(require.main===module)pull(JSON.parse(fs.readFileSync(process.argv[2])),process.argv[3],process.argv[4]).catch(()=>{console.error('Verified registry payload download failed');process.exitCode=1});
