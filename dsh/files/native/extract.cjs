// Wire format written by tools/native-payload/pack.py. Runs as dsh, with a
// root-owned archive and a fresh writable candidate; never follows tar links.
const fs=require('node:fs');
const fsp=fs.promises;
const path=require('node:path');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const zlib=require('node:zlib');
const {Transform}=require('node:stream');
const {pipeline}=require('node:stream/promises');

async function extract(archive,destination,arch,lock,sha,bytes,unpacked){
  assert(['amd64','arm64'].includes(arch));
  for(const digest of [lock,sha])assert(/^[a-f0-9]{64}$/.test(digest));
  assert.equal((await fsp.stat(archive)).size,Number(bytes));
  assert.equal((await fsp.lstat(destination)).isSymbolicLink(),false);
  assert.equal((await fsp.readdir(destination)).length,0);
  const compressed=crypto.createHash('sha256');
  const hashing=new Transform({transform(chunk,encoding,callback){compressed.update(chunk);callback(null,chunk)}});
  const gzip=zlib.createGunzip();
  const transfer=pipeline(fs.createReadStream(archive),hashing,gzip);
  // Attach rejection immediately; the iterator reports the same stream error.
  transfer.catch(()=>{});
  const iterator=gzip[Symbol.asyncIterator]();
  let pending=Buffer.alloc(0),ended=false;
  async function read(size){
    const out=Buffer.allocUnsafe(size);let offset=0;
    while(offset<size){
      if(!pending.length){
        const next=await iterator.next();
        if(next.done){ended=true;throw new Error('Truncated payload')}
        pending=next.value;
      }
      const length=Math.min(size-offset,pending.length);
      pending.copy(out,offset,0,length);offset+=length;pending=pending.subarray(length);
    }
    return out;
  }
  function header(buffer){
    assert.equal(buffer.subarray(257,263).toString(),'ustar\0');
    const octal=value=>{const text=value.toString().replace(/\0/g,'').trim();assert(/^[0-7]+$/.test(text));return parseInt(text,8)};
    const checksum=octal(buffer.subarray(148,156));
    let sum=0;for(let i=0;i<512;i++)sum+=i>=148&&i<156?32:buffer[i];assert.equal(sum,checksum);
    assert.equal(buffer[156],48); // only ordinary files; no PAX/GNU/link headers
    assert(buffer.subarray(345,500).every(x=>x===0),'Unexpected tar prefix');
    return {name:buffer.subarray(0,100).toString().split('\0')[0],size:octal(buffer.subarray(124,136))};
  }
  async function padding(size){const n=(512-size%512)%512;if(n)assert((await read(n)).every(x=>x===0))}
  try{
    const first=header(await read(512));
    assert.equal(first.name,'bundle.json');assert(first.size>0&&first.size<=32*1024*1024);
    const manifest=JSON.parse((await read(first.size)).toString());await padding(first.size);
    assert.equal(manifest.format,'dsh-native-bundle/v1');assert.equal(manifest.schema_version,1);
    assert.equal(manifest.arch,arch);assert.equal(manifest.lock_sha256,lock);
    assert.equal(manifest.dsh,'0.2.2-rc.5');assert.equal(manifest.node,'24.22.1');
    assert.equal(manifest.npm,'11.19.1');assert.equal(manifest.pnpm,'10.15.1');assert.equal(manifest.libc,'glibc');
    assert(Array.isArray(manifest.entries)&&manifest.entries.length>0&&manifest.entries.length<200000);
    const entries=new Map();let total=0;
    for(const e of manifest.entries){
      assert(typeof e.path==='string'&&e.path.length<2048&&!/[\\\x00-\x1f]/.test(e.path));
      assert(e.path.split('/').every(p=>p&&p!=='.'&&p!=='..'));
      assert(!entries.has(e.path));entries.set(e.path,e);
      assert(['dir','file','link'].includes(e.type));
      if(e.type==='file'){
        assert(Number.isSafeInteger(e.bytes)&&e.bytes>=0&&e.bytes<=4*1024**3);
        assert(/^[a-f0-9]{64}$/.test(e.sha256));assert([0o644,0o755].includes(e.mode));total+=e.bytes;
      }
      if(e.type==='link'){
        assert(typeof e.target==='string'&&e.target&&!/[\\\x00-\x1f]/.test(e.target)&&!path.posix.isAbsolute(e.target));
        const target=path.posix.normalize(path.posix.join(path.posix.dirname(e.path),e.target));
        assert(target!=='..'&&!target.startsWith('../'));
      }
    }
    assert.equal(total,manifest.unpacked_bytes);assert.equal(total,Number(unpacked));
    for(const e of entries.values()){
      let parent=path.posix.dirname(e.path);
      while(parent!=='.'){assert.equal(entries.get(parent)?.type,'dir','Missing or symlink parent');parent=path.posix.dirname(parent)}
    }
    const directories=[...entries.values()].filter(e=>e.type==='dir').sort((a,b)=>a.path.split('/').length-b.path.split('/').length);
    for(const e of directories)await fsp.mkdir(path.join(destination,e.path),{mode:0o755});
    for(let index=0;index<manifest.entries.length;index++){
      const e=manifest.entries[index];if(e.type!=='file')continue;
      const h=header(await read(512));assert.equal(h.name,`files/${String(index).padStart(8,'0')}`);assert.equal(h.size,e.bytes);
      const hash=crypto.createHash('sha256');
      const file=await fsp.open(path.join(destination,e.path),'wx',e.mode);
      try{
        let left=e.bytes;
        while(left){const chunk=await read(Math.min(left,65536));hash.update(chunk);await file.writeFile(chunk);left-=chunk.length}
      }finally{await file.close()}
      assert.equal(hash.digest('hex'),e.sha256,'Payload file hash mismatch');await padding(e.bytes);
    }
    assert((await read(1024)).every(x=>x===0),'Unexpected archive member');
    let trailer=pending.length;assert(pending.every(x=>x===0));pending=Buffer.alloc(0);
    while(!ended){const next=await iterator.next();if(next.done){ended=true;break}trailer+=next.value.length;assert(trailer<=10240&&next.value.every(x=>x===0))}
    await transfer;assert.equal(compressed.digest('hex'),sha,'Archive SHA256 mismatch');
    for(const e of entries.values())if(e.type==='link')await fsp.symlink(e.target,path.join(destination,e.path));
    console.log(JSON.stringify({ok:true,arch,entries:entries.size,unpacked_bytes:total,lock_sha256:lock,archive_sha256:sha,max_rss_kib:process.resourceUsage().maxRSS}));
  }finally{gzip.destroy();await transfer.catch(()=>{})}
}
module.exports={extract};
if(require.main===module)extract(...process.argv.slice(2)).catch(error=>{console.error('Native payload rejected: '+error.message);process.exitCode=1});
