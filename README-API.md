# API 接口参考

本文档列出 **小姨子面板 (Xiaoyizi Panel)** 当前生效的主要 HTTP 与 WebSocket 接口。

---

## 🔐 鉴权约定

1. **Web 会话接口 (`Session`)**：使用 `express-session`（Cookie 名 `__panel_sid`，`httpOnly`、`secure`、`sameSite: 'lax'`）；写操作受 CSRF 保护（请求头 `X-CSRF-Token` 或表单字段 `_csrf`）。
2. **管理员接口 (`Admin`)**：除 Web Session 外还要求当前用户为管理员且未被封禁；写操作同样受 CSRF 保护。
3. **农场双认证接口 (`/farm/api/*`)**：同时支持 **Telegram WebApp `initData` HMAC 签名校验** 与 **网站登录 Session**。
4. **OPS 运维接口 (`/ops/api/*`)**：携带 `.env` 中配置的 `OPS_API_KEY`（请求头 `Authorization: Bearer <OPS_API_KEY>`）。
5. **Agent 接口 (`/api/agent/*` & `/ws/agent`)**：使用节点专属 `agent_token` 鉴权。

---

## 🏥 健康检查

| 方法 | 路径 | 说明 |
| :--- | :--- | :--- |
| `GET` | `/healthz` | 面板进程与数据库存活检查，正常返回 HTTP `200` |

---

## 🔑 身份认证 (`/auth/*`)

| 方法 | 路径 | 鉴权 | 说明 |
| :--- | :--- | :--- | :--- |
| `GET` | `/auth/login` | 公开 | 登录页面（隐藏注册入口，仅保留登录与 NodeLoc 老用户登录） |
| `POST` | `/auth/email-login` | CSRF | 邮箱密码登录 |
| `GET` | `/auth/email-register` | 公开 | 邀请注册页面（仅限有效 `?inviteCode=` 链接，30 天有效） |
| `POST` | `/auth/email-register` | CSRF | 提交邀请注册 |
| `POST` | `/auth/send-email-code` | CSRF | 发送注册邮箱验证码 |
| `GET` | `/auth/forgot-password` | 公开 | 找回密码页面 |
| `POST` | `/auth/forgot-send-code` | CSRF | 发送重置密码验证码 |
| `POST` | `/auth/forgot-reset` | CSRF | 重置密码 |
| `GET` | `/auth/nodeloc` | 公开 | 跳转 NodeLoc OAuth（仅限已绑定老用户登录） |
| `GET` | `/auth/nodeloc/callback` | 公开 | NodeLoc OAuth 回调（兼容 `/auth/callback`） |
| `GET` / `POST` | `/auth/temp-login` | 公开 | 临时应急登录凭证登录（受环境变量严格控制） |
| `POST` | `/auth/generate-invite-code` | Session + CSRF | **已废弃（返回 `410 Gone`）**，请改用 `/shop` 商品兑换 |
| `POST` | `/auth/logout` | CSRF | 退出登录 |

---

## 📊 用户面板、账号设置、探针与订阅

| 方法 | 路径 | 鉴权 | 说明 |
| :--- | :--- | :--- | :--- |
| `GET` | `/` | Session | 用户总览主页 |
| `GET` | `/settings` | Session | 账号设置独立页面 |
| `GET` | `/monitor` | Session | 节点探针页面 |
| `GET` | `/api/panel-summary` | Session | 首页统计摘要与用户流量/状态 |
| `GET` | `/api/peach-status` | Session | 面板快捷状态汇总 |
| `GET` | `/api/stats` | Session | 用户侧统计数据 |
| `GET` | `/api/account/overview` | Session | 基础档案、近 7 天流量记录与 TG 绑定态 |
| `GET` | `/api/account/security-logs` | Session | 账号安全记录（分页，保留完整 IP 与 UA） |
| `POST` | `/api/account/profile` | Session + CSRF | 更新基础档案 |
| `POST` | `/api/account/change-password` | Session + CSRF | 修改登录密码 |
| `POST` | `/api/account/email/send-code` | Session + CSRF | 发送绑定邮箱验证码（支持 OAuth 用户绑定邮箱） |
| `POST` | `/api/account/email/verify` | Session + CSRF | 校验验证码并绑定唯一邮箱（大小写不敏感唯一） |
| `POST` | `/api/account/set-password` | Session + CSRF | 为未设密码的 OAuth 账号设置独立登录密码 |
| `POST` | `/api/tg-bind-token` | Session + CSRF | 生成 Telegram 绑定口令 |
| `POST` | `/api/tg-unbind` | Session + CSRF | 解绑 Telegram（7 天冷却） |
| `POST` | `/api/reset-subscription` | Session + CSRF | 重置个人订阅 Token |
| `GET` | `/api/monitor/overview` | Session | 全网实时带宽与节点状态概览 |
| `GET` | `/api/monitor/node/:id` | Session | 单节点实时负载与历史指标 |
| `GET` | `/sub/:token` | Token (+ 签名) | 按客户端 UA 下发默认订阅 |
| `GET` | `/sub6/:token` | Token (+ 签名) | IPv6 订阅 |
| `GET` | `/subhy2/:token` | Token (+ 签名) | 仅 Hysteria 2 订阅 |
| `GET` | `/suball/:token` | Token (+ 签名) | 全协议聚合订阅 |
| `GET` | `/sub-qr` / `/sub6-qr` / `/subhy2-qr` / `/suball-qr` | Session | 对应订阅地址二维码 |

---

## 🛍️ 商品兑换中心 (`/shop`, `/api/shop/*`, `/admin/api/shop/*`)

所有商品价格自动应用会员等级折扣（普通 / VIP 原价、**SVIP 9 折**、**SSVIP 8 折**）：

| 方法 | 路径 | 鉴权 | 说明 |
| :--- | :--- | :--- | :--- |
| `GET` | `/shop` | Session | 商品兑换中心页面 |
| `GET` | `/api/shop/items` | Session | 商品列表（含 `basePriceGb` / `priceGb` / `discountRate` / `discountLabel`）与余额/背包 |
| `POST` | `/api/shop/purchase` | Session + CSRF | 原子扣流量兑换商品（种子 / 邀请码 / CDK / 人工发货） |
| `GET` | `/api/shop/orders` | Session | 我的兑换记录（分页；邀请码附带 `inviteStatus` 与 `inviteUsedByUsername`） |
| `GET` | `/admin/api/shop/summary` | Admin | 商品与订单汇总统计 |
| `GET` | `/admin/api/shop/items` | Admin | 获取全部商品（含原价与库存） |
| `POST` | `/admin/api/shop/items` | Admin + CSRF | 新增商品 |
| `POST` | `/admin/api/shop/items/:id` | Admin + CSRF | 编辑商品 |
| `DELETE` | `/admin/api/shop/items/:id` | Admin + CSRF | 删除商品（不会自动复活默认商品） |
| `POST` | `/admin/api/shop/items/:id/generate-invites` | Admin + CSRF | 批量生成邀请码入池 |
| `POST` | `/admin/api/shop/items/:id/cdk` | Admin + CSRF | 批量导入 CDK 卡密（支持 `||` 多行与超长分段投递） |
| `GET` | `/admin/api/shop/items/:id/pool` | Admin | 查看商品库存池 |
| `DELETE` | `/admin/api/shop/items/:id/pool/:codeId` | Admin + CSRF | 删除库存池单条记录 |
| `GET` | `/admin/api/shop/orders` | Admin | 后台兑换订单列表 |
| `POST` | `/admin/api/shop/orders/:id/fulfill` | Admin + CSRF | 人工发货订单 |

---

## 🌾 农场与求签 (`/farm-game`, `/fortune`, `/farm/api/*`)

| 方法 | 路径 | 说明 |
| :--- | :--- | :--- |
| `GET` | `/farm-game` | 双作物 3D 农场页面（露珠青莲 8h/2.5G · 月华宝莲 20h/5G） |
| `POST` | `/farm/api/state` | 获取农场状态、剩余流量、肥料数量与 `seedShopItems`（含会员折扣） |
| `POST` | `/farm/api/plant` | 播种指定地块（支持 `cropId: 'dew_lotus' \| 'lotus'`） |
| `POST` | `/farm/api/fertilize` | 施肥加速（消耗 1 袋肥料减少 `2 小时` 成熟时间，同一茬不限次数） |
| `POST` | `/farm/api/buy-seed` | 农场内直购种子（TG `initData` + Session 双认证，仅限 `farm_seed` 商品） |
| `POST` | `/farm/api/harvest` | 收获指定地块 |
| `POST` | `/farm/api/harvest-all` | 一键全部收获 |
| `POST` | `/farm/api/visit` | 拜访有成熟作物的邻居农场 |
| `POST` | `/farm/api/steal` | 偷取成熟作物（成熟 `30 分钟` 保护期后可偷，`0.5 GB/次`，每日最多 `5 次`） |
| `POST` | `/farm/api/checkin` | 每日随机签到（随机 **`1–5 GB`** 流量 + **`1–3 袋`** 肥料，背包上限 `100`） |
| `GET` | `/fortune` | 仙姑灵签页面（默认关闭返回 `404`） |
| `POST` | `/farm/api/fortune/state` | 查询求签状态（默认关闭返回 `403`） |
| `POST` | `/farm/api/fortune/draw` | 抽取签运（默认关闭返回 `403`） |

---

## 🎫 工单系统 (`/tickets`, `/api/tickets/*`, `/admin/api/tickets/*`)

每人同时限 1 个未关闭工单；已关闭工单两端均隐藏回复区，后端拦截继续回复（`409 TICKET_CLOSED`）：

| 方法 | 路径 | 鉴权 | 说明 |
| :--- | :--- | :--- | :--- |
| `GET` | `/tickets` | Session | 用户工单页面 |
| `GET` | `/api/tickets` | Session | 我的工单列表 |
| `GET` | `/api/tickets/:id` | Session | 工单详情与对话流 |
| `POST` | `/api/tickets` | Session + CSRF | 创建工单 |
| `POST` | `/api/tickets/:id/reply` | Session + CSRF | 用户追问回复 |
| `POST` | `/api/tickets/:id/close` | Session + CSRF | 用户关闭工单 |
| `GET` | `/admin/api/tickets/summary` | Admin | 后台工单统计摘要 |
| `GET` | `/admin/api/tickets` | Admin | 后台工单队列 |
| `GET` | `/admin/api/tickets/:id` | Admin | 后台工单详情 |
| `POST` | `/admin/api/tickets/:id/reply` | Admin + CSRF | 管理员回复（可选 `closeAfter`，同步推送 TG 通知） |
| `POST` | `/admin/api/tickets/:id/close` | Admin + CSRF | 管理员关闭工单 |

---

## 🛠️ 管理后台核心接口 (`/admin/api/*`)

| 分组 | 主要接口 | 说明 |
| :--- | :--- | :--- |
| **节点管理** | `GET /nodes/online-status`, `POST /nodes/deploy[-smart\|-dual\|-ss]`, `POST /nodes/:id/update-basic`, `POST /nodes/:id/delete`, `POST /nodes/:id/restart-xray`, `POST /nodes/cleanup-dead` | 节点部署、参数编辑、重启与离线清理 |
| **用户管理** | `POST /users/:id/toggle-freeze`, `POST /users/:id/toggle-block`, `POST /users/:id/reset-token`, `POST /users/:id/traffic-limit`, `POST /users/:id/set-expiry`, `POST /users/:id/set-group`, `POST /users/:id/unbind-tg`, `GET /users/:id/detail` | 冻结/封禁、重置订阅、配额/有效期/等级调整与强解 TG |
| **AWS 自动化** | `GET/POST/PUT/DELETE /aws/config`, `GET /aws/instances`, `GET /aws/all-instances`, `POST /aws/auto-bind`, `POST /nodes/:id/swap-ip`, `POST /aws/launch-and-deploy`, `POST /aws/socks-test` | AWS 账号配置、实例查询、自动绑定、换 IP 与开鸡部署 |
| **Agent 控制** | `GET /agents`, `POST /agents/:nodeId/command`, `POST /agents/update-all`, `POST /agent-token/regenerate` | 在线 Agent 查询、远程指令、批量更新与 Token 轮换 |
| **通知与 SMTP** | `POST /notify/config`, `POST /notify/test`, `POST /notify/event`, `POST /smtp/config`, `POST /smtp/test` | 统一 TG 机器人管理员 `chatId`、9 类告警事件开关与 SMTP 测试 |
| **策略与风控** | `POST /announcement`, `POST /registration-open`, `POST /nodeloc-*`, `GET/POST /automation-config`, `GET/POST /guard-config`, `GET/POST /group-reset-config`, `GET /sub-stats`, `GET /security/multi-node-observe` | 公告、注册开关、自动化与风控策略、订阅统计 |
| **日志与备份** | `GET /logs`, `POST /logs/clear`, `GET /backups`, `POST /backups/create`, `GET /backups/download/:name`, `POST /backups/restore` | 审计日志（清理不影响用户安全日志）、数据库备份与恢复 |

---

## 🤖 OPS 运维接口 (`/ops/api/*`)

全部接口均需携带请求头 `Authorization: Bearer <OPS_API_KEY>`：

| 方法 | 路径 | 说明 |
| :--- | :--- | :--- |
| `GET` | `/ops/api/status` | 面板运行状态、内存、数据库与在线统计 |
| `GET` | `/ops/api/health-summary` | 节点与系统健康汇总 |
| `GET` | `/ops/api/nodes` / `/ops/api/nodes/:id` | 节点列表与详情 |
| `POST` | `/ops/api/nodes/:id/restart-xray` | 重启节点代理服务 |
| `POST` | `/ops/api/nodes/:id/swap-ip` | 触发关联云主机更换公网 IP |
| `POST` | `/ops/api/nodes/:id/sync-config` | 下发并同步节点配置 |
| `POST` | `/ops/api/deploy` | 触发远程节点部署 |
| `POST` | `/ops/api/rotate` | 执行节点端口/凭据轮换 |
| `GET` | `/ops/api/users` | 用户列表与用量 |
| `POST` | `/ops/api/users/:id/freeze` / `unfreeze` | 冻结 / 解冻用户 |
| `GET` | `/ops/api/audit-log` | 运维审计日志 |
| `POST` | `/ops/api/backup` | 立即触发数据库备份 |
| `GET` | `/ops/api/agents` | 在线 Agent 版本与连接列表 |
| `POST` | `/ops/api/agents/update-all` | 批量推送 Agent 更新 |
| `GET` | `/ops/api/security/multi-node-overview` | 多节点并发异常用户概览 |
| `GET` | `/ops/api/probe/targets` | 获取国内探测机待测目标列表 |
| `POST` | `/ops/api/probe/report` | 接收国内探测机上报的连通性结果 |

---

## 📡 节点与 Agent 接口

| 协议 / 方法 | 路径 | 说明 |
| :--- | :--- | :--- |
| `GET` | `/api/agent/download` | 下载最新版 `node-agent` 脚本（当前 `1.6.2`） |
| `WebSocket` | `/ws/agent` | Agent 长连接通道：心跳、探针指标、在线人数、增量流量上报与控制指令下发 |
