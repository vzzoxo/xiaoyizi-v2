# 小姨子的诱惑 (Xiaoyizi Panel)

> 面向个人与小型团队的多协议代理节点管理、智能订阅分发与流量经济面板。

[![Version](https://img.shields.io/badge/Version-4.1.1-blue.svg)](./package.json)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-20%2B-green.svg)](https://nodejs.org)
[![Express](https://img.shields.io/badge/Express-5-lightgrey.svg)](https://expressjs.com)
[![SQLite](https://img.shields.io/badge/SQLite-better--sqlite3-blue)](https://www.sqlite.org)

基于 **Node.js 20+ / Express 5 / SQLite (`better-sqlite3`, WAL)** 构建，采用 **Vision Pearl Bento** 浅色毛玻璃设计语言。集成了多协议节点编排、智能订阅分发与风控、实时探针监控、AWS 云平台自动化、国内单向被墙探测、统一商品兑换中心、双作物 3D 农场（含施肥与保护期）、工单系统、统一 Telegram 机器人以及数据库备份恢复。

---

## ✨ 核心特性

### 1. Vision Pearl Bento 界面体系
- **统一浅色毛玻璃风格**：覆盖用户总览、状态探针、商品兑换、账号设置、工单支持、登录认证与管理后台；配备统一 Vision Pearl SVG 图标与极简珍珠环 Logo。
- **管理后台与弹窗体验**：设置页采用 3 标签功能栏设计；后台与用户端模态框（如签到奖励卡、绑定邮箱弹窗）统一使用主题风格 `_confirm` / `_alert` 与居中遮罩层，消除层叠上下文遮挡问题。
- **性能与安全兼顾**：移除 `background-attachment: fixed` 与大尺寸 `filter: blur`，针对桌面/移动端及 Firefox 优化滚动流畅度；前端全面兼容严格 **Content-Security-Policy (CSP)** 与 CSRF 防护。

### 2. 多协议节点编排与自动化
- **协议支持**：原生支持 **VLESS Reality (TCP/WS)**、**Shadowsocks** 与 **Hysteria 2**；已适配 **Xray `26.12.22+` 扁平化 SOCKS5 outbound** 配置格式。
- **Node Agent 长连接**：通过 `/ws/agent` 双向长连接实现心跳保活、系统探针上报、精确上下行流量计量、配置推送与一键批量自更新（当前 Agent 版本 **`1.6.2`**）。
- **AWS 云平台自动化**：支持 EC2 / Lightsail 实例巡检、1 对 1 主节点自动绑定、定时/告警自动换 IP（含冷却与速率保护）、实例启停/销毁与清理。
- **国内单向被墙探测**：配合探测脚本（`templates/huawei-cn-probe.js`）上报 `/ops/api/probe/report`，精准识别单向阻断并触发告警或换 IP（含熔断保护）。
- **智能订阅与风控**：支持 `/sub/:token`、`/sub6/:token`、`/subhy2/:token`、`/suball/:token`（及对应二维码），按客户端 UA 自动生成 Clash / Sing-box / V2Ray / Shadowrocket / Quantumult X / Surge 等配置；支持 HMAC 签名（`off` / `observe` / `enforce`）、IP/Token 限流、多节点并发异常观察与 24h 多客户端自动重置。

### 3. 流量经济与互动玩法
- **随机签到奖励**：网页端与 Telegram Bot 同步签到，每日随机发放 **`1–5 GB`** 流量 + **`1–3 袋`** 农场肥料（肥料背包上限 **`100` 袋**）；签到后按钮自动禁用并展示已签到状态。
- **统一商品兑换中心 (`/shop`)**：
  - 使用可用流量原子兑换 **露珠青莲种子**、**月华宝莲种子**、**30 天邀请码**，并支持 **CDK 自动发货**（支持 `||` 多行排版与超长 CDK 分段投递）与 **人工发货** 虚拟商品。
  - **会员等级折扣**：普通 / VIP 原价、**SVIP 享 9 折**、**SSVIP 享 8 折**（商品页与农场内购种实时同步计价）。
  - **订单详情与邀请码追踪**：支持单笔订单详情查看；邀请码订单按状态展示复制链接（未使用）、被邀请人完整用户名（已使用）或已过期状态。
- **双作物 3D 农场 (`/farm-game`)**：
  - **露珠青莲**：`8 小时` 成熟，收获 **`2.5 GB`**，每茬最多被偷 `0.5 GB`（1 次）。
  - **月华宝莲**：`20 小时` 成熟，收获 **`5 GB`**，每茬最多被偷 `1 GB`（2 次）。
  - **成熟保护与偷菜规则**：成熟后享有 **`30 分钟` 保护期**禁止偷取；偷菜固定 `0.5 GB/次`，每人每日上限 **`5 次`**（封顶 `2.5 GB`）。
  - **施肥加速**：消耗 `1 袋` 肥料缩短成熟时间 **`2 小时`**，同一茬作物**不限施肥次数**。
  - **农场内直购种子**：支持 **Telegram WebApp (`initData`)** 与 **网页 Session** 双认证直接扣流量买种子。
- **仙姑灵签 (`/fortune`)**：保留完整代码，默认关闭；设置 `FORTUNE_ENABLED=true` 或 `settings.fortune_enabled='true'` 可随时开启。

### 4. 账号体系、安全日志与工单
- **邀请链接注册制**：登录页隐藏注册入口，仅允许通过商品中心兑换的 **30 天有效邀请链接** 注册；**NodeLoc 联合登录仅限已绑定老用户**。
- **邮箱绑定与独立密码 (`/settings`)**：支持 OAuth 用户绑定并验证唯一邮箱（数据库大小写不敏感唯一索引）以及设置独立登录密码。
- **安全日志隔离**：账号安全记录保留完整 IP 与客户端 UA（分页展示）；管理后台清理审计日志时自动保留用户安全日志不被误删。
- **工单系统 (`/tickets` & 后台)**：每人同时限 1 个未关闭工单，支持创建、追问、关闭与 TG 实时推送；**已关闭工单在两端隐藏回复框**，后端拦截误回复（`409`）。

### 5. 统一单 Telegram 机器人
- 统一使用 `TG_BOT_TOKEN` 承担所有用户交互、商品兑换与系统告警：
  - 支持原生 **Inline Keyboard 商店兑换与订单历史**、每日签到、农场入口、订阅获取、7 天流量图、工单回复推送与管理员日报概览。
  - 后台 **`TG / 通知`** 模块集中管理管理员 `chatId`、9 类告警事件开关（`tg_on_node_down` / `tg_on_node_blocked` / `tg_on_rotate` / `tg_on_abuse` / `tg_on_traffic` / `tg_on_register` / `tg_on_deploy` / `tg_on_ops` / `tg_on_ticket`）与 SMTP 邮件配置。

---

## 🚀 快速部署

### 1. 一键安装（Debian 11+ / Ubuntu 20.04+）

```bash
bash <(curl -sL https://raw.githubusercontent.com/vzzoxo/xiaoyizi-v2/main/install.sh)
```

### 2. 手动部署

```bash
git clone https://github.com/vzzoxo/xiaoyizi-v2.git /root/panel
cd /root/panel
npm ci --omit=dev
cp .env.example .env
# 编辑 .env：至少配置 PANEL_DOMAIN、PORT、SESSION_SECRET、OPS_API_KEY、TG_BOT_TOKEN
npm run pm2
```

### 3. 日常运维与校验

```bash
# 修改模板或 Tailwind 类名后重新编译样式
npm run build:css

# 运行测试套件
npm test

# 线上拉取更新并平滑重载
git pull --ff-only && pm2 reload xiaoyizi-v2
curl -s http://127.0.0.1:3000/healthz
pm2 logs xiaoyizi-v2 --lines 50 --nostream
```

---

## ⚙️ 关键环境变量

完整清单见 [`.env.example`](./.env.example)：

| 分类 | 主要变量 | 说明 |
| :--- | :--- | :--- |
| **基础服务** | `PANEL_DOMAIN`, `PORT`, `NODE_ENV`, `LOG_LEVEL`, `TZ`, `TRUST_PROXY`, `TRUST_PROXY_CIDRS` | 域名、监听端口（默认 `3000`）、反代信任配置 |
| **安全密钥** | `SESSION_SECRET`, `CRYPTO_KDF_SALT`, `OPS_API_KEY` | 会话与加密主密钥、`/ops/api/*` 鉴权密钥 |
| **Telegram** | `TG_BOT_TOKEN` | 统一功能 Bot 与通知/告警机器人令牌 |
| **NodeLoc** | `NODELOC_CLIENT_ID`, `NODELOC_CLIENT_SECRET`, `NODELOC_REDIRECT_URI`, `NODELOC_PAYMENT_SECRET` | OAuth 联合登录与支付回调配置 |
| **订阅风控** | `SUB_LINK_SIGN_MODE`, `SUB_LINK_SIGN_PARAM`, `SUB_CLIENT_FILTER_MODE`, `SUB_UA_ALLOWLIST`, `SUB_AUTO_RESET_UA_24H_LIMIT` | 订阅签名、UA 白名单、限流与自动重置 |
| **功能开关** | `FORTUNE_ENABLED` | 仙姑灵签开关（默认关闭） |
| **节点与探针** | `AGENT_WS_URL`, `STALE_AGENT_THRESHOLD_MS`, `CN_PROBE_CIRCUIT_FAIL_RATIO`, `AUTO_SWAP_COOLDOWN_MS` | Agent 直连地址、失联阈值、探针熔断与换 IP 冷却 |
| **数据保留** | `ONLINE_CACHE_TTL_MS`, `ONLINE_USER_WINDOW_MS`, `TRAFFIC_RAW_RETENTION_DAYS`, `TRAFFIC_DAILY_RETENTION_DAYS` | 在线窗口与流量数据保留策略 |

---

## 📁 目录结构

```text
.
├── src/
│   ├── app.js              # Express 5 应用入口与定时任务（清理、备份、巡检等）
│   ├── middleware/         # 认证、CSRF、CSP Nonce、限流、OPS 鉴权、错误处理
│   ├── routes/             # 面板、认证、订阅、统计、探针、商品、农场、工单、OPS/Agent 与 admin/
│   ├── services/           # 数据库、迁移、部署、商品、农场、AWS、健康巡检、通知、TG Bot、备份与 repos/
│   └── utils/              # VLESS/订阅生成、加密、TG WebApp 校验、时间与通用工具
├── views/                  # EJS 模板（partials/ 存放后台分栏与公共头尾）
├── public/                 # 静态资源（Vision Pearl CSS、Tailwind 产物、JS、Logo、农场与商品图标）
├── templates/              # 节点安装脚本与国内探测脚本（huawei-cn-probe.js 等）
├── node-agent/             # 节点端 WebSocket 长连接 Agent v1.6.3
├── scripts/                # 辅助运维脚本（如健康检查）
├── test/                   # Node.js 原生测试套件（npm test）
├── install.sh              # 一键安装脚本
└── ecosystem.config.js     # PM2 进程配置
```

---

## 📖 关联文档

- 🔌 [API 接口参考](./README-API.md)
- 🤖 [Node Agent 文档](./node-agent/README.md)

## 📜 开源协议

[MIT License](./LICENSE)
