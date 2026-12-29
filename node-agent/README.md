# Node Agent (被控节点长连接代理)

`node-agent` 是部署在远程节点 VPS 上的轻量级 Node.js 客户端程序（当前版本 **`1.6.2`**）。它通过 WebSocket 与主面板建立双向长连接，负责接收面板下发的配置更新与管理指令，并实时上报服务存活状态、系统资源用量与按用户计费的增量流量。

---

## 🚀 安装部署

### 1. 自动化安装（推荐）

在面板管理后台添加或部署节点时，主面板会自动通过 SSH 执行 `node-agent/install.sh` 完成安装并启动 `vless-agent.service`。

### 2. 手动安装

```bash
cd /root/panel/node-agent
./install.sh <server_url> <token> <node_id> [--check-ipv6]
```

**参数说明**：
- `server_url`：面板 WebSocket Endpoint（例：`wss://agent.yourdomain.com/ws/agent`）。
- `token`：节点专属授权凭证（来自 `nodes.agent_token`）。
- `node_id`：节点在面板中的数字 ID。
- `--check-ipv6` *(可选)*：优化 `accept_ra = 2`，防止开启转发后丢失 IPv6 默认路由。

---

## ⚙️ 配置文件

文件路径：`/etc/vless-agent/config.json`（权限 `0600`）

```json
{
  "server": "wss://agent.yourdomain.com/ws/agent",
  "token": "your-node-agent-token",
  "nodeId": 311,
  "checkIPv6": true
}
```

---

## ✨ 核心能力

- **WebSocket 双向长连接**：断线自动指数退避重连与心跳保活。
- **多协议服务监控与自愈**：实时监控 `xray` / `hysteria-server` 存活并在异常时自动拉起。
- **精准流量计费上报**：
  - **Xray**：通过 `127.0.0.1:10085` `statsquery -reset` 采集每用户 `uplink` / `downlink` 增量。
  - **Hysteria 2**：通过 `127.0.0.1:7653/traffic?clear=1` 采集每用户流量。
    - **`v1.6.1` 修复**：Hysteria 2 `/traffic` API 按**客户端视角**计数，`tx`（客户端发送）映射为 **`uplink`**，`rx`（客户端接收）映射为 **`downlink`**（修复 `1.6.0` 及更早版本上下行方向写反的问题）。
    - **`v1.6.2` 优化**：Hy2 瞬时测速告警阈值由 `200 Mbps` 上调至 `1000 Mbps`（冷却 `5 分钟`），避免正常测速误报；修复 Xray 预校验临时文件缺少 `.json` 后缀导致的回退 SSH 重启。
- **系统探针指标**：采集 CPU、内存、磁盘、Load、运行时间与网卡实时速率。
- **配置推送与自更新**：支持远程推送 Xray / Hysteria 2 配置、平滑重启以及面板一键批量 `self_update`。

---

## 🛠️ 服务管理

守护进程名称：`vless-agent.service`

```bash
systemctl status vless-agent
systemctl restart vless-agent
systemctl stop vless-agent
journalctl -u vless-agent -f -n 100
```
