# luci-app-casx

Cloud Auto Save X（CASX，网盘自动转存）的 iStoreOS / OpenWrt LuCI 应用（Docker 形态）。

- 底层镜像：`ozoo0/cloud-auto-save-x:latest`（x86_64 / aarch64，官方 README 声明两种架构均支持）
- 管理端口：`5115`（Web 管理 + 内置 302 服务），可在 LuCI 页面修改宿主机侧端口
- 反代端口：`5225`（媒体库反代），可在 LuCI 页面修改宿主机侧端口
- 数据卡：LuCI 中选择的 `config_path` 映射到容器 `/app/backend/data`（SQLite 库、配置、缓存、任务状态）
- 可选卡：`media_path` → `/media`，`strm_path` → `/strm`，`nasfile_path` → `/app/backend/data/sync/nasfile`
- 默认数据目录：优先使用 iStoreOS quickstart 的 `Configs/CASX`；无外置盘时回退 `/root/Configs/CASX`
- 镜像拉取加速：遵循 Docker 的全局镜像源设置；需要加速时在全局配置中启用 KSpeeder/iStoreEnhance。插件不提供独立加速开关，旧配置中的 `install_accelerated` 不再使用。

## 安装

1. 设备需已安装 Docker（iStore 商店的「Docker 镜像」）。
2. 在 LuCI「服务 → 网盘自动转存」选择数据路径（建议 NVMe/外置盘），保存并应用。
3. 首次打开面板后完成初始化向导并配置网盘账号。

## 回归测试

在本仓根目录运行 `python3 applications/luci-app-casx/tests/test_casx.py`。目录逻辑测试需要 Lua 5.1 或 LuaJIT 共享库；未安装时会明确显示跳过。测试使用临时目录和模拟 UCI/Docker 命令，不访问真实 Docker 服务。
