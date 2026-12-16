"""Isolated regressions for luci-app-casx; Docker and UCI calls never reach the host services."""

import ctypes
import ctypes.util
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest


APP = Path(__file__).resolve().parents[1]
SCRIPT = APP / "root/usr/libexec/istorec/casx.sh"


class LifecycleTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="casx-test-")
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.log = self.root / "docker-calls"
        self.log.touch()
        self.env = dict(os.environ, PATH=str(self.root) + ":" + os.environ["PATH"])
        self.env.update(
            REVIEW_LOG=str(self.log),
            REVIEW_CONFIG=str(self.root / "data"),
            REVIEW_MEDIA=str(self.root / "media"),
            REVIEW_STRM=str(self.root / "strm"),
            REVIEW_NASFILE=str(self.root / "nasfile"),
            REVIEW_IMAGE="ozoo0/cloud-auto-save-x:latest",
            REVIEW_HTTP_PORT="5115",
            REVIEW_REVERSE_PORT="5225",
            REVIEW_TZ="Asia/Shanghai",
            REVIEW_PULL_RESULT="0",
            REVIEW_RUN_RESULT="0",
        )
        self.env.pop("money", None)
        self.stub("uci", """#!/bin/sh
case "$2" in
  *config_path) printf '%s\\n' "$REVIEW_CONFIG" ;;
  *media_path) printf '%s\\n' "$REVIEW_MEDIA" ;;
  *strm_path) printf '%s\\n' "$REVIEW_STRM" ;;
  *nasfile_path) printf '%s\\n' "$REVIEW_NASFILE" ;;
  *image_name) printf '%s\\n' "$REVIEW_IMAGE" ;;
  *http_port) printf '%s\\n' "$REVIEW_HTTP_PORT" ;;
  *reverse_port) printf '%s\\n' "$REVIEW_REVERSE_PORT" ;;
  *zonename) printf '%s\\n' "$REVIEW_TZ" ;;
esac
""")
        self.stub("docker", """#!/bin/sh
{
  printf 'CALL\\n'
  for arg in "$@"; do printf '%s\\n' "$arg"; done
  printf 'END\\n'
} >> "$REVIEW_LOG"
action="$1"
if [ "$action" = "pull" ]; then
  exit "$REVIEW_PULL_RESULT"
fi
if [ "$action" = "run" ]; then
  exit "$REVIEW_RUN_RESULT"
fi
if [ "$action" = "ps" ]; then
  case " $* " in
    *" {{.Ports}} "*) printf '0.0.0.0:43065->5115/tcp, 0.0.0.0:43066->5225/tcp\\n' ;;
    *) printf 'running\\n' ;;
  esac
  exit 0
fi
exit 0
""")
        # Keep failure diagnostics isolated as well.
        self.stub("pgrep", "#!/bin/sh\nexit 1\n")

    def stub(self, name, content):
        path = self.root / name
        path.write_text(content)
        path.chmod(0o755)

    def execute(self, action="install", direct=False):
        self.log.write_text("")
        command = [str(SCRIPT), action]
        if not direct:
            command.insert(0, "sh")
        return subprocess.run(command, env=self.env, cwd=self.root,
                              text=True, capture_output=True)

    def calls(self):
        calls = []
        current = None
        for line in self.log.read_text().splitlines():
            if line == "CALL":
                current = []
            elif line == "END":
                if current is not None:
                    calls.append(current)
                current = None
            elif current is not None:
                current.append(line)
        return calls

    def test_entrypoint_and_lifecycle_actions(self):
        for action in ("install", "upgrade", "start", "stop", "restart", "rm", "status", "port"):
            with self.subTest(action=action):
                result = self.execute(action, direct=True)
                self.assertEqual(result.returncode, 0, result.stderr)
                if action in ("install", "upgrade"):
                    self.assertEqual([call[0] for call in self.calls()], ["pull", "rm", "run"])
                elif action == "status":
                    self.assertEqual(result.stdout.strip(), "running")
                elif action == "port":
                    self.assertEqual(result.stdout.strip(), "43065")
                else:
                    expected = ["rm", "-f", "casx"] if action == "rm" else [action, "casx"]
                    self.assertEqual(self.calls(), [expected])

    def test_mount_paths_are_literal(self):
        for name in ("with spaces", "config$money", 'config"quote', "config'quote",
                     "config$(touch injected)", "config`touch injected`"):
            with self.subTest(name=name):
                self.env["REVIEW_CONFIG"] = str(self.root / name)
                result = self.execute()
                self.assertEqual(result.returncode, 0, result.stderr)
                run = self.calls()[-1]
                self.assertEqual(run[run.index("-v") + 1], self.env["REVIEW_CONFIG"] + ":/app/backend/data")
                self.assertTrue(Path(self.env["REVIEW_CONFIG"]).is_dir())
                self.assertFalse((self.root / "injected").exists())

    def test_optional_mounts_and_ports_are_literal(self):
        self.env.update(REVIEW_MEDIA="media$(touch injected)",
                        REVIEW_STRM="strm`touch injected`",
                        REVIEW_NASFILE="nas$(touch injected)",
                        REVIEW_HTTP_PORT="61115",
                        REVIEW_REVERSE_PORT="62225")
        result = self.execute()
        self.assertEqual(result.returncode, 0, result.stderr)
        run = self.calls()[-1]
        volumes = [run[i + 1] for i, arg in enumerate(run) if arg == "-v"]
        ports = [run[i + 1] for i, arg in enumerate(run) if arg == "-p"]
        for host, guest in ((self.env["REVIEW_MEDIA"], "/media"),
                            (self.env["REVIEW_STRM"], "/strm"),
                            (self.env["REVIEW_NASFILE"], "/app/backend/data/sync/nasfile")):
            self.assertIn(host + ":" + guest, volumes)
        self.assertIn("61115:5115", ports)
        self.assertIn("62225:5225", ports)
        self.assertFalse((self.root / "injected").exists())

    def test_optional_mounts_can_be_empty(self):
        self.env.update(REVIEW_MEDIA="", REVIEW_STRM="", REVIEW_NASFILE="")
        result = self.execute()
        self.assertEqual(result.returncode, 0, result.stderr)
        run = self.calls()[-1]
        self.assertFalse(any(":/media" in arg or ":/strm" in arg
                             or "sync/nasfile" in arg for arg in run))
        self.assertIn("PORT=5115", run)
        self.assertIn("REVERSE_PORT=5225", run)

    def test_image_and_timezone_are_literal_arguments(self):
        self.env.update(REVIEW_IMAGE="custom$(touch injected):latest",
                        REVIEW_TZ="Custom$(touch${IFS}injected)")
        result = self.execute()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.calls()[0], ["pull", self.env["REVIEW_IMAGE"]])
        run = self.calls()[-1]
        self.assertEqual(run[-1], self.env["REVIEW_IMAGE"])
        self.assertIn("TZ=" + self.env["REVIEW_TZ"], run)
        self.assertFalse((self.root / "injected").exists())

    def test_defaults_and_optional_timezone(self):
        self.env.update(REVIEW_HTTP_PORT="", REVIEW_REVERSE_PORT="",
                        REVIEW_IMAGE="", REVIEW_TZ="")
        result = self.execute()
        self.assertEqual(result.returncode, 0, result.stderr)
        run = self.calls()[-1]
        ports = [run[i + 1] for i, arg in enumerate(run) if arg == "-p"]
        self.assertEqual(run[-1], "ozoo0/cloud-auto-save-x:latest")
        self.assertIn("5115:5115", ports)
        self.assertIn("5225:5225", ports)
        self.assertFalse(any(arg.startswith("TZ=") for arg in run))

    def test_empty_config_stops_before_docker(self):
        self.env["REVIEW_CONFIG"] = ""
        self.assertNotEqual(self.execute().returncode, 0)
        self.assertEqual(self.calls(), [])

    def test_pull_failure_preserves_existing_container(self):
        self.env["REVIEW_PULL_RESULT"] = "1"
        result = self.execute()
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(self.calls(), [["pull", self.env["REVIEW_IMAGE"]]])

    def test_run_failure_is_reported(self):
        self.env["REVIEW_RUN_RESULT"] = "125"
        self.assertEqual(self.execute().returncode, 125)


class ConfigPathTests(unittest.TestCase):
    def test_quickstart_defaults_and_disk_candidates(self):
        # Use Lua 5.1, matching LuCI, without requiring an installed Lua CLI.
        name = ctypes.util.find_library("luajit-5.1") or ctypes.util.find_library("lua5.1")
        if not name:
            self.skipTest("Lua 5.1 or LuaJIT shared library is required")
        lua = ctypes.CDLL(name)
        lua.luaL_newstate.restype = ctypes.c_void_p
        lua.luaL_openlibs.argtypes = [ctypes.c_void_p]
        lua.luaL_loadstring.argtypes = [ctypes.c_void_p, ctypes.c_char_p]
        lua.lua_pcall.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_int, ctypes.c_int]
        lua.lua_tolstring.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_void_p]
        lua.lua_tolstring.restype = ctypes.c_char_p
        lua.lua_close.argtypes = [ctypes.c_void_p]
        state = lua.luaL_newstate()
        self.addCleanup(lua.lua_close, state)
        lua.luaL_openlibs(state)
        code = """
local values = {}
package.preload['luci.jsonc'] = function() return {} end
package.preload['luci.model.uci'] = function()
  return {cursor=function() return {get_first=function(_, _, _, key, default)
    return values[key] or default
  end} end}
end
local model = dofile(%s)
local function check(blocks, settings, path_name, appname, expected)
  values = settings
  local paths, default = model.find_paths(blocks, model.home(), path_name, appname)
  assert(default == expected, 'wrong default: ' .. default)
  local found = false
  for _, path in ipairs(paths) do if path == default then found = true end end
  assert(found, 'default must be selectable')
  for _, block in ipairs(blocks) do
    found = false
    for _, path in ipairs(paths) do
      if path == block .. '/' .. path_name .. '/' .. appname then found = true end
    end
    assert(found, 'missing disk candidate')
  end
  local seen = {}
  for _, path in ipairs(paths) do
    assert(not seen[path], 'duplicate candidate')
    seen[path] = true
  end
end
check({'/mnt/disk'}, {conf_dir='/mnt/custom'}, 'Configs', 'CASX', '/mnt/custom/CASX')
check({}, {conf_dir='/mnt/custom'}, 'Configs', 'CASX', '/mnt/custom/CASX')
check({}, {}, 'Configs', 'CASX', '/root/Configs/CASX')
check({}, {main_dir='/mnt/main'}, 'Configs', 'CASX', '/mnt/main/Configs/CASX')
check({'/mnt/first', '/mnt/second'}, {}, 'Configs', 'CASX', '/mnt/first/Configs/CASX')
check({'/mnt/disk'}, {conf_dir='/mnt/disk/Configs'}, 'Configs', 'CASX', '/mnt/disk/Configs/CASX')
check({'/mnt/disk'}, {main_dir='/mnt/main'}, 'Configs', 'CASX', '/mnt/main/Configs/CASX')
check({'/mnt/disk'}, {pub_dir='/mnt/media'}, 'Public', 'Media', '/mnt/media/Media')
check({}, {}, 'Public', 'STRM', '/root/Public/STRM')
""" % json.dumps(str(APP / "luasrc/model/casx.lua"))
        result = lua.luaL_loadstring(state, code.encode())
        if result == 0:
            result = lua.lua_pcall(state, 0, 0, 0)
        self.assertEqual(result, 0, lua.lua_tolstring(state, -1, None))


if __name__ == "__main__":
    unittest.main(verbosity=2)
