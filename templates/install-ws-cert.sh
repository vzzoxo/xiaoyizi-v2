#!/usr/bin/env bash
# ==============================================================================
# 为 VLESS + WS (CDN) 节点申请 Let's Encrypt 证书并同步到 Xray 可读目录
# 环境变量: WS_DOMAIN (必填)
# ==============================================================================

set -euo pipefail

export DEBIAN_FRONTEND=noninteractive

WS_DOMAIN="${WS_DOMAIN:-}"
if [ -z "$WS_DOMAIN" ]; then
  echo "install-ws-cert: WS_DOMAIN is required" >&2
  exit 1
fi

if ! [[ "$WS_DOMAIN" =~ ^([a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,63}$ ]] || [ "${#WS_DOMAIN}" -gt 253 ]; then
  echo "install-ws-cert: invalid WS_DOMAIN format: $WS_DOMAIN" >&2
  exit 1
fi

if ! command -v apt-get >/dev/null 2>&1; then
  echo "install-ws-cert: unsupported OS (apt-get not found)" >&2
  exit 1
fi

if ! command -v certbot >/dev/null 2>&1; then
  apt-get update -y
  apt-get install -y certbot
fi

# 放行 80 端口供 Let's Encrypt HTTP-01 验证及后续续期
iptables -C INPUT -p tcp --dport 80 -j ACCEPT 2>/dev/null || iptables -I INPUT -p tcp --dport 80 -j ACCEPT
ip6tables -C INPUT -p tcp --dport 80 -j ACCEPT 2>/dev/null || ip6tables -I INPUT -p tcp --dport 80 -j ACCEPT
command -v netfilter-persistent &>/dev/null && netfilter-persistent save || true

# 若已有有效证书则直接复用（避免重复触发 LE 速率限制）
LIVE_DIR="/etc/letsencrypt/live/${WS_DOMAIN}"
if [ ! -f "${LIVE_DIR}/fullchain.pem" ] || [ ! -f "${LIVE_DIR}/privkey.pem" ]; then
  certbot certonly --standalone \
    -d "$WS_DOMAIN" \
    --non-interactive \
    --agree-tos \
    --register-unsafely-without-email \
    --preferred-challenges http
fi

# 复制到 Xray 可读目录（Xray 可能以 User=nobody 运行，使用 root:nogroup + 0640 避免同机其他低权限用户读取私钥）
CERT_DIR="/usr/local/etc/xray/certs/${WS_DOMAIN}"
XRAY_GRP="nogroup"
getent group nogroup >/dev/null 2>&1 || XRAY_GRP="nobody"
mkdir -p "$CERT_DIR"
chmod 755 /usr/local/etc/xray
chmod 750 /usr/local/etc/xray/certs "$CERT_DIR"
chown root:"$XRAY_GRP" /usr/local/etc/xray/certs "$CERT_DIR" 2>/dev/null || true
cp -f "${LIVE_DIR}/fullchain.pem" "${CERT_DIR}/fullchain.pem"
cp -f "${LIVE_DIR}/privkey.pem" "${CERT_DIR}/privkey.pem"
chown root:"$XRAY_GRP" "${CERT_DIR}/fullchain.pem" "${CERT_DIR}/privkey.pem" 2>/dev/null || true
chmod 644 "${CERT_DIR}/fullchain.pem"
chmod 640 "${CERT_DIR}/privkey.pem"

# 安装续期后自动同步并重启 Xray 的 deploy hook
mkdir -p /etc/letsencrypt/renewal-hooks/deploy
cat > /etc/letsencrypt/renewal-hooks/deploy/xray-ws-cert.sh <<'HOOK_EOF'
#!/usr/bin/env bash
set -euo pipefail
if [ -n "${RENEWED_LINEAGE:-}" ]; then
  DOMAIN="$(basename "$RENEWED_LINEAGE")"
  if ! [[ "$DOMAIN" =~ ^([a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,63}$ ]] || [ "${#DOMAIN}" -gt 253 ]; then
    exit 0
  fi
  DEST="/usr/local/etc/xray/certs/${DOMAIN}"
  if [ -d "$DEST" ]; then
    XRAY_GRP="nogroup"
    getent group nogroup >/dev/null 2>&1 || XRAY_GRP="nobody"
    cp -f "${RENEWED_LINEAGE}/fullchain.pem" "${DEST}/fullchain.pem"
    cp -f "${RENEWED_LINEAGE}/privkey.pem" "${DEST}/privkey.pem"
    chown root:"$XRAY_GRP" "${DEST}/fullchain.pem" "${DEST}/privkey.pem" 2>/dev/null || true
    chmod 644 "${DEST}/fullchain.pem"
    chmod 640 "${DEST}/privkey.pem"
    systemctl restart xray || true
  fi
fi
HOOK_EOF
chmod 755 /etc/letsencrypt/renewal-hooks/deploy/xray-ws-cert.sh

echo "CERT_INSTALL_OK"
