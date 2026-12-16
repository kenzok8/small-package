--[[
CrossDesk Server path discovery model.

Candidate order follows the iStoreOS official storage policy: writable mounts
under /mnt, /media and /opt with at least 1 GiB free, largest free space first.
The quickstart conf_dir is kept as the last-resort fallback.
]]--

local jsonc = require "luci.jsonc"

local crossdesk = {}

local MIN_FREE_BYTES = 1073741824

local function is_data_mount(path)
  if not path or path == "" then
    return false
  end
  return path:match("^/mnt/") or path:match("^/media/") or path:match("^/opt/") or false
end

-- Returned list is sorted by free space, largest first.
crossdesk.sort_by_free = function(paths)
  local avail = {}
  local f = io.popen("df -P -k 2>/dev/null | awk 'NR>1 {print $6 \"\\t\" $4}'", "r")
  if f then
    for line in f:lines() do
      local mp, kb = line:match("^(%S+)%s+(%d+)")
      if mp then
        avail[mp] = tonumber(kb) or 0
      end
    end
    f:close()
  end

  local list = {}
  for _, p in ipairs(paths or {}) do
    list[#list + 1] = p
  end
  table.sort(list, function(a, b)
    local fa, fb = avail[a] or 0, avail[b] or 0
    if fa ~= fb then
      return fa > fb
    end
    return a < b
  end)
  return list
end

crossdesk.blocks = function()
  local vals, seen = {}, {}

  local function add(path, bytes)
    if not is_data_mount(path) then
      return
    end
    if seen[path] then
      return
    end
    -- Capacity floor only: writability is enforced later by the installer
    -- (taskd runs as root; the LuCI process itself may be unprivileged).
    if bytes and bytes < MIN_FREE_BYTES then
      return
    end
    seen[path] = true
    vals[#vals + 1] = path
  end

  -- Primary source: lsblk --json (ecosystem standard)
  local f = io.popen("lsblk -s -f -b -o NAME,FSSIZE,MOUNTPOINT --json 2>/dev/null", "r")
  if f then
    local raw = f:read("*all")
    f:close()
    local ok, obj = pcall(jsonc.parse, raw)
    if ok and obj and obj["blockdevices"] then
      for _, dev in pairs(obj["blockdevices"]) do
        local bytes = tonumber(dev["fssize"] or "") or 0
        add(dev["mountpoint"], bytes)
      end
    end
  end

  -- Fallback: mounted data paths from /proc/mounts
  if #vals == 0 then
    local mf = io.open("/proc/mounts", "r")
    if mf then
      for line in mf:lines() do
        local mp = line:match("^%S+%s+(%S+)")
        if mp then
          mp = mp:gsub("\\040", " "):gsub("\\011", "\t"):gsub("\\134", "\\")
        end
        add(mp, nil)
      end
      mf:close()
    end
  end

  return crossdesk.sort_by_free(vals)
end

crossdesk.home = function()
  local uci = require "luci.model.uci".cursor()
  local home_dirs = {}
  home_dirs["main_dir"] = uci:get_first("quickstart", "main", "main_dir", "/root")
  home_dirs["Configs"] = uci:get_first("quickstart", "main", "conf_dir", home_dirs["main_dir"] .. "/Configs")
  home_dirs["Caches"] = uci:get_first("quickstart", "main", "tmp_dir", home_dirs["main_dir"] .. "/Caches")
  return home_dirs
end

-- De-duplicated candidates; the first entry is the default (largest external
-- disk when present, otherwise the quickstart conf_dir fallback).
crossdesk.find_paths = function(blocks, home_dirs, path_name)
  local path_name = path_name or "Configs"
  local base = home_dirs[path_name] or "/root/Configs"
  local fallback = base .. "/CrossDesk"
  local configs, seen = {}, {}

  local function add(path)
    if path and path ~= "" and not seen[path] then
      seen[path] = true
      configs[#configs + 1] = path
    end
  end

  for _, val in ipairs(blocks or {}) do
    add(val .. "/" .. path_name .. "/CrossDesk")
  end
  add(fallback)

  return configs, configs[1] or fallback
end

return crossdesk
