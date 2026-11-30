# Panduan Hosting Bot Exomoon Helps di VPS (Ubuntu / Debian)

> **Penting:** Jangan menyalakan bot di Windows lokal dan VPS secara bersamaan dengan `DISCORD_TOKEN` yang sama, agar perintah tidak tereksekusi ganda.

---

## 1. Persiapan Server VPS

Login ke VPS via SSH, lalu update paket dan install **Node.js 22 LTS** serta compiler native (dibutuhkan `better-sqlite3` di Linux):

```bash
sudo apt update && sudo apt upgrade -y
sudo apt install -y curl git build-essential python3

curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs

node -v
npm -v
```

---

## 2. Upload Project ke VPS

> **Catatan:** Jangan upload folder `node_modules/` dari Windows ke VPS karena `better-sqlite3` harus dikompilasi khusus untuk Linux di VPS.

### Cara A: Via Git (Disarankan)
Di VPS:
```bash
mkdir -p ~/apps
cd ~/apps
git clone <URL_REPO_ANDA> exomoon-helps
cd exomoon-helps
```

### Cara B: Via SCP / SFTP (WinSCP / FileZilla)
Upload isi folder project **kecuali** `node_modules/`, `logs/`, dan `database/*.sqlite*` ke `/home/<user>/apps/exomoon-helps`.

---

## 3. Install Dependencies & Konfigurasi `.env`

```bash
cd ~/apps/exomoon-helps
npm ci --omit=dev
```

Buat atau salin `.env`, lalu amankan izin filenya:
```bash
cp .env.example .env
nano .env
```

Isi variabel berikut di `.env`:
```env
DISCORD_TOKEN=TOKEN_BOT_ANDA
CLIENT_ID=CLIENT_ID_APLIKASI_ANDA
GUILD_ID=ID_SERVER_ANDA
DATABASE_PATH=./database/exomoon.sqlite
LOG_LEVEL=info
TIMEZONE=Asia/Jakarta
SOUNDBOARD_ANNOUNCE_CHANNEL_ID=1574210214654119983
MODMAIL_CATEGORY_ID=1574210214654119980
MODMAIL_ADMIN_ROLE_ID=1574210213970452507
MODMAIL_LOG_CHANNEL_ID=ISI_SENDIRI
MODMAIL_EMBED_COLOR=#5865F2
```

Kunci izin file `.env` agar hanya pemilik user yang bisa membaca token:
```bash
chmod 600 .env
```

*(Opsional jika belum deploy slash command atau ada perubahan command)*:
```bash
npm run deploy
```

---

## 4. Menjalankan Bot 24/7 (Pilih Salah Satu Cara)

### Opsi A — PM2 (Paling Mudah & Direkomendasikan)

Project ini sudah dilengkapi [ecosystem.config.js](ecosystem.config.js) (`instances: 1`, auto-restart, max memory `300M`):

```bash
sudo npm install -g pm2
pm2 start ecosystem.config.js
pm2 save
pm2 startup
```
*(Jalankan perintah `sudo env PATH=...` yang ditampilkan oleh `pm2 startup` agar bot otomatis hidup lagi saat VPS reboot.)*

Perintah operasional PM2:
```bash
pm2 status
pm2 logs exomoon-helps
pm2 restart exomoon-helps
pm2 stop exomoon-helps
```

---

### Opsi B — Docker Compose

Project ini sudah dilengkapi [Dockerfile](Dockerfile) dan [docker-compose.yml](docker-compose.yml) dengan volume persisten untuk `database/` dan `logs/`:

```bash
docker compose up -d --build
docker compose logs -f
```

Untuk update:
```bash
docker compose down
git pull
docker compose up -d --build
```

---

### Opsi C — `systemd` (Tanpa PM2)

Buat file service `/etc/systemd/system/exomoon-helps.service`:
```ini
[Unit]
Description=Exomoon Helps Discord Bot
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=ubuntu
WorkingDirectory=/home/ubuntu/apps/exomoon-helps
ExecStart=/usr/bin/node /home/ubuntu/apps/exomoon-helps/src/index.js
Restart=always
RestartSec=5
Environment=NODE_ENV=production

[Install]
WantedBy=multi-user.target
```
*(Ganti `ubuntu` sesuai username SSH Anda)*

Aktifkan service:
```bash
sudo systemctl daemon-reload
sudo systemctl enable --now exomoon-helps
sudo systemctl status exomoon-helps
journalctl -u exomoon-helps -f
```

---

## 5. Update & Backup Database

- **Backup database SQLite** secara berkala:
  ```bash
  cp ~/apps/exomoon-helps/database/exomoon.sqlite ~/exomoon-backup-$(date +%F).sqlite
  ```
- **Update bot dari Git**:
  ```bash
  cd ~/apps/exomoon-helps
  git pull
  npm ci --omit=dev
  npm run deploy
  pm2 restart exomoon-helps
  ```
