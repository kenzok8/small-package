from pathlib import Path
import json
import os
import re
import shlex
import shutil
import subprocess
import tempfile
import unittest


APP_DIR = Path(__file__).resolve().parents[1]


class ClassicKaiEntryContractTest(unittest.TestCase):
    def test_classic_navigation_is_not_duplicated_in_kaiplus_status(self):
        template = (APP_DIR / "luasrc/view/kaiplus/kaiplus_status.htm").read_text()
        self.assertNotIn("kaiplus-open-kai", template)
        self.assertNotIn("admin/services/kaiplus/classic", template)

    def test_classic_update_button_is_version_gated(self):
        template = (APP_DIR / "luasrc/view/kaiplus/classic_status.htm").read_text()
        marker = (APP_DIR / "root/usr/share/kaiplus/classic-version").read_text().strip()
        self.assertEqual(marker, "0.0.30-2")
        self.assertIn("st.installed && st.needs_update", template)
        self.assertEqual(template.count("<%:Update CLASSIC KAI%>"), 3)
        self.assertNotIn("<%:Check for updates%>", template)

    def test_classic_runtime_remains_an_optional_install(self):
        makefile = (APP_DIR / "Makefile").read_text()
        deps = re.search(r"^LUCI_DEPENDS:=(.*)$", makefile, re.M).group(1).split()
        self.assertIn("+kaiplus", deps)
        self.assertIn("+luci-lib-taskd", deps)
        self.assertIn("+luci-app-mise", deps)
        self.assertIn("+jsonfilter", deps)
        self.assertIn("mise-runtime (>=0.1.1-$(if $(CONFIG_USE_APK),r)2)", makefile)
        for package in ("kai", "kai-runtime-tools", "opencode", "kai-agent", "luci-app-kai"):
            self.assertNotIn("+" + package, deps)

    def test_lua_routes_installation_and_configuration(self):
        command = os.environ.get("LUA_COMMAND")
        if not command:
            lua = shutil.which("lua5.1") or shutil.which("lua") or shutil.which("luajit")
            if not lua:
                self.skipTest("Lua 5.1 required; LUA_COMMAND can use an SSH interpreter")
            command = shlex.quote(lua) + " -"
        paths = {
            "controller": "luasrc/controller/kaiplus.lua",
            "classic": "luasrc/model/kaiplus/classic.lua",
            "paths": "luasrc/model/kaiplus.lua",
            "form": "luasrc/model/cbi/kaiplus/classic.lua",
        }
        sources = "local sources = {}\n"
        for name, relative in paths.items():
            body = (APP_DIR / relative).read_text()
            self.assertNotIn("]====]", body)
            sources += f"sources.{name} = [====[{body}]====]\n"
        harness = (APP_DIR / "tests/classic_kai_runtime.lua").read_text()
        result = subprocess.run(shlex.split(command), input=sources + harness,
                                text=True, capture_output=True, timeout=45)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("classic KAI runtime checks passed", result.stdout)

    def test_installation_ui_retries_and_reloads_the_embedded_form(self):
        node = shutil.which("node")
        if not node:
            self.skipTest("Node.js required for browser behavior checks")
        template = (APP_DIR / "luasrc/view/kaiplus/classic_status.htm").read_text()
        script = re.search(r"<script[^>]*>(.*?)</script>", template, re.S).group(1)
        script = re.sub(r'<%=\s*installed and "true" or "false"\s*%>', "PAGE_INSTALLED", script)
        script = re.sub(r'<%=url\("([^"]+)"\)%>', r"/cgi-bin/luci/\1", script)
        script = re.sub(r"<%:([^%]+)%>", r"\1", script)
        self.assertNotIn("<%", script)
        harness = (APP_DIR / "tests/classic_kai_browser.cjs").read_text()
        result = subprocess.run([node, "-e", "const source = " + json.dumps(script) + ";\n" + harness],
                                text=True, capture_output=True, timeout=15)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_package_updates_are_version_gated_for_opkg_and_apk(self):
        source = (APP_DIR / "root/usr/libexec/kaiplus-classic").read_text()
        with tempfile.TemporaryDirectory(prefix="classic-kai-test-") as directory:
            root = Path(directory)
            stub = '''#!/bin/sh
case "${0##*/}" in
  pidof) [ "$TEST_RUNNING" = 1 ]; exit $?;;
  opkg)
    [ "$1" = compare-versions ] || exit 2
    # OPKG treats '<' as the legacy non-strict relation; '<<' is strict.
    case "$3" in '<') op=le;; '<<') op=lt;; '>=') op=ge;; *) exit 2;; esac
    dpkg --compare-versions "$2" "$op" "$4"; exit $?;;
  apk)
    if [ "$1" = query ]; then
      control="$TEST_INFO_DIR/$5.control"
      [ -f "$control" ] || exit 1
      sed -n 's/^Version: /Version: /p' "$control"
      exit 0
    fi
    if [ "$1" = version ] && [ "$2" = -t ]; then
      left=$(printf '%s' "$3" | sed 's/-r\\([0-9][0-9]*\\)$/-\\1/')
      right=$(printf '%s' "$4" | sed 's/-r\\([0-9][0-9]*\\)$/-\\1/')
      if dpkg --compare-versions "$left" lt "$right"; then echo '<'
      elif dpkg --compare-versions "$left" gt "$right"; then echo '>'
      else echo '='; fi
      exit 0
    fi
    exit 2;;
  uci)
    case "$*" in
      "-q get mise.main.storage_root") [ -n "$TEST_MISE_ROOT" ] && printf '%s\\n' "$TEST_MISE_ROOT"; exit ${TEST_MISE_ROOT:+0};;
      "-q get kai.@kai[0].data_dir") [ -n "$TEST_DATA_DIR" ] && printf '%s\\n' "$TEST_DATA_DIR"; exit ${TEST_DATA_DIR:+0};;
      "-q get quickstart.@main[0].conf_dir") printf '%s\\n' '/mnt/test/Configs'; exit 0;;
      "-q get kai.@kai[0].enabled") printf '%s\\n' "$TEST_ENABLED"; exit 0;;
    esac
    printf '%s %s\\n' "${0##*/}" "$*" >> "$TEST_LOG"
    exit 0;;
  kai-skills-classic)
    printf '%s %s\\n' "${0##*/}" "$*" >> "$TEST_LOG"
    if [ "$TEST_FAIL" = "${0##*/}:$1" ]; then exit 1; fi
    if [ "$1" = status ] && [ "$TEST_SKILLS_READY" != 1 ]; then exit 1; fi
    exit 0;;
  mise-runtime)
    printf '%s %s\\n' "${0##*/}" "$*" >> "$TEST_LOG"
    [ "$1" = request ] || exit 2
    if [ "$TEST_MISE_READY" = 1 ]; then
      printf '%s\\n' '{"schema_version":1,"ok":true,"value":{"online":true}}'
    else
      printf '{"schema_version":1,"ok":true,"value":{"online":false,"storage_error":"%s"}}\\n' "$TEST_RUNTIME_ERROR"
    fi
    exit 0;;
  jsonfilter)
    cat >/dev/null
    case "$*" in
      "-e @.value.online") [ "$TEST_MISE_READY" = 1 ] && printf '%s\\n' true || printf '%s\\n' false;;
      "-e @.value.storage_error") [ "$TEST_MISE_READY" = 1 ] || printf '%s\\n' "$TEST_RUNTIME_ERROR";;
      *) exit 2;;
    esac
    exit 0;;
  is-opkg)
    printf '%s %s\\n' "${0##*/}" "$*" >> "$TEST_LOG"
    if [ "$TEST_FAIL" = "${0##*/}:$1" ]; then exit 1; fi
    case "$1" in
      info)
        [ "$TEST_MISSING" = "$2" ] && exit 0
        case "$2" in
          kai|kai-agent) version="$TEST_FEED_KAI";;
          opencode) version="$TEST_FEED_OPENCODE";;
          *) version="$TEST_FEED_OTHER";;
        esac
        printf 'Version: %s\\n' "$version";;
      install)
        mkdir -p "$TEST_INFO_DIR"
        printf 'Version: %s\\n' "$TEST_FEED_KAI" > "$TEST_INFO_DIR/kai.control";;
    esac
    exit 0;;
esac
printf '%s %s\\n' "${0##*/}" "$*" >> "$TEST_LOG"
if [ "$TEST_FAIL" = "${0##*/}:$1" ]; then exit 1; fi
if [ "${0##*/}:$1" = "opencode-runtime:installed" ] && [ "$TEST_RUNTIME_READY" != 1 ]; then exit 1; fi
'''
            for name in ("apk", "is-opkg", "jsonfilter", "kai", "kai-skills-classic",
                         "mise-runtime", "opencode-runtime", "opkg", "pidof", "uci"):
                path = root / name
                path.write_text(stub)
                path.chmod(0o755)
            version_file = root / "classic-version"
            version_file.write_text("0.0.30-2\n")
            info_dir = root / "info"
            apk_arch = root / "apk-arch"
            script = source.replace('VERSION_FILE="/usr/share/kaiplus/classic-version"',
                                    'VERSION_FILE=' + shlex.quote(str(version_file)))
            script = script.replace('PACKAGE_INSTALLER="/bin/is-opkg"',
                                    'PACKAGE_INSTALLER=' + shlex.quote(str(root / "is-opkg")))
            script = script.replace("/usr/lib/opkg/info/", str(info_dir) + "/")
            script = script.replace("/etc/apk/arch", str(apk_arch))
            script = script.replace("/usr/share/kai/agent", str(root / "agent"))
            script = script.replace("/etc/init.d/kai", shlex.quote(str(root / "kai")))
            script = script.replace("/usr/libexec/opencode-runtime", shlex.quote(str(root / "opencode-runtime")))
            script = script.replace("/usr/libexec/kai-skills-classic", shlex.quote(str(root / "kai-skills-classic")))
            script = script.replace("/usr/sbin/mise-runtime", shlex.quote(str(root / "mise-runtime")))
            path = root / "helper.sh"
            path.write_text(script)

            def run(action, backend="opkg", installed="0.0.28-10", feed=None,
                    opencode_feed=None,
                    running="1", enabled="1", fail="", missing="",
                    runtime_ready="1", skills_ready="1",
                    data_dir="/mnt/test/Configs/KAI",
                    mise_root="/mnt/test/Runtime", mise_ready="1",
                    runtime_error="Persistent runtime storage is unavailable"):
                log = root / "commands.log"
                log.write_text("")
                shutil.rmtree(info_dir, ignore_errors=True)
                info_dir.mkdir()
                if installed:
                    (info_dir / "kai.control").write_text(f"Version: {installed}\n")
                if backend == "apk":
                    apk_arch.write_text("aarch64_generic\n")
                    feed = feed or "0.0.30-r2"
                    opencode_feed = opencode_feed or "2.4.1-r5"
                else:
                    apk_arch.unlink(missing_ok=True)
                    feed = feed or "0.0.30-2"
                    opencode_feed = opencode_feed or "2.4.1-5"
                env = {**os.environ, "PATH": str(root) + os.pathsep + os.environ["PATH"],
                       "TEST_LOG": str(log), "TEST_RUNNING": running,
                       "TEST_ENABLED": enabled, "TEST_FAIL": fail,
                       "TEST_MISSING": missing, "TEST_INFO_DIR": str(info_dir),
                       "TEST_FEED_KAI": feed, "TEST_FEED_OPENCODE": opencode_feed,
                       "TEST_FEED_OTHER": "1.0.0-1",
                       "TEST_RUNTIME_READY": runtime_ready,
                       "TEST_SKILLS_READY": skills_ready,
                       "TEST_DATA_DIR": data_dir,
                       "TEST_MISE_ROOT": mise_root,
                       "TEST_MISE_READY": mise_ready,
                       "TEST_RUNTIME_ERROR": runtime_error}
                result = subprocess.run(["sh", str(path), action], env=env,
                                        text=True, capture_output=True, timeout=10)
                return result, log.read_text().splitlines()

            result, _ = run("version-status")
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(json.loads(result.stdout), {
                "manager": "opkg", "required": "0.0.30-2",
                "installed": "0.0.28-10", "source": "package", "needs_update": True
            })
            result, _ = run("version-status", installed="0.0.30-2")
            self.assertFalse(json.loads(result.stdout)["needs_update"], result.stdout + result.stderr)
            result, _ = run("version-status", installed="0.0.31-1")
            self.assertFalse(json.loads(result.stdout)["needs_update"])
            result, _ = run("version-status", backend="apk", installed="0.0.28-r10")
            apk_status = json.loads(result.stdout)
            self.assertEqual((apk_status["manager"], apk_status["required"], apk_status["needs_update"]),
                             ("apk", "0.0.30-r2", True))
            result, _ = run("version-status", backend="apk", installed="0.0.30-r2")
            self.assertFalse(json.loads(result.stdout)["needs_update"])
            result, _ = run("version-status", backend="apk", installed="0.0.31-r1")
            self.assertFalse(json.loads(result.stdout)["needs_update"])

            packages = "kai app-meta-opencode opencode luci-app-opencode luci-app-mise mise-runtime kai-runtime-tools kai-agent"
            result, commands = run("update")
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertIn("is-opkg install " + packages, commands)
            self.assertFalse(any(" upgrade " in command for command in commands))
            self.assertEqual(commands[-3:], ["kai-skills-classic status", "kai-skills-classic upgrade", "kai restart"])

            result, commands = run("update", backend="apk", installed="0.0.28-r10")
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertIn("is-opkg install " + packages, commands)

            for backend, installed in (("opkg", "0.0.28-10"), ("apk", "0.0.28-r10")):
                result, commands = run("update", backend=backend, installed=installed, mise_root="")
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("Configure persistent runtime storage", result.stderr)
                self.assertFalse(any(command.startswith("is-opkg ") for command in commands))
                result, commands = run("update", backend=backend, installed=installed,
                                       mise_ready="0", runtime_error="Mounted disk identity changed")
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("Mounted disk identity changed", result.stderr)
                self.assertFalse(any(command.startswith("is-opkg ") for command in commands))

            result, commands = run("update", feed="0.0.28-10")
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("older than required", result.stderr)
            self.assertFalse(any(command.startswith("is-opkg install") for command in commands))

            result, commands = run("update", opencode_feed="2.4.1-4")
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("opencode", result.stderr)
            self.assertFalse(any(command.startswith("is-opkg install") for command in commands))

            result, commands = run("update", missing="kai-runtime-tools")
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("does not provide kai-runtime-tools", result.stderr)
            self.assertFalse(any(command.startswith("is-opkg install") for command in commands))

            result, commands = run("update", installed="0.0.30-2")
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(commands, [])
            self.assertIn("no update is needed", result.stdout)

            result, commands = run("install", installed="", data_dir="")
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertIn("is-opkg install " + packages, commands)
            self.assertEqual(commands[-4:], ["opencode-runtime installed", "uci set kai.@kai[0].data_dir=/mnt/test/Configs/KAI", "uci commit kai", "kai-skills-classic install"])

            result, commands = run("install", installed="", mise_root="")
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("Configure persistent runtime storage", result.stderr)
            self.assertFalse(any(command.startswith("is-opkg ") for command in commands))

            result, commands = run("update", fail="is-opkg:install")
            self.assertNotEqual(result.returncode, 0)
            self.assertNotIn("kai-skills-classic upgrade", commands)
            result, commands = run("unknown")
            self.assertEqual(result.returncode, 2)
            self.assertEqual(commands, [])


if __name__ == "__main__":
    unittest.main()
