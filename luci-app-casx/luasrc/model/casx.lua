local jsonc = require "luci.jsonc"

local casx = {}

casx.blocks = function()
  local f = io.popen("lsblk -s -f -b -o NAME,FSSIZE,MOUNTPOINT --json", "r")
  local vals = {}
  if f then
    local ret = f:read("*all")
    f:close()
    local obj = jsonc.parse(ret)
    if obj and obj["blockdevices"] then
      for _, val in pairs(obj["blockdevices"]) do
        local fsize = val["fssize"]
        if fsize ~= nil and string.len(fsize) > 10 and val["mountpoint"] then
          -- fssize > 1G
          vals[#vals+1] = val["mountpoint"]
        end
      end
    end
  end
  return vals
end

casx.home = function()
  local uci = require "luci.model.uci".cursor()
  local home_dirs = {}
  home_dirs["main_dir"] = uci:get_first("quickstart", "main", "main_dir", "/root")
  home_dirs["Configs"] = uci:get_first("quickstart", "main", "conf_dir", home_dirs["main_dir"].."/Configs")
  home_dirs["Public"] = uci:get_first("quickstart", "main", "pub_dir", home_dirs["main_dir"].."/Public")
  home_dirs["Caches"] = uci:get_first("quickstart", "main", "tmp_dir", home_dirs["main_dir"].."/Caches")
  return home_dirs
end

-- Return the selectable paths plus the default one.
-- The default is always part of the candidates, duplicates are removed, and
-- with no data disk it falls back to the quickstart config directory.
casx.find_paths = function(blocks, home_dirs, path_name, appname)
  local default_path = home_dirs[path_name] .. "/" .. appname

  if default_path == "/root/" .. path_name .. "/" .. appname and #blocks > 0 then
    default_path = blocks[1] .. "/" .. path_name .. "/" .. appname
  end

  local paths = { default_path }
  local seen = { [default_path] = true }
  for _, val in ipairs(blocks) do
    local path = val .. "/" .. path_name .. "/" .. appname
    if not seen[path] then
      table.insert(paths, path)
      seen[path] = true
    end
  end

  return paths, default_path
end

return casx
