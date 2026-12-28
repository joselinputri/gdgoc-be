# LahirLagi — Backend API v3

**Pasar bahan bekas, karya daur ulang, dan barang preloved berbasis Agen AI (*Agentic Era: Human-AI Collaboration in the Digital Economy*).**

Dikembangkan untuk **GDGoC IPB University Tech League 2026 — Cabang Software Development**.

---

## 1. Ringkasan Solusi & Arsitektur Human-in-the-Loop

LahirLagi menghubungkan **perajin UMKM** (yang membutuhkan bahan daur ulang secara grosir) dengan **warga & warung** (yang menyetor mulai 2 kg dari rumah) melalui **Agen AI Pengatur** berbasis *Gemini Function Calling* dengan gerbang kendali manusia (*Human-in-the-Loop / Kartu Setuju*).

- **AI (Gemini Function Calling & Vision):** Memahami maksud pengguna (*Chatbot "Mau apa hari ini?"*), memeriksa foto barang/bahan, menyusun rencana pengumpulan, memulihkan rencana saat penyetor batal (*Skenario A & B*), membuat merek (*AI Branding*), dan melayani penawaran grosir (*AI Sales*).
- **Kode Deterministik Server:** Menentukan prioritas saran, menghitung rumus harga & pembagian uang hingga tepat ke rupiah, menyusun rute kurir terdekat, mencocokkan berat (*Cocok Berat* batas 2%), dan mencatat buku kas (*append-only* & idempoten). **AI tidak pernah menetapkan harga dan tidak memiliki fungsi untuk memindahkan uang.**
- **Manusia (Perajin, Warga, Kurir, Operator):** Menyetujui harga, rencana agen, berat akhir timbangan, merek, serta pencairan dana melalui **Kartu Setuju**.

---

## 2. Key Features (F1–F18 + Revisi V3 R1–R10)

| Kategori | Fitur |
| :--- | :--- |
| **Grosir & Dana Ditahan** | **F1** Pesan bahan grosir (validasi minimal & kelipatan, HTTP 422), **F2** Dana simulasi ditahan (*escrow* `buku_kas` *append-only*), **R10** Rincian biaya, Pesan Ulang, Invoice otomatis (JSON & HTML), Ringkasan bisnis perajin |
| **Penyetoran & Kurir** | **F3** Jemput sekarang berbasis kuota terbuka, **F4** Pengecek foto AI (jalur Bahan/Preloved/Ditolak), **F7** Tugas & urutan rute kurir, **F8** Cocok Berat (selisih > 2% menahan pencairan ke Operator), **R4** Anti-penyetor palsu (deteksi hash foto duplikat SHA-256, batas akun baru 10 kg, skor keandalan) |
| **Agen AI Pengatur** | **F5 + R2** Siklus agen otonom maks 8 langkah dengan *Gemini Function Calling* (`baca_pesanan`, `cari_setoran`, `buat_rencana`, `cari_cadangan`, `perluas_radius`, `ubah_tenggat`, `kirim_sebagian`, `ajukan_pencairan`), **F6** Kartu Setuju (*Human-in-the-Loop*), **F9** Pembagian uang tepat & idempoten (tekan Setuju 2x tetap cair 1x) |
| **Asisten AI & Komersial** | **F10** AI Branding (3 opsi merek + filter klaim tanpa bukti), **F11** AI Sales Grosir (tolak < 10 buah & tolak diskon sepihak), **F12** Beranda AI (5 prioritas dinamis), **F13** Mau Buat Apa? (2 arah: produk↔bahan + peringatan soda api), **R5** Chatbot "Mau apa hari ini?" |
| **Preloved & Dampak** | **F14 + R6** Barang preloved satuan & Paket Kardus Pindahan (kunci atomik mencegah pembelian ganda), **F15** Akta Lahir Produk (QR publik tanpa alamat rumah), **F16** Lacak setoran, **F17** Poin (3 poin/kg dari bagian aplikasi), **F18** Peringkat kecamatan (min 5 warga aktif), **R9** Notifikasi REST + *Realtime SSE Stream* |

---

## 3. Tech Stack

- **Runtime & Language:** Node.js `v22.x`, TypeScript `5.8`
- **Web Framework:** Express `4.21`, CORS, Helmet, Morgan
- **Validation:** Zod `3.24`
- **Database (Hybrid):** PostgreSQL Supabase (`pg` Pool, *Vercel Serverless ready* dengan RLS, Indexes, Storage Bucket & Realtime) + *auto-fallback* SQLite lokal (`better-sqlite3`, *offline-safe* `DEMO_MODE=1`). Skema produksi & seed SQL tersedia di [supabase/schema.sql](./supabase/schema.sql) dan [supabase/seed.sql](./supabase/seed.sql).
- **Deployment:** Siap deploy ke **Vercel Serverless** ([api/index.ts](./api/index.ts) + [vercel.json](./vercel.json)) maupun Railway/Render/Cloud Run.
- **AI Engine:** Google Gemini API (`@google/genai` `1.0`, model `gemini-2.5-flash`) dengan batas waktu 8 detik dan *fallback* deterministik (`DEMO_MODE=1`)
- **Testing:** Vitest `3.2` + Supertest `7.0`

---

## 4. System Prerequisites

- Node.js `>= 20.x` (diuji pada `v22.17.0`)
- npm `>= 10.x`
- (Opsional) Google AI Studio API Key (`GEMINI_API_KEY`) untuk mode Gemini *live*. Tanpa API Key, sistem otomatis berjalan stabil pada mode *offline-safe* (`DEMO_MODE=1`).

---

## 5. Environment Variables

Salin `.env.example` menjadi `.env`:

```env
PORT=4000
NODE_ENV=development
CORS_ORIGIN=*
# Isi DATABASE_URL (Supabase Transaction Pooler port 6543) untuk Vercel & Produksi
DATABASE_URL=
DATABASE_PATH=./data/lahirlagi.db
SUPABASE_URL=
SUPABASE_ANON_KEY=
SUPABASE_SERVICE_ROLE_KEY=
SUPABASE_STORAGE_BUCKET=lahirlagi-uploads
GEMINI_API_KEY=
GEMINI_MODEL=gemini-3.5-flash-lite
AI_TIMEOUT_MS=8000
DEMO_MODE=0
```

---

## 6. Getting Started

```bash
# 1. Install dependencies
npm install

# 2. Jalankan server development (auto-seed data demo saat pertama kali jalan)
npm run dev

# 3. Jalankan seluruh 17 uji otomatis spesifikasi resmi
npm test

# 4. Build produksi
npm run build
npm start
```

Server berjalan di `http://localhost:4000` (cek `GET http://localhost:4000/api/health`).

---

## 7. Usage Example

```bash
# Cek Beranda AI sebagai Warga (Bu Ani)
curl -H "x-user-id: USR-ANI" -H "x-role: WARGA" http://localhost:4000/api/beranda

# Uji penolakan pesanan kecil (10 kg kardus -> HTTP 422)
curl -X POST http://localhost:4000/api/pesanan-bahan \
  -H "Content-Type: application/json" \
  -H "x-user-id: USR-PERAJIN" \
  -d '{"jenis":"kardus","jumlah_kg":10}'

# Pesan 50 kg kardus -> Tahan dana Rp125.000 -> Jalankan Agen AI
curl -X POST http://localhost:4000/api/pesanan-bahan -H "Content-Type: application/json" -H "x-user-id: USR-PERAJIN" -d '{"jenis":"kardus","jumlah_kg":50}'
curl -X POST http://localhost:4000/api/pesanan-bahan/PB-001/tahan-dana -H "x-user-id: USR-PERAJIN"
curl -X POST http://localhost:4000/api/agen/PB-001/jalan

# Ulangi Demo (reset database ke kondisi awal)
curl -X POST http://localhost:4000/api/demo/reset
```

Daftar lengkap endpoint juga dapat dilihat langsung di `GET /api`.

---

## 8. Demo Credentials (Login Komersial + Akses Cepat Juri)

Aplikasi menggunakan **autentikasi komersial** (`POST /api/auth/register` & `POST /api/auth/login` dengan *password hash* `scrypt` + *JWT Bearer Token*). Seluruh akun demo di bawah ini memakai password **`lahirlagi123`** (juga mendukung akses cepat via tombol 1-klik Demo Login):

| Email Demo | Password | ID | Nama (Data Fiktif) | Peran / Mode | Saldo Simulasi |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `perajin@lahirlagi.id` | `lahirlagi123` | `USR-PERAJIN` | Rumah Kardus Rungkut | Pengguna Terpadu (UMKM Perajin) | Rp1.000.000 |
| `ani@lahirlagi.id` | `lahirlagi123` | `USR-ANI` | Bu Ani | Pengguna Terpadu (Penyetor 6 kg) | Rp500.000 |
| `fitri@lahirlagi.id` | `lahirlagi123` | `USR-FITRI` | Fitri | Pengguna Terpadu (Penjual Preloved) | Rp500.000 |
| `kurir@lahirlagi.id` | `lahirlagi123` | `USR-SENO` | Pak Seno | Kurir (Roda Tiga 150 kg) | Rp150.000 |
| `seminar@lahirlagi.id` | `lahirlagi123` | `USR-SEMINAR` | Panitia Seminar Kota | Pengguna Terpadu (Pembeli Karya) | Rp2.000.000 |
| `operator@lahirlagi.id` | `lahirlagi123` | `USR-OPERATOR` | Operator LahirLagi | Operator Sengketa (> 2%) | Rp0 |

---

## 9. License & Acknowledgments

- **Lisensi:** *All Rights Reserved* — Hak Kekayaan Intelektual (IP) dan hak cipta sepenuhnya milik tim LahirLagi. Repositori ini bersifat publik semata-mata untuk keperluan tinjauan dan *smoke test* dewan juri **GDGoC IPB University Tech League 2026**.
- **Data:** Seluruh nama pengguna, koordinat, dan transaksi pada aplikasi ini adalah **data sintetis/fiktif** untuk keperluan pengujian dan demonstrasi.
- **Deklarasi AI:** Proyek ini menggunakan Google Gemini API (`@google/genai`) untuk orkestrasi agen *function calling*, klasifikasi foto, dan asisten percakapan, serta alat bantu AI untuk pengembangan kode sesuai ketentuan orisinalitas GDGoC Tech League 2026.
