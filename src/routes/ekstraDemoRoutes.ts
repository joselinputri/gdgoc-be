import { Router } from 'express';
import { z } from 'zod';
import { getDb, parseJson } from '../db/database';
import { resetAndSeedDatabase } from '../db/seed';
import { tukarPoinWarga } from '../services/escrowService';
import { daftarNotifikasi, notificationBus, tandaiDibaca, tandaiSemuaDibaca } from '../services/notificationService';
import { generateId } from '../utils/geo';
import { setAiForceOffline, isAiAvailable } from '../ai/geminiClient';
import { jalankanSiklusAgen } from '../ai/orchestratorAgent';
import { toolAjukanPencairan } from '../ai/agentTools';

const router = Router();

router.get('/saldo', async (req, res, next) => {
  try {
    const db = getDb();
    const userId = (req.query.user_id as string) || req.user?.id || 'USR-ANI';
    const u = await db.queryOne<Record<string, unknown>>(
      `SELECT id, nama, saldo_simulasi, saldo_tertunda, poin_total, skor_keandalan FROM pengguna WHERE id = ?`,
      [userId]
    );
    if (!u) return res.status(404).json({ ok: false, kode: 'PENGGUNA_TIDAK_DITEMUKAN' });

    const riwayatPoin = await db.queryAll(`SELECT * FROM poin WHERE warga_id = ? ORDER BY waktu DESC LIMIT 20`, [userId]);
    const riwayatKas = await db.queryAll(`SELECT * FROM buku_kas WHERE akun = ? ORDER BY waktu DESC LIMIT 20`, [userId]);

    return res.json({
      ok: true,
      data: {
        ...u,
        saldo_simulasi: Number(u.saldo_simulasi),
        saldo_tertunda: Number(u.saldo_tertunda),
        poin_total: Number(u.poin_total),
        nilai_poin_rupiah: Number(u.poin_total) * 10,
        riwayat_poin: riwayatPoin,
        riwayat_kas: riwayatKas,
      },
    });
  } catch (err) {
    next(err);
  }
});

router.post('/poin/tukar', async (req, res) => {
  const schema = z.object({ jumlah_poin: z.number().int().positive() });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ ok: false, kode: 'VALIDASI_GAGAL' });

  try {
    const userId = req.user?.id || 'USR-ANI';
    const hasil = await tukarPoinWarga(userId, parsed.data.jumlah_poin);
    return res.json({ ok: true, ...hasil });
  } catch (err) {
    return res.status(400).json({ ok: false, kode: err instanceof Error ? err.message : String(err) });
  }
});

router.get('/peringkat-daerah', async (_req, res, next) => {
  try {
    const db = getDb();
    const rows = await db.queryAll<{ kecamatan: string; warga_aktif: number; total_kg: number }>(
      `SELECT u.kecamatan,
              COUNT(DISTINCT u.id) as warga_aktif,
              ROUND(COALESCE(SUM(COALESCE(s.berat_timbang_gram, s.berat_perkiraan_gram)), 0) / 1000.0, 2) as total_kg
       FROM pengguna u
       JOIN setoran s ON s.warga_id = u.id
       WHERE s.status NOT IN ('BATAL', 'DITOLAK')
       GROUP BY u.kecamatan
       HAVING COUNT(DISTINCT u.id) >= 5
       ORDER BY (COALESCE(SUM(COALESCE(s.berat_timbang_gram, s.berat_perkiraan_gram)), 0) * 1.0 / COUNT(DISTINCT u.id)) DESC`
    );

    res.json({
      ok: true,
      syarat_minimal_warga_aktif: 5,
      data: rows.map((r, idx) => ({
        peringkat: idx + 1,
        kecamatan: r.kecamatan,
        warga_aktif: Number(r.warga_aktif),
        total_kg: Number(r.total_kg),
        kg_per_warga_aktif: Math.round((Number(r.total_kg) / Number(r.warga_aktif)) * 100) / 100,
      })),
    });
  } catch (err) {
    next(err);
  }
});

router.get('/notifikasi', async (req, res, next) => {
  try {
    const userId = (req.query.user_id as string) || req.user?.id || 'USR-ANI';
    const list = await daftarNotifikasi(userId);
    const belumDibaca = list.filter((n) => !n.sudah_dibaca).length;
    res.json({ ok: true, belum_dibaca: belumDibaca, data: list });
  } catch (err) {
    next(err);
  }
});

router.patch('/notifikasi/:id/baca', async (req, res, next) => {
  try {
    const ok = await tandaiDibaca(req.params.id);
    res.json({ ok });
  } catch (err) {
    next(err);
  }
});

router.patch('/notifikasi/baca-semua', async (req, res, next) => {
  try {
    const userId = req.user?.id || 'USR-ANI';
    const count = await tandaiSemuaDibaca(userId);
    res.json({ ok: true, diperbarui: count });
  } catch (err) {
    next(err);
  }
});

router.get('/notifikasi/stream', (req, res) => {
  const userId = (req.query.user_id as string) || req.user?.id || '*';
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  const channel = userId === '*' ? 'notif:*' : `notif:${userId}`;
  const listener = (notif: unknown) => {
    res.write(`data: ${JSON.stringify(notif)}\n\n`);
  };

  notificationBus.on(channel, listener);
  res.write(`event: connected\ndata: ${JSON.stringify({ ok: true, channel })}\n\n`);

  const heartbeat = setInterval(() => {
    res.write(`: ping\n\n`);
  }, 25000);

  req.on('close', () => {
    clearInterval(heartbeat);
    notificationBus.off(channel, listener);
  });
});

router.post('/rating', async (req, res, next) => {
  try {
    const schema = z.object({
      pengantaran_id: z.string().optional(),
      dinilai_id: z.string(),
      skor: z.number().int().min(1).max(5),
      komentar: z.string().default(''),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ ok: false, kode: 'VALIDASI_GAGAL' });

    const db = getDb();
    const id = generateId('RTG');
    const penilaiId = req.user?.id || 'USR-PERAJIN';

    await db.execute(
      `INSERT INTO rating (id, pengantaran_id, penilai_id, dinilai_id, skor, komentar) VALUES (?, ?, ?, ?, ?, ?)`,
      [id, parsed.data.pengantaran_id || null, penilaiId, parsed.data.dinilai_id, parsed.data.skor, parsed.data.komentar]
    );

    const avgRow = (await db.queryOne<{ avg_skor: number }>(`SELECT AVG(skor) as avg_skor FROM rating WHERE dinilai_id = ?`, [
      parsed.data.dinilai_id,
    ]))!;
    const newReliability = Math.min(100, Math.max(20, Math.round((Number(avgRow.avg_skor) / 5) * 100)));
    await db.execute(`UPDATE pengguna SET skor_keandalan = ? WHERE id = ?`, [newReliability, parsed.data.dinilai_id]);

    return res.status(201).json({
      ok: true,
      id,
      dinilai_id: parsed.data.dinilai_id,
      skor_keandalan_baru: newReliability,
    });
  } catch (err) {
    next(err);
  }
});

router.get('/buku-kas', async (req, res, next) => {
  try {
    const db = getDb();
    const transaksiId = req.query.transaksi_id as string | undefined;
    const rows = transaksiId
      ? await db.queryAll(`SELECT * FROM buku_kas WHERE transaksi_id = ? ORDER BY waktu ASC`, [transaksiId])
      : await db.queryAll(`SELECT * FROM buku_kas ORDER BY waktu DESC LIMIT 100`);
    res.json({ ok: true, data: rows });
  } catch (err) {
    next(err);
  }
});

// ============================================================================
// HIDDEN /demo ENDPOINTS
// ============================================================================

router.post('/demo/reset', async (_req, res, next) => {
  try {
    setAiForceOffline(false);
    const result = await resetAndSeedDatabase();
    res.json({ ...result, pesan: 'Data demo dikembalikan ke kondisi awal.' });
  } catch (err) {
    next(err);
  }
});

router.post('/demo/fast-forward', async (req, res, next) => {
  try {
    const db = getDb();
    const pesananId = (req.body?.pesanan_id as string) || 'PB-001';
    const diterimaKg = Number(req.body?.berat_diterima_kg ?? 50);

    const pg = await db.queryOne<{ id: string; urutan_setoran: unknown }>(
      `SELECT * FROM pengantaran WHERE pesanan_id = ? ORDER BY created_at DESC LIMIT 1`,
      [pesananId]
    );
    if (!pg) {
      return res.status(404).json({ ok: false, kode: 'PENGANTARAN_BELUM_ADA', pesan: 'Jalankan dan setujui rencana agen dulu.' });
    }

    const ids = parseJson<string[]>(pg.urutan_setoran, []);
    let totalTimbangGram = 0;

    for (const sid of ids) {
      const s = await db.queryOne<{ id: string; berat_perkiraan_gram: number }>(
        `SELECT id, berat_perkiraan_gram FROM setoran WHERE id = ?`,
        [sid]
      );
      if (!s) continue;

      const timbangGram = s.id === 'ST-002' ? 6000 : Number(s.berat_perkiraan_gram);
      totalTimbangGram += timbangGram;

      await db.execute(
        `UPDATE setoran
         SET berat_timbang_gram = ?, foto_timbangan_url = '/uploads/demo-timbangan.jpg',
             warga_setuju_berat = TRUE, status = 'DITERIMA', updated_at = CURRENT_TIMESTAMP
         WHERE id = ?`,
        [timbangGram, s.id]
      );
    }

    await db.execute(
      `UPDATE pengantaran
       SET berat_timbang_total_gram = ?, berat_diterima_gram = ?, status = 'SAMPAI', updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      [totalTimbangGram, Math.round(diterimaKg * 1000), pg.id]
    );
    await db.execute(`UPDATE pesanan_bahan SET status = 'DIPERIKSA', updated_at = CURRENT_TIMESTAMP WHERE id = ?`, [
      pesananId,
    ]);
    await db.execute(`UPDATE karya SET stok = stok + 50, sumber_pesanan_id = ? WHERE id = 'KRY-001'`, [pesananId]);

    const pencairan = await toolAjukanPencairan(pg.id);
    return res.json({
      ...pencairan,
      pesan: `Waktu dipercepat! Semua setoran ditimbang (Pak Budi 6 kg, total ${totalTimbangGram / 1000} kg), diterima ${diterimaKg} kg, stok Organizer Meja bertambah +50 buah.`,
      pengantaran_id: pg.id,
    });
  } catch (err) {
    next(err);
  }
});

router.post('/demo/skenario-b', async (req, res, next) => {
  try {
    const db = getDb();
    const pesananId = (req.body?.pesanan_id as string) || 'PB-001';
    await db.execute(`UPDATE setoran SET status = 'BATAL' WHERE id IN ('ST-008', 'ST-009')`);
    const hasil = await jalankanSiklusAgen(pesananId, 'Hana batal dan Indra juga tidak tersedia');
    return res.json({ ok: true, skenario: 'B', ...hasil });
  } catch (err) {
    next(err);
  }
});

router.post('/demo/ai-status', (req, res) => {
  const offline = Boolean(req.body?.offline);
  setAiForceOffline(offline);
  res.json({ ok: true, ai_tersedia: isAiAvailable(), mode_offline_paksa: offline });
});

router.get('/demo/status', (_req, res) => {
  const db = getDb();
  res.json({
    ok: true,
    database_dialect: db.dialect,
    ai_tersedia: isAiAvailable(),
    waktu_server: new Date().toISOString(),
  });
});

export default router;
