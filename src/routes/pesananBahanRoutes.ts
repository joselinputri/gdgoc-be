import { Router } from 'express';
import { z } from 'zod';
import { getDb, parseJson } from '../db/database';
import { generateId } from '../utils/geo';
import { BIAYA_TPA_PER_KG, hitungDanaDitahan, USULAN_PEMERINTAH_PER_KG } from '../services/pricingService';
import { batalPesananBahan, tahanDanaPesananBahan } from '../services/escrowService';
import { toolAjukanPencairan, toolBacaPesanan } from '../ai/agentTools';
import { Tarif } from '../types/domain';

const router = Router();

router.get('/pesanan-bahan', async (req, res, next) => {
  try {
    const db = getDb();
    const status = req.query.status as string | undefined;
    const pembeliId = req.query.pembeli_id as string | undefined;

    let sql = `SELECT p.*, u.nama as pembeli_nama, u.kecamatan as pembeli_kecamatan, u.lat as pembeli_lat, u.lon as pembeli_lon
               FROM pesanan_bahan p JOIN pengguna u ON u.id = p.pembeli_id WHERE 1=1`;
    const params: unknown[] = [];

    if (status) {
      sql += ` AND p.status = ?`;
      params.push(status);
    }
    if (pembeliId) {
      sql += ` AND p.pembeli_id = ?`;
      params.push(pembeliId);
    }
    sql += ` ORDER BY p.created_at DESC`;

    const rows = await db.queryAll<Record<string, unknown>>(sql, params);
    res.json({
      ok: true,
      data: rows.map((r) => ({ ...r, jumlah_kg: Number(r.jumlah_gram) / 1000, dana_ditahan: Number(r.dana_ditahan) })),
    });
  } catch (err) {
    next(err);
  }
});

router.get('/pesanan-bahan/:id', async (req, res, next) => {
  try {
    const db = getDb();
    const id = req.params.id;
    const info = await toolBacaPesanan(id);
    if (!info.ok) return res.status(404).json({ ok: false, kode: 'PESANAN_TIDAK_DITEMUKAN' });

    const pesanan = (await db.queryOne<Record<string, unknown>>(
      `SELECT p.*, u.nama as pembeli_nama, u.kecamatan as pembeli_kecamatan, u.lat as pembeli_lat, u.lon as pembeli_lon
       FROM pesanan_bahan p JOIN pengguna u ON u.id = p.pembeli_id
       WHERE p.id = ?`,
      [id]
    ))!;

    const isPrivileged = req.activeRole === 'OPERATOR' || req.activeRole === 'KURIR';

    const setoranRows = await db.queryAll<Record<string, unknown>>(
      `SELECT s.*, u.nama as warga_nama, u.kecamatan, u.alamat_lengkap, u.lat, u.lon, u.skor_keandalan
       FROM setoran s JOIN pengguna u ON u.id = s.warga_id
       WHERE s.pesanan_id = ?
       ORDER BY s.created_at ASC`,
      [id]
    );

    const setoran = setoranRows.map((s) => ({
      ...s,
      berat_perkiraan_kg: Number(s.berat_perkiraan_gram) / 1000,
      berat_timbang_kg: s.berat_timbang_gram ? Number(s.berat_timbang_gram) / 1000 : null,
      alamat_lengkap: isPrivileged ? s.alamat_lengkap : undefined,
    }));

    const pengantaran = await db.queryAll<Record<string, unknown>>(
      `SELECT pg.*, u.nama as kurir_nama, u.kendaraan
       FROM pengantaran pg JOIN pengguna u ON u.id = pg.kurir_id
       WHERE pg.pesanan_id = ? ORDER BY pg.created_at DESC`,
      [id]
    );

    const catatanAgen = await db.queryAll<Record<string, unknown>>(
      `SELECT * FROM catatan_agen WHERE pesanan_id = ? ORDER BY langkah ASC, waktu ASC`,
      [id]
    );

    const persetujuan = await db.queryAll<Record<string, unknown>>(
      `SELECT * FROM persetujuan
       WHERE objek_id = ? OR objek_id IN (SELECT id FROM pengantaran WHERE pesanan_id = ?)
       ORDER BY waktu DESC`,
      [id, id]
    );

    return res.json({
      ok: true,
      data: {
        ...pesanan,
        jumlah_kg: Number(pesanan.jumlah_gram) / 1000,
        dana_ditahan: Number(pesanan.dana_ditahan),
        terkumpul_kg: info.terkumpul_kg,
        sisa_kebutuhan_kg: info.sisa_kebutuhan_kg,
        setoran,
        pengantaran: pengantaran.map((pg) => ({
          ...pg,
          urutan_setoran: parseJson<string[]>(pg.urutan_setoran, []),
        })),
        catatan_agen: catatanAgen.map((c) => ({
          ...c,
          masukan: parseJson(c.masukan, {}),
          hasil: parseJson(c.hasil, {}),
        })),
        persetujuan: persetujuan.map((p) => ({
          ...p,
          isi: parseJson(p.isi, {}),
        })),
      },
    });
  } catch (err) {
    next(err);
  }
});

const createPesananSchema = z.object({
  id: z.string().optional(),
  pembeli_id: z.string().optional(),
  jenis: z.enum(['kardus', 'botol_pet', 'minyak_jelantah']),
  jumlah_kg: z.number().positive(),
  mutu_min: z.enum(['A', 'B']).default('B'),
  tenggat_hari: z.number().int().positive().default(2),
  catatan: z.string().optional(),
});

router.post('/pesanan-bahan', async (req, res, next) => {
  try {
    const parsed = createPesananSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ ok: false, kode: 'VALIDASI_GAGAL', error: parsed.error.flatten() });
    }

    const db = getDb();
    const { id, pembeli_id, jenis, jumlah_kg, mutu_min, tenggat_hari, catatan } = parsed.data;
    const buyerId = pembeli_id || req.user?.id || 'USR-PERAJIN';

    const tarif = await db.queryOne<Tarif>(`SELECT * FROM tarif WHERE jenis = ?`, [jenis]);
    if (!tarif) return res.status(404).json({ ok: false, kode: 'TARIF_TIDAK_DITEMUKAN' });

    const jumlahGram = Math.round(jumlah_kg * 1000);
    const minKg = Number(tarif.min_beli_gram) / 1000;
    const kelipatanKg = Number(tarif.kelipatan_gram) / 1000;

    if (jumlahGram < Number(tarif.min_beli_gram)) {
      return res.status(422).json({
        kode: 'DI_BAWAH_MINIMAL',
        pesan: `${tarif.nama_tampil} dijual grosir, minimal ${minKg} ${tarif.satuan}.`,
        minimal_kg: minKg,
        kelipatan_kg: kelipatanKg,
      });
    }

    if (jumlahGram % Number(tarif.kelipatan_gram) !== 0) {
      return res.status(422).json({
        kode: 'BUKAN_KELIPATAN',
        pesan: `Jumlah pesanan ${tarif.nama_tampil} harus kelipatan ${kelipatanKg} ${tarif.satuan} (minimal ${minKg} ${tarif.satuan}).`,
        minimal_kg: minKg,
        kelipatan_kg: kelipatanKg,
      });
    }

    let pesananId = id;
    if (!pesananId) {
      const hasPB001 = await db.queryOne(`SELECT id FROM pesanan_bahan WHERE id = 'PB-001'`);
      pesananId = hasPB001 ? generateId('PB') : 'PB-001';
    }

    const totalDana = hitungDanaDitahan(
      jumlahGram,
      Number(tarif.tarif_warga),
      Number(tarif.tarif_kurir),
      Number(tarif.tarif_app)
    );
    const tenggat = new Date(Date.now() + tenggat_hari * 24 * 60 * 60 * 1000).toISOString();

    await db.execute(
      `INSERT INTO pesanan_bahan (
        id, pembeli_id, jenis, jumlah_gram, mutu_min, tenggat,
        tarif_warga_terkunci, tarif_kurir_terkunci, tarif_app_terkunci,
        dana_ditahan, status, catatan
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'DRAF', ?)`,
      [
        pesananId,
        buyerId,
        jenis,
        jumlahGram,
        mutu_min,
        tenggat,
        Number(tarif.tarif_warga),
        Number(tarif.tarif_kurir),
        Number(tarif.tarif_app),
        totalDana,
        catatan || null,
      ]
    );

    const rincianBiaya = {
      bahan_warga: Math.round(jumlah_kg * Number(tarif.tarif_warga)),
      upah_kurir: Math.round(jumlah_kg * Number(tarif.tarif_kurir)),
      biaya_layanan: Math.round(jumlah_kg * Number(tarif.tarif_app)),
      harga_per_kg: Number(tarif.tarif_warga) + Number(tarif.tarif_kurir) + Number(tarif.tarif_app),
      total_dana_ditahan: totalDana,
    };

    return res.status(201).json({
      ok: true,
      data: {
        id: pesananId,
        pembeli_id: buyerId,
        jenis,
        jumlah_gram: jumlahGram,
        jumlah_kg,
        mutu_min,
        tenggat,
        dana_ditahan: totalDana,
        status: 'DRAF',
        rincian_biaya: rincianBiaya,
        kartu_setuju: {
          judul: `Setujui pesanan ${jumlah_kg} ${tarif.satuan} ${tarif.nama_tampil}?`,
          nilai: totalDana,
          alasan: `Dana simulasi Rp${totalDana.toLocaleString('id-ID')} akan ditahan sebelum pengumpulan dimulai. Sisa dana otomatis kembali saat pesanan selesai.`,
          risiko: 'Pembatalan setelah kurir berangkat dikenai biaya upah kurir.',
        },
      },
    });
  } catch (err) {
    next(err);
  }
});

router.post('/pesanan-bahan/:id/tahan-dana', async (req, res) => {
  try {
    const db = getDb();
    const pesanan = await db.queryOne<{ pembeli_id: string }>(`SELECT pembeli_id FROM pesanan_bahan WHERE id = ?`, [
      req.params.id,
    ]);
    if (!pesanan) return res.status(404).json({ ok: false, kode: 'PESANAN_TIDAK_DITEMUKAN' });

    const buyerId = (req.body?.pembeli_id as string) || pesanan.pembeli_id;
    const result = await tahanDanaPesananBahan(req.params.id, buyerId);
    return res.json({ ok: true, pesanan_id: req.params.id, status: 'DANA_DITAHAN', ...result });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return res.status(msg === 'SALDO_TIDAK_CUKUP' ? 400 : 404).json({ ok: false, kode: msg });
  }
});

router.post('/pesanan-bahan/:id/batal', async (req, res) => {
  try {
    const alasan = String(req.body?.alasan || 'Dibatalkan oleh pembeli');
    const hasil = await batalPesananBahan(req.params.id, alasan);
    return res.json({ ok: true, pesanan_id: req.params.id, status: 'BATAL', ...hasil });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return res.status(msg === 'PESANAN_SUDAH_SELESAI' ? 409 : 404).json({ ok: false, kode: msg });
  }
});

const terimaSchema = z.object({
  berat_diterima_kg: z.number().positive(),
  pengantaran_id: z.string().optional(),
});

router.post('/pesanan-bahan/:id/terima', async (req, res, next) => {
  try {
    const parsed = terimaSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ ok: false, kode: 'VALIDASI_GAGAL', error: parsed.error.flatten() });
    }

    const db = getDb();
    const pesananId = req.params.id;
    const diterimaGram = Math.round(parsed.data.berat_diterima_kg * 1000);

    const pengantaran = parsed.data.pengantaran_id
      ? await db.queryOne<{ id: string; urutan_setoran: unknown }>(
          `SELECT * FROM pengantaran WHERE id = ? AND pesanan_id = ?`,
          [parsed.data.pengantaran_id, pesananId]
        )
      : await db.queryOne<{ id: string; urutan_setoran: unknown }>(
          `SELECT * FROM pengantaran WHERE pesanan_id = ? ORDER BY created_at DESC LIMIT 1`,
          [pesananId]
        );

    if (!pengantaran) return res.status(404).json({ ok: false, kode: 'PENGANTARAN_TIDAK_DITEMUKAN' });

    await db.execute(
      `UPDATE pengantaran SET berat_diterima_gram = ?, status = 'SAMPAI', updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
      [diterimaGram, pengantaran.id]
    );
    await db.execute(`UPDATE pesanan_bahan SET status = 'DIPERIKSA', updated_at = CURRENT_TIMESTAMP WHERE id = ?`, [
      pesananId,
    ]);

    const setoranIds = parseJson<string[]>(pengantaran.urutan_setoran, []);
    for (const sid of setoranIds) {
      await db.execute(
        `UPDATE setoran SET status = 'DITERIMA', updated_at = CURRENT_TIMESTAMP WHERE id = ? AND status = 'DITIMBANG'`,
        [sid]
      );
    }

    const hasilPencairan = await toolAjukanPencairan(pengantaran.id);
    return res.json({ ...hasilPencairan, pesanan_id: pesananId, pengantaran_id: pengantaran.id });
  } catch (err) {
    next(err);
  }
});

router.post('/pesanan-bahan/:id/pesan-ulang', async (req, res, next) => {
  try {
    const db = getDb();
    const lama = await db.queryOne<{ pembeli_id: string; jenis: string; jumlah_gram: number; mutu_min: string }>(
      `SELECT * FROM pesanan_bahan WHERE id = ?`,
      [req.params.id]
    );
    if (!lama) return res.status(404).json({ ok: false, kode: 'PESANAN_TIDAK_DITEMUKAN' });

    const tarif = (await db.queryOne<Tarif>(`SELECT * FROM tarif WHERE jenis = ?`, [lama.jenis]))!;
    const newId = generateId('PB');
    const totalDana = hitungDanaDitahan(
      Number(lama.jumlah_gram),
      Number(tarif.tarif_warga),
      Number(tarif.tarif_kurir),
      Number(tarif.tarif_app)
    );
    const tenggat = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString();

    await db.execute(
      `INSERT INTO pesanan_bahan (
        id, pembeli_id, jenis, jumlah_gram, mutu_min, tenggat,
        tarif_warga_terkunci, tarif_kurir_terkunci, tarif_app_terkunci,
        dana_ditahan, status, catatan
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'DRAF', ?)`,
      [
        newId,
        lama.pembeli_id,
        lama.jenis,
        Number(lama.jumlah_gram),
        lama.mutu_min,
        tenggat,
        Number(tarif.tarif_warga),
        Number(tarif.tarif_kurir),
        Number(tarif.tarif_app),
        totalDana,
        `Pesan ulang dari ${req.params.id}`,
      ]
    );

    return res.status(201).json({
      ok: true,
      pesanan_baru_id: newId,
      status: 'DRAF',
      dana_ditahan: totalDana,
      pesan: 'Pesanan ulang disiapkan dengan tarif terbaru. Tekan Setuju untuk menahan dana.',
    });
  } catch (err) {
    next(err);
  }
});

router.get('/pesanan-bahan/:id/invoice', async (req, res, next) => {
  try {
    const db = getDb();
    const pesanan = await db.queryOne<Record<string, unknown>>(
      `SELECT p.*, u.nama as pembeli_nama, u.kecamatan as pembeli_kecamatan
       FROM pesanan_bahan p JOIN pengguna u ON u.id = p.pembeli_id
       WHERE p.id = ?`,
      [req.params.id]
    );
    if (!pesanan) return res.status(404).json({ ok: false, kode: 'PESANAN_TIDAK_DITEMUKAN' });

    const kas = await db.queryAll<{ akun: string; arah: string; nilai: number; keterangan: string; waktu: string }>(
      `SELECT akun, arah, nilai, keterangan, waktu FROM buku_kas
       WHERE transaksi_id = ? OR transaksi_id IN (SELECT id FROM pengantaran WHERE pesanan_id = ?)
       ORDER BY waktu ASC`,
      [req.params.id, req.params.id]
    );

    const invoice = {
      nomor_invoice: `INV-${req.params.id}`,
      tanggal: new Date().toISOString(),
      pembeli: pesanan.pembeli_nama,
      kecamatan: pesanan.pembeli_kecamatan,
      jenis_bahan: pesanan.jenis,
      jumlah_kg: Number(pesanan.jumlah_gram) / 1000,
      dana_ditahan: Number(pesanan.dana_ditahan),
      status: pesanan.status,
      rincian_buku_kas: kas.map((k) => ({ ...k, nilai: Number(k.nilai) })),
    };

    if (req.query.format === 'html') {
      const rowsHtml = invoice.rincian_buku_kas
        .map(
          (k) =>
            `<tr><td>${k.akun}</td><td>${k.arah}</td><td>Rp${k.nilai.toLocaleString('id-ID')}</td><td>${k.keterangan}</td></tr>`
        )
        .join('');
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      return res.send(`<!DOCTYPE html>
<html lang="id"><head><meta charset="utf-8"><title>${invoice.nomor_invoice}</title>
<style>body{font-family:system-ui,sans-serif;max-width:720px;margin:2rem auto;padding:1rem}table{width:100%;border-collapse:collapse;margin-top:1rem}th,td{border:1px solid #ddd;padding:8px;text-align:left}th{background:#0f5132;color:#fff}</style>
</head><body>
<h1>Invoice LahirLagi — ${invoice.nomor_invoice}</h1>
<p><strong>Pembeli:</strong> ${invoice.pembeli} (${invoice.kecamatan})<br>
<strong>Bahan:</strong> ${invoice.jenis_bahan} — ${invoice.jumlah_kg} kg<br>
<strong>Dana Ditahan:</strong> Rp${invoice.dana_ditahan.toLocaleString('id-ID')}<br>
<strong>Status:</strong> ${invoice.status}</p>
<table><thead><tr><th>Akun</th><th>Arah</th><th>Nilai</th><th>Keterangan</th></tr></thead><tbody>${rowsHtml}</tbody></table>
</body></html>`);
    }

    return res.json({ ok: true, data: invoice });
  } catch (err) {
    next(err);
  }
});

router.get('/perajin/ringkasan', async (req, res, next) => {
  try {
    const db = getDb();
    const perajinId = (req.query.perajin_id as string) || req.user?.id || 'USR-PERAJIN';

    const orders = await db.queryAll<{
      id: string;
      jenis: string;
      jumlah_gram: number;
      dana_ditahan: number;
      status: string;
      created_at: string;
    }>(`SELECT * FROM pesanan_bahan WHERE pembeli_id = ? ORDER BY created_at DESC`, [perajinId]);

    const totalBelanja = orders.reduce((acc, o) => acc + Number(o.dana_ditahan), 0);
    const totalKg = orders.reduce((acc, o) => acc + Number(o.jumlah_gram) / 1000, 0);
    const rataRataPerKg = totalKg > 0 ? Math.round(totalBelanja / totalKg) : 0;

    const karyaSales = (await db.queryOne<{ total_omzet: number; total_unit: number }>(
      `SELECT COALESCE(SUM(pk.total), 0) as total_omzet, COALESCE(SUM(pk.jumlah), 0) as total_unit
       FROM pesanan_karya pk JOIN karya k ON k.id = pk.karya_id
       WHERE k.perajin_id = ? AND pk.status IN ('DANA_DITAHAN', 'DIPRODUKSI', 'DIKIRIM', 'SELESAI')`,
      [perajinId]
    )) || { total_omzet: 0, total_unit: 0 };

    res.json({
      ok: true,
      data: {
        perajin_id: perajinId,
        total_belanja_bahan: totalBelanja,
        total_berat_bahan_kg: totalKg,
        rata_rata_harga_per_kg: rataRataPerKg,
        total_omzet_karya: Number(karyaSales.total_omzet),
        total_karya_terjual: Number(karyaSales.total_unit),
        dampak_lingkungan: {
          sampah_terkelola_kg: totalKg,
          potensi_hemat_tpa_rupiah: Math.round(totalKg * BIAYA_TPA_PER_KG),
          usulan_dukungan_pemerintah_rupiah: Math.round(totalKg * USULAN_PEMERINTAH_PER_KG),
        },
        riwayat_pesanan: orders.map((o) => ({
          ...o,
          dana_ditahan: Number(o.dana_ditahan),
          jumlah_kg: Number(o.jumlah_gram) / 1000,
        })),
      },
    });
  } catch (err) {
    next(err);
  }
});

export default router;
