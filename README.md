# BHUMI ATR/BPN Daily Evidence Monitor

Sistem pencatatan bukti harian otomatis untuk halaman **BHUMI ATR/BPN** yang berjalan **sepenuhnya di server cloud pihak ketiga (GitHub Actions / Microsoft)** — **bukan dari komputer Anda** — dilengkapi **hash `SHA-256`** dan **stempel waktu kriptografi RFC 3161 (FreeTSA.org)**.

---

## Mengapa Ini Kuat untuk Pembuktian?

1. **Bukan dari komputer Anda:** Berjalan di server `ubuntu-latest` milik GitHub (Microsoft), dengan IP dan jam server independen.
2. **Transparan & dapat diaudit:** Jika repository dibuat **Public**, siapa pun dapat melihat skrip yang dijalankan, log eksekusi asli dari server GitHub, dan waktu commit permanennya.
3. **Verifikasi HTTPS Ketat:** Memasang sertifikat *intermediate* resmi DigiCert (`DigiCert Global G2 TLS RSA SHA256 2020 CA1`) yang tidak dikirim lengkap oleh server BHUMI, sehingga skrip **tidak mematikan verifikasi TLS** (`ignoreHttpsErrors: false`).
4. **Anti-rekayasa piksel (SHA-256 + RFC 3161):**
   - Setiap file bukti dicatat sidik jari digitalnya di `SHA256SUMS.txt`.
   - `SHA256SUMS.txt` diberi stempel waktu kriptografi oleh otoritas timestamp independen (**FreeTSA.org**) dalam file `SHA256SUMS.tsr`.
   - Jika 1 piksel saja diubah di kemudian hari, verifikasi hash dan timestamp akan langsung gagal.
5. **Penyimpanan ganda:** Tersimpan sebagai **Artifact GitHub Actions** (90 hari) sekaligus **di-archive permanen** di folder `archive/YYYY-MM-DD/...` dalam riwayat Git.

---

## Urutan Otomatis yang Dijalankan

1. Buka `https://bhumi.atrbpn.go.id/shortlink?id=ad6z9f2`
2. Klik **`Saya Setuju`** pada modal *Pernyataan*
3. Klik **`Lewati`** pada modal *Selamat datang di Bhumi!*
4. Simpan `01_peta_awal.png`
5. Klik **`Layers`** → **`Rencana Tata Ruang`**
6. Klik **`Tambah Data`** pada kartu **`RTRW Kab/Kota`** dan **`RTRW Provinsi`**
7. Simpan `02_katalog_rtrw_dipilih.png`
8. Klik **`Terapkan Pada Peta`**, tunggu layer diterapkan, lalu tutup modal katalog
9. Simpan `03_peta_rtrw_tombol_analisis.png`
10. Klik tombol biru **`Analisis Bidang`**, tunggu modal **Profil Informasi Bidang Tanah** selesai dimuat
11. Simpan `04_analisis_bidang.png`, `analisis_text.txt`, `api_responses.json`, `manifest.json`, `SHA256SUMS.txt`, dan token timestamp `SHA256SUMS.tsr`

---

## Cara Memasang di GitHub (Gratis, ±5 Menit)

1. Buat akun (atau login) di [github.com](https://github.com).
2. Klik **New repository**:
   - Nama bebas, misalnya `bhumi-evidence-monitor`.
   - Pilih **Public** jika Anda ingin siapa pun bisa memverifikasi log & skrip secara terbuka *(paling kuat untuk pembuktian)*, atau **Private** jika lokasi bidang bersifat rahasia.
3. Unggah seluruh isi folder proyek ini ke repository tersebut:
   - `.github/workflows/daily-bhumi-evidence.yml`
   - `scripts/capture.mjs`
   - `package.json`
   - `.gitignore`
   - `README.md`
   *(Bisa lewat Git atau langsung upload lewat browser; pastikan folder tersembunyi `.github/workflows/` ikut terunggah!)*
4. Buka tab **Actions** di repository Anda:
   - Pilih workflow **Daily BHUMI Evidence Capture**.
   - Klik **Run workflow** untuk uji coba pertama kali.
5. Setelah selesai (centang hijau):
   - Buka hasil run tersebut untuk melihat ringkasan teks, checksum `SHA-256`, dan status verifikasi **FreeTSA (`VERIFIED`)**.
   - Unduh file ZIP lengkap di bagian **Artifacts**, atau lihat folder `archive/` langsung di repository.
6. Selanjutnya workflow akan berjalan otomatis **setiap hari pukul 08.00 WIB (`01:00 UTC`)**.

---

## Cara Memverifikasi Bukti Secara Independen

Di komputer mana pun (termasuk komputer pengacara, saksi ahli, atau hakim) yang memiliki `openssl`:

```bash
# 1. Cek bahwa tidak ada 1 byte pun file bukti yang berubah
sha256sum -c SHA256SUMS.txt

# 2. Verifikasi stempel waktu kriptografi RFC 3161 dari FreeTSA.org
openssl ts -verify \
  -in SHA256SUMS.tsr \
  -queryfile SHA256SUMS.tsq \
  -CAfile freetsa_cacert.pem \
  -untrusted freetsa_tsa.crt

# 3. Lihat tanggal & jam resmi di dalam token timestamp
openssl ts -reply -in SHA256SUMS.tsr -text
```

---

## Catatan Penting

- **Akses dari IP luar negeri:** Server GitHub Actions berada di luar Indonesia. Saat uji coba pertama di tab **Actions**, pastikan langkah `Capture BHUMI evidence` berhasil (centang hijau). Jika `bhumi.atrbpn.go.id` memblokir atau terlalu lambat dari IP server GitHub, lihat file `error_state.png` di dalam Artifacts untuk mengecek penyebabnya.
- **Konteks hukum:** Sistem ini memberikan jejak bukti digital independen yang sangat kuat secara teknis. Untuk sengketa hukum serius, simpan juga link run GitHub Actions, folder `archive/`, serta pertimbangkan penguatan tambahan oleh notaris/pihak netral saat terjadi perubahan krusial.
