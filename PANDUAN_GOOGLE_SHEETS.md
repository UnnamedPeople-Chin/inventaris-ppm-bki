# Panduan Setup Auto-Sync Google Sheets (Tanpa Apps Script)

Aplikasi web lokal sudah terhubung lewat **Google Sheets API v4** resmi menggunakan **Service Account** (gratis, cepat, aman, tanpa Apps Script).

Cukup lakukan **1 kali setup (~3 menit)**:

1. **Buka Google Cloud Console**
   - Masuk ke https://console.cloud.google.com dengan akun Google Anda.
   - Buat Project baru (misal: `Inventaris-PPM-BKI`) lalu pilih project tersebut.

2. **Aktifkan Google Sheets API**
   - Buka menu **APIs & Services -> Library**.
   - Cari **Google Sheets API** -> klik **Enable**.

3. **Buat Service Account & Download Key JSON**
   - Buka menu **IAM & Admin -> Service Accounts** -> klik **+ Create Service Account**.
   - Isi nama (misal: `sync-inventaris-ppm`), klik **Create and Continue** -> **Done**.
   - Klik Service Account yang baru dibuat -> buka tab **Keys** -> klik **Add Key -> Create new key -> JSON -> Create**.
   - File `.json` akan terunduh ke komputer Anda.

4. **Share Google Sheet `databse` sebagai Editor**
   - Buka file `.json` tadi (atau langsung upload dulu di web Inventaris biar muncul emailnya), salin nilai `client_email` (formatnya `...@...iam.gserviceaccount.com`).
   - Buka Google Sheet `databse`:
     https://docs.google.com/spreadsheets/d/1lLvz-jO93kAssHG3xG4YCbxQhQ-IInbs3Ou0JGzxrSE/edit
   - Klik **Share** -> tempel email Service Account -> pilih peran **Editor** -> klik **Send**.

5. **Upload ke Web Inventaris Lokal**
   - Login sebagai **Admin** -> buka menu **Konfigurasi** -> bagian **Sinkronisasi Google Sheets**.
   - Klik **Upload credentials.json**, lalu klik **Test Koneksi**.
   - Jika sudah muncul **"Terhubung!"**, klik **Push / Sync Sekarang** sekali untuk sinkronisasi awal (tab `Log Scan` otomatis dibuatkan).

Setelah aktif:
- Setiap **Tambah / Edit / Hapus Barang** atau **Scan QR**, data langsung tersimpan di SQLite lokal dan otomatis naik ke Google Sheets di background.
- Jika WiFi sedang mati, perubahan tetap aman di SQLite (`pending`) dan otomatis terkirim saat online kembali atau ketika tombol **Sync ke Sheets** diklik.
