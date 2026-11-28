# Panduan Deploy ASET PPM BKI ke Microsoft Azure VM

Panduan ini disiapkan untuk deploy ke VM Azure yang sudah berjalan (seperti `mogokin-prod` di region `indonesiacentral`) atau VM Linux baru (Ubuntu 22.04 / 24.04).

## 1. Syarat di Azure Portal (NSG & DNS)

1. Buka **Grup keamanan jaringan (NSG)** VM (misal `mogokin-prod-nsg`) -> **Aturan keamanan masuk**.
2. Pastikan port berikut terbuka:
   - `22` (SSH)
   - `80` (HTTP, diperlukan untuk verifikasi SSL Let's Encrypt & redirect ke HTTPS)
   - `443` (HTTPS, wajib agar **kamera Scan QR** di HP dan **PWA Install** bisa jalan)
   - Port `3001` **tidak perlu** dibuka ke publik karena container hanya bind ke `127.0.0.1:3001`.
3. Di DNS domain kamu, buat **A Record** yang mengarah ke IP publik VM (`mogokin-prod-ip`), misalnya:
   - `inventaris.domainkamu.com` -> `<IP_PUBLIK_VM>`

---

## 2. Jalankan Aplikasi di VM (Pilih Docker atau PM2)

### Opsi A: Docker Compose (Direkomendasikan, tanpa perlu install Node 22 di host)

```bash
# 1. Clone repo di VM (misal ke /srv/inventaris-ppm-bki)
sudo mkdir -p /srv/inventaris-ppm-bki
sudo chown -R "$USER:$USER" /srv/inventaris-ppm-bki
git clone <URL_REPO_GITHUB_KAMU> /srv/inventaris-ppm-bki
cd /srv/inventaris-ppm-bki

# 2. Siapkan folder persisten & file .env
mkdir -p data uploads
cp .env.example .env
nano .env
# (Opsional: ubah HOST_PORT jika 3001 sudah dipakai, dan isi GOOGLE_SERVICE_ACCOUNT_JSON jika ingin auto-pull dari Google Sheets)

# 3. Build & jalankan container di background
docker compose up -d --build

# 4. Cek status healthcheck & log
docker compose ps
curl -s http://127.0.0.1:3001/healthz
```

Output `/healthz` yang sehat: `{"ok":true,"users":...,"inventaris":...}`.

> **Catatan tentang `uploads/`:** Jangan menimpa folder `uploads/` di VM dengan folder kosong. Folder `uploads/` bawaan repo berisi logo transparan PPM (`logo_ppm.png`, `logo_ldii.png`, `depan_ppm_landscape.jpg`), sedangkan foto upload pengguna (`inv_*`, `tpl_*`, `img_*`) di-ignore Git sehingga tetap aman saat `git pull`.

### Opsi B: Tanpa Docker (Node.js >= 22.13 + PM2)

```bash
cd /srv/inventaris-ppm-bki
npm ci --omit=dev
PORT=3001 NODE_ENV=production pm2 start server.js --name inventaris-ppm-bki
pm2 save
```

---

## 3. Pasang Reverse Proxy HTTPS

### Jika VM memakai **Nginx** (paling umum)

```bash
sudo cp /srv/inventaris-ppm-bki/deploy/nginx-inventaris.conf /etc/nginx/sites-available/inventaris-ppm-bki
sudo nano /etc/nginx/sites-available/inventaris-ppm-bki
# Ganti inventaris.domainkamu.com dengan domain/subdomain kamu

sudo ln -sf /etc/nginx/sites-available/inventaris-ppm-bki /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx

# Terbitkan sertifikat SSL gratis (Let's Encrypt)
sudo certbot --nginx -d inventaris.domainkamu.com
```

### Jika VM memakai **Caddy**

Salin isi [deploy/Caddyfile.example](deploy/Caddyfile.example) ke `/etc/caddy/Caddyfile`, ganti domain, lalu reload:

```bash
sudo systemctl reload caddy
```

---

## 4. Migrasi Data Awal & Setting URL QR Code

Pilih salah satu cara mengisi data awal di VM:

1. **Otomatis dari Google Sheets:** pastikan `GOOGLE_SERVICE_ACCOUNT_JSON` diisi di `.env` (atau salin file `data/google-service-account.json` ke VM), lalu restart container (`docker compose restart`). Server akan otomatis menarik data aset, user, dan konfigurasi saat database kosong.
2. **Salin langsung dari laptop (termasuk foto upload lokal):**
   ```powershell
   scp "d:\Jizdan Doc\PPM\Web Inventaris\data\inventaris.db" user@<IP_VM>:/srv/inventaris-ppm-bki/data/
   scp "d:\Jizdan Doc\PPM\Web Inventaris\data\google-service-account.json" user@<IP_VM>:/srv/inventaris-ppm-bki/data/
   scp "d:\Jizdan Doc\PPM\Web Inventaris\uploads\inv_*" user@<IP_VM>:/srv/inventaris-ppm-bki/uploads/
   ```
   Setelah menyalin `inventaris.db`, jalankan `docker compose restart`.

3. **Set URL QR Code produksi:**
   - Login sebagai Admin di `https://inventaris.domainkamu.com`.
   - Buka menu **Konfigurasi** -> pastikan URL aplikasi (jika ada) atau buka langsung via domain HTTPS. Secara otomatis `server.js` memakai header `Host` + `X-Forwarded-Proto: https` sehingga QR code langsung mengarah ke `https://inventaris.domainkamu.com/?kode=...`.

---

## 5. Update, Rollback & Backup Rutin

### Update versi terbaru
```bash
cd /srv/inventaris-ppm-bki
git pull --ff-only
docker compose up -d --build
curl -s http://127.0.0.1:3001/healthz
```

### Rollback cepat jika ada kendala
```bash
cd /srv/inventaris-ppm-bki
git log --oneline -n 5
git checkout <COMMIT_STABIL_SEBELUMNYA>
docker compose up -d --build
```

### Backup database SQLite
Gunakan tombol **Backup SQLite / JSON** di menu Konfigurasi, atau jadwalkan cron harian di VM:
```bash
0 2 * * * cp /srv/inventaris-ppm-bki/data/inventaris.db /srv/backups/inventaris-$(date +\%F).db
```
