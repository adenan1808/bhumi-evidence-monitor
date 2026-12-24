# Web & BHUMI ATR/BPN Daily Evidence Monitor

Sistem pencatatan bukti harian otomatis yang berjalan **sepenuhnya di server cloud pihak ketiga (GitHub Actions / Microsoft)** — **bukan dari komputer Anda** — dilengkapi **hash `SHA-256`** dan **stempel waktu kriptografi RFC 3161 (FreeTSA.org)**.

---

## Struktur Folder Bukti (1 Folder per Hari)

Mulai versi ini, bukti harian disimpan rapi **1 folder per tanggal** (`archive/YYYY-MM-DD/`):

- **Jika memantau 1 URL** (kondisi saat ini):
  ```text
  archive/
    2026-12-25/
      01_peta_awal.png
      02_katalog_rtrw_dipilih.png
      03_peta_rtrw_tombol_analisis.png
      04_analisis_bidang.png
      analisis_text.txt
      api_responses.json
      manifest.json
      SHA256SUMS.txt
      SHA256SUMS.tsr   (stempel waktu resmi FreeTSA RFC 3161)
      SHA256SUMS.tsq
      freetsa_cacert.pem
      freetsa_tsa.crt
  ```
- **Sertifikat publik FreeTSA** disimpan **1 kali saja** di folder [`certs/`](certs/) (tidak diulang di setiap folder harian).
- **Jika memantau lebih dari 1 URL** (tiap folder target super bersih — hanya berisi bukti miliknya, `manifest.json`, `SHA256SUMS.txt`, dan token timestamp `SHA256SUMS.tsr`):
  ```text
  certs/
    freetsa_cacert.pem       (1× untuk seluruh arsip)
    freetsa_tsa.crt          (1× untuk seluruh arsip)

  archive/
    2026-12-25/
      bidang-ad6z9f2/        (screenshot + teks + manifest.json + SHA256SUMS.txt + SHA256SUMS.tsr)
      bidang-p580075/        (screenshot + teks + manifest.json + SHA256SUMS.txt + SHA256SUMS.tsr)
      sp1-depok/             (screenshot + teks + manifest.json + SHA256SUMS.txt + SHA256SUMS.tsr)
      sp2-depok/             (screenshot + teks + manifest.json + SHA256SUMS.txt + SHA256SUMS.tsr)
      sp3-depok/             (screenshot + teks + manifest.json + SHA256SUMS.txt + SHA256SUMS.tsr)
      manifest.json          (indeks ringkas 5 target hari itu)
  ```
- Jika Anda menjalankan uji coba **lebih dari 1 kali di tanggal yang sama**, folder baru otomatis diberi akhiran jam (`archive/2026-12-25_14-30/`) agar **bukti sebelumnya tidak pernah tertimpa**.

---

## Cara Menambah URL Lain (`targets.json`)

Buka file [`targets.json`](targets.json) langsung di GitHub → klik ikon **pensil (Edit)** → tambahkan blok baru.

### Contoh 1: Tambah Bidang BHUMI Lainnya (`"type": "bhumi"`)
```json
[
  {
    "id": "bidang-ad6z9f2",
    "label": "Bidang Tanah ad6z9f2",
    "type": "bhumi",
    "url": "https://bhumi.atrbpn.go.id/shortlink?id=ad6z9f2",
    "enabled": true
  },
  {
    "id": "bidang-kedua",
    "label": "Bidang Tanah Lokasi 2",
    "type": "bhumi",
    "url": "https://bhumi.atrbpn.go.id/shortlink?id=KODE_LAIN",
    "enabled": true
  }
]
```

### Contoh 2: Tambah Website Biasa Non-BHUMI (`"type": "generic"`)
```json
  {
    "id": "berita-resmi",
    "label": "Pengumuman Website Resmi",
    "type": "generic",
    "url": "https://contoh-situs.go.id/pengumuman",
    "enabled": true,
    "fullPage": true,
    "waitMs": 3000
  }
```
*(Untuk non-aktif sementara tanpa menghapus data, cukup ubah `"enabled": false`.)*

---

## Uji Manual & Jadwal Otomatis

- **Otomatis:** berjalan setiap hari pukul **08.00 WIB (`01:00 UTC`)**.
- **Manual:** buka tab **Actions** → **Daily Web Evidence Capture** → **Run workflow**.
  - Kosongkan kolom `target_url` untuk menjalankan seluruh daftar di `targets.json`.
  - Isi kolom `target_url` jika hanya ingin mengetes 1 URL sementara.

---

## Cara Memverifikasi Bukti Secara Independen

Di komputer mana pun yang memiliki `openssl`:

```bash
# 1. Pastikan tidak ada 1 byte pun file bukti yang berubah
sha256sum -c SHA256SUMS.txt

# 2. Verifikasi stempel waktu kriptografi RFC 3161 dari FreeTSA.org
#    (jalankan dari dalam folder target, mis. archive/2026-12-25/sp1-depok/)
openssl ts -verify \
  -data SHA256SUMS.txt \
  -in SHA256SUMS.tsr \
  -CAfile ../../../certs/freetsa_cacert.pem \
  -untrusted ../../../certs/freetsa_tsa.crt

# 3. Lihat tanggal & jam resmi di dalam token timestamp
openssl ts -reply -in SHA256SUMS.tsr -text
```
