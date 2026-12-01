#!/usr/bin/env bash
# ============================================================================
# AetherVault / Bingo 3030 - Instalador & Hardening Debian 13 (VirtualBox -> VPS)
# ============================================================================
# Uso en VirtualBox local (TLS autofirmado con SAN para bingo3030.com):
#   sudo bash deploy/debian13/install-debian13.sh --vm-test bingo3030.com
#
# Uso en Producción con IP pública y DNS apuntando (Certbot Let's Encrypt):
#   sudo bash deploy/debian13/install-debian13.sh --vps-prod bingo3030.com
# ============================================================================

set -euo pipefail

MODE="${1:---vm-test}"
DOMAIN_NAME="${2:-bingo3030.com}"
APP_USER="aethervault"
APP_DIR="/opt/aethervault"
SRC_DIR="$(pwd)"

if [[ "$EUID" -ne 0 ]]; then
  echo "[ERROR] Este script debe ejecutarse como root (usa: sudo bash $0)."
  exit 1
fi

echo "========================================================================"
echo " [1/8] Actualizando Debian 13 e instalando paquetes base y seguridad..."
echo "========================================================================"
export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get upgrade -y
apt-get install -y --no-install-recommends \
  curl ca-certificates gnupg lsb-release openssl sqlite3 \
  ufw fail2ban nginx certbot python3-certbot-nginx unattended-upgrades

echo "========================================================================"
echo " [2/8] Instalando Node.js 22 LTS..."
echo "========================================================================"
if ! command -v node >/dev/null 2>&1 || [[ "$(node -v | cut -d. -f1 | tr -d v)" -lt 22 ]]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi
node -v
npm -v

echo "========================================================================"
echo " [3/8] Creando usuario aislado sin shell de login ($APP_USER)..."
echo "========================================================================"
if ! id "$APP_USER" >/dev/null 2>&1; then
  useradd --system --create-home --home-dir "/home/$APP_USER" --shell /usr/sbin/nologin "$APP_USER"
fi

echo "========================================================================"
echo " [4/8] Desplegando código en $APP_DIR y blindando SQLite WAL..."
echo "========================================================================"
mkdir -p "$APP_DIR/data" /var/backups/aethervault
chmod 700 /var/backups/aethervault
cp -a "$SRC_DIR/." "$APP_DIR/"
chown -R "$APP_USER:$APP_USER" "$APP_DIR"
chmod 700 "$APP_DIR/data"
find "$APP_DIR/data" -maxdepth 1 -type f -exec chmod 600 {} \;

VM_CUSTOM_KEY="Tripitaka@8069@9982@Profesor"
LOCAL_IP="$(hostname -I | awk '{print $1}')"

if [[ "$MODE" == "--vps-prod" ]]; then
  DB_ENC_KEY="$(openssl rand -hex 32)"
  SESS_SECRET="$(openssl rand -hex 32)"
  BTCPAY_WH_SECRET="$(openssl rand -hex 32)"
  NOWPAY_IPN_SEC="$(openssl rand -hex 32)"
  VM_MODE_FLAG="false"
  ORIGINS_LIST="https://${DOMAIN_NAME},https://www.${DOMAIN_NAME}"
else
  DB_ENC_KEY="${VM_CUSTOM_KEY}"
  SESS_SECRET="${VM_CUSTOM_KEY}"
  BTCPAY_WH_SECRET="${VM_CUSTOM_KEY}"
  NOWPAY_IPN_SEC="${VM_CUSTOM_KEY}"
  VM_MODE_FLAG="true"
  ORIGINS_LIST="https://${DOMAIN_NAME},https://www.${DOMAIN_NAME},http://${DOMAIN_NAME},https://${LOCAL_IP},http://${LOCAL_IP}"
fi

if [[ ! -f "$APP_DIR/.env" ]]; then
  cat > "$APP_DIR/.env" <<EOF
NODE_ENV=production
PORT=3000
DB_ENCRYPTION_KEY=${DB_ENC_KEY}
SESSION_SECRET=${SESS_SECRET}
OWNER_MASTER_KEY=${VM_CUSTOM_KEY}
BTCPAY_WEBHOOK_SECRET=${BTCPAY_WH_SECRET}
NOWPAYMENTS_IPN_SECRET=${NOWPAY_IPN_SEC}
VM_TEST_MODE=${VM_MODE_FLAG}
MAX_VM_TESTERS=10
ALLOWED_ORIGINS=${ORIGINS_LIST}
SQLITE_DB_PATH=${APP_DIR}/data/aethervault.db
EOF
  chown "$APP_USER:$APP_USER" "$APP_DIR/.env"
  chmod 600 "$APP_DIR/.env"
fi

sudo -u "$APP_USER" bash -c "cd '$APP_DIR' && npm ci && npm run build"

echo "========================================================================"
echo " [5/8] Configurando servicio systemd aislado (Sandbox Strict con tsx)..."
echo "========================================================================"
cat > /etc/systemd/system/aethervault.service <<EOF
[Unit]
Description=AetherVault & Bingo 3030 Hardened Server
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=${APP_USER}
Group=${APP_USER}
WorkingDirectory=${APP_DIR}
EnvironmentFile=${APP_DIR}/.env
ExecStart=${APP_DIR}/node_modules/.bin/tsx server.ts
Restart=always
RestartSec=3

# Hardening de Kernel & Systemd
NoNewPrivileges=yes
PrivateTmp=yes
ProtectSystem=strict
ProtectHome=yes
ReadWritePaths=${APP_DIR}/data
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectKernelLogs=yes
ProtectControlGroups=yes
ProtectHostname=yes
RestrictSUIDSGID=yes
LockPersonality=yes
UMask=0077
MemoryMax=1536M

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable aethervault
systemctl restart aethervault

echo "========================================================================"
echo " [6/8] Configurando Nginx Reverse Proxy + TLS para ${DOMAIN_NAME}..."
echo "========================================================================"
if [[ -f "$APP_DIR/deploy/debian13/nginx-aethervault.conf" ]]; then
  cp "$APP_DIR/deploy/debian13/nginx-aethervault.conf" /etc/nginx/sites-available/aethervault.conf
  sed -i "s/server_name .*/server_name ${DOMAIN_NAME} www.${DOMAIN_NAME} _;/" /etc/nginx/sites-available/aethervault.conf

  if [[ "$MODE" == "--vm-test" ]]; then
    mkdir -p /etc/ssl/aethervault-vm
    openssl req -x509 -nodes -days 365 -newkey rsa:2048 \
      -keyout /etc/ssl/aethervault-vm/vm.key \
      -out /etc/ssl/aethervault-vm/vm.crt \
      -subj "/C=ES/ST=Lab/L=VirtualBox/O=Bingo3030/CN=${DOMAIN_NAME}" \
      -addext "subjectAltName=DNS:${DOMAIN_NAME},DNS:www.${DOMAIN_NAME},DNS:localhost,IP:127.0.0.1,IP:${LOCAL_IP}" >/dev/null 2>&1
    chmod 600 /etc/ssl/aethervault-vm/vm.key

    cat > /etc/nginx/snippets/aethervault-vm-ssl.conf <<EOF
listen 443 ssl http2;
listen [::]:443 ssl http2;
ssl_certificate /etc/ssl/aethervault-vm/vm.crt;
ssl_certificate_key /etc/ssl/aethervault-vm/vm.key;
ssl_protocols TLSv1.2 TLSv1.3;
EOF
    if ! grep -q "aethervault-vm-ssl.conf" /etc/nginx/sites-available/aethervault.conf; then
      sed -i '/server_name /a \    include /etc/nginx/snippets/aethervault-vm-ssl.conf;' /etc/nginx/sites-available/aethervault.conf
    fi
  fi

  ln -sf /etc/nginx/sites-available/aethervault.conf /etc/nginx/sites-enabled/aethervault.conf
  rm -f /etc/nginx/sites-enabled/default
  nginx -t
  systemctl reload nginx

  if [[ "$MODE" == "--vps-prod" && -n "$DOMAIN_NAME" ]]; then
    echo "Ejecutando Certbot para HTTPS en ${DOMAIN_NAME} y www.${DOMAIN_NAME}..."
    certbot --nginx -d "$DOMAIN_NAME" -d "www.$DOMAIN_NAME" --non-interactive --agree-tos --redirect -m trabajofino52@gmail.com || true
  fi
fi

echo "========================================================================"
echo " [7/8] Hardening de Kernel (sysctl), SSH y Backups SQLite AES-256..."
echo "========================================================================"
cat > /etc/sysctl.d/99-aethervault-security.conf <<EOF
net.ipv4.tcp_syncookies = 1
net.ipv4.conf.all.rp_filter = 1
net.ipv4.conf.default.rp_filter = 1
net.ipv4.conf.all.accept_redirects = 0
net.ipv4.conf.default.accept_redirects = 0
net.ipv4.conf.all.send_redirects = 0
net.ipv4.icmp_echo_ignore_broadcasts = 1
kernel.kptr_restrict = 2
kernel.dmesg_restrict = 1
EOF
sysctl --system >/dev/null || true

mkdir -p /etc/ssh/sshd_config.d
cat > /etc/ssh/sshd_config.d/99-aethervault-hardening.conf <<EOF
PermitRootLogin prohibit-password
MaxAuthTries 3
X11Forwarding no
AllowAgentForwarding no
ClientAliveInterval 300
ClientAliveCountMax 2
EOF
systemctl reload ssh || systemctl reload sshd || true

cat > /usr/local/bin/aethervault-backup.sh <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
STAMP="$(date +%Y%m%d_%H%M%S)"
OUT_DIR="/var/backups/aethervault"
DB_FILE="/opt/aethervault/data/aethervault.db"
KEY_FILE="/opt/aethervault/.env"
if [[ -f "$DB_FILE" ]]; then
  sqlite3 "$DB_FILE" ".backup '${OUT_DIR}/tmp_${STAMP}.db'"
  PASSPHRASE="$(grep '^DB_ENCRYPTION_KEY=' "$KEY_FILE" | cut -d= -f2-)"
  openssl enc -aes-256-cbc -pbkdf2 -salt -in "${OUT_DIR}/tmp_${STAMP}.db" -out "${OUT_DIR}/aethervault_${STAMP}.db.enc" -pass "pass:${PASSPHRASE}"
  rm -f "${OUT_DIR}/tmp_${STAMP}.db"
  chmod 600 "${OUT_DIR}/aethervault_${STAMP}.db.enc"
  find "$OUT_DIR" -name "*.db.enc" -mtime +7 -delete
fi
EOF
chmod 700 /usr/local/bin/aethervault-backup.sh
echo "0 3 * * * root /usr/local/bin/aethervault-backup.sh" > /etc/cron.d/aethervault-backup

echo "========================================================================"
echo " [8/8] Configurando Firewall UFW, Fail2Ban y Parches Automáticos..."
echo "========================================================================"
ufw --force reset
ufw default deny incoming
ufw default allow outgoing
ufw allow 22/tcp
ufw allow 80/tcp
ufw allow 443/tcp
ufw --force enable

cat > /etc/fail2ban/jail.d/aethervault.local <<EOF
[sshd]
enabled = true
port = ssh
maxretry = 5
bantime = 1h

[nginx-limit-req]
enabled = true
port = http,https
logpath = /var/log/nginx/error.log
maxretry = 8
bantime = 30m

[nginx-botsearch]
enabled = true
port = http,https
logpath = /var/log/nginx/access.log
maxretry = 3
bantime = 2h
EOF

systemctl enable fail2ban
systemctl restart fail2ban
dpkg-reconfigure -f noninteractive unattended-upgrades || true

echo "========================================================================"
echo " INSTALACIÓN Y HARDENING COMPLETADOS CON ÉXITO (${MODE})"
echo "========================================================================"
if [[ "$MODE" == "--vm-test" ]]; then
  echo " [VIRTUALBOX]   Abre en tu navegador: https://${DOMAIN_NAME} o https://${LOCAL_IP}"
  echo " [SQLITE WAL]   Base de datos aislada en ${APP_DIR}/data/aethervault.db (0600)"
  echo " [IMPORTANTE]   Al apuntar tu DNS público, ejecuta con --vps-prod ${DOMAIN_NAME}"
else
  echo " [PRODUCCIÓN]   Dominio activo: https://${DOMAIN_NAME} (y www.${DOMAIN_NAME})"
  echo " [IMPORTANTE]   Rota OWNER_MASTER_KEY en ${APP_DIR}/.env y ejecuta: systemctl restart aethervault"
fi
echo " - Estado App:        systemctl status aethervault"
echo " - Logs en vivo:      journalctl -u aethervault -f"
echo " - Estado Firewall:   ufw status verbose"
echo " - Fail2Ban activo:   fail2ban-client status"
echo " - Backups Cifrados:  /var/backups/aethervault (diario 03:00 AM)"
echo "========================================================================"
