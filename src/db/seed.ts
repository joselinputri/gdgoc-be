import { DbClient, ensureInitialized } from './database';
import { DEMO_PASSWORD_HASH } from '../utils/authToken';

export async function resetAndSeedDatabase(db?: DbClient): Promise<{
  ok: boolean;
  dialect: 'postgres' | 'sqlite';
  ringkasan: Record<string, number>;
}> {
  const client = db || (await ensureInitialized());

  await client.transaction(async (tx) => {
    const tables = [
      'fcm_tokens',
      'antrean_kuota',
      'foto_hash',
      'rating',
      'notifikasi',
      'poin',
      'pesanan_karya',
      'pesanan_preloved',
      'barang_preloved',
      'karya',
      'resep',
      'catatan_agen',
      'buku_kas',
      'persetujuan',
      'pengantaran',
      'setoran',
      'pesanan_bahan',
      'tarif',
      'pengguna',
    ];
    for (const table of tables) {
      await tx.execute(`DELETE FROM ${table}`);
    }

    // 1. Tarif simulasi per kg / liter (Halaman 5 & 14)
    const insertTarifSql = `
      INSERT INTO tarif (jenis, nama_tampil, satuan, tarif_warga, tarif_kurir, tarif_app, min_beli_gram, kelipatan_gram, min_setor_gram)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `;
    await tx.execute(insertTarifSql, ['kardus', 'Kardus', 'kg', 1500, 700, 300, 20000, 10000, 2000]);
    await tx.execute(insertTarifSql, ['botol_pet', 'Botol PET', 'kg', 2300, 900, 400, 10000, 5000, 2000]);
    await tx.execute(insertTarifSql, ['minyak_jelantah', 'Minyak Jelantah', 'liter', 4500, 600, 400, 10000, 5000, 2000]);

    // 2. Pengguna (Halaman 24-25 — Seluruh nama dan titik adalah fiktif, area Surabaya, Indonesia)
    // Semua akun demo memakai password: lahirlagi123 (ter-hash dengan scrypt)
    const insertUserSql = `
      INSERT INTO pengguna (
        id, nama, email, password_hash, peran, kecamatan, alamat_lengkap, no_hp, terverifikasi_hp,
        lat, lon, saldo_simulasi, saldo_tertunda, poin_total,
        kendaraan, kapasitas_gram, kurir_siap, skor_keandalan, transaksi_berhasil, perajin_terlatih_jelantah
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `;

    await tx.execute(insertUserSql, [
      'USR-PERAJIN',
      'Rumah Kardus Rungkut',
      'perajin@lahirlagi.id',
      DEMO_PASSWORD_HASH,
      JSON.stringify(['PERAJIN', 'PEMBELI_BAHAN']),
      'Rungkut',
      'Jl. Rungkut Industri Raya No. 12, Rungkut, Surabaya',
      '081200000001',
      true,
      -7.3205,
      112.78,
      1000000,
      0,
      0,
      null,
      null,
      false,
      100,
      5,
      false,
    ]);

    await tx.execute(insertUserSql, [
      'USR-PENGEPUL',
      'Koperasi Daur Rungkut',
      'pengepul@lahirlagi.id',
      DEMO_PASSWORD_HASH,
      JSON.stringify(['PEMBELI_BAHAN']),
      'Rungkut',
      'Jl. Rungkut Kidul No. 88, Rungkut, Surabaya',
      '081200000002',
      true,
      -7.322,
      112.7815,
      2500000,
      0,
      0,
      null,
      null,
      false,
      100,
      12,
      false,
    ]);

    await tx.execute(insertUserSql, [
      'USR-SENO',
      'Pak Seno',
      'kurir@lahirlagi.id',
      DEMO_PASSWORD_HASH,
      JSON.stringify(['KURIR']),
      'Rungkut',
      'Jl. Kali Rungkut No. 45, Rungkut, Surabaya',
      '081200000003',
      true,
      -7.318,
      112.781,
      150000,
      0,
      0,
      'Roda Tiga',
      150000,
      true,
      98,
      20,
      false,
    ]);

    await tx.execute(insertUserSql, [
      'USR-SEMINAR',
      'Panitia Seminar Kota',
      'seminar@lahirlagi.id',
      DEMO_PASSWORD_HASH,
      JSON.stringify(['PEMBELI_KARYA', 'PRELOVED']),
      'Gubeng',
      'Jl. Airlangga No. 10, Gubeng, Surabaya',
      '081200000004',
      true,
      -7.272,
      112.758,
      2000000,
      0,
      0,
      null,
      null,
      false,
      100,
      3,
      false,
    ]);

    await tx.execute(insertUserSql, [
      'USR-OPERATOR',
      'Operator LahirLagi',
      'operator@lahirlagi.id',
      DEMO_PASSWORD_HASH,
      JSON.stringify(['OPERATOR']),
      'Rungkut',
      'Kantor Operasional LahirLagi, Rungkut, Surabaya',
      '081200000005',
      true,
      -7.32,
      112.7805,
      0,
      0,
      0,
      null,
      null,
      false,
      100,
      100,
      false,
    ]);

    const penyetorData: Array<[string, string, string, string, number, number, number, number]> = [
      ['USR-ANI', 'Bu Ani', 'Rungkut', 'Jl. Rungkut Asri Barat I No. 4', -7.319, 112.785, 98, 4],
      ['USR-BUDI', 'Pak Budi', 'Rungkut', 'Jl. Rungkut Asri Timur III No. 9', -7.314, 112.783, 95, 3],
      ['USR-CITRA', 'Warung Citra', 'Rungkut', 'Jl. Rungkut Tengah No. 21', -7.311, 112.776, 99, 8],
      ['USR-DEWI', 'Dewi', 'Rungkut', 'Jl. Medokan Ayu Utara No. 15', -7.308, 112.784, 92, 2],
      ['USR-EKO', 'Eko', 'Rungkut', 'Jl. Rungkut Menanggal No. 30', -7.304, 112.779, 96, 5],
      ['USR-FITRI', 'Fitri', 'Rungkut', 'Jl. Rungkut Harapan No. 7', -7.301, 112.785, 97, 3],
      ['USR-GILANG', 'Gilang', 'Tenggilis Mejoyo', 'Jl. Kendangsari Selatan No. 18', -7.297, 112.78, 94, 2],
      ['USR-HANA', 'Hana', 'Tenggilis Mejoyo', 'Jl. Panjang Jiwo Permai No. 11', -7.294, 112.786, 90, 2],
      ['USR-INDRA', 'Indra', 'Sukolilo', 'Jl. Semolowaru Indah No. 25', -7.285, 112.789, 95, 4],
      ['USR-JOKO', 'Joko', 'Rungkut', 'Jl. Rungkut Lor No. 2', -7.315, 112.779, 88, 1],
      ['USR-KARTIKA', 'Kartika', 'Mulyorejo', 'Jl. Mulyosari Tengah No. 40', -7.266, 112.795, 93, 2],
      ['USR-LUTFI', 'Lutfi', 'Rungkut', 'Jl. Wonorejo Selatan No. 19', -7.306, 112.781, 80, 1],
    ];

    for (const [id, nama, kec, alamat, lat, lon, skor, txCount] of penyetorData) {
      const slug = id.replace('USR-', '').toLowerCase();
      await tx.execute(insertUserSql, [
        id,
        nama,
        `${slug}@lahirlagi.id`,
        DEMO_PASSWORD_HASH,
        JSON.stringify(['WARGA', 'PRELOVED']),
        kec,
        alamat,
        '0813' + id.slice(-4).padStart(8, '0'),
        true,
        lat,
        lon,
        500000,
        0,
        0,
        null,
        null,
        false,
        skor,
        txCount,
        false,
      ]);
    }

    // 3. Resep (4 produk pada halaman 10)
    const insertResepSql = `
      INSERT INTO resep (id, produk, jenis_bahan, kebutuhan_per_buah_gram, cadangan_persen, sudah_diuji, peringatan_keamanan)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `;
    await tx.execute(insertResepSql, ['RSP-001', 'Organizer meja', 'kardus', 800, 25, true, null]);
    await tx.execute(insertResepSql, ['RSP-002', 'Kotak hampers', 'kardus', 300, 20, true, null]);
    await tx.execute(insertResepSql, ['RSP-003', 'Pot gantung', 'botol_pet', 150, 20, true, null]);
    await tx.execute(insertResepSql, [
      'RSP-004',
      'Sabun cuci batang',
      'minyak_jelantah',
      100,
      10,
      true,
      'PERINGATAN KEAMANAN: Pembuatan sabun jelantah memakai soda api (NaOH) yang dapat melukai kulit dan mata. Gunakan sarung tangan dan kacamata pelindung, hanya untuk perajin terlatih, dan jual khusus sebagai sabun cuci (bukan sabun badan).',
    ]);

    // 4. Pesanan Bahan Aktif Awal (PB-002 & PB-PET-001)
    const insertPesananSql = `
      INSERT INTO pesanan_bahan (
        id, pembeli_id, jenis, jumlah_gram, mutu_min, tenggat,
        tarif_warga_terkunci, tarif_kurir_terkunci, tarif_app_terkunci, dana_ditahan, status, catatan
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `;
    const twoDaysLater = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString();

    await tx.execute(insertPesananSql, [
      'PB-002',
      'USR-PENGEPUL',
      'kardus',
      50000,
      'B',
      twoDaysLater,
      1500,
      700,
      300,
      125000,
      'DANA_DITAHAN',
      'Pesanan aktif awal untuk menerima setoran langsung dari warga/juri',
    ]);

    await tx.execute(insertPesananSql, [
      'PB-PET-001',
      'USR-PENGEPUL',
      'botol_pet',
      20000,
      'B',
      twoDaysLater,
      2300,
      900,
      400,
      72000,
      'DANA_DITAHAN',
      'Pesanan grosir botol PET aktif',
    ]);

    const insertKasSql = `
      INSERT INTO buku_kas (id, transaksi_id, kunci_unik, akun, arah, nilai, keterangan)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `;
    await tx.execute(insertKasSql, ['KAS-SEED-1', 'PB-002', 'TAHAN:PB-002:KELUAR', 'USR-PENGEPUL', 'KELUAR', 125000, 'Dana ditahan untuk pesanan PB-002']);
    await tx.execute(insertKasSql, ['KAS-SEED-2', 'PB-002', 'TAHAN:PB-002:MASUK', 'ESCROW:PB-002', 'MASUK', 125000, 'Dana ditahan untuk pesanan PB-002']);
    await tx.execute(insertKasSql, ['KAS-SEED-3', 'PB-PET-001', 'TAHAN:PB-PET-001:KELUAR', 'USR-PENGEPUL', 'KELUAR', 72000, 'Dana ditahan untuk pesanan PB-PET-001']);
    await tx.execute(insertKasSql, ['KAS-SEED-4', 'PB-PET-001', 'TAHAN:PB-PET-001:MASUK', 'ESCROW:PB-PET-001', 'MASUK', 72000, 'Dana ditahan untuk pesanan PB-PET-001']);

    // 5. 12 Setoran Awal Warga (Halaman 24)
    const insertSetoranSql = `
      INSERT INTO setoran (
        id, warga_id, pesanan_id, jenis, foto_url, berat_perkiraan_gram, mutu, jam_jemput, status
      ) VALUES (?, ?, NULL, 'kardus', ?, ?, ?, 'Hari ini, 15.00–16.00', 'DIAJUKAN')
    `;
    const setoranSeed: Array<[string, string, number, string]> = [
      ['ST-001', 'USR-ANI', 6000, 'A'],
      ['ST-002', 'USR-BUDI', 7000, 'A'],
      ['ST-003', 'USR-CITRA', 10000, 'A'],
      ['ST-004', 'USR-DEWI', 5000, 'B'],
      ['ST-005', 'USR-EKO', 7000, 'A'],
      ['ST-006', 'USR-FITRI', 4000, 'A'],
      ['ST-007', 'USR-GILANG', 7000, 'A'],
      ['ST-008', 'USR-HANA', 4000, 'A'],
      ['ST-009', 'USR-INDRA', 5000, 'A'],
      ['ST-010', 'USR-JOKO', 1000, 'A'],
      ['ST-011', 'USR-KARTIKA', 4000, 'A'],
      ['ST-012', 'USR-LUTFI', 4000, 'C'],
    ];

    for (const [stId, wargaId, beratGram, mutu] of setoranSeed) {
      await tx.execute(insertSetoranSql, [stId, wargaId, `/uploads/demo-${stId.toLowerCase()}.jpg`, beratGram, mutu]);
    }

    // 6. Karya Perajin
    await tx.execute(
      `INSERT INTO karya (
        id, perajin_id, nama, deskripsi, foto_url, jenis_bahan, berat_bahan_per_buah_gram,
        sumber_pesanan_id, harga_tingkat, merek, pilihan_merek, stok, waktu_produksi_hari,
        min_beli, kelipatan_beli, kode_akta, status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        'KRY-001',
        'USR-PERAJIN',
        'Organizer Meja Kardus',
        'Organizer meja kokoh 3 sekat buatan perajin UMKM Rungkut dari kardus bekas terpilah.',
        '/uploads/demo-organizer.jpg',
        'kardus',
        800,
        null,
        JSON.stringify([
          { min_jumlah: 10, max_jumlah: 45, harga_satuan: 25000 },
          { min_jumlah: 50, max_jumlah: 95, harga_satuan: 24000 },
          { min_jumlah: 100, max_jumlah: null, harga_satuan: 22500 },
        ]),
        null,
        JSON.stringify([]),
        15,
        5,
        10,
        5,
        'AKTA-RAPIIN-001',
        'TERBIT',
      ]
    );

    // 7. Barang Preloved (PRL-001 Rak buku & PRL-002 Paket Kardus Pindahan R6)
    const insertPrelovedSql = `
      INSERT INTO barang_preloved (
        id, penjual_id, foto_url, judul, deskripsi, kategori, kondisi, cacat,
        berat_gram, harga, ongkir, paket_kardus_pindahan, status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'TERBIT')
    `;
    await tx.execute(insertPrelovedSql, [
      'PRL-001',
      'USR-FITRI',
      JSON.stringify(['/uploads/demo-rak-depan.jpg', '/uploads/demo-rak-cacat.jpg']),
      'Rak buku kecil, 3 tingkat',
      'Kayu lapis, tinggi 80 cm, kokoh untuk buku dan pajangan meja.',
      'perabot_kecil',
      'Layak pakai (Baik)',
      'Ada goresan di sisi kiri.',
      8000,
      60000,
      10000,
      false,
    ]);

    await tx.execute(insertPrelovedSql, [
      'PRL-002',
      'USR-CITRA',
      JSON.stringify(['/uploads/demo-paket-kardus.jpg']),
      'Paket Kardus Pindahan (10 buah)',
      '10 buah kardus tebal utuh ukuran sedang-besar, kering dan bersih, siap pakai untuk pindahan rumah atau kos.',
      'peralatan_rumah',
      'Layak pakai (Sangat Baik)',
      'Ada bekas lakban rapi di bagian lipatan atas.',
      6000,
      35000,
      10000,
      true,
    ]);

    // 8. Notifikasi awal
    await tx.execute(
      `INSERT INTO notifikasi (id, penerima_id, pesan, tujuan, sudah_dibaca)
       VALUES (?, ?, ?, ?, FALSE)`,
      [
        'NTF-SEED-1',
        'USR-PERAJIN',
        'Stok Organizer Meja tinggal 15 buah, padahal ada permintaan 50 buah dari Panitia Seminar Kota.',
        '/perajin/buat',
      ]
    );
  });

  const count = async (t: string) =>
    Number(((await client.queryOne<{ c: number }>(`SELECT COUNT(*) as c FROM ${t}`))?.c) ?? 0);

  return {
    ok: true,
    dialect: client.dialect,
    ringkasan: {
      pengguna: await count('pengguna'),
      tarif: await count('tarif'),
      setoran: await count('setoran'),
      pesanan_bahan: await count('pesanan_bahan'),
      karya: await count('karya'),
      barang_preloved: await count('barang_preloved'),
      resep: await count('resep'),
    },
  };
}

if (require.main === module) {
  resetAndSeedDatabase()
    .then((res) => {
      console.log('Seed selesai:', JSON.stringify(res, null, 2));
      process.exit(0);
    })
    .catch((err) => {
      console.error('Seed gagal:', err);
      process.exit(1);
    });
}
