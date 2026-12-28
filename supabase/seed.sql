-- ============================================================================
-- LahirLagi v3 — Data Awal Demo (Surabaya, Indonesia — Data Fiktif/Sintetis)
-- Jalankan di Supabase SQL Editor SETELAH menjalankan supabase/schema.sql
-- (Backend juga bisa mereset data ini kapan saja lewat POST /api/demo/reset)
-- ============================================================================

BEGIN;

DELETE FROM public.fcm_tokens;
DELETE FROM public.antrean_kuota;
DELETE FROM public.foto_hash;
DELETE FROM public.rating;
DELETE FROM public.notifikasi;
DELETE FROM public.poin;
DELETE FROM public.pesanan_karya;
DELETE FROM public.pesanan_preloved;
DELETE FROM public.barang_preloved;
DELETE FROM public.karya;
DELETE FROM public.resep;
DELETE FROM public.catatan_agen;
DELETE FROM public.buku_kas;
DELETE FROM public.persetujuan;
DELETE FROM public.pengantaran;
DELETE FROM public.setoran;
DELETE FROM public.pesanan_bahan;
DELETE FROM public.tarif;
DELETE FROM public.pengguna;

-- 1. Tarif simulasi per kg / liter (Halaman 5 & 14)
INSERT INTO public.tarif (jenis, nama_tampil, satuan, tarif_warga, tarif_kurir, tarif_app, min_beli_gram, kelipatan_gram, min_setor_gram) VALUES
  ('kardus', 'Kardus', 'kg', 1500, 700, 300, 20000, 10000, 2000),
  ('botol_pet', 'Botol PET', 'kg', 2300, 900, 400, 10000, 5000, 2000),
  ('minyak_jelantah', 'Minyak Jelantah', 'liter', 4500, 600, 400, 10000, 5000, 2000);

-- 2. Pengguna Demo (Halaman 24-25 — Area Surabaya, Jawa Timur, Indonesia)
-- Password seluruh akun demo: lahirlagi123
INSERT INTO public.pengguna (
  id, nama, email, peran, kecamatan, alamat_lengkap, no_hp, terverifikasi_hp,
  lat, lon, saldo_simulasi, saldo_tertunda, poin_total,
  kendaraan, kapasitas_gram, kurir_siap, skor_keandalan, transaksi_berhasil, perajin_terlatih_jelantah
) VALUES
  ('USR-PERAJIN',  'Rumah Kardus Rungkut', 'perajin@lahirlagi.id',  '["PERAJIN","PEMBELI_BAHAN"]'::jsonb, 'Rungkut',          'Jl. Rungkut Industri Raya No. 12, Rungkut, Surabaya', '081200000001', TRUE, -7.3205, 112.7800, 1000000, 0, 0, NULL,        NULL,   FALSE, 100, 5,   FALSE),
  ('USR-PENGEPUL', 'Koperasi Daur Rungkut','pengepul@lahirlagi.id', '["PEMBELI_BAHAN"]'::jsonb,           'Rungkut',          'Jl. Rungkut Kidul No. 88, Rungkut, Surabaya',         '081200000002', TRUE, -7.3220, 112.7815, 2500000, 0, 0, NULL,        NULL,   FALSE, 100, 12,  FALSE),
  ('USR-SENO',     'Pak Seno',             'kurir@lahirlagi.id',    '["KURIR"]'::jsonb,                   'Rungkut',          'Jl. Kali Rungkut No. 45, Rungkut, Surabaya',          '081200000003', TRUE, -7.3180, 112.7810, 150000,  0, 0, 'Roda Tiga', 150000, TRUE,  98,  20,  FALSE),
  ('USR-SEMINAR',  'Panitia Seminar Kota', 'seminar@lahirlagi.id',  '["PEMBELI_KARYA","PRELOVED"]'::jsonb,'Gubeng',           'Jl. Airlangga No. 10, Gubeng, Surabaya',              '081200000004', TRUE, -7.2720, 112.7580, 2000000, 0, 0, NULL,        NULL,   FALSE, 100, 3,   FALSE),
  ('USR-OPERATOR', 'Operator LahirLagi',   'operator@lahirlagi.id', '["OPERATOR"]'::jsonb,                'Rungkut',          'Kantor Operasional LahirLagi, Rungkut, Surabaya',     '081200000005', TRUE, -7.3200, 112.7805, 0,       0, 0, NULL,        NULL,   FALSE, 100, 100, FALSE),
  ('USR-ANI',      'Bu Ani',               'ani@lahirlagi.id',      '["WARGA","PRELOVED"]'::jsonb,        'Rungkut',          'Jl. Rungkut Asri Barat I No. 4',                      '081300000001', TRUE, -7.3190, 112.7850, 500000,  0, 0, NULL,        NULL,   FALSE, 98,  4,   FALSE),
  ('USR-BUDI',     'Pak Budi',             'budi@lahirlagi.id',     '["WARGA","PRELOVED"]'::jsonb,        'Rungkut',          'Jl. Rungkut Asri Timur III No. 9',                    '081300000002', TRUE, -7.3140, 112.7830, 500000,  0, 0, NULL,        NULL,   FALSE, 95,  3,   FALSE),
  ('USR-CITRA',    'Warung Citra',         'citra@lahirlagi.id',    '["WARGA","PRELOVED"]'::jsonb,        'Rungkut',          'Jl. Rungkut Tengah No. 21',                           '081300000003', TRUE, -7.3110, 112.7760, 500000,  0, 0, NULL,        NULL,   FALSE, 99,  8,   FALSE),
  ('USR-DEWI',     'Dewi',                 'dewi@lahirlagi.id',     '["WARGA","PRELOVED"]'::jsonb,        'Rungkut',          'Jl. Medokan Ayu Utara No. 15',                        '081300000004', TRUE, -7.3080, 112.7840, 500000,  0, 0, NULL,        NULL,   FALSE, 92,  2,   FALSE),
  ('USR-EKO',      'Eko',                  'eko@lahirlagi.id',      '["WARGA","PRELOVED"]'::jsonb,        'Rungkut',          'Jl. Rungkut Menanggal No. 30',                        '081300000005', TRUE, -7.3040, 112.7790, 500000,  0, 0, NULL,        NULL,   FALSE, 96,  5,   FALSE),
  ('USR-FITRI',    'Fitri',                'fitri@lahirlagi.id',    '["WARGA","PRELOVED"]'::jsonb,        'Rungkut',          'Jl. Rungkut Harapan No. 7',                           '081300000006', TRUE, -7.3010, 112.7850, 500000,  0, 0, NULL,        NULL,   FALSE, 97,  3,   FALSE),
  ('USR-GILANG',   'Gilang',               'gilang@lahirlagi.id',   '["WARGA","PRELOVED"]'::jsonb,        'Tenggilis Mejoyo', 'Jl. Kendangsari Selatan No. 18',                      '081300000007', TRUE, -7.2970, 112.7800, 500000,  0, 0, NULL,        NULL,   FALSE, 94,  2,   FALSE),
  ('USR-HANA',     'Hana',                 'hana@lahirlagi.id',     '["WARGA","PRELOVED"]'::jsonb,        'Tenggilis Mejoyo', 'Jl. Panjang Jiwo Permai No. 11',                      '081300000008', TRUE, -7.2940, 112.7860, 500000,  0, 0, NULL,        NULL,   FALSE, 90,  2,   FALSE),
  ('USR-INDRA',    'Indra',                'indra@lahirlagi.id',    '["WARGA","PRELOVED"]'::jsonb,        'Sukolilo',         'Jl. Semolowaru Indah No. 25',                         '081300000009', TRUE, -7.2850, 112.7890, 500000,  0, 0, NULL,        NULL,   FALSE, 95,  4,   FALSE),
  ('USR-JOKO',     'Joko',                 'joko@lahirlagi.id',     '["WARGA","PRELOVED"]'::jsonb,        'Rungkut',          'Jl. Rungkut Lor No. 2',                               '081300000010', TRUE, -7.3150, 112.7790, 500000,  0, 0, NULL,        NULL,   FALSE, 88,  1,   FALSE),
  ('USR-KARTIKA',  'Kartika',              'kartika@lahirlagi.id',  '["WARGA","PRELOVED"]'::jsonb,        'Mulyorejo',        'Jl. Mulyosari Tengah No. 40',                         '081300000011', TRUE, -7.2660, 112.7950, 500000,  0, 0, NULL,        NULL,   FALSE, 93,  2,   FALSE),
  ('USR-LUTFI',    'Lutfi',                'lutfi@lahirlagi.id',    '["WARGA","PRELOVED"]'::jsonb,        'Rungkut',          'Jl. Wonorejo Selatan No. 19',                         '081300000012', TRUE, -7.3060, 112.7810, 500000,  0, 0, NULL,        NULL,   FALSE, 80,  1,   FALSE);

-- 3. Resep (4 produk pada halaman 10)
INSERT INTO public.resep (id, produk, jenis_bahan, kebutuhan_per_buah_gram, cadangan_persen, sudah_diuji, peringatan_keamanan) VALUES
  ('RSP-001', 'Organizer meja',    'kardus',          800, 25, TRUE, NULL),
  ('RSP-002', 'Kotak hampers',     'kardus',          300, 20, TRUE, NULL),
  ('RSP-003', 'Pot gantung',       'botol_pet',       150, 20, TRUE, NULL),
  ('RSP-004', 'Sabun cuci batang', 'minyak_jelantah', 100, 10, TRUE, 'PERINGATAN KEAMANAN: Pembuatan sabun jelantah memakai soda api (NaOH) yang dapat melukai kulit dan mata. Gunakan sarung tangan dan kacamata pelindung, hanya untuk perajin terlatih, dan jual khusus sebagai sabun cuci (bukan sabun badan).');

-- 4. Pesanan Bahan Aktif Awal (PB-002 & PB-PET-001)
INSERT INTO public.pesanan_bahan (
  id, pembeli_id, jenis, jumlah_gram, mutu_min, tenggat,
  tarif_warga_terkunci, tarif_kurir_terkunci, tarif_app_terkunci, dana_ditahan, status, catatan
) VALUES
  ('PB-002',     'USR-PENGEPUL', 'kardus',    50000, 'B', NOW() + INTERVAL '2 days', 1500, 700, 300, 125000, 'DANA_DITAHAN', 'Pesanan aktif awal untuk menerima setoran langsung dari warga/juri'),
  ('PB-PET-001', 'USR-PENGEPUL', 'botol_pet', 20000, 'B', NOW() + INTERVAL '2 days', 2300, 900, 400, 72000,  'DANA_DITAHAN', 'Pesanan grosir botol PET aktif');

INSERT INTO public.buku_kas (id, transaksi_id, kunci_unik, akun, arah, nilai, keterangan) VALUES
  ('KAS-SEED-1', 'PB-002',     'TAHAN:PB-002:KELUAR',     'USR-PENGEPUL',     'KELUAR', 125000, 'Dana ditahan untuk pesanan PB-002'),
  ('KAS-SEED-2', 'PB-002',     'TAHAN:PB-002:MASUK',      'ESCROW:PB-002',    'MASUK',  125000, 'Dana ditahan untuk pesanan PB-002'),
  ('KAS-SEED-3', 'PB-PET-001', 'TAHAN:PB-PET-001:KELUAR', 'USR-PENGEPUL',     'KELUAR', 72000,  'Dana ditahan untuk pesanan PB-PET-001'),
  ('KAS-SEED-4', 'PB-PET-001', 'TAHAN:PB-PET-001:MASUK',  'ESCROW:PB-PET-001','MASUK',  72000,  'Dana ditahan untuk pesanan PB-PET-001');

-- 5. 12 Setoran Awal Warga (Halaman 24)
INSERT INTO public.setoran (id, warga_id, pesanan_id, jenis, foto_url, berat_perkiraan_gram, mutu, jam_jemput, status) VALUES
  ('ST-001', 'USR-ANI',     NULL, 'kardus', '/uploads/demo-st-001.jpg', 6000,  'A', 'Hari ini, 15.00–16.00', 'DIAJUKAN'),
  ('ST-002', 'USR-BUDI',    NULL, 'kardus', '/uploads/demo-st-002.jpg', 7000,  'A', 'Hari ini, 15.00–16.00', 'DIAJUKAN'),
  ('ST-003', 'USR-CITRA',   NULL, 'kardus', '/uploads/demo-st-003.jpg', 10000, 'A', 'Hari ini, 15.00–16.00', 'DIAJUKAN'),
  ('ST-004', 'USR-DEWI',    NULL, 'kardus', '/uploads/demo-st-004.jpg', 5000,  'B', 'Hari ini, 15.00–16.00', 'DIAJUKAN'),
  ('ST-005', 'USR-EKO',     NULL, 'kardus', '/uploads/demo-st-005.jpg', 7000,  'A', 'Hari ini, 15.00–16.00', 'DIAJUKAN'),
  ('ST-006', 'USR-FITRI',   NULL, 'kardus', '/uploads/demo-st-006.jpg', 4000,  'A', 'Hari ini, 15.00–16.00', 'DIAJUKAN'),
  ('ST-007', 'USR-GILANG',  NULL, 'kardus', '/uploads/demo-st-007.jpg', 7000,  'A', 'Hari ini, 15.00–16.00', 'DIAJUKAN'),
  ('ST-008', 'USR-HANA',    NULL, 'kardus', '/uploads/demo-st-008.jpg', 4000,  'A', 'Hari ini, 15.00–16.00', 'DIAJUKAN'),
  ('ST-009', 'USR-INDRA',   NULL, 'kardus', '/uploads/demo-st-009.jpg', 5000,  'A', 'Hari ini, 15.00–16.00', 'DIAJUKAN'),
  ('ST-010', 'USR-JOKO',    NULL, 'kardus', '/uploads/demo-st-010.jpg', 1000,  'A', 'Hari ini, 15.00–16.00', 'DIAJUKAN'),
  ('ST-011', 'USR-KARTIKA', NULL, 'kardus', '/uploads/demo-st-011.jpg', 4000,  'A', 'Hari ini, 15.00–16.00', 'DIAJUKAN'),
  ('ST-012', 'USR-LUTFI',   NULL, 'kardus', '/uploads/demo-st-012.jpg', 4000,  'C', 'Hari ini, 15.00–16.00', 'DIAJUKAN');

-- 6. Karya Perajin
INSERT INTO public.karya (
  id, perajin_id, nama, deskripsi, foto_url, jenis_bahan, berat_bahan_per_buah_gram,
  sumber_pesanan_id, harga_tingkat, merek, pilihan_merek, stok, waktu_produksi_hari,
  min_beli, kelipatan_beli, kode_akta, status
) VALUES (
  'KRY-001',
  'USR-PERAJIN',
  'Organizer Meja Kardus',
  'Organizer meja kokoh 3 sekat buatan perajin UMKM Rungkut dari kardus bekas terpilah.',
  '/uploads/demo-organizer.jpg',
  'kardus',
  800,
  NULL,
  '[{"min_jumlah":10,"max_jumlah":45,"harga_satuan":25000},{"min_jumlah":50,"max_jumlah":95,"harga_satuan":24000},{"min_jumlah":100,"max_jumlah":null,"harga_satuan":22500}]'::jsonb,
  NULL,
  '[]'::jsonb,
  15,
  5,
  10,
  5,
  'AKTA-RAPIIN-001',
  'TERBIT'
);

-- 7. Barang Preloved (PRL-001 Rak Buku & PRL-002 Paket Kardus Pindahan R6)
INSERT INTO public.barang_preloved (
  id, penjual_id, foto_url, judul, deskripsi, kategori, kondisi, cacat,
  berat_gram, harga, ongkir, paket_kardus_pindahan, status
) VALUES
  ('PRL-001', 'USR-FITRI', '["/uploads/demo-rak-depan.jpg","/uploads/demo-rak-cacat.jpg"]'::jsonb, 'Rak buku kecil, 3 tingkat', 'Kayu lapis, tinggi 80 cm, kokoh untuk buku dan pajangan meja.', 'perabot_kecil', 'Layak pakai (Baik)', 'Ada goresan di sisi kiri.', 8000, 60000, 10000, FALSE, 'TERBIT'),
  ('PRL-002', 'USR-CITRA', '["/uploads/demo-paket-kardus.jpg"]'::jsonb, 'Paket Kardus Pindahan (10 buah)', '10 buah kardus tebal utuh ukuran sedang-besar, kering dan bersih, siap pakai untuk pindahan rumah atau kos.', 'peralatan_rumah', 'Layak pakai (Sangat Baik)', 'Ada bekas lakban rapi di bagian lipatan atas.', 6000, 35000, 10000, TRUE, 'TERBIT');

-- 8. Notifikasi Awal
INSERT INTO public.notifikasi (id, penerima_id, pesan, tujuan, sudah_dibaca) VALUES
  ('NTF-SEED-1', 'USR-PERAJIN', 'Stok Organizer Meja tinggal 15 buah, padahal ada permintaan 50 buah dari Panitia Seminar Kota.', '/perajin/buat', FALSE);

COMMIT;
