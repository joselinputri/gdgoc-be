import { Router } from 'express';
import { z } from 'zod';
import { getDb, parseJson } from '../db/database';
import { generateId } from '../utils/geo';
import { BARANG_PRELOVED_DITOLAK, balasAiSales, buatUsulanMerek } from '../ai/aiHelpers';
import { beliBarangPreloved, buatDanTahanPesananKarya, kembalikanDanaPreloved } from '../services/escrowService';
import { kirimNotifikasi } from '../services/notificationService';
import { hitungPembagianPreloved } from '../services/pricingService';

const router = Router();

router.get('/karya', async (_req, res, next) => {
  try {
    const db = getDb();
    const rows = await db.queryAll<Record<string, unknown>>(
      `SELECT k.*, u.nama as perajin_nama, u.kecamatan as perajin_kecamatan
       FROM karya k JOIN pengguna u ON u.id = k.perajin_id
       ORDER BY k.created_at DESC`
    );
    res.json({
      ok: true,
      data: rows.map((r) => ({
        ...r,
        harga_tingkat: parseJson(r.harga_tingkat, []),
        merek: parseJson(r.merek, null),
        pilihan_merek: parseJson(r.pilihan_merek, []),
      })),
    });
  } catch (err) {
    next(err);
  }
});

router.get('/karya/:id', async (req, res, next) => {
  try {
    const db = getDb();
    const r = await db.queryOne<Record<string, unknown>>(
      `SELECT k.*, u.nama as perajin_nama, u.kecamatan as perajin_kecamatan
       FROM karya k JOIN pengguna u ON u.id = k.perajin_id
       WHERE k.id = ?`,
      [req.params.id]
    );
    if (!r) return res.status(404).json({ ok: false, kode: 'KARYA_TIDAK_DITEMUKAN' });

    return res.json({
      ok: true,
      data: {
        ...r,
        harga_tingkat: parseJson(r.harga_tingkat, []),
        merek: parseJson(r.merek, null),
        pilihan_merek: parseJson(r.pilihan_merek, []),
      },
    });
  } catch (err) {
    next(err);
  }
});

router.post('/karya', async (req, res, next) => {
  try {
    const schema = z.object({
      nama: z.string().min(2),
      deskripsi: z.string().default(''),
      foto_url: z.string().default('/uploads/demo-organizer.jpg'),
      jenis_bahan: z.enum(['kardus', 'botol_pet', 'minyak_jelantah']).default('kardus'),
      berat_bahan_per_buah_gram: z.number().int().positive().default(800),
      sumber_pesanan_id: z.string().nullable().optional(),
      stok: z.number().int().nonnegative().default(15),
      waktu_produksi_hari: z.number().int().positive().default(5),
      harga_tingkat: z
        .array(
          z.object({
            min_jumlah: z.number().int().min(10),
            max_jumlah: z.number().int().nullable(),
            harga_satuan: z.number().int().positive(),
          })
        )
        .min(1),
    });

    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ ok: false, kode: 'VALIDASI_GAGAL', error: parsed.error.flatten() });

    const db = getDb();
    const id = generateId('KRY');
    const kodeAkta = `AKTA-${id}`;
    const perajinId = req.user?.id || 'USR-PERAJIN';

    await db.execute(
      `INSERT INTO karya (
        id, perajin_id, nama, deskripsi, foto_url, jenis_bahan, berat_bahan_per_buah_gram,
        sumber_pesanan_id, harga_tingkat, stok, waktu_produksi_hari, min_beli, kelipatan_beli, kode_akta, status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 10, 5, ?, 'TERBIT')`,
      [
        id,
        perajinId,
        parsed.data.nama,
        parsed.data.deskripsi,
        parsed.data.foto_url,
        parsed.data.jenis_bahan,
        parsed.data.berat_bahan_per_buah_gram,
        parsed.data.sumber_pesanan_id || null,
        JSON.stringify(parsed.data.harga_tingkat),
        parsed.data.stok,
        parsed.data.waktu_produksi_hari,
        kodeAkta,
      ]
    );
    return res.status(201).json({ ok: true, id, kode_akta: kodeAkta });
  } catch (err) {
    next(err);
  }
});

router.post('/karya/:id/merek', async (req, res) => {
  try {
    const hasil = await buatUsulanMerek(req.params.id);
    return res.json({ ok: true, ...hasil });
  } catch (err) {
    return res.status(404).json({ ok: false, kode: String(err) });
  }
});

router.post('/karya/:id/pilih-merek', async (req, res, next) => {
  try {
    const schema = z.object({ indeks: z.number().int().min(0).max(2).optional(), nama: z.string().optional() });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ ok: false, kode: 'VALIDASI_GAGAL' });

    const db = getDb();
    const k = await db.queryOne<{ pilihan_merek: unknown }>(`SELECT pilihan_merek FROM karya WHERE id = ?`, [req.params.id]);
    if (!k) return res.status(404).json({ ok: false, kode: 'KARYA_TIDAK_DITEMUKAN' });

    const pilihan = parseJson<Array<{ nama: string }>>(k.pilihan_merek, []);
    const dipilih = parsed.data.nama
      ? pilihan.find((p) => p.nama.toLowerCase() === parsed.data.nama!.toLowerCase())
      : pilihan[parsed.data.indeks ?? 0];

    if (!dipilih) return res.status(400).json({ ok: false, kode: 'PILIHAN_MEREK_TIDAK_DITEMUKAN' });

    await db.execute(`UPDATE karya SET merek = ? WHERE id = ?`, [JSON.stringify(dipilih), req.params.id]);
    return res.json({ ok: true, karya_id: req.params.id, merek_aktif: dipilih });
  } catch (err) {
    next(err);
  }
});

router.post('/karya/:id/sales', async (req, res) => {
  const schema = z.object({ pesan: z.string().min(1) });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ ok: false, kode: 'VALIDASI_GAGAL' });

  try {
    const hasil = await balasAiSales({ karyaId: req.params.id, pesan: parsed.data.pesan });
    return res.json({ ok: true, ...hasil });
  } catch (err) {
    return res.status(404).json({ ok: false, kode: String(err) });
  }
});

router.post('/pesanan-karya', async (req, res) => {
  const schema = z.object({
    karya_id: z.string(),
    pembeli_id: z.string().optional(),
    jumlah: z.number().int().positive(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ ok: false, kode: 'VALIDASI_GAGAL', error: parsed.error.flatten() });

  const db = getDb();
  const karya = await db.queryOne<{ min_beli: number; kelipatan_beli: number; nama: string }>(
    `SELECT min_beli, kelipatan_beli, nama FROM karya WHERE id = ?`,
    [parsed.data.karya_id]
  );
  if (!karya) return res.status(404).json({ ok: false, kode: 'KARYA_TIDAK_DITEMUKAN' });

  if (parsed.data.jumlah < Number(karya.min_beli)) {
    return res.status(422).json({
      kode: 'DI_BAWAH_MINIMAL',
      pesan: `${karya.nama} dijual grosir, minimal ${karya.min_beli} buah.`,
      minimal_buah: Number(karya.min_beli),
      kelipatan_buah: Number(karya.kelipatan_beli),
    });
  }

  if (parsed.data.jumlah % Number(karya.kelipatan_beli) !== 0) {
    return res.status(422).json({
      kode: 'BUKAN_KELIPATAN',
      pesan: `Jumlah pesanan karya harus kelipatan ${karya.kelipatan_beli} buah (minimal ${karya.min_beli} buah).`,
      minimal_buah: Number(karya.min_beli),
      kelipatan_buah: Number(karya.kelipatan_beli),
    });
  }

  try {
    const buyerId = parsed.data.pembeli_id || req.user?.id || 'USR-SEMINAR';
    const result = await buatDanTahanPesananKarya({
      karyaId: parsed.data.karya_id,
      pembeliId: buyerId,
      jumlah: parsed.data.jumlah,
    });
    return res.status(201).json({ ok: true, status: 'DANA_DITAHAN', ...result });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return res.status(msg === 'SALDO_TIDAK_CUKUP' ? 400 : 404).json({ ok: false, kode: msg });
  }
});

router.post('/pesanan-karya/:id/terima', async (req, res, next) => {
  try {
    const db = getDb();
    const pk = await db.queryOne<{ id: string; karya_id: string; jumlah: number; total: number }>(
      `SELECT * FROM pesanan_karya WHERE id = ?`,
      [req.params.id]
    );
    if (!pk) return res.status(404).json({ ok: false, kode: 'PESANAN_KARYA_TIDAK_DITEMUKAN' });

    await db.execute(`UPDATE pesanan_karya SET status = 'DIKIRIM', updated_at = CURRENT_TIMESTAMP WHERE id = ?`, [pk.id]);

    const pstId = generateId('PST');
    const total = Number(pk.total);
    const bagianApp = Math.round(total * 0.05);
    const perajin = total - bagianApp;

    await db.execute(
      `INSERT INTO persetujuan (id, jenis, objek_id, isi, diminta_dari, peran_penyetuju, keputusan)
       VALUES (?, 'PENCAIRAN_KARYA', ?, ?, 'USR-OPERATOR', 'OPERATOR', 'MENUNGGU')`,
      [
        pstId,
        pk.id,
        JSON.stringify({
          pesanan_karya_id: pk.id,
          jumlah: Number(pk.jumlah),
          total,
          pendapatan_perajin: perajin,
          bagian_app: bagianApp,
          alasan: 'Pembeli karya telah menekan Terima. Setujui pencairan ke perajin?',
          risiko: 'Komisi 5% aplikasi dipotong otomatis saat pencairan.',
        }),
      ]
    );

    await kirimNotifikasi('USR-OPERATOR', `Pesanan karya ${pk.id} diterima pembeli. Menunggu persetujuan pencairan.`, `/karya/${pk.karya_id}`);
    return res.json({ ok: true, persetujuan_id: pstId, perlu_persetujuan: 'OPERATOR' });
  } catch (err) {
    next(err);
  }
});

router.get('/preloved', async (req, res, next) => {
  try {
    const db = getDb();
    const filter = req.query.filter as string | undefined;

    let sql = `SELECT b.*, u.nama as penjual_nama, u.kecamatan as penjual_kecamatan
               FROM barang_preloved b JOIN pengguna u ON u.id = b.penjual_id
               WHERE b.status IN ('TERBIT', 'DANA_DITAHAN', 'SELESAI')`;
    if (filter === 'paket_kardus') sql += ` AND b.paket_kardus_pindahan = TRUE`;
    sql += ` ORDER BY b.waktu_terbit DESC`;

    const rows = await db.queryAll<Record<string, unknown>>(sql);
    res.json({
      ok: true,
      data: rows.map((r) => {
        const pembagian = hitungPembagianPreloved(Number(r.harga), Number(r.ongkir));
        const umurHari = Math.floor((Date.now() - new Date(String(r.waktu_terbit)).getTime()) / (24 * 60 * 60 * 1000));
        return {
          ...r,
          harga: Number(r.harga),
          ongkir: Number(r.ongkir),
          foto_url: parseJson<string[]>(r.foto_url, []),
          paket_kardus_pindahan: Boolean(r.paket_kardus_pindahan),
          rincian_harga: pembagian,
          saran_14_hari:
            r.status === 'TERBIT' && umurHari >= 14
              ? ['Turunkan harga', 'Sumbangkan', 'Jadikan bahan daur ulang']
              : null,
        };
      }),
    });
  } catch (err) {
    next(err);
  }
});

router.post('/preloved', async (req, res, next) => {
  try {
    const schema = z.object({
      penjual_id: z.string().optional(),
      foto_url: z.array(z.string()).min(1).default(['/uploads/demo-rak-depan.jpg', '/uploads/demo-rak-cacat.jpg']),
      judul: z.string().min(3),
      deskripsi: z.string().min(5),
      kategori: z.string().default('perabot_kecil'),
      kondisi: z.string().default('Layak pakai'),
      cacat: z.string().min(1, 'Wajib mencantumkan keterangan cacat/kondisi barang'),
      berat_kg: z.number().positive().default(5),
      harga: z.number().int().positive(),
      ongkir: z.number().int().nonnegative().default(10000),
      paket_kardus_pindahan: z.boolean().default(false),
    });

    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ ok: false, kode: 'VALIDASI_GAGAL', error: parsed.error.flatten() });

    const d = parsed.data;
    if (d.berat_kg > 20) {
      return res.status(422).json({
        ok: false,
        kode: 'MELEBIHI_BERAT_MAKSIMAL',
        pesan: 'Berat maksimal barang preloved adalah 20 kg.',
      });
    }

    const combined = `${d.judul} ${d.deskripsi} ${d.kategori}`.toLowerCase();
    for (const banned of BARANG_PRELOVED_DITOLAK) {
      if (combined.includes(banned)) {
        return res.status(422).json({
          ok: false,
          kode: 'BARANG_PRELOVED_DILARANG',
          pesan: `Barang kategori "${banned}" tidak boleh dijual sebagai preloved.`,
        });
      }
    }

    const db = getDb();
    const id = generateId('PRL');
    const penjualId = d.penjual_id || req.user?.id || 'USR-FITRI';

    await db.execute(
      `INSERT INTO barang_preloved (
        id, penjual_id, foto_url, judul, deskripsi, kategori, kondisi, cacat,
        berat_gram, harga, ongkir, paket_kardus_pindahan, status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'TERBIT')`,
      [
        id,
        penjualId,
        JSON.stringify(d.foto_url),
        d.judul,
        d.deskripsi,
        d.kategori,
        d.kondisi,
        d.cacat,
        Math.round(d.berat_kg * 1000),
        d.harga,
        d.ongkir,
        d.paket_kardus_pindahan,
      ]
    );

    const pembagian = hitungPembagianPreloved(d.harga, d.ongkir);
    return res.status(201).json({
      ok: true,
      data: { id, status: 'TERBIT', harga: d.harga, penjual_terima: pembagian.penjual, rincian_harga: pembagian },
    });
  } catch (err) {
    next(err);
  }
});

router.post('/preloved/:id/beli', async (req, res) => {
  try {
    const pembeliId = (req.body?.pembeli_id as string) || req.user?.id || 'USR-SEMINAR';
    const result = await beliBarangPreloved(req.params.id, pembeliId);
    return res.status(201).json({ ok: true, barang_id: req.params.id, status: 'DANA_DITAHAN', ...result });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const status = msg === 'BARANG_SUDAH_DIBELI' ? 409 : msg === 'SALDO_TIDAK_CUKUP' ? 400 : 404;
    return res.status(status).json({
      ok: false,
      kode: msg,
      pesan: msg === 'BARANG_SUDAH_DIBELI' ? 'Maaf, barang preloved ini baru saja dibeli orang lain.' : msg,
    });
  }
});

router.post('/preloved/:id/terima', async (req, res, next) => {
  try {
    const db = getDb();
    const pp = await db.queryOne<{ id: string; barang_id: string; harga: number; ongkir: number }>(
      `SELECT * FROM pesanan_preloved WHERE barang_id = ? OR id = ? ORDER BY created_at DESC LIMIT 1`,
      [req.params.id, req.params.id]
    );
    if (!pp) return res.status(404).json({ ok: false, kode: 'PESANAN_PRELOVED_TIDAK_DITEMUKAN' });

    const pembagian = hitungPembagianPreloved(Number(pp.harga), Number(pp.ongkir));
    const pstId = generateId('PST');

    await db.execute(
      `INSERT INTO persetujuan (id, jenis, objek_id, isi, diminta_dari, peran_penyetuju, keputusan)
       VALUES (?, 'PENCAIRAN_PRELOVED', ?, ?, 'USR-OPERATOR', 'OPERATOR', 'MENUNGGU')`,
      [
        pstId,
        pp.id,
        JSON.stringify({
          pesanan_preloved_id: pp.id,
          barang_id: pp.barang_id,
          pembagian,
          alasan: 'Pembeli preloved telah menekan Terima dan mengonfirmasi barang sesuai foto.',
          risiko: 'Komisi 5% dipotong dari harga barang; 100% ongkir untuk kurir.',
        }),
      ]
    );

    return res.json({ ok: true, persetujuan_id: pstId, perlu_persetujuan: 'OPERATOR', pembagian });
  } catch (err) {
    next(err);
  }
});

router.post('/preloved/:id/tolak', async (req, res) => {
  try {
    const alasan = String(req.body?.alasan || 'Barang tidak sesuai foto');
    const hasil = await kembalikanDanaPreloved(req.params.id, alasan);
    return res.json({ ok: true, status: 'DIKEMBALIKAN', alasan, ...hasil });
  } catch (err) {
    return res.status(404).json({ ok: false, kode: err instanceof Error ? err.message : String(err) });
  }
});

router.get('/akta/:kode', async (req, res, next) => {
  try {
    const db = getDb();
    const karya = await db.queryOne<Record<string, unknown>>(
      `SELECT k.*, u.nama as perajin_nama, u.kecamatan as perajin_kecamatan
       FROM karya k JOIN pengguna u ON u.id = k.perajin_id
       WHERE k.kode_akta = ? OR k.id = ?`,
      [req.params.kode, req.params.kode]
    );
    if (!karya) return res.status(404).json({ ok: false, kode: 'AKTA_TIDAK_DITEMUKAN' });

    const sumberId = karya.sumber_pesanan_id as string | null;
    let asalKecamatan: Array<{ kecamatan: string; jumlah_penyetor: number; total_kg: number }> = [];

    if (sumberId) {
      const rows = await db.queryAll<{ kecamatan: string; jumlah_penyetor: number; total_kg: number }>(
        `SELECT u.kecamatan, COUNT(*) as jumlah_penyetor,
                ROUND(SUM(COALESCE(s.berat_timbang_gram, s.berat_perkiraan_gram)) / 1000.0, 1) as total_kg
         FROM setoran s JOIN pengguna u ON u.id = s.warga_id
         WHERE s.pesanan_id = ? AND s.status IN ('DITIMBANG', 'DITERIMA', 'DIBAYAR')
         GROUP BY u.kecamatan`,
        [sumberId]
      );
      asalKecamatan = rows.map((r) => ({
        kecamatan: r.kecamatan,
        jumlah_penyetor: Number(r.jumlah_penyetor),
        total_kg: Number(r.total_kg),
      }));
    } else {
      asalKecamatan = [
        { kecamatan: 'Rungkut', jumlah_penyetor: 6, total_kg: 38 },
        { kecamatan: 'Tenggilis Mejoyo', jumlah_penyetor: 1, total_kg: 7 },
        { kecamatan: 'Sukolilo', jumlah_penyetor: 1, total_kg: 5 },
      ];
    }

    return res.json({
      ok: true,
      data: {
        kode_akta: karya.kode_akta,
        produk: karya.nama,
        merek: parseJson(karya.merek, null),
        perajin: { nama: karya.perajin_nama, kecamatan: karya.perajin_kecamatan },
        jenis_bahan: karya.jenis_bahan,
        berat_sampah_per_buah_kg: Number(karya.berat_bahan_per_buah_gram) / 1000,
        asal_bahan_kecamatan: asalKecamatan,
        privasi: 'Alamat rumah penyetor tidak ditampilkan demi privasi warga.',
        perjalanan_produk: [
          'Dipilah dan disetor warga dari rumah (mulai 2 kg)',
          'Dijemput dan ditimbang kurir lokal dengan verifikasi Cocok Berat',
          `Diolah oleh UMKM ${karya.perajin_nama} di Kecamatan ${karya.perajin_kecamatan}`,
          'Kembali ke pasar secara grosir dengan jejak bahan tercatat',
        ],
      },
    });
  } catch (err) {
    next(err);
  }
});

export default router;
