# Exomoon Helps — Admin Management Bot

Bot Discord administrasi server berbasis **Node.js**, **Discord.js v14 (`^14.28.1` + Components V2)**, **SQLite (`better-sqlite3`)**, dan **Winston** (khusus **Administrator**).

---

## Fitur

### 1. `/announce [ping] [role] [channel]` (Form Pengumuman Interaktif via Modal)
- Membuka **Modal Editor Multi-Baris** langsung di Discord dengan kolom:
  - **Judul Pengumuman**
  - **Isi Pengumuman** (mendukung multi-baris panjang & format markdown)
  - **URL Gambar / Banner** (ditampilkan via `MediaGalleryBuilder`)
  - **Tombol Link** (`Label | https://...` atau `https://...`)
  - **Ping** (`here`, `everyone`, atau Role ID — bisa juga dipilih lewat opsi slash command)
- Default terkirim ke channel `#📣・announcements` (`1574210214654119983`) dengan tampilan **Components V2** tanpa menampilkan identitas Admin.

### 2. `/soundboard` (`on`, `off`, `status`)
- `/soundboard on [channel] [reason]` & `/soundboard off [channel] [reason]` — Balasan **Ephemeral (`Dismiss message`)** + pengumuman otomatis ke channel `1574210214654119983` tanpa menampilkan nama Admin.
- `/soundboard status` — Ringkasan status Soundboard (ephemeral).

### 3. `/voicekick all [reason]`
- Mengeluarkan seluruh member non-admin dan non-bot dari semua Voice / Stage Channel dengan konfirmasi tombol `[ CONFIRM ]` / `[ CANCEL ]`, timeout 60 detik, anti double-execution, dan retry rate limit (`429`).

### 4. `/clear` & `/say`
- `/clear amount:<1-100> [user] [reason]` — Menghapus pesan terbaru (menangani batas 14 hari `bulkDelete` Discord secara aman).
- `/say message:<teks> [channel] [embed] [title]` — Mengirim pesan/pengumuman atas nama bot.

### 5. Modmail System (Otomatis via DM & Channel — Tanpa Slash Command)
- Member DM bot → otomatis membuat channel privat `modmail-nama-member` di kategori `MODMAIL_CATEGORY_ID` (`1574210214654119980`), mengirim embed `MODMAIL SYSTEM`, dan mention role Admin (`1574210213970452507`).
- Komunikasi dua arah real-time antara DM member dan channel Modmail (beserta identitas pengirim, avatar, timestamp, dan lampiran).
- Tombol `[ 🔒 Tutup Tiket ]` dengan konfirmasi `[ ✅ Konfirmasi Tutup ]` / `[ ❌ Batal ]` khusus Admin, DM penutupan otomatis ke member, log penutupan + lampiran transcript `.txt` ke `MODMAIL_LOG_CHANNEL_ID`, dan penyimpanan SQLite persisten.

---

## Kebutuhan Permission & Intent Bot

Aktifkan **Privileged Gateway Intent** berikut di **Discord Developer Portal → Bot**:
- **Message Content Intent** *(wajib untuk membaca balasan Admin di channel Modmail)*

Berikan permission berikut pada role bot di server:
- `View Channels` & `Manage Channels` *(membuat/mengelola channel Modmail di kategori)*
- `Send Messages`, `Embed Links`, & `Attach Files` *(termasuk di channel `1574210214654119983` & channel log Modmail)*
- `Manage Roles` *(Manage Permissions pada Voice Channel untuk `/soundboard` & overwrites Modmail)*
- `Manage Messages` & `Read Message History` *(untuk `/clear` & Modmail)*
- `Move Members` *(untuk `/voicekick all`)*

---

## Setup & Menjalankan Bot

1. Install dependencies:
   ```bash
   npm install
   ```
2. Isi kredensial di `.env`:
   ```env
   DISCORD_TOKEN=your_bot_token
   CLIENT_ID=your_application_client_id
   GUILD_ID=your_guild_id
   SOUNDBOARD_ANNOUNCE_CHANNEL_ID=1574210214654119983
   MODMAIL_CATEGORY_ID=1574210214654119980
   MODMAIL_ADMIN_ROLE_ID=1574210213970452507
   MODMAIL_LOG_CHANNEL_ID=ISI_SENDIRI
   MODMAIL_EMBED_COLOR=#5865F2
   ```
3. Deploy slash command ke Discord:
   ```bash
   npm run deploy
   ```
4. Jalankan bot:
   ```bash
   npm start
   ```

---

## Pengujian Lokal

```bash
npm run lint:syntax
npm test
```

---

## Hosting di VPS

Panduan lengkap menjalankan bot 24/7 di VPS (PM2, Docker Compose, atau systemd) tersedia di [DEPLOY_VPS.md](DEPLOY_VPS.md).
