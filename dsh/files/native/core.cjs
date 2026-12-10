const fs=require('node:fs');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
async function main(){
  if(process.getuid()===0)throw new Error('DSH core must not run as root');
  const [app,port,authority,publicUrl]=process.argv.slice(2);
  require(path.join(app,'..','node-child.cjs'));
  process.env.PATH=path.join(app,'..','bin')+':'+process.env.PATH;
  const home=process.env.DSH_HOME;
  const bin=path.join(process.env.npm_config_prefix,'bin');
  fs.mkdirSync(bin,{recursive:true,mode:0o700});
  const pnpm=path.join(bin,'pnpm');
  fs.rmSync(pnpm,{force:true});
  fs.symlinkSync(path.join(app,'node_modules/pnpm/bin/pnpm.cjs'),pnpm);
  fs.mkdirSync(home,{recursive:true,mode:0o700});
  const tokenFile=path.join(home,'native-launch.json');
  fs.rmSync(tokenFile,{force:true});
  // The official CLI prints its one-use launch URL. Consume that internally;
  // only a redacted readiness line reaches procd/logread.
  const write=process.stdout.write.bind(process.stdout);
  process.stdout.write=(chunk,encoding,callback)=>{
    const text=String(chunk);
    const token=text.match(/[?&]token=([A-Za-z0-9_-]+)/)?.[1];
    if(token){
      const tmp=tokenFile+'.new';
      fs.writeFileSync(tmp,JSON.stringify({pid:process.pid,token}),{mode:0o600});
      fs.renameSync(tmp,tokenFile);
      return write('DSH Native core ready\n',typeof encoding==='function'?encoding:callback);
    }
    return write(chunk,encoding,callback);
  };
  process.argv=[process.argv[0],path.join(app,'node_modules/@deepseek-ai/dsh/lib/bin.js'),'web','--host','127.0.0.1','--port',port,'--no-open','--trusted-host',authority];
  if(publicUrl)process.argv.push('--public-url',publicUrl);
  await(await import(pathToFileURL(process.argv[1]).href)).runCli();
}
main().catch(()=>{console.error('DSH Native core failed');process.exitCode=1});
