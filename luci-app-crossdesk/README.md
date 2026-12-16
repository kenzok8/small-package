# luci-app-crossdesk

iStoreOS / OpenWrt 的 CrossDesk Server 管理应用（Docker 形态，双容器：信令 + Coturn）。

## 结构

```
luci-app-crossdesk/
├── Makefile
├── .gitattributes              # LF，防 CRLF
├── luasrc/
│   ├── controller/crossdesk.lua
│   ├── model/crossdesk.lua     # blocks/home/find_paths
│   ├── model/cbi/crossdesk.lua # taskd.docker_map
│   └── view/crossdesk/status.htm
├── root/
│   ├── etc/config/crossdesk
│   └── usr/libexec/istorec/crossdesk.sh   # 8 子命令，755
├── po/zh-cn/crossdesk.po
└── tests/run.sh                # 隔离回归测试（stub docker/uci）
```

## 关键实现

- 容器：`crossdesk_server`（host 网络，挂载数据/日志目录）+ `crossdesk_coturn`（host 网络，读证书）。
- 密钥：首次安装自动生成 32 字节 hex 写入 UCI，之后保持不变（nonce 密钥变更会触发一次重认证）。
- IP：`internal_ip` 默认取 LAN 地址；`external_ip` 留空时等于内网地址，需在页面填写公网 IP。
- 证书：由镜像首次启动生成，根证书位于 `<config_path>/certs/api.crossdesk.cn_root.crt`，需导入客户端信任库。
- 端口：信令 `9099`（WSS）、`3478`（STUN/TURN）、媒体 `50000-60000/UDP`。

## 提交

按 iStore 三仓库顺序：源码 PR（openwrt-app-actions, main）→ 产物 PR（istore-repo, pending）→ 元数据 PR（openwrt-app-meta, main）。参见仓库根目录的 `istoreapp/README.md`。
