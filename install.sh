#!/usr/bin/env bash
# ══════════════════════════════════════════════════════════════
# 小姨子的诱惑 (Xiaoyizi Panel) 一键部署与运维脚本 v5.0
# 支持系统: Debian 11+ / Ubuntu 20.04+
#
# 一键安装:
#   bash <(curl -sL https://raw.githubusercontent.com/vzzoxo/xiaoyizi-v2/main/install.sh)
#
# 常用子命令:
#   ./install.sh              # 交互式安装或升级（默认）
#   ./install.sh --update     # 仅拉取最新代码、安装依赖并平滑重载
#   ./install.sh --status     # 查看服务状态、健康检查与证书到期信息
#   ./install.sh --help       # 查看帮助
#
# 可选环境变量覆盖:
#   INSTALL_DIR=/root/panel REPO_URL=https://github.com/vzzoxo/xiaoyizi-v2.git BRANCH=main ./install.sh
# ══════════════════════════════════════════════════════════════

set -euo pipefail

INSTALL_DIR="${INSTALL_DIR:-/root/panel}"
REPO_URL="${REPO_URL:-https://github.com/vzzoxo/xiaoyizi-v2.git}"
BRANCH="${BRANCH:-main}"
NODE_MAJOR="${NODE_MAJOR:-22}"
NGINX_SITE_NAME="xiaoyizi-panel"
LEGACY_NGINX_SITE_NAME="vless-panel"

DOMAIN=""
PANEL_PORT="3000"
SSL_EMAIL=""
SSL_READY="false"
PM2_APP_NAME="xiaoyizi-v2"

# ─── 颜色与日志 ────────────────────────────────────────────
if [ -t 1 ]; then
  R='\033[0;31m'
  G='\033[0;32m'
  Y='\033[1;33m'
  C='\033[0;36m'
  B='\033[1;37m'
  N='\033[0m'
else
  R=''; G=''; Y=''; C=''; B=''; N=''
fi

ok()   { echo -e "${G}[✓]${N} $*"; }
warn() { echo -e "${Y}[!]${N} $*"; }
info() { echo -e "${C}[i]${N} $*"; }
err()  { echo -e "${R}[✗]${N} $*" >&2; exit 1; }

on_error() {
  local rc=$?
  local lineno=$1
  echo ""
  echo -e "${R}══════════════════════════════════════════════${N}"
  echo -e "${R}[✗] 部署意外中断 (exit=${rc}, line=${lineno})${N}"
  echo -e "${R}══════════════════════════════════════════════${N}"
  echo -e "${Y}排查建议:${N}"
  echo -e "  1) 查看上方最后一条错误输出"
  echo -e "  2) 检查外网连通性: curl -I https://github.com"
  echo -e "  3) 检查软件源锁或镜像: apt update"
  echo -e "  4) 若为私有仓库，可准备好 GitHub PAT 后重试"
  echo -e "  5) 修复后重新运行本脚本不会覆盖已有 data/ 与 .env"
  exit "$rc"
}
trap 'on_error $LINENO' ERR

# ─── 工具函数 ──────────────────────────────────────────────
banner() {
  echo ""
  echo -e "${C}╔══════════════════════════════════════════════╗${N}"
  echo -e "${C}║${B}          🍑 小姨子的诱惑 一键部署            ${C}║${N}"
  echo -e "${C}║${N}   多协议节点 · 智能订阅 · 商品/农场 · TG Bot ${C}║${N}"
  echo -e "${C}╚══════════════════════════════════════════════╝${N}"
  echo ""
}

usage() {
  cat << EOF
用法: bash install.sh [选项]

选项:
  --install, (无参数)   完整安装或幂等升级（默认）
  --update              快速更新代码、依赖并平滑重载 PM2
  --status              检查服务状态、/healthz 与 SSL 证书
  -h, --help            显示此帮助信息

环境变量:
  INSTALL_DIR           安装目录（默认: /root/panel）
  REPO_URL              Git 仓库地址（默认: https://github.com/vzzoxo/xiaoyizi-v2.git）
  BRANCH                分支名（默认: main）
  NODE_MAJOR            Node.js 主版本（默认: 22）
EOF
}

is_valid_domain() {
  local d="$1"
  [[ "$d" =~ ^[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$ ]]
}

is_valid_port() {
  local p="$1"
  [[ "$p" =~ ^[0-9]+$ ]] && [ "$p" -ge 1 ] && [ "$p" -le 65535 ]
}

read_env_val() {
  local key="$1" file="${2:-$INSTALL_DIR/.env}"
  [ -f "$file" ] || return 0
  grep -E "^${key}=" "$file" 2>/dev/null | tail -n 1 | cut -d= -f2- | tr -d '\r' || true
}

ensure_env_key() {
  local key="$1" value="$2" file="$INSTALL_DIR/.env"
  if ! grep -qE "^${key}=" "$file" 2>/dev/null; then
    printf '%s=%s\n' "$key" "$value" >> "$file"
  fi
}

detect_pm2_name() {
  if [ -f "$INSTALL_DIR/ecosystem.config.js" ] && command -v node &>/dev/null; then
    local detected
    detected=$(node -e "try{const c=require('${INSTALL_DIR}/ecosystem.config.js');console.log((c.apps&&c.apps[0]&&c.apps[0].name)||'');}catch{}" 2>/dev/null || true)
    [ -n "$detected" ] && PM2_APP_NAME="$detected"
  fi
}

wait_for_healthz() {
  local port="${1:-$PANEL_PORT}"
  local tries=15
  local code="000"
  for _ in $(seq 1 "$tries"); do
    code=$(curl -s -o /dev/null -w "%{http_code}" --max-time 3 "http://127.0.0.1:${port}/healthz" 2>/dev/null || echo "000")
    if [ "$code" = "200" ]; then
      ok "健康检查通过 (http://127.0.0.1:${port}/healthz -> HTTP 200)"
      return 0
    fi
    sleep 1
  done
  warn "健康检查未在 ${tries}s 内返回 200 (最后状态: HTTP ${code})，请查看: pm2 logs ${PM2_APP_NAME} --lines 50"
  return 1
}

tighten_permissions() {
  mkdir -p "$INSTALL_DIR/data/logs" "$INSTALL_DIR/backups"
  chmod 700 "$INSTALL_DIR/backups" || true
  [ -f "$INSTALL_DIR/.env" ] && chmod 600 "$INSTALL_DIR/.env" || true
  [ -f "$INSTALL_DIR/data/panel.db" ] && chmod 600 "$INSTALL_DIR/data/panel.db" || true
}

# ─── 环境预检 ──────────────────────────────────────────────
preflight() {
  [ "$(id -u)" -ne 0 ] && err "请使用 root 用户运行本脚本"
  command -v apt-get &>/dev/null || err "仅支持 Debian / Ubuntu (apt-get) 系统"

  local os="unknown" ver="unknown"
  if [ -r /etc/os-release ]; then
    os=$(. /etc/os-release && echo "${ID:-unknown}")
    ver=$(. /etc/os-release && echo "${VERSION_ID:-unknown}")
  fi
  info "系统: ${os} ${ver} ($(uname -m))"

  local mem_mb swap_mb
  mem_mb=$(free -m | awk '/^Mem:/{print $2}')
  swap_mb=$(free -m | awk '/^Swap:/{print $2}')
  info "内存: ${mem_mb} MB | Swap: ${swap_mb:-0} MB"

  if [ "$mem_mb" -lt 256 ]; then
    warn "内存较低 (< 256 MB)，建议至少 512 MB"
  fi
  if [ "$mem_mb" -lt 1024 ] && [ "${swap_mb:-0}" -lt 512 ]; then
    warn "内存与 Swap 偏低，编译 better-sqlite3 原生模块可能 OOM"
    warn "可按需增加 Swap: fallocate -l 1G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile"
  fi
}

# ─── 安装系统依赖 ──────────────────────────────────────────
install_deps() {
  ok "更新软件源索引..."
  DEBIAN_FRONTEND=noninteractive apt-get update -qq

  local pkgs=(ca-certificates curl git nginx certbot python3-certbot-nginx build-essential python3 openssl)
  local need=()
  for p in "${pkgs[@]}"; do
    dpkg -s "$p" &>/dev/null || need+=("$p")
  done

  if [ "${#need[@]}" -gt 0 ]; then
    ok "安装基础依赖: ${need[*]}"
    DEBIAN_FRONTEND=noninteractive apt-get install -y -qq "${need[@]}"
  else
    ok "基础依赖已就绪"
  fi
}

# ─── 安装 Node.js ──────────────────────────────────────────
install_node() {
  local cur=0
  if command -v node &>/dev/null; then
    cur=$(node -v | sed 's/^v//' | cut -d. -f1)
  fi
  if [ "$cur" -ge 20 ]; then
    ok "已检测到 Node.js $(node -v)"
    return
  fi

  ok "安装 Node.js ${NODE_MAJOR}.x..."
  curl -fsSL "https://deb.nodesource.com/setup_${NODE_MAJOR}.x" | bash -
  DEBIAN_FRONTEND=noninteractive apt-get install -y -qq nodejs
  ok "Node.js $(node -v) 安装完成"
}

# ─── 安装 PM2 ──────────────────────────────────────────────
install_pm2() {
  if command -v pm2 &>/dev/null; then
    ok "已检测到 PM2 $(pm2 -v)"
    return
  fi
  ok "全局安装 PM2..."
  npm install -g pm2 --no-audit --no-fund --silent
  ok "PM2 $(pm2 -v) 安装完成"
}

# ─── 拉取与安装代码 ────────────────────────────────────────
clone_repo_with_fallback() {
  local target_url="$REPO_URL"
  if git clone --depth 1 --branch "$BRANCH" "$target_url" "$INSTALL_DIR"; then
    return 0
  fi

  warn "直接克隆失败（若为私有仓库，需要提供 GitHub Personal Access Token）"
  local gh_pat=""
  if [ -t 0 ]; then
    read -rsp "$(echo -e "${C}请输入 GitHub Token${N} (留空取消): ")" gh_pat
    echo ""
  fi
  [ -z "$gh_pat" ] && err "克隆仓库失败: ${REPO_URL}"

  local auth_b64
  auth_b64="$(printf 'x-access-token:%s' "$gh_pat" | base64 | tr -d '\r\n')"
  GIT_CONFIG_COUNT=1 \
  GIT_CONFIG_KEY_0="http.https://github.com/.extraheader" \
  GIT_CONFIG_VALUE_0="AUTHORIZATION: basic ${auth_b64}" \
    git clone --depth 1 --branch "$BRANCH" "$REPO_URL" "$INSTALL_DIR"
  unset gh_pat auth_b64
}

deploy_code() {
  if [ -d "$INSTALL_DIR/.git" ]; then
    ok "检测到已有仓库，正在更新分支 ${BRANCH}..."
    cd "$INSTALL_DIR"
    local remote="origin"
    if git remote | grep -qx "github"; then
      remote="github"
    fi
    if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
      warn "检测到本地已跟踪文件有未提交修改，暂跳过强制覆盖（如需更新请先处理本地改动）"
    else
      git fetch "$remote" "$BRANCH" --quiet
      git pull --ff-only "$remote" "$BRANCH" --quiet
    fi
  elif [ -d "$INSTALL_DIR" ] && [ -n "$(ls -A "$INSTALL_DIR" 2>/dev/null || true)" ]; then
    err "目录 ${INSTALL_DIR} 已存在且非空（也不是 Git 仓库），请检查或通过 INSTALL_DIR 指定其他路径"
  else
    ok "正在克隆代码仓库 (${BRANCH})..."
    clone_repo_with_fallback
    cd "$INSTALL_DIR"
  fi

  ok "安装生产依赖..."
  if [ -f package-lock.json ]; then
    npm ci --omit=dev --no-audit --no-fund --silent || npm install --omit=dev --no-audit --no-fund --silent
  else
    npm install --omit=dev --no-audit --no-fund --silent
  fi

  tighten_permissions
  detect_pm2_name
  ok "代码与依赖部署完成 (PM2 进程名: ${PM2_APP_NAME})"
}

# ─── 配置环境变量 .env ─────────────────────────────────────
configure_env() {
  cd "$INSTALL_DIR"

  if [ -f .env ]; then
    DOMAIN=$(read_env_val "PANEL_DOMAIN")
    PANEL_PORT=$(read_env_val "PORT")
    [ -z "$PANEL_PORT" ] && PANEL_PORT="3000"
    ok "检测到已有 .env (域名: ${DOMAIN:-未设置}, 端口: ${PANEL_PORT})"

    ensure_env_key "PORT" "$PANEL_PORT"
    ensure_env_key "NODE_ENV" "production"
    ensure_env_key "TZ" "Asia/Shanghai"
    ensure_env_key "LOG_LEVEL" "info"
    ensure_env_key "SESSION_SECRET" "$(openssl rand -hex 32)"
    ensure_env_key "CRYPTO_KDF_SALT" "$(openssl rand -hex 32)"
    ensure_env_key "OPS_API_KEY" "$(openssl rand -hex 32)"
    ensure_env_key "TRUST_PROXY" "1"
    ensure_env_key "TRUST_PROXY_CIDRS" "127.0.0.1/32,::1/128"
    ensure_env_key "SUB_LINK_SIGN_MODE" "off"

    chmod 600 .env
    if [ -z "$DOMAIN" ]; then
      while true; do
        read -rp "$(echo -e "${C}请输入面板绑定域名${N} (例: panel.yourdomain.com): ")" DOMAIN
        is_valid_domain "$DOMAIN" && break
        warn "域名格式无效，请重新输入！"
      done
      echo "PANEL_DOMAIN=${DOMAIN}" >> .env
    fi
    return
  fi

  echo ""
  echo -e "${C}━━━ 面板初始化配置 ━━━${N}"
  echo ""

  while true; do
    read -rp "$(echo -e "${C}请输入面板绑定域名${N} (例: panel.yourdomain.com): ")" DOMAIN
    is_valid_domain "$DOMAIN" && break
    warn "域名格式无效，请重新输入（无需包含 https://）！"
  done

  local input_port=""
  while true; do
    read -rp "$(echo -e "${C}监听端口${N} (默认 3000): ")" input_port
    if [ -z "$input_port" ]; then
      PANEL_PORT="3000"
      break
    fi
    if is_valid_port "$input_port"; then
      PANEL_PORT="$input_port"
      break
    fi
    warn "端口必须是 1-65535 的整数"
  done

  read -rp "$(echo -e "${C}TG Bot Token${N} (可选，回车跳过): ")" TG_TOKEN
  read -rp "$(echo -e "${C}Agent 直连 WS 地址${N} (可选，面板走 Cloudflare 时建议填写，如 wss://agent.yourdomain.com/ws/agent): ")" AGENT_WS
  read -rp "$(echo -e "${C}SSL 证书通知邮箱${N} (可选，回车跳过): ")" SSL_EMAIL

  umask 077
  cat > .env << EOF
PANEL_DOMAIN=${DOMAIN}
PORT=${PANEL_PORT}
NODE_ENV=production
TZ=Asia/Shanghai
LOG_LEVEL=info
SESSION_SECRET=$(openssl rand -hex 32)
CRYPTO_KDF_SALT=$(openssl rand -hex 32)
OPS_API_KEY=$(openssl rand -hex 32)
TRUST_PROXY=1
TRUST_PROXY_CIDRS=127.0.0.1/32,::1/128
SUB_LINK_SIGN_MODE=off
EOF

  [ -n "$TG_TOKEN" ] && printf 'TG_BOT_TOKEN=%s\n' "$TG_TOKEN" >> .env
  [ -n "$AGENT_WS" ] && printf 'AGENT_WS_URL=%s\n' "$AGENT_WS" >> .env
  umask 022
  chmod 600 .env
  ok ".env 生成完成（权限已设为 600）"
}

# ─── Nginx 与 SSL 证书 ─────────────────────────────────────
resolve_nginx_site_path() {
  if [ -f "/etc/nginx/sites-available/${LEGACY_NGINX_SITE_NAME}" ] && [ ! -f "/etc/nginx/sites-available/${NGINX_SITE_NAME}" ]; then
    echo "/etc/nginx/sites-available/${LEGACY_NGINX_SITE_NAME}"
  else
    echo "/etc/nginx/sites-available/${NGINX_SITE_NAME}"
  fi
}

setup_nginx_http_only() {
  local site_path="$1"
  cat > "$site_path" << EOF
server {
    listen 80;
    listen [::]:80;
    server_name ${DOMAIN};

    location /.well-known/acme-challenge/ {
        root /var/www/html;
    }

    location / {
        proxy_pass http://127.0.0.1:${PANEL_PORT};
        proxy_http_version 1.1;
        proxy_set_header Host              \$host;
        proxy_set_header X-Real-IP         \$remote_addr;
        proxy_set_header X-Forwarded-For   \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_set_header Upgrade           \$http_upgrade;
        proxy_set_header Connection        \$connection_upgrade;
        proxy_read_timeout 86400;
    }
}
EOF
  write_nginx_upgrade_map
  ln -sf "$site_path" "/etc/nginx/sites-enabled/$(basename "$site_path")"
  rm -f /etc/nginx/sites-enabled/default
  nginx -t
  systemctl reload nginx
}

write_nginx_upgrade_map() {
  local map_file="/etc/nginx/conf.d/xiaoyizi-ws-map.conf"
  cat > "$map_file" << 'EOF'
map $http_upgrade $connection_upgrade {
    default upgrade;
    ''      close;
}
EOF
}

setup_ssl() {
  if [ -f "/etc/letsencrypt/live/${DOMAIN}/fullchain.pem" ]; then
    ok "检测到已有 SSL 证书: /etc/letsencrypt/live/${DOMAIN}/"
    SSL_READY="true"
    return 0
  fi

  local site_path
  site_path=$(resolve_nginx_site_path)
  mkdir -p /var/www/html/.well-known/acme-challenge
  setup_nginx_http_only "$site_path"

  ok "正在申请 Let's Encrypt SSL 证书 (${DOMAIN})..."
  local email_args=(--register-unsafely-without-email)
  if [ -n "$SSL_EMAIL" ]; then
    email_args=(--email "$SSL_EMAIL")
  fi

  if certbot certonly --webroot -w /var/www/html -d "$DOMAIN" --non-interactive --agree-tos "${email_args[@]}"; then
    SSL_READY="true"
    ok "SSL 证书申请成功"
    return 0
  fi

  warn "SSL 证书申请失败（请检查 DNS 解析与 80 端口放行）"
  local ans="n"
  if [ -t 0 ]; then
    read -rp "是否暂时使用 HTTP 模式继续完成部署? (y/N): " ans
  fi
  if [[ "$ans" =~ ^[yY]$ ]]; then
    SSL_READY="false"
    warn "已跳过 HTTPS，保留 HTTP 反代配置；稍后修复 DNS 后可重跑脚本签发证书"
    return 0
  fi
  exit 1
}

setup_nginx_https() {
  [ "$SSL_READY" = "true" ] || return 0
  local site_path
  site_path=$(resolve_nginx_site_path)
  write_nginx_upgrade_map

  # 兼容 Nginx >= 1.25.1 的 http2 on; 写法
  local nginx_ver http2_listen http2_directive
  nginx_ver=$(nginx -v 2>&1 | sed -n 's/.*nginx\/\([0-9.]*\).*/\1/p')
  if [ -n "$nginx_ver" ] && dpkg --compare-versions "$nginx_ver" ge "1.25.1"; then
    http2_listen="listen 443 ssl;
    listen [::]:443 ssl;"
    http2_directive="http2 on;"
  else
    http2_listen="listen 443 ssl http2;
    listen [::]:443 ssl http2;"
    http2_directive=""
  fi

  ok "写入 Nginx HTTPS 反向代理配置 (${site_path})..."
  cat > "$site_path" << EOF
server {
    listen 80;
    listen [::]:80;
    server_name ${DOMAIN};

    location /.well-known/acme-challenge/ {
        root /var/www/html;
    }

    location / {
        return 301 https://\$host\$request_uri;
    }
}

server {
    ${http2_listen}
    ${http2_directive}
    server_name ${DOMAIN};

    ssl_certificate     /etc/letsencrypt/live/${DOMAIN}/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/${DOMAIN}/privkey.pem;
    ssl_protocols       TLSv1.2 TLSv1.3;
    ssl_ciphers         ECDHE-ECDSA-AES128-GCM-SHA256:ECDHE-RSA-AES128-GCM-SHA256:ECDHE-ECDSA-AES256-GCM-SHA384:ECDHE-RSA-AES256-GCM-SHA384;
    ssl_session_cache   shared:SSL:10m;
    ssl_session_timeout 1d;

    add_header X-Frame-Options        "DENY"    always;
    add_header X-Content-Type-Options "nosniff" always;
    client_max_body_size 10m;

    gzip on;
    gzip_types text/plain application/json application/javascript text/css image/svg+xml;
    gzip_min_length 1024;

    location / {
        proxy_pass http://127.0.0.1:${PANEL_PORT};
        proxy_http_version 1.1;
        proxy_set_header Host              \$host;
        proxy_set_header X-Real-IP         \$remote_addr;
        proxy_set_header X-Forwarded-For   \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_set_header Upgrade           \$http_upgrade;
        proxy_set_header Connection        \$connection_upgrade;
        proxy_read_timeout 86400;
    }
}
EOF

  ln -sf "$site_path" "/etc/nginx/sites-enabled/$(basename "$site_path")"
  rm -f /etc/nginx/sites-enabled/default
  nginx -t
  systemctl reload nginx
  ok "Nginx HTTPS 配置完成"
}

# ─── PM2 启动 / 平滑重载 ───────────────────────────────────
setup_pm2() {
  cd "$INSTALL_DIR"
  detect_pm2_name

  if pm2 describe "$PM2_APP_NAME" &>/dev/null; then
    ok "平滑重载 PM2 进程: ${PM2_APP_NAME}"
    pm2 reload "$PM2_APP_NAME" --update-env --silent
  elif pm2 describe "$LEGACY_NGINX_SITE_NAME" &>/dev/null; then
    ok "平滑重载旧 PM2 进程: ${LEGACY_NGINX_SITE_NAME}"
    PM2_APP_NAME="$LEGACY_NGINX_SITE_NAME"
    pm2 reload "$PM2_APP_NAME" --update-env --silent
  else
    ok "启动 PM2 进程: ${PM2_APP_NAME}"
    pm2 start ecosystem.config.js --silent
  fi

  pm2 save --silent 2>/dev/null || true
  pm2 startup systemd -u root --hp /root >/dev/null 2>&1 || true

  wait_for_healthz "$PANEL_PORT" || true
}

# ─── 快速更新 / 状态检查 ───────────────────────────────────
do_update() {
  [ "$(id -u)" -ne 0 ] && err "请使用 root 用户运行"
  [ -d "$INSTALL_DIR/.git" ] || err "未找到安装目录 ${INSTALL_DIR}，请先执行完整安装"
  PANEL_PORT=$(read_env_val "PORT")
  [ -z "$PANEL_PORT" ] && PANEL_PORT="3000"
  DOMAIN=$(read_env_val "PANEL_DOMAIN")

  banner
  deploy_code
  setup_pm2
  show_result
}

do_status() {
  detect_pm2_name
  DOMAIN=$(read_env_val "PANEL_DOMAIN")
  PANEL_PORT=$(read_env_val "PORT")
  [ -z "$PANEL_PORT" ] && PANEL_PORT="3000"

  banner
  info "安装目录: ${INSTALL_DIR}"
  info "域名: ${DOMAIN:-未配置} | 端口: ${PANEL_PORT}"
  echo ""
  command -v pm2 &>/dev/null && pm2 status || warn "PM2 未安装"
  echo ""
  wait_for_healthz "$PANEL_PORT" || true
  if [ -n "$DOMAIN" ] && [ -f "/etc/letsencrypt/live/${DOMAIN}/fullchain.pem" ]; then
    local end_date
    end_date=$(openssl x509 -enddate -noout -in "/etc/letsencrypt/live/${DOMAIN}/fullchain.pem" 2>/dev/null | cut -d= -f2 || true)
    info "SSL 证书到期时间: ${end_date:-未知}"
  fi
}

# ─── 部署总结 ──────────────────────────────────────────────
show_result() {
  local ver scheme="http"
  ver=$(node -e "try{console.log(require('${INSTALL_DIR}/package.json').version)}catch{console.log('unknown')}" 2>/dev/null || echo "unknown")
  if [ "$SSL_READY" = "true" ] || { [ -n "$DOMAIN" ] && [ -f "/etc/letsencrypt/live/${DOMAIN}/fullchain.pem" ]; }; then
    scheme="https"
  fi

  echo ""
  echo -e "${G}╔══════════════════════════════════════════════╗${N}"
  echo -e "${G}║${B}     🍑 小姨子的诱惑 部署完成 — v${ver}        ${G}║${N}"
  echo -e "${G}╚══════════════════════════════════════════════╝${N}"
  echo ""
  if [ -n "$DOMAIN" ]; then
    echo -e "  🌐 用户面板:  ${C}${scheme}://${DOMAIN}${N}"
    echo -e "  🔧 管理后台:  ${C}${scheme}://${DOMAIN}/admin${N}"
  fi
  echo -e "  📁 安装路径:  ${INSTALL_DIR}"
  echo -e "  🔌 监听端口:  ${PANEL_PORT}"
  echo ""
  echo -e "  ${Y}提示 1:${N} 首次安装时，第一个注册的用户自动成为管理员"
  echo -e "  ${Y}提示 2:${N} 请登录管理后台配置 SMTP 邮件与商品/节点信息"
  echo -e "  ${Y}提示 3:${N} .env 与 data/panel.db 权限应保持 600"
  echo ""
  echo -e "  常用命令:"
  echo -e "    ${C}pm2 status${N}                         # 查看运行状态"
  echo -e "    ${C}pm2 logs ${PM2_APP_NAME} --lines 50${N}   # 查看面板日志"
  echo -e "    ${C}bash ${INSTALL_DIR}/install.sh --update${N}  # 一键拉取更新并平滑重载"
  echo -e "    ${C}bash ${INSTALL_DIR}/install.sh --status${N}  # 检查健康与证书状态"
  echo ""
}

# ─── 主入口 ────────────────────────────────────────────────
main() {
  local mode="${1:---install}"
  case "$mode" in
    -h|--help)
      usage
      exit 0
      ;;
    --update)
      do_update
      exit 0
      ;;
    --status)
      do_status
      exit 0
      ;;
    --install|"")
      banner
      preflight
      install_deps
      install_node
      install_pm2
      deploy_code
      configure_env
      setup_ssl
      setup_nginx_https
      setup_pm2
      show_result
      ;;
    *)
      err "未知参数: ${mode}（使用 --help 查看用法）"
      ;;
  esac
}

main "$@"
