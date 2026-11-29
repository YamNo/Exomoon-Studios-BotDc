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

### 2. `/remind` (Schedule / Pengingat Otomatis ke `#1574210214654119983`)
- `/remind add jadwal:<format> [ping] [role] [channel]` — Membuka Modal untuk membuat pengumuman/pengingat terjadwal dengan format fleksibel (WIB):
  - Sekali (relatif): `15m`, `2h`, `1d`
  - Sekali (WIB): `2026-12-01 20:00` atau `01-12-2026 20:00`
  - Harian: `harian 08:00` / `daily 20:00`
  - Mingguan: `mingguan senin 19:00` / `weekly friday 20:30`
  - Cron 5-field (WIB): `0 20 * * 5`
- `/remind list` — Lihat semua jadwal pengingat aktif/dijeda/selesai.
- `/remind toggle id:<id>` — Pause / resume jadwal.
- `/remind delete id:<id>` — Hapus jadwal permanen.
- `/remind run id:<id>` — Kirim tes / eksekusi manual sekarang.

### 3. `/soundboard` (`on`, `off`, `status`)
- `/soundboard on [channel] [reason]` & `/soundboard off [channel] [reason]` — Balasan **Ephemeral (`Dismiss message`)** + pengumuman otomatis ke channel `1574210214654119983` tanpa menampilkan nama Admin.
- `/soundboard status` — Ringkasan status Soundboard (ephemeral).

### 4. `/voicekick all [reason]`
- Mengeluarkan seluruh member non-admin dan non-bot dari semua Voice / Stage Channel dengan konfirmasi tombol `[ CONFIRM ]` / `[ CANCEL ]`, timeout 60 detik, anti double-execution, dan retry rate limit (`429`).

### 5. `/clear`, `/say`, & `/dm`
- `/clear amount:<1-100> [user] [reason]` — Menghapus pesan terbaru (menangani batas 14 hari `bulkDelete` Discord secara aman).
- `/say message:<teks> [channel] [embed] [title]` — Mengirim pesan/pengumuman atas nama bot.
- `/dm user:<@member> message:<teks> [embed]` — Mengirim DM ke member server melalui bot (menangani error `50007` DM tertutup).

---

## Kebutuhan Permission Bot

Berikan permission berikut pada role bot di server:
- `View Channels`
- `Send Messages` & `Embed Links` *(termasuk di channel `1574210214654119983`)*
- `Manage Roles` *(Manage Permissions pada Voice Channel untuk `/soundboard`)*
- `Manage Messages` & `Read Message History` *(untuk `/clear`)*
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
   GUILD_ID=optional_guild_id
   SOUNDBOARD_ANNOUNCE_CHANNEL_ID=1574210214654119983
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
