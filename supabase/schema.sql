-- ============================================================================
-- LahirLagi v3 — Production Supabase PostgreSQL Schema
-- Copy & paste seluruh skrip ini ke Supabase Dashboard -> SQL Editor -> Run
-- Mengikuti Supabase Security & Postgres Best Practices:
--   1. Seluruh 19 tabel + Foreign Keys + Check Constraints + Indexes
--   2. Row Level Security (RLS) aktif pada SEMUA tabel di schema public
--   3. Storage Bucket publik `lahirlagi-uploads` + kebijakan akses
--   4. Supabase Realtime aktif pada tabel `notifikasi` (R9)
-- ============================================================================

-- 1. TABEL UTAMA
CREATE TABLE IF NOT EXISTS public.pengguna (
  id TEXT PRIMARY KEY,
  nama TEXT NOT NULL,
  email TEXT UNIQUE,
  password_hash TEXT NOT NULL DEFAULT '',
  peran JSONB NOT NULL DEFAULT '["WARGA"]'::jsonb,
  kecamatan TEXT NOT NULL,
  alamat_lengkap TEXT NOT NULL,
  no_hp TEXT NOT NULL DEFAULT '',
  terverifikasi_hp BOOLEAN NOT NULL DEFAULT TRUE,
  lat DOUBLE PRECISION NOT NULL,
  lon DOUBLE PRECISION NOT NULL,
  saldo_simulasi BIGINT NOT NULL DEFAULT 0,
  saldo_tertunda BIGINT NOT NULL DEFAULT 0,
  poin_total INTEGER NOT NULL DEFAULT 0,
  kendaraan TEXT,
  kapasitas_gram INTEGER,
  kurir_siap BOOLEAN NOT NULL DEFAULT FALSE,
  skor_keandalan INTEGER NOT NULL DEFAULT 100 CHECK (skor_keandalan BETWEEN 0 AND 100),
  transaksi_berhasil INTEGER NOT NULL DEFAULT 1,
  perajin_terlatih_jelantah BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.tarif (
  jenis TEXT PRIMARY KEY,
  nama_tampil TEXT NOT NULL,
  satuan TEXT NOT NULL DEFAULT 'kg',
  tarif_warga INTEGER NOT NULL,
  tarif_kurir INTEGER NOT NULL,
  tarif_app INTEGER NOT NULL,
  min_beli_gram INTEGER NOT NULL,
  kelipatan_gram INTEGER NOT NULL,
  min_setor_gram INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS public.pesanan_bahan (
  id TEXT PRIMARY KEY,
  pembeli_id TEXT NOT NULL REFERENCES public.pengguna(id),
  jenis TEXT NOT NULL REFERENCES public.tarif(jenis),
  jumlah_gram INTEGER NOT NULL CHECK (jumlah_gram > 0),
  mutu_min TEXT NOT NULL DEFAULT 'B' CHECK (mutu_min IN ('A', 'B')),
  tenggat TIMESTAMPTZ NOT NULL,
  tarif_warga_terkunci INTEGER NOT NULL,
  tarif_kurir_terkunci INTEGER NOT NULL,
  tarif_app_terkunci INTEGER NOT NULL,
  dana_ditahan BIGINT NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'DRAF',
  catatan TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.setoran (
  id TEXT PRIMARY KEY,
  warga_id TEXT NOT NULL REFERENCES public.pengguna(id),
  pesanan_id TEXT REFERENCES public.pesanan_bahan(id),
  jenis TEXT NOT NULL REFERENCES public.tarif(jenis),
  foto_url TEXT NOT NULL DEFAULT '',
  foto_hash TEXT,
  berat_perkiraan_gram INTEGER NOT NULL CHECK (berat_perkiraan_gram > 0),
  berat_timbang_gram INTEGER,
  batas_berat_bayar_gram INTEGER,
  mutu TEXT NOT NULL DEFAULT 'A' CHECK (mutu IN ('A', 'B', 'C')),
  jam_jemput TEXT NOT NULL DEFAULT 'Hari ini, 15.00–16.00',
  foto_timbangan_url TEXT,
  alasan_tolak TEXT,
  cadangan BOOLEAN NOT NULL DEFAULT FALSE,
  warga_setuju_berat BOOLEAN NOT NULL DEFAULT FALSE,
  status TEXT NOT NULL DEFAULT 'DIAJUKAN',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.pengantaran (
  id TEXT PRIMARY KEY,
  pesanan_id TEXT NOT NULL REFERENCES public.pesanan_bahan(id),
  kurir_id TEXT NOT NULL REFERENCES public.pengguna(id),
  urutan_setoran JSONB NOT NULL DEFAULT '[]'::jsonb,
  jarak_total_km DOUBLE PRECISION NOT NULL DEFAULT 0,
  berat_rencana_gram INTEGER NOT NULL DEFAULT 0,
  berat_timbang_total_gram INTEGER NOT NULL DEFAULT 0,
  berat_diterima_gram INTEGER,
  foto_serah_terima_url TEXT,
  status TEXT NOT NULL DEFAULT 'DITAWARKAN',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.persetujuan (
  id TEXT PRIMARY KEY,
  jenis TEXT NOT NULL,
  objek_id TEXT NOT NULL,
  isi JSONB NOT NULL DEFAULT '{}'::jsonb,
  diminta_dari TEXT NOT NULL REFERENCES public.pengguna(id),
  peran_penyetuju TEXT NOT NULL,
  keputusan TEXT NOT NULL DEFAULT 'MENUNGGU' CHECK (keputusan IN ('MENUNGGU', 'SETUJU', 'TOLAK')),
  catatan_keputusan TEXT,
  waktu TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  waktu_keputusan TIMESTAMPTZ
);

-- Append-only ledger + unique idempotency key (menekan Setuju 2x tidak membayar 2x)
CREATE TABLE IF NOT EXISTS public.buku_kas (
  id TEXT PRIMARY KEY,
  transaksi_id TEXT NOT NULL,
  kunci_unik TEXT UNIQUE,
  akun TEXT NOT NULL,
  arah TEXT NOT NULL CHECK (arah IN ('MASUK', 'KELUAR')),
  nilai BIGINT NOT NULL CHECK (nilai >= 0),
  keterangan TEXT NOT NULL,
  waktu TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.catatan_agen (
  id TEXT PRIMARY KEY,
  pesanan_id TEXT NOT NULL REFERENCES public.pesanan_bahan(id),
  langkah INTEGER NOT NULL,
  fungsi TEXT NOT NULL,
  masukan JSONB NOT NULL DEFAULT '{}'::jsonb,
  hasil JSONB NOT NULL DEFAULT '{}'::jsonb,
  waktu TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.karya (
  id TEXT PRIMARY KEY,
  perajin_id TEXT NOT NULL REFERENCES public.pengguna(id),
  nama TEXT NOT NULL,
  deskripsi TEXT NOT NULL DEFAULT '',
  foto_url TEXT NOT NULL DEFAULT '',
  jenis_bahan TEXT NOT NULL REFERENCES public.tarif(jenis),
  berat_bahan_per_buah_gram INTEGER NOT NULL,
  sumber_pesanan_id TEXT REFERENCES public.pesanan_bahan(id),
  harga_tingkat JSONB NOT NULL DEFAULT '[]'::jsonb,
  merek JSONB,
  pilihan_merek JSONB NOT NULL DEFAULT '[]'::jsonb,
  stok INTEGER NOT NULL DEFAULT 0,
  waktu_produksi_hari INTEGER NOT NULL DEFAULT 5,
  min_beli INTEGER NOT NULL DEFAULT 10,
  kelipatan_beli INTEGER NOT NULL DEFAULT 5,
  kode_akta TEXT UNIQUE NOT NULL,
  status TEXT NOT NULL DEFAULT 'TERBIT',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.resep (
  id TEXT PRIMARY KEY,
  produk TEXT NOT NULL,
  jenis_bahan TEXT NOT NULL REFERENCES public.tarif(jenis),
  kebutuhan_per_buah_gram INTEGER NOT NULL,
  cadangan_persen INTEGER NOT NULL,
  sudah_diuji BOOLEAN NOT NULL DEFAULT TRUE,
  peringatan_keamanan TEXT
);

CREATE TABLE IF NOT EXISTS public.barang_preloved (
  id TEXT PRIMARY KEY,
  penjual_id TEXT NOT NULL REFERENCES public.pengguna(id),
  foto_url JSONB NOT NULL DEFAULT '[]'::jsonb,
  judul TEXT NOT NULL,
  deskripsi TEXT NOT NULL,
  kategori TEXT NOT NULL DEFAULT 'perabot_kecil',
  kondisi TEXT NOT NULL,
  cacat TEXT NOT NULL DEFAULT '',
  berat_gram INTEGER NOT NULL DEFAULT 5000,
  harga BIGINT NOT NULL CHECK (harga > 0),
  ongkir BIGINT NOT NULL DEFAULT 10000,
  paket_kardus_pindahan BOOLEAN NOT NULL DEFAULT FALSE,
  status TEXT NOT NULL DEFAULT 'TERBIT',
  waktu_terbit TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.pesanan_preloved (
  id TEXT PRIMARY KEY,
  barang_id TEXT NOT NULL UNIQUE REFERENCES public.barang_preloved(id),
  pembeli_id TEXT NOT NULL REFERENCES public.pengguna(id),
  kurir_id TEXT REFERENCES public.pengguna(id),
  harga BIGINT NOT NULL,
  ongkir BIGINT NOT NULL,
  status TEXT NOT NULL DEFAULT 'DANA_DITAHAN',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.pesanan_karya (
  id TEXT PRIMARY KEY,
  karya_id TEXT NOT NULL REFERENCES public.karya(id),
  pembeli_id TEXT NOT NULL REFERENCES public.pengguna(id),
  jumlah INTEGER NOT NULL CHECK (jumlah >= 10),
  harga_satuan BIGINT NOT NULL,
  total BIGINT NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENAWARAN',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.poin (
  id TEXT PRIMARY KEY,
  warga_id TEXT NOT NULL REFERENCES public.pengguna(id),
  setoran_id TEXT REFERENCES public.setoran(id),
  jumlah INTEGER NOT NULL,
  keterangan TEXT NOT NULL DEFAULT 'Poin setoran',
  waktu TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.notifikasi (
  id TEXT PRIMARY KEY,
  penerima_id TEXT NOT NULL REFERENCES public.pengguna(id),
  pesan TEXT NOT NULL,
  tujuan TEXT NOT NULL DEFAULT '/beranda',
  sudah_dibaca BOOLEAN NOT NULL DEFAULT FALSE,
  waktu TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.rating (
  id TEXT PRIMARY KEY,
  pengantaran_id TEXT REFERENCES public.pengantaran(id),
  penilai_id TEXT NOT NULL REFERENCES public.pengguna(id),
  dinilai_id TEXT NOT NULL REFERENCES public.pengguna(id),
  skor INTEGER NOT NULL CHECK (skor BETWEEN 1 AND 5),
  komentar TEXT NOT NULL DEFAULT '',
  waktu TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.foto_hash (
  hash TEXT PRIMARY KEY,
  pengguna_id TEXT NOT NULL,
  setoran_id TEXT,
  waktu TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.antrean_kuota (
  id TEXT PRIMARY KEY,
  warga_id TEXT NOT NULL REFERENCES public.pengguna(id),
  jenis TEXT NOT NULL REFERENCES public.tarif(jenis),
  waktu TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.fcm_tokens (
  token TEXT PRIMARY KEY,
  pengguna_id TEXT NOT NULL REFERENCES public.pengguna(id),
  platform TEXT NOT NULL DEFAULT 'web',
  waktu TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. INDEX PERFORMA (Foreign Keys & Hot Queries)
CREATE INDEX IF NOT EXISTS idx_pesanan_pembeli ON public.pesanan_bahan(pembeli_id);
CREATE INDEX IF NOT EXISTS idx_pesanan_jenis_status ON public.pesanan_bahan(jenis, status);
CREATE INDEX IF NOT EXISTS idx_setoran_warga ON public.setoran(warga_id);
CREATE INDEX IF NOT EXISTS idx_setoran_pesanan ON public.setoran(pesanan_id);
CREATE INDEX IF NOT EXISTS idx_setoran_jenis_status ON public.setoran(jenis, status);
CREATE INDEX IF NOT EXISTS idx_pengantaran_pesanan ON public.pengantaran(pesanan_id);
CREATE INDEX IF NOT EXISTS idx_pengantaran_kurir ON public.pengantaran(kurir_id, status);
CREATE INDEX IF NOT EXISTS idx_persetujuan_diminta ON public.persetujuan(diminta_dari, keputusan);
CREATE INDEX IF NOT EXISTS idx_persetujuan_objek ON public.persetujuan(objek_id);
CREATE INDEX IF NOT EXISTS idx_buku_kas_transaksi ON public.buku_kas(transaksi_id);
CREATE INDEX IF NOT EXISTS idx_buku_kas_akun ON public.buku_kas(akun, waktu DESC);
CREATE INDEX IF NOT EXISTS idx_catatan_agen_pesanan ON public.catatan_agen(pesanan_id, langkah);
CREATE INDEX IF NOT EXISTS idx_karya_perajin ON public.karya(perajin_id);
CREATE INDEX IF NOT EXISTS idx_preloved_status ON public.barang_preloved(status, waktu_terbit DESC);
CREATE INDEX IF NOT EXISTS idx_notifikasi_penerima ON public.notifikasi(penerima_id, sudah_dibaca, waktu DESC);
CREATE INDEX IF NOT EXISTS idx_poin_warga ON public.poin(warga_id, waktu DESC);
CREATE INDEX IF NOT EXISTS idx_rating_dinilai ON public.rating(dinilai_id);

-- 3. ROW LEVEL SECURITY (RLS) — Wajib aktif di seluruh tabel schema public
-- Catatan: Backend Express (Vercel) terhubung via koneksi Postgres/service_role sehingga
-- seluruh logika privasi alamat, validasi, dan transaksi escrow dijaga ketat di server.
ALTER TABLE public.pengguna ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tarif ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pesanan_bahan ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.setoran ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pengantaran ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.persetujuan ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.buku_kas ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.catatan_agen ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.karya ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.resep ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.barang_preloved ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pesanan_preloved ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pesanan_karya ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.poin ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notifikasi ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rating ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.foto_hash ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.antrean_kuota ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fcm_tokens ENABLE ROW LEVEL SECURITY;

-- Kebijakan baca publik HANYA untuk katalog non-sensitif (tidak ada alamat rumah / saldo!)
DROP POLICY IF EXISTS "public_read_tarif" ON public.tarif;
CREATE POLICY "public_read_tarif" ON public.tarif
  FOR SELECT TO anon, authenticated USING (TRUE);

DROP POLICY IF EXISTS "public_read_resep" ON public.resep;
CREATE POLICY "public_read_resep" ON public.resep
  FOR SELECT TO anon, authenticated USING (TRUE);

DROP POLICY IF EXISTS "public_read_karya_terbit" ON public.karya;
CREATE POLICY "public_read_karya_terbit" ON public.karya
  FOR SELECT TO anon, authenticated USING (status = 'TERBIT');

DROP POLICY IF EXISTS "public_read_preloved_terbit" ON public.barang_preloved;
CREATE POLICY "public_read_preloved_terbit" ON public.barang_preloved
  FOR SELECT TO anon, authenticated USING (status = 'TERBIT');

-- 4. SUPABASE STORAGE BUCKET UNTUK FOTO SETORAN, PRELOVED & KARYA
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'lahirlagi-uploads',
  'lahirlagi-uploads',
  TRUE,
  5242880, -- 5 MB
  ARRAY['image/jpeg', 'image/png', 'image/webp']
)
ON CONFLICT (id) DO NOTHING;

DROP POLICY IF EXISTS "public_view_lahirlagi_uploads" ON storage.objects;
CREATE POLICY "public_view_lahirlagi_uploads" ON storage.objects
  FOR SELECT TO anon, authenticated
  USING (bucket_id = 'lahirlagi-uploads');

-- 5. SUPABASE REALTIME UNTUK NOTIFIKASI (R9)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'notifikasi'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.notifikasi;
  END IF;
END $$;
