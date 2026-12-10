// Runs as dsh against a candidate and disposable data, never the live profile.
const assert = require('node:assert/strict');
const {spawn,execFileSync} = require('node:child_process');
const {createRequire} = require('node:module');
const path = require('node:path');
const fs = require('node:fs');
const net = require('node:net');
async function main() {
  let stage='identity';
  const checkpoint=value=>{stage=value;console.log(JSON.stringify({check:stage}))};
  assert(process.getuid() > 0);
  assert.equal(process.version, 'v24.22.1');
  const app = process.argv[2];
  const req = createRequire(path.join(app, 'package.json'));
  checkpoint('versions');
  assert.equal(req('@deepseek-ai/dsh/package.json').version, '0.2.2-rc.5');
  // pnpm deliberately does not export package.json as a package subpath.
  assert.equal(JSON.parse(fs.readFileSync(path.join(app,'node_modules/pnpm/package.json'),'utf8')).version,'10.15.1');
  assert.equal(execFileSync('node',[path.join(app,'node_modules/pnpm/bin/pnpm.cjs'),'--version'],{encoding:'utf8',timeout:15000}).trim(),'10.15.1');
  checkpoint('koffi');req('koffi');
  checkpoint('sharp');
  await req('sharp')({create:{width:1,height:1,channels:3,background:'#fff'}}).png().toBuffer();
  const {DatabaseSync} = require('node:sqlite');
  checkpoint('sqlite');
  const db = new DatabaseSync(':memory:');
  assert.equal(db.prepare('select 42 as value').get().value,42);db.close();
  const reserve=net.createServer();
  await new Promise((resolve,reject)=>{reserve.once('error',reject);reserve.listen(0,'127.0.0.1',resolve)});
  const port=reserve.address().port;await new Promise(resolve=>reserve.close(resolve));
  const child=spawn('node',[path.join(app,'node_modules/@deepseek-ai/dsh/lib/bin.js'),'web','--host','127.0.0.1','--port',String(port),'--no-open','--trusted-host',`127.0.0.1:${port}`],{stdio:['ignore','pipe','pipe']});
  checkpoint('web-start');
  let output='',errors='';child.stdout.on('data',d=>{output=(output+d).slice(-32768)});child.stderr.on('data',d=>{errors=(errors+d).slice(-4096)});
  try {
    let token;
    for(let i=0;i<600;i++){
      token=output.match(/[?&]token=([A-Za-z0-9_-]+)/)?.[1];
      if(token)break;
      assert(child.exitCode===null,'Candidate exited before readiness: '+errors.replace(/([?&]token=)[^\s]+/g,'$1[redacted]').slice(-2000));
      await new Promise(resolve=>setTimeout(resolve,100));
    }
    assert(token,'Candidate readiness timeout');
    const origin=`http://127.0.0.1:${port}`;
    assert.equal((await fetch(origin,{redirect:'manual'})).status,401);
    const exchange=await fetch(`${origin}/?token=${token}`,{redirect:'manual'});
    assert.equal(exchange.status,303);
    const cookie=exchange.headers.get('set-cookie')?.split(';')[0];assert(cookie);
    const root=await fetch(origin,{headers:{cookie}});assert.equal(root.status,200);
    assert.match(await root.text(),/<html/i);
    console.log(JSON.stringify({ok:true,node:process.version,dsh:'0.2.2-rc.5',web:200,isolatedHome:process.env.DSH_HOME}));
  } finally {
    child.kill('SIGTERM');
    await Promise.race([new Promise(resolve=>child.once('exit',resolve)),new Promise(resolve=>setTimeout(resolve,3000))]);
    if(child.exitCode===null)child.kill('SIGKILL');
  }
}
main().catch(error=>{console.error('Candidate native/Web smoke failed: '+error.message);process.exitCode=1});
