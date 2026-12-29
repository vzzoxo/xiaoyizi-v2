<div align="center">

# Xiaoyizi v2 (小姨子面板)

**面向个人与小型团队的多协议代理节点管理、智能订阅分发与流量经济面板**

[![Version](https://img.shields.io/badge/Version-4.1.1-0284c7.svg)](./package.json)
[![Node.js](https://img.shields.io/badge/Node.js-20%2B-16a34a.svg)](https://nodejs.org)
[![Express](https://img.shields.io/badge/Express-5-475569.svg)](https://expressjs.com)
[![SQLite](https://img.shields.io/badge/SQLite-better--sqlite3%20(WAL)-0ea5e9.svg)](https://www.sqlite.org)
[![Agent](https://img.shields.io/badge/Node%20Agent-1.6.3-6366f1.svg)](./node-agent/README.md)
[![License: MIT](https://img.shields.io/badge/License-MIT-f59e0b.svg)](./LICENSE)

[界面预览](#-界面预览) · [核心特性](#-核心特性) · [架构概览](#-架构概览) · [快速部署](#-快速部署) · [配置说明](#-环境变量说明) · [API 文档](./README-API.md)

</div>

---

## 📖 项目简介

**Xiaoyizi v2** 基于 **Node.js 20+ / Express 5 / SQLite (`better-sqlite3`, WAL)** 构建，采用 **Vision Pearl Bento** 浅色毛玻璃设计语言，专注于 **VPS 一键部署与多协议节点运维**。

项目内置完整的节点编排、双向 WebSocket Agent 探针与精确流量计费、多客户端智能订阅与风控、AWS 云实例自动化、国内单向被墙探测、统一商品兑换中心、3D 双作物农场、工单支持、统一 Telegram 机器人以及数据库自动备份与回滚机制。

---

## 🖼️ 界面预览

> 以下预览图使用脱敏示例数据生成，不包含任何真实服务器地址、域名或账号信息。

### 用户总览面板
![用户总览面板](./docs/preview-overview.jpg)

### 管理后台 · 一键多协议部署与节点管理
![管理后台节点部署与列表](./docs/preview-admin.jpg)

### 节点实时探针监控
![节点实时探针监控](./docs/preview-monitor.jpg)

---

## ✨ 核心特性

### 🎨 Vision Pearl Bento 界面
- **统一浅色毛玻璃视觉**：覆盖用户总览、节点监控、商品兑换、账号设置、工单系统、认证页面与管理后台，适配桌面端与移动端。
- **密码显隐切换**：全部登录、注册、找回密码、部署 SSH / Socks5 与设置页密码输入框均配备 SVG 小眼睛切换按钮。
- **严格安全兼容**：全面兼容 **Content-Security-Policy (CSP Nonce)**、CSRF 校验与 `HttpOnly` 会话 Cookie。

### 🚀 多协议 VPS 一键部署与编排
- **四协议任意组合部署**：支持 **VLESS Reality (TCP)**、**VLESS + WS (CDN)**、**Hysteria 2 (UDP)** 与 **Shadowsocks (IPv6)** 同机一键组合部署。
- **每协议独立出口**：每个协议可独立选择「直连 / 复用公共落地 / 独立 Socks5 落地」，并适配 **Xray 扁平化 Socks5 outbound** 配置格式。
- **VLESS + WS 自动签证书**：内置 `templates/install-ws-cert.sh` 自动完成 Let's Encrypt 证书签发与续期 deploy hook，私钥权限收紧为 `root:nogroup 0640`。
- **加密预设管理**：默认 SSH 密码与多套公共 Socks5 落地模板均使用 AES 加密存储在数据库 `settings` 表中，源码零硬编码密码，前端永不回传明文。
- **安全配置推送**：Agent 在线时优先通过 WebSocket 推送；SSH 回退推送前自动执行 `xray -test` 预校验、备份与失败回滚。

### 📡 Agent 长连接、监控与自动化
- **Node Agent (`v1.6.3`)**：通过 `/ws/agent` 维持双向长连接，完成认证后才拉取/清零流量计数器，支持串行化配置更新与原地日志轮转。
- **AWS 云自动化**：支持 EC2 / Lightsail 实例巡检、1 对 1 节点绑定、告警/定时自动换 IP（含冷却、频率熔断及 IPv6/WS 域名保护）。
- **国内单向被墙探测**：搭配 `templates/huawei-cn-probe.js` 上报 `/ops/api/probe/report`，支持探针波动熔断与自动告警。
- **精细化运维保障**：支持手动批量清理离线/未知节点（弹窗预览节点列表、分批后台清理不阻塞在线服务），故障节点仅标记离线不自动删除。

### 🔗 智能订阅与风控
- **多端点输出**：`/sub/:token`、`/sub6/:token`、`/subhy2/:token`、`/suball/:token`（及二维码），自动识别 Clash / Sing-box / V2Ray / Shadowrocket / Quantumult X / Surge / 软路由等客户端 UA。
- **多层风控防护**：支持 HMAC 订阅签名（`off` / `observe` / `enforce`）、IP / Token 限流、ReDoS 安全 UA 白名单、多节点并发观察与 24h 多客户端自动重置。

### 🎮 流量经济、工单与 Telegram 机器人
- **每日随机签到**：网页端与 Telegram Bot 同步，随机发放流量与农场肥料。
- **统一商品中心 (`/shop`)**：原子扣除可用流量兑换农场种子、30 天邀请码、CDK 自动发货与人工虚拟商品，支持 SVIP / SSVIP 等级折扣与购买审计日志。
- **双作物 3D 农场 (`/farm-game`)**：支持露珠青莲与月华宝莲种植、施肥加速、成熟保护期与邻居偷菜（禁止无限流量账号偷菜）。
- **工单系统 (`/tickets`)**：支持用户提问、追问、关闭与 Telegram 实时推送。
- **单 Bot 统一集成**：统一使用 `TG_BOT_TOKEN` 驱动用户交互（签到、查询、兑换、订阅）与 9 类管理员告警推送（`tg_bot_token` 入库加密存储）。

---

## 🏗️ 架构概览

```mermaid
flowchart LR
  U["用户 / 客户端<br/>(Browser · Clash · Sing-box · Surge)"] -->|HTTPS| P["Nginx / 反代"]
  P --> A["Xiaoyizi v2 Panel<br/>(Express 5 · Node.js 20+)"]
  A --> DB[("SQLite (WAL)<br/>data/panel.db")]
  A <-->|"WebSocket /ws/agent"| AG["VPS Node Agent (v1.6.3)<br/>Xray · Hysteria 2"]
  AG -.->|"SSH 回退 (xray -test)"| A
  A <-->|"Bot API"| TG["Telegram"]
  A <-->|"EC2 / Lightsail API"| AWS["AWS Cloud"]
  PR["国内探测脚本<br/>huawei-cn-probe.js"] -->|"/ops/api/probe/report"| A
```

---

## 🚀 快速部署

### 环境要求
- **OS**：Debian 11+ / Ubuntu 20.04+（推荐）
- **Node.js**：`20.x` 或更高版本
- **数据库**：内置 SQLite（`better-sqlite3`，无需单独安装数据库服务）

### 方式一：一键脚本安装

```bash
bash <(curl -sL https://raw.githubusercontent.com/vzzoxo/xiaoyizi-v2/main/install.sh)
```

### 方式二：手动部署（PM2）

```bash
git clone https://github.com/vzzoxo/xiaoyizi-v2.git /root/panel
cd /root/panel
npm ci --omit=dev
cp .env.example .env
# 编辑 .env，至少填写 PANEL_DOMAIN、PORT、SESSION_SECRET、OPS_API_KEY
npm run pm2
```

### 方式三：使用 Docker 镜像构建运行

```bash
docker build -t xiaoyizi-v2 .
docker run -d --name xiaoyizi-v2 \
  -p 3000:3000 \
  --env-file .env \
  -v $(pwd)/data:/app/data \
  xiaoyizi-v2
```

> 建议在面板前方放置 Nginx / Caddy 并配置 HTTPS 证书。

---

## ⚙️ 环境变量说明

完整示例与注释见 [`.env.example`](./.env.example)：

| 分类 | 核心变量 | 说明 |
| :--- | :--- | :--- |
| **基础配置** | `PANEL_DOMAIN`, `PORT`, `NODE_ENV`, `TZ`, `LOG_LEVEL` | 面板域名、端口（默认 `3000`）、环境与时区 |
| **代理信任** | `TRUST_PROXY`, `TRUST_PROXY_CIDRS`, `TRUST_CLOUDFLARE_HEADERS` | 反向代理及 Cloudflare 真实 IP 解析 |
| **安全密钥** | `SESSION_SECRET`, `CRYPTO_KDF_SALT`, `OPS_API_KEY` | 会话与 AES 加密主密钥（必填强随机值）、OPS API 密钥 |
| **Telegram** | `TG_BOT_TOKEN` | 统一功能与告警机器人令牌 |
| **OAuth 登录** | `NODELOC_CLIENT_ID`, `NODELOC_CLIENT_SECRET`, `NODELOC_REDIRECT_URI` | 可选第三方联合登录配置 |
| **订阅风控** | `SUB_LINK_SIGN_MODE`, `SUB_CLIENT_FILTER_MODE`, `SUB_UA_ALLOWLIST` | 签名校验、客户端白名单与自动重置策略 |
| **节点与探针** | `AGENT_WS_URL`, `STALE_AGENT_THRESHOLD_MS`, `CN_PROBE_CIRCUIT_FAIL_RATIO` | Agent 直连地址、失联阈值与探针熔断参数 |
| **数据保留** | `TRAFFIC_RAW_RETENTION_DAYS`, `TRAFFIC_DAILY_RETENTION_DAYS` | 原始流量明细与日统计保留天数 |
| **可选功能** | `FORTUNE_ENABLED`, `DEFAULT_SSH_PASSWORD` | 仙姑灵签开关（默认关闭）、可选环境变量默认 SSH 密码 |

---

## 🛠️ 常用运维与开发命令

```bash
# 重新编译 Tailwind CSS（修改 views/ 类名后执行）
npm run build:css

# 运行测试套件
npm test

# 拉取更新并平滑重载
git pull --ff-only && pm2 reload xiaoyizi-v2

# 健康检查与日志查看
curl -s http://127.0.0.1:3000/healthz
pm2 logs xiaoyizi-v2 --lines 50 --nostream
```

> **提示**：执行后台「在线恢复数据库」操作后，请重启一次面板进程（`pm2 restart xiaoyizi-v2`）以刷新会话存储连接句柄。

---

## 📁 目录结构

```text
.
├── src/
│   ├── app.js              # Express 5 应用入口、优雅停机与定时任务
│   ├── middleware/         # 鉴权、CSRF、CSP Nonce、限流（按真实 IP）与错误处理
│   ├── routes/             # 用户、认证、订阅、监控、商店、农场、工单、OPS/Agent 与 admin/
│   ├── services/           # 数据库、迁移、部署、健康检查、AWS、商城、农场、TG Bot、备份与 repos/
│   └── utils/              # 订阅生成、SNI 池、加密、IP 校验、时间与通用工具
├── views/                  # EJS 页面模板（partials/ 存放公共头尾与后台分栏）
├── public/                 # Vision Pearl CSS、Tailwind 产物、前端 JS 与图标资源
├── templates/              # Xray / Hysteria 2 / WS 证书安装脚本与国内探测脚本
├── node-agent/             # VPS 端 WebSocket Agent (v1.6.3)
├── docs/                   # 界面预览图
├── scripts/                # 辅助运维脚本
├── test/                   # Node.js 原生测试套件（190+ 用例）
├── Dockerfile              # 多阶段 Docker 构建文件
├── install.sh              # 一键安装脚本
└── ecosystem.config.js     # PM2 进程配置
```

---

## 🔐 安全说明

1. 务必在 `.env` 中为 `SESSION_SECRET` 与 `OPS_API_KEY` 设置高强度随机字符串，切勿提交 `.env`、`data/panel.db` 或 `backups/` 到版本库。
2. 面板访问日志（Morgan）自动脱敏订阅 token 与签名参数；管理接口回传错误均已脱敏。
3. 本项目默认不包含任何硬编码服务器 SSH 密码；推荐在后台使用「加密保存默认密码」或改用 SSH 密钥。

---

## 📚 相关文档

- 🔌 [API 接口参考](./README-API.md)
- 🤖 [Node Agent 文档](./node-agent/README.md)

## 📄 开源协议

本项目基于 [MIT License](./LICENSE) 开源。
