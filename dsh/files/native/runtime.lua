#!/usr/bin/lua
-- DSH owns this binding; the public mise-runtime API owns SDK installation.
package.path='/usr/share/mise-runtime/lib/?.lua;'..package.path
local s=require('system')
local c=require('contract')
local store=require('store')
local fs,n=s.fs,s.nixio
local share=assert(arg[0]:match('^(.*)/[^/]+$'))
local function need(v,m) return s.need(v,'DSH_NATIVE',m) end
local function protected(path,kind)
  local st=fs.lstat(path)
  need(st and st.type==kind and st.uid==0 and math.floor(st.modedec/10)%10%4<2 and st.modedec%10%4<2,'Unprotected path: '..path)
end
local function path(value)
  need(type(value)=='string' and value:match('^/mnt/[%w_./-]+$') and not value:find('//',1,true) and value:sub(-1)~='/','Use a normalized persistent /mnt path')
  local current=''
  for part in value:gmatch('[^/]+') do
    need(part~='.' and part~='..','Path traversal is forbidden')
    current=current..'/'..part
    local st=fs.lstat(current)
    local sticky=st and current~=value and st.type=='dir' and st.uid==0 and math.floor(st.modedec/1000)%2==1
    if st and not sticky then protected(current,'dir') end
  end
  return value
end
local function root()
  local rc,out=s.pipe_capture({'/sbin/uci','-q','get','mise.main.storage_root'})
  need(rc==0,'Configure shared Runtime Environments storage first')
  return c.path(out:gsub('%s+$',''))
end
local function separate(a,b)
  return a~=b and a:sub(1,#b+1)~=b..'/'and b:sub(1,#a+1)~=a..'/'
end
local function docker_data()
  local rc,value=s.pipe_capture({'/sbin/uci','-q','get','dsh.@main[0].data_path'})
  value=rc==0 and value:gsub('%s+$','')or''
  local paths={}
  if value:sub(1,5)=='/mnt/'then
    for _,p in ipairs({value,value..'-advanced'})do
      local parent,tail=p,''
      while not fs.lstat(parent)do
        local head,name=parent:match('^(.*)/([^/]+)$');if not head or head==''then break end
        parent=head;tail='/'..name..tail
      end
      paths[#paths+1]=(fs.realpath(parent)or parent)..tail
    end
  end
  return paths
end
local function preflight(base)
  path(base)
  local storage=store.filesystem(base)
  need(base~=storage.mount.point,'Use a dedicated subdirectory')
  local runtime=root()
  for _,data in ipairs(docker_data())do need(separate(base,data),'Native and Docker data directories must be separate')end
  need(base~=runtime and base:sub(1,#runtime+1)~=runtime..'/' and runtime:sub(1,#base+1)~=base..'/','Application and shared runtime directories must not contain each other')
  need(not fs.lstat(base..'/.storage.json'),'Not an application directory')
  -- Data/workspace replacement uses same-filesystem renames. A descendant
  -- bind/mount would make mv cross a filesystem or an unmovable mountpoint.
  for line in (s.read('/proc/mounts')or''):gmatch('[^\n]+')do
    local point=line:match('^%S+ (%S+)')
    need(not point or point:sub(1,#base+1)~=base..'/','Nested mounts inside Native storage are unsupported')
  end
  if fs.lstat(base)then
    if fs.lstat(base..'/.dsh-native')then protected(base..'/.dsh-native','reg')
    else
      for name in fs.dir(base)do need(name=='.'or name=='..','Choose an empty directory or an existing managed DSH Native directory')end
    end
  end
end
local function inspect(ref)
  ref=need(fs.realpath(ref),'Missing runtime binding')
  path(need(ref:match('^(.*)/runtime.json$'),'Invalid binding path'))
  protected(ref,'reg')
  local b=need(s.decode(ref),'Invalid binding JSON')
  need(b.schema_version==1 and b.provider=='mise-runtime' and b.tool=='node','Unsupported runtime binding')
  c.path(b.storage_root);c.key(b.instance);c.key(b.library)
  need(b.storage_root==root(),'Shared storage changed; explicitly reinstall to rebind')
  store.validate(b.storage_root)
  local sdk=b.storage_root..'/environments/'..b.instance
  protected(sdk..'/receipt.json','reg')
  local r=s.decode(sdk..'/receipt.json');c.receipt(r)
  need(r.verified and r.root==b.storage_root and r.instance==b.instance and r.entry.tool=='node' and r.entry.abi=='glibc' and r.entry.arch==n.uname().machine and r.entry.version==b.node and r.npm==b.npm and r.library==b.library and r.artifact_set==b.artifact_set,'Fixed SDK differs from binding')
  local lib=b.storage_root..'/libraries/'..b.library
  protected(lib..'/receipt.json','reg')
  local lr=s.decode(lib..'/receipt.json')
  need(lr and lr.verified and lr.id==b.library and lr.manifest_sha256==b.library_manifest_sha256,'Fixed library differs from binding')
  return b
end
local function workspace(base,work)
  preflight(base)
  need(type(work)=='string'and work:match('^/mnt/[%w_./-]+$')and not work:find('//',1,true)and work:sub(-1)~='/','Use a normalized persistent workspace path')
  for part in work:gmatch('[^/]+')do need(part~='.'and part~='..','Workspace traversal forbidden')end
  path(need(work:match('^(.*)/[^/]+$'),'Workspace parent missing'))
  need(work~=base and base:sub(1,#work+1)~=work..'/','Workspace must not contain application storage')
  need(work:sub(1,#base+1)~=base..'/'or work==base..'/workspace','Use the managed workspace or a separate directory')
  local runtime=root()
  for _,data in ipairs(docker_data())do need(separate(work,data),'Workspace overlaps Docker settings/session data')end
  need(work~=runtime and work:sub(1,#runtime+1)~=runtime..'/'and runtime:sub(1,#work+1)~=work..'/','Workspace overlaps shared runtime storage')
  local st=fs.lstat(work);local user=n.getpw('dsh')
  need(not st or st.type=='dir'and(st.uid==0 or user and st.uid==user.uid or st.uid==1000),'Unsafe workspace directory')
  local a,b=store.filesystem(base),store.filesystem(work)
  need(work~=b.mount.point and a.mount.point==b.mount.point,'Native workspace and application storage must share one mounted filesystem for atomic snapshots')
  for line in(s.read('/proc/mounts')or''):gmatch('[^\n]+')do
    local point=line:match('^%S+ (%S+)')
    need(not point or point~=work and point:sub(1,#work+1)~=work..'/','Mounted workspace descendants cannot be snapshotted atomically')
  end
  return work
end
local function ensure(txn,candidate)
  need(n.getuid()==0,'Administrator required')
  path(txn);path(candidate)
  local p=s.decode(share..'/runtime-policy.json')
  local entry
  for _,e in ipairs(s.decode('/usr/share/mise-runtime/catalog.json').entries) do
    if e.tool==p.tool and e.version==p.version and e.build==p.build and e.abi==p.abi and e.npm==p.npm and e.arch==n.uname().machine then entry=e;break end
  end
  need(entry and entry.availability=='available','Pinned Node SDK is not in the supported catalog')
  local storage=root()
  local library=require('libraries').definition(entry.arch,p.library_revision).id
  local r=require('dependency-client').ensure(storage,entry.id,library,'origin',txn..'/runtime-client',txn..'/runtime-task.json')
  need(storage==root(),'Shared storage changed during installation')
  c.receipt(r)
  local lr=s.decode(storage..'/libraries/'..library..'/receipt.json')
  local b={schema_version=1,provider='mise-runtime',tool='node',storage_root=storage,
    instance=c.instance_id(entry,nil,library),library=library,library_manifest_sha256=lr.manifest_sha256,
    artifact_set=r.artifact_set,node=r.entry.version,npm=r.npm}
  s.write(candidate..'/runtime.json',b,420)
  inspect(candidate..'/runtime.json')
end
local function run(ref,home,work,args)
  need(n.getuid()==0,'Administrator required to select application user')
  local b=inspect(ref)
  local user=n.getpw('dsh');need(user and user.uid>0 and user.gid>0,'Dedicated dsh account missing')
  -- The caller is the root-owned manager. Writable application directories are
  -- checked separately from protected program/binding parents.
  for _,p in ipairs({home,work})do
    need(p:sub(1,5)=='/mnt/' and fs.realpath(p)==p,'Missing or aliased application directory')
    local st=fs.lstat(p);need(st and st.type=='dir' and st.uid==user.uid,'Application directory has wrong owner')
  end
  n.setenv('MISE_RUNTIME_ROOT',b.storage_root)
  n.setenv('ISTORE_RUNTIME_ACCELERATION','origin')
  n.setenv('HOME',home);n.setenv('ISTORE_RUNTIME_HOME',home)
  n.setenv('DSH_HOME',home..'/.dsh');n.setenv('USER','dsh');n.setenv('LOGNAME','dsh')
  n.setenv('SHELL','/bin/sh')
  n.setenv('DSH_PERMISSION_MODE','workspace-write');n.setenv('DSH_TELEMETRY_DISABLED','1')
  need(n.chdir(work),'Workspace is unavailable')
  local program={'/usr/share/mise-runtime/native/bin/exec-user',tostring(user.uid),tostring(user.gid),b.instance}
  for _,v in ipairs(args)do program[#program+1]=v end
  n.exec(unpack(program));need(false,'Cannot enter fixed application runtime')
end
local function cancel(txn)
  need(n.getuid()==0,'Administrator required')
  path(txn)
  local journal=s.decode(txn..'/runtime-task.json');if not journal then return end
  need(journal.schema_version==1,'Unknown shared task journal')
  c.path(journal.root);c.key(journal.plan)
  local work=txn..'/runtime-client';s.mkdir(work,448)
  for _,id in ipairs(store.list(journal.root..'/tasks'))do
    c.key(id)
    local t=s.decode(journal.root..'/tasks/'..id..'/task.json')
    if t and t.plan and t.plan.id==journal.plan and(t.status=='running'or t.status=='interrupted')then
      s.write(work..'/cancel.json',{op=t.status=='running'and'cancel'or'recover',id=id})
      local rc=s.run({'/usr/sbin/mise-runtime','request'},{stdin=work..'/cancel.json',output=work..'/cancel.out',timeout=60,env={MISE_RUNTIME_ROOT=journal.root}})
      local response=s.decode(work..'/cancel.out');need(rc==0 and response and response.ok,'Could not settle owned runtime task')
    end
  end
end
-- dsh is an exclusive service account. A core killed with SIGKILL cannot reap
-- detached PTYs; settle its old UID processes before procd starts a new core.
local function reap(keep_gateway)
  need(n.getuid()==0,'Administrator required')
  local user=n.getpw('dsh');need(user and user.uid>0,'Dedicated dsh account missing')
  local keep
  if keep_gateway then
    local rc,out=s.pipe_capture({'/bin/ubus','call','service','list','{"name":"dsh-native"}'})
    local v=rc==0 and s.json.parse(out)
    keep=v and v['dsh-native']and v['dsh-native'].instances and v['dsh-native'].instances.gateway and v['dsh-native'].instances.gateway.pid
  end
  local function identity(pid)
    local stat=(s.read('/proc/'..pid..'/stat')or''):match('.*%)%s+(.*)')or''
    local fields={};for field in stat:gmatch('%S+')do fields[#fields+1]=field end
    return fields[20]
  end
  local victims={}
  for pid in fs.dir('/proc')do
    if pid:match('^%d+$')and tonumber(pid)~=keep then
      local status=s.read('/proc/'..pid..'/status')or''
      if tonumber(status:match('\nUid:%s+(%d+)'))==user.uid then
        victims[pid]=identity(pid)
        n.kill(tonumber(pid),15)
      end
    end
  end
  n.nanosleep(1)
  for pid,start in pairs(victims)do
    local status=s.read('/proc/'..pid..'/status')or''
    if identity(pid)==start and tonumber(status:match('\nUid:%s+(%d+)'))==user.uid then n.kill(tonumber(pid),9)end
  end
end
local function gateway(ref,base,port,core,work)
  need(n.getuid()==0,'Administrator required');preflight(base)
  local b=inspect(ref);local user=n.getpw('dsh')
  need(user and user.uid>0 and user.gid>0,'Dedicated dsh account missing')
  port=tonumber(port);core=tonumber(core)
  need(port and core and port%1==0 and core%1==0 and port>=1024 and port<=65535 and core>1024 and core<=65535 and port~=core,'Invalid gateway/core ports')
  local keydir='/etc/dsh';local key=keydir..'/admin.key'
  if not fs.lstat(keydir)then s.mkdir(keydir,448)end
  protected(keydir,'dir');fs.chmod(keydir,'700')
  if not fs.lstat(key)then
    local random=assert(io.open('/dev/urandom','rb'));local bytes=random:read(32);random:close()
    need(bytes and #bytes==32,'Cannot generate administrator key')
    s.write(key,(bytes:gsub('.',function(v)return('%02x'):format(v:byte())end)),384)
  end
  protected(key,'reg');fs.chmod(key,'600')
  local hosts={};local seen={}
  local function add(host)
    if host:find(':',1,true)and host:sub(1,1)~='['then host='['..host..']'end
    host=host:lower()..':'..port
    if not seen[host]then hosts[#hosts+1]=host;seen[host]=true end
  end
  add('127.0.0.1');add('localhost');add('::1')
  local rc,extra=s.pipe_capture({'/sbin/uci','-q','get','dsh.@main[0].extra_trusted_hosts'})
  extra=rc==0 and extra:gsub('%s+$','')or'*'
  if extra==''or extra=='*'then
    local hostname=n.uname().nodename;add(hostname)
    if not hostname:find('.',1,true)then add(hostname..'.lan')end
    for _,i in ipairs(n.getifaddrs())do if i.family=='inet'or i.family=='inet6'and not i.addr:match('^fe80:')then add(i.addr)end end
  else
    need(extra:match('^[%w%.,:_%[%]%-]+$'),'Invalid trusted hosts')
    for host in extra:gmatch('[^,]+')do
      if host:match('^[%w.%-]+:%d+$')or host:match('^%[[%x:%.]+%]:%d+$')then
        need(host:match(':(%d+)$')==tostring(port),'Trusted host port differs from Web port')
        hosts[#hosts+1]=host:lower()
      else add(host)end
    end
  end
  local config='/var/run/dsh-native-gateway.json'
  s.write(config,{uid=user.uid,gid=user.gid,home=base..'/data',workspace=workspace(base,work),port=port,corePort=core,hosts=hosts},384)
  n.setenv('MISE_RUNTIME_ROOT',b.storage_root)
  n.setenv('ISTORE_RUNTIME_ACCELERATION','origin')
  n.setenv('ISTORE_RUNTIME_HOME',base..'/log/gateway-home')
  need(n.chdir('/'),'Cannot enter protected working directory')
  n.exec('/usr/sbin/mise-runtime','exec',b.instance,'node',share..'/gateway.cjs',config)
  need(false,'Cannot enter gateway runtime')
end
local function artifact(arch)
  need(arch=='amd64'or arch=='arm64','Unsupported payload architecture')
  protected(share..'/payload-policy.json','reg')
  local p=need(s.decode(share..'/payload-policy.json'),'Missing payload policy')
  need(p.schema_version==1,'Unsupported payload policy')
  local a=need(p.artifacts and p.artifacts[arch],'No published payload for this architecture')
  need(a.arch==arch and a.dsh=='0.2.2-rc.5'and a.node=='24.22.1'and a.npm=='11.19.1'and a.pnpm=='10.15.1','Payload version differs from application policy')
  need(type(a.reference)=='string'and a.reference:match('^linkease/dsh%-native%-deps@sha256:[a-f0-9]+$')and #a.reference==96,'Invalid immutable payload reference')
  c.digest(a.archive_sha256);c.digest(a.lock_sha256)
  need(a.lock_sha256==(s.read(share..'/package-lock.sha256')or''):gsub('%s+$',''),'Payload lock differs from installed lock')
  need(type(a.config_id)=='string'and a.config_id:match('^sha256:[a-f0-9]+$')and #a.config_id==71,'Invalid payload config identity')
  for _,k in ipairs({'wire_bytes','archive_bytes','unpacked_bytes'})do need(type(a[k])=='number'and a[k]>0 and a[k]<8*1024^3 and a[k]%1==0,'Invalid payload size')end
  print(s.json.stringify(a))
end
local function child_launch(ref)
  need(n.getuid()==0,'Administrator required to render fixed child launcher')
  local b=inspect(ref)
  local release=need(fs.realpath(ref),'Missing binding'):match('^(.*)/runtime.json$')
  need(release,'Invalid release binding')
  local sdk=b.storage_root..'/environments/'..b.instance
  local library=b.storage_root..'/libraries/'..b.library
  local function quote(value)return "'"..value:gsub("'","'\\''").."'"end
  local command='exec '..quote(library..'/ld.so')..' --library-path '..quote(library)..' '..quote(sdk..'/bin/node.real')..' --require '..quote(release..'/node-child.cjs')
  local script='#!/bin/sh\nset -eu\n'..command..' "$@"\n'
  s.write(release..'/node-launch',script,493)
  s.mkdir(release..'/bin',493)
  s.write(release..'/bin/node',script,493)
  for _,tool in ipairs({'npm','npx'})do
    s.write(release..'/bin/'..tool,'#!/bin/sh\nset -eu\n'..command..' '..quote(sdk..'/lib/node_modules/npm/bin/'..tool..'-cli.js')..' "$@"\n',493)
  end
  s.write(release..'/node-child.cjs',need(s.read(share..'/node-child.cjs'),'Missing child bootstrap'),420)
end
local function main()
  if arg[1]=='preflight'then preflight(arg[2])
  elseif arg[1]=='ensure'then ensure(arg[2],arg[3])
  elseif arg[1]=='inspect'then print(s.json.stringify(inspect(arg[2])))
  elseif arg[1]=='cancel'then cancel(arg[2])
  elseif arg[1]=='artifact'then artifact(arg[2])
  elseif arg[1]=='child-launch'then child_launch(arg[2])
  elseif arg[1]=='workspace'then print(workspace(arg[2],arg[3]))
  elseif arg[1]=='gateway'then gateway(arg[2],arg[3],arg[4],arg[5],arg[6])
  elseif arg[1]=='reap'then reap(arg[2]=='core')
  elseif arg[1]=='service'then reap(true);local args={};for i=5,#arg do args[#args+1]=arg[i]end;run(arg[2],arg[3],arg[4],args)
  elseif arg[1]=='run'then local args={};for i=5,#arg do args[#args+1]=arg[i]end;run(arg[2],arg[3],arg[4],args)
  else need(false,'Unknown runtime operation')end
end
local ok,err=pcall(main)
if not ok then io.stderr:write(type(err)=='table' and(err.code..': '..err.message)or tostring(err),'\n');os.exit(1)end
