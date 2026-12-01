# Guía de Instalación: Bingo 3030 (`bingo3030.com`) en Debian 13 VirtualBox

Esta guía describe paso a paso cómo desplegar la plataforma completa (con **Bingo Profesional 75**, **SQLite WAL endurecido**, **WAF anti-hackers** y **Nginx + HTTPS**) dentro de tu máquina virtual **Debian 13 (Trixie)** en VirtualBox y conectarla al dominio **`bingo3030.com`**.

---

## 1. Configuración de Red en Oracle VirtualBox

Elige la opción según cómo accederás al servidor:

### Opción A — Red Pública / Mismo Router (Recomendado: **Adaptador Puente / Bridged**)
1. Apaga la VM Debian en VirtualBox.
2. Ve a **Configuración → Red → Adaptador 1**.
3. En *Conectado a*, selecciona **Adaptador puente (Bridged Adapter)** y elige tu tarjeta de red física (Ethernet o Wi-Fi).
4. Inicia Debian y obtén la IP local de la VM:
   ```bash
   hostname -I
   ```
5. Si vas a exponer `bingo3030.com` directo a Internet desde tu router, abre **Port Forwarding (Reenvío de puertos)** en tu router hacia esa IP local de Debian para:
   - Puerto **80 TCP** (HTTP / validación Let's Encrypt)
   - Puerto **443 TCP** (HTTPS)

### Opción B — Solo Pruebas en tu PC (NAT con Reenvío de Puertos)
1. En **Configuración → Red → Adaptador 1**, deja **NAT**.
2. Haz clic en **Avanzadas → Reenvío de puertos** y agrega:
   - `HTTP`: TCP | Puerto anfitrión `8080` | Puerto invitado `80`
   - `HTTPS`: TCP | Puerto anfitrión `8443` | Puerto invitado `443`
   - `SSH`: TCP | Puerto anfitrión `2222` | Puerto invitado `22`

---

## 2. Configuración DNS del Dominio `bingo3030.com`

En el panel DNS de tu registrador de dominio:

| Tipo | Nombre / Host | Valor | TTL |
| :--- | :--- | :--- | :--- |
| `A` | `@` | `<TU_IP_PUBLICA>` | Automático / 300 |
| `A` | `www` | `<TU_IP_PUBLICA>` | Automático / 300 |

> **Nota para pruebas locales antes de propagar DNS:** en tu PC Windows/Mac/Linux agrega al archivo `hosts` (`C:\Windows\System32\drivers\etc\hosts` en Windows o `/etc/hosts` en Linux/macOS):
> ```text
> <IP_DE_TU_VM_DEBIAN>  bingo3030.com www.bingo3030.com
> ```

---

## 3. Descarga del Proyecto e Instalación Automatizada en Debian 13

Conéctate a tu Debian por consola o SSH como `root` (o con `sudo`) y ejecuta:

```bash
sudo apt-get update && sudo apt-get install -y git
sudo git clone <URL_DE_TU_REPOSITORIO_GITHUB> /tmp/bingo3030-src
cd /tmp/bingo3030-src
```

### Modo 1: Prueba Local en VirtualBox (HTTPS autofirmado para `bingo3030.com`)
```bash
sudo bash deploy/debian13/install-debian13.sh --vm-test bingo3030.com
```

### Modo 2: Servidor Vivo con Dominio Público y SSL Let's Encrypt (`bingo3030.com`)
*(Requiere que el DNS de `bingo3030.com` ya apunte a tu IP y los puertos `80`/`443` estén abiertos)*:
```bash
sudo bash deploy/debian13/install-debian13.sh --vps-prod bingo3030.com
```

El instalador realiza automáticamente:
1. Instalación de Node.js 22 LTS, Nginx, UFW, Fail2Ban, SQLite 3 y Certbot.
2. Creación del usuario aislado sin shell `aethervault` y compilación de producción (`npm ci && npm run build`).
3. Despliegue de la base de datos **SQLite WAL** en `/opt/aethervault/data/aethervault.db` con permisos `0600`.
4. Servicio `systemd` (`aethervault.service`) ejecutado con `tsx server.ts` y sandbox estricto (`NoNewPrivileges`, `ProtectSystem=strict`, `PrivateTmp`).
5. Proxy inverso Nginx endurecido con bloqueo de escáneres (`sqlmap`, `nikto`, `wp-login.php`, `.env`, `.git`) y límites anti-DDoS.
6. Firewall **UFW** (`22`, `80`, `443`), **Fail2Ban** (`sshd`, `nginx-limit-req`, `nginx-botsearch`) y backups diarios cifrados AES-256 a las 03:00 AM en `/var/backups/aethervault`.

---

## 4. Rotación de Claves y Credenciales de Pago

Edita `/opt/aethervault/.env` antes de abrir el casino al público:

```bash
sudo nano /opt/aethervault/.env
```

Asegúrate de configurar:
- `OWNER_MASTER_KEY` (clave fuerte exclusiva del propietario `trabajofino52@gmail.com`)
- `PAYPAL_ENVIRONMENT="live"` (o `"sandbox"` para pruebas), `PAYPAL_CLIENT_ID`, `PAYPAL_CLIENT_SECRET`, `PAYPAL_WEBHOOK_ID`
- `GEMINI_API_KEY` (si usas soporte inteligente)

Reinicia el servidor después de guardar:

```bash
sudo systemctl restart aethervault
```

---

## 5. Comandos de Verificación y Mantenimiento

```bash
# 1. Ver estado del servidor Node/Express + SQLite
sudo systemctl status aethervault

# 2. Ver logs en tiempo real (incluye alertas WAF y bloqueos de IP)
sudo journalctl -u aethervault -f

# 3. Ver estado de Nginx, Firewall y Fail2Ban
sudo nginx -t && sudo systemctl status nginx
sudo ufw status verbose
sudo fail2ban-client status nginx-botsearch

# 4. Probar salud del servidor localmente
curl -s http://127.0.0.1:3000/api/health
```

### Actualizar código desde GitHub sin perder la base de datos
```bash
cd /tmp/bingo3030-src && sudo git pull
sudo rsync -av --exclude 'data/' --exclude '.env' --exclude 'node_modules/' /tmp/bingo3030-src/ /opt/aethervault/
sudo chown -R aethervault:aethervault /opt/aethervault
sudo -u aethervault bash -c "cd /opt/aethervault && npm ci && npm run build"
sudo systemctl restart aethervault
```
