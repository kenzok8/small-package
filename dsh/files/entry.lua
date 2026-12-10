#!/usr/bin/lua
-- One owning manifest, reconciled to the active backend's actual capability.
-- Old third-party containers keep their direct entry until an explicit image
-- upgrade succeeds. Merely upgrading the OpenWrt package never pulls an image.
local fs=require('nixio.fs')
local nixio=require('nixio')
local json=require('luci.jsonc')
local file='/usr/share/dsh/dsh-plugin.json'
local st=assert(fs.lstat(file),'Missing DSH manifest')
assert(st.type=='reg'and st.uid==0,'Invalid DSH manifest ownership')
local mode=assert(arg[1]);assert(mode=='apps'or mode=='legacy')
local manifest=assert(json.parse(assert(fs.readfile(file))))
if mode=='apps'then
  manifest.backend={type='http',scheme='http',host='127.0.0.1',transport='tcp',
    upstreamBasePath='/apps/dsh/',pathMode='preserve',proxyMode='app-base',
    values={port={default=13080,keys={uci='dsh.@main[0].port'}},externalPortEnabled={default=false}}}
else manifest.backend=nil end
local pending=file..'.new-'..nixio.getpid()
assert(fs.writefile(pending,json.stringify(manifest)..'\n'))
assert(fs.chmod(pending,'644'));assert(fs.rename(pending,file))
