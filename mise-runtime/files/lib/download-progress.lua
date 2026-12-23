-- Best-effort observations only. Never writes task state or affects completion.
local s=require('system')
local M={}
function M.clear(work)
  pcall(s.fs.unlink,work..'/download-progress.json')
end
function M.mark(work,artifact,source,stage)
  M.clear(work)
  pcall(s.write,work..'/download-progress.json',{
    sha256=artifact.sha256,filename=(artifact.url:gsub('%?.*$',''):match('/([^/]+)$')or'artifact'):sub(1,160),
    total_bytes=artifact.bytes,source=source,stage=stage or'download',started=os.time()
  })
end
function M.read(work)
  local ok,value=pcall(function()
    local dir=s.fs.lstat(work)
    if not dir or dir.type~='dir'then return nil end
    local marker=work..'/download-progress.json'
    local st=s.fs.lstat(marker)
    if not st or st.type~='reg'or st.size>4096 then return nil end
    local m=s.decode(marker)
    if type(m)~='table'or type(m.filename)~='string'or #m.filename>160
      or type(m.sha256)~='string'or #m.sha256~=64
      or(m.source~='origin'and m.source~='ks-cli')
      or(m.stage~='download'and m.stage~='verify')
      or type(m.started)~='number'or m.started>os.time()then return nil end
    local file=s.fs.lstat(work..'/download.part')
    if file and file.type~='reg'then return nil end
    local bytes=file and file.size or 0
    local total=type(m.total_bytes)=='number'and m.total_bytes>0 and m.total_bytes or nil
    -- Do not claim a total when a download source is writing unexpected bytes.
    if total and bytes>total then total=nil end
    -- Downloads run sequentially but a read can straddle two different files.
    -- Discard a mixed observation and let the next poll see the new file.
    local current=s.decode(marker)
    if not current or current.sha256~=m.sha256 or current.stage~=m.stage
      or current.started~=m.started then return nil end
    local elapsed=os.time()-m.started
    return {filename=m.filename,source=m.source,stage=m.stage,received_bytes=bytes,
      total_bytes=total,average_bytes_per_second=m.stage=='download'and elapsed>0 and bytes>0 and bytes/elapsed or nil}
  end)
  return ok and value or nil
end
return M
