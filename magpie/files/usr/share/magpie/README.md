# magpie for iStoreOS

把 [yetone/magpie](https://github.com/yetone/magpie) 官方发布的 Linux 终端版（nogui CLI + Web UI）重新打包成
iStoreOS 的 `.ipk`（24.10，opkg）和 `.apk`（25.12，apk）。**一个包装完**：magpie 服务、procd 启动脚本和
LuCI 页面都在同一个包里；没有改官方二进制。

- 上游：`v0.1.7217`（官方 `magpie-cli-linux-amd64` / `magpie-cli-linux-arm64`，MIT）
- 包版本：ipk `0.1.7217-2`；apk `0.1.7217-r2`
- iStoreOS 24.10 用 `opkg` 装 `.ipk`；25.12 起换 `apk` 装 `.apk`，两种不能互装
- 文件都在 `dist/`，SHA-256 在 [`dist/SHA256SUMS.txt`](dist/SHA256SUMS.txt)

## 选包

| 固件 | x86_64 | aarch64 |
|---|---|---|
| iStoreOS 24.10（opkg） | `magpie_0.1.7217-2_x86_64.ipk` | `magpie_0.1.7217-2_aarch64_cortex-a53.ipk` |
| iStoreOS 25.12（apk） | `magpie_0.1.7217-2_x86_64.apk` | `magpie_0.1.7217-2_aarch64_generic.apk` |

装完在 LuCI 里：**服务 → Magpie**，七页：

| 页面 | 内容 |
|---|---|
| 概览 | 服务状态与版本、供应商就绪情况、今日用量、一键启停/重启 |
| 网关 | 网关状态、客户端地址、网关密钥（caller key）列表 |
| 供应商 | API 供应商与插件供应商的状态、密钥是否已设、模型数 |
| 路由分组 | 每个分组的成员与是否就绪 |
| 用量 | 今天/7 天/30 天/全部：调用、Token、花费，按供应商和模型分列 |
| 服务设置 | `/etc/config/magpie` 的表单（启停、监听地址、Web 密钥、自动更新） |
| 控制台 | 一个链接，在新标签页打开 magpie 自己的 Web UI（不嵌入 LuCI） |

概览/网关/供应商/分组/用量这五页读的是 magpie 自己的 Web API：magpie 的 Web UI 只认 `magpie_web_<port>` 这个
cookie（Bearer / x-api-key 都是 401），LuCI 与它不同源拿不到，所以由路由器本机带头请求
`127.0.0.1:3430`，密钥直接用 `/etc/config/magpie` 里的 `web_key`。Web UI 里能改的东西（密钥、登录、
路由策略）在控制台里改，LuCI 负责看得见、调得动服务。

## 安装

### iStoreOS 24.10（opkg）

```sh
scp magpie_0.1.7217-2_x86_64.ipk root@192.168.x.x:/tmp/
# 在路由器上：
opkg update
opkg install /tmp/magpie_0.1.7217-2_x86_64.ipk
```

### iStoreOS 25.12（apk）

```sh
scp magpie_0.1.7217-2_x86_64.apk root@192.168.x.x:/tmp/
# 在路由器上：
apk add --allow-untrusted /tmp/magpie_0.1.7217-2_x86_64.apk
```

apk 包没签 iStoreOS 的私钥，所以要 `--allow-untrusted`。也可以走 LuCI 的「系统 → 软件包 → 上传软件包」
或 iStore 的「手动安装」。卸载：24.10 `opkg remove magpie`；25.12 `apk del magpie`。

**从旧的两包版升级**：先卸掉独立的页面包，再装这个（否则两个包都声明了
`/usr/lib/lua/luci/controller/magpie.lua`，会互相覆盖）：

```sh
opkg remove luci-app-magpie
opkg install --force-reinstall /tmp/magpie_0.1.7217-2_x86_64.ipk
```

安装脚本会自动：生成一个随机 Web 管理密钥 → 清 LuCI 缓存（菜单立刻出现）→ 建 musl 别名 →
启用并启动 magpie → 把浏览器链接写到 `/etc/magpie/web-url.txt` → 把 `/etc/magpie` 加进
`/etc/sysupgrade.conf`（升级保留数据）。

## 使用

1. LuCI 打开 **服务 → Magpie**。
2. 或 `cat /etc/magpie/web-url.txt` 取得链接（`http://<路由器IP>:3430/?k=<web_key>`），
   `magpie-web-url` 也可以重新生成链接。`?k=` 的 Web 管理密钥等同管理员密码，不要外传。
3. 命令行：`magpie --help`、`magpie status`、`magpie gateway-key add "我的电脑"`、`magpie gateway-key list`。

网关（同机不需要 key；别的机器要带已启用的 gateway key）：

- OpenAI 兼容：`http://<路由器IP>:3425/v1`（Chat Completions、Responses）
- Anthropic：`http://<路由器IP>:3425/v1/messages`
- 模型列表：`http://<路由器IP>:3425/v1/models`

## 配置

`/etc/config/magpie`（LuCI 的「服务设置」页就是这个文件）：

```
config magpie 'main'
	option enabled '1'                    # 0 = 关闭整个服务
	option gateway_addr '0.0.0.0:3425'     # 只想本机用改成 127.0.0.1:3425
	option web_enabled '1'                # 0 = 不运行 Web UI
	option web_addr '0.0.0.0:3430'
	option web_key '<安装时随机生成>'      # Web UI 链接里的 k= 密钥
	option auto_update '1'                # 跟随官方 CLI 的自动更新，见下一节
```

改完 `/etc/init.d/magpie restart`。服务是 procd：`/etc/init.d/magpie start|stop|restart|enable|disable`；
日志看 `logread -e magpie`。数据目录在 `/etc/magpie/{config,cache,data,state,home}`，升级保留。

## 插件与 Bun（iStoreOS 是 musl）

社区插件（`workbuddy`、`trae-cn` 之类）跑在 Bun 上，magpie 第一次需要插件时自己下载 Bun。它靠
`/lib/libc.musl-<arch>.so.1` 判断这台机器是不是 musl；OpenWrt 把同一个 loader 装成
`/lib/ld-musl-<arch>.so.1`，没有那个名字，于是 magpie 会当成 glibc、去下 glibc 版 Bun，起不来
（`the build doesn't match this system's C library`）。

包里带 `/usr/libexec/magpie/musl-alias.sh`（装完和每次启动各跑一次，幂等），补上
`/lib/libc.musl-x86_64.so.1 -> ld-musl-x86_64.so.1`；postinst 还会删掉修复前下过的 glibc 版 Bun。
之后再 `magpie plugin add <名字>`，magpie 会自己下 `bun-linux-<arch>-musl-*`（约 145 MB，
校验和由 magpie 源码内置），不需要把 Bun 打进包。

Bun 需要 `libstdcpp6` 和 `libgcc1`，这两个是包的依赖，opkg/apk 会自动装。插件装好后登录：
`magpie plugin login workbuddy`。

## 自动跟进官方更新

magpie 更新很快（一天好几个版本），**不需要改我们这个壳**：magpie 自己带官方更新器，我们的包只是让它
在 iStoreOS 上按官方方式运行。

- 默认 `auto_update '1'`：init 每次启动时执行
  `magpie update auto on 1h` 和 `magpie settings set autoRestart true`。
  之后 `magpie serve --web=...`（我们的服务）会每 1 小时向 usemagpie.ai 检查官方 release，
  下载官方 `magpie-cli-linux-<arch>`、校验签名 SHA-256 后替换 `/usr/bin/magpie`，空闲时自己重启。
- 手动：`magpie update check`、`magpie update`；或直接 `magpie update auto on 24h` / `magpie update auto off`。
- 关掉：LuCI 设置里 `auto_update` 设 0，或 `magpie update auto off`。
- 这个更新器会绕过 opkg/apk，所以 `opkg list-installed` 的版本号不会变（仍显示 0.1.7217），
  但 `magpie --version` 会是新版；重新安装本包会把 `/usr/bin/magpie` 换回包里的 0.1.7217。

## 包内容

```
/usr/bin/magpie                             官方 magpie-cli-linux-<arch>（原样，未修改）
/usr/bin/magpie-web-url                     打印 Web UI 链接的小脚本
/etc/init.d/magpie                          procd 启动脚本（含 auto_update、musl 别名）
/etc/config/magpie                          UCI 配置（conffiles，升级保留）
/usr/libexec/magpie/musl-alias.sh           musl loader 别名（Bun 用）
/usr/share/magpie/{README.md,LICENSE}
/etc/magpie/{config,cache,data,state,home}/ 运行时数据目录
/usr/lib/lua/luci/controller/magpie.lua     LuCI 菜单与取数端点
/usr/lib/lua/luci/model/cbi/magpie.lua      服务设置页
/usr/lib/lua/luci/view/magpie/{overview,console,providers,groups,usage}.htm
/usr/share/rpcd/acl.d/luci-app-magpie.json  LuCI 的 UCI 读写授权
```

- 24.10 `.ipk`：OpenWrt 的 gzip tar（`debian-binary` + `data.tar.gz` + `control.tar.gz`）。
  `Architecture: x86_64` / `aarch64_cortex-a53`，
  `Depends: ca-bundle, libstdcpp6, libgcc1, luci-base, luci-compat`。
- 25.12 `.apk`：apk-tools 3 的 ADB 容器，`Arch: x86_64` / `aarch64_generic`，同样的依赖。
  按 OpenWrt `package-pack.mk` 的约定，包里还有 `/lib/apk/packages/magpie.{list,conffiles,conffiles_static}`。

## 由 GitHub Actions 构建与发布

包不由本机打包上传：`.github/workflows/packages.yml` 在 GitHub 上完成全部步骤——下载官方二进制、
按官方 `SHA256SUMS` 校验、建 apkbuilder、生成 4 个包、逐个回读校验、写 `SHA256SUMS.txt`，
最后挂到 Release 上。这样不必把 190 MB 从家用网络推上去，产物也能从源码复现。

- 发新版：改 `package/control.in` 的 `Version`，推一个 `v<上游版本>-<打包序号>` 的 tag，
  workflow 自动构建并创建（或覆盖同名资产的）Release。
- 手动跑：Actions → Packages → Run workflow，填上游版本（`v0.1.7217`）和要发布的 tag；
  tag 留空则只构建，产物在本次运行的 artifacts 里。
- 上游二进制取自 `https://github.com/yetone/magpie-releases/releases/download/<版本>/`，
  下载后按该 Release 的 `SHA256SUMS` 逐字节校验。

## 校验与本机复现

- 官方 `SHA256SUMS`（v0.1.7217）：`magpie-cli-linux-amd64` = `7b051676...d02ab45b`，
  `magpie-cli-linux-arm64` = `4ad29292...f2b3b3a5`；4 个包的 `/usr/bin/magpie` 与官方文件逐字节一致。
- 官方二进制是 `CGO_ENABLED=0` 的静态链接 Linux Go 程序（没有 PT_INTERP，不需要 glibc/WebKitGTK），
  在 iStoreOS 的 musl 用户空间可直接跑。
- `.apk` 用 `github.com/M0Rf30/pkgformat/apk/adb` 生成并重新读过逐文件校验（见 `VERIFICATION.md`）。
- LuCI 文件的来源在 `luci-app-magpie/`（`luasrc/` → `/usr/lib/lua/luci`，`root/` → `/`），
  由 `tools/build_ipk.py` 和 `tools/apkbuilder` 打进同一个包。

本机复现（`dist/` 里的文件就是 Release 上那 4 个，SHA-256 一致）：

```sh
mkdir -p dl && cd dl
base=https://github.com/yetone/magpie-releases/releases/download/v0.1.7217
curl -fSLO "$base/magpie-cli-linux-amd64" -O "$base/SHA256SUMS" && cd ..
(cd dl && grep -E '  magpie-cli-linux-amd64$' SHA256SUMS | sha256sum -c)

python tools/build_ipk.py dl/magpie-cli-linux-amd64 x86_64 dist/magpie_0.1.7217-2_x86_64.ipk
(cd tools/apkbuilder && go build -o apkbuilder .)
tools/apkbuilder/apkbuilder build dl/magpie-cli-linux-amd64 x86_64 dist/magpie_0.1.7217-2_x86_64.apk
```

**本机重建出来的包 SHA-256 会和 Release 上的不同**：那是 gzip 压缩层不同（本机 zlib 版本与 CI
runner 不同），不是内容不同。解包后 39 个条目、权限与 `control`（含 `Depends`）逐字节一致，
包内 `/usr/bin/magpie` 的 SHA-256 也等于官方那个。要一字不差就取 Release 上的文件。

iStore 商店上架情况见 [`ISTORE-STORE.md`](ISTORE-STORE.md)，详细校验记录见 [`VERIFICATION.md`](VERIFICATION.md)。
本包是社区重打包，不是 magpie 官方发布。端口冲突改配置即可。
