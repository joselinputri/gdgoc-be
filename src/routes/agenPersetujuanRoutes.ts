import { Router } from 'express';
import { z } from 'zod';
import { getDb, parseJson } from '../db/database';
import { jalankanSiklusAgen } from '../ai/orchestratorAgent';
import { cairkanPengantaranBahan, cairkanPesananKarya, cairkanPreloved } from '../services/escrowService';
import { kirimNotifikasi } from '../services/notificationService';
import { generateId } from '../utils/geo';

const router = Router();

router.post('/agen/:pesananId/jalan', async (req, res) => {
  try {
    const pemicu = (req.body?.pemicu as string) || 'RENCANA_AWAL';
    const hasil = await jalankanSiklusAgen(req.params.pesananId, pemicu);
    return res.json({ ok: true, ...hasil });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return res.status(msg === 'PESANAN_TIDAK_DITEMUKAN' ? 404 : 500).json({ ok: false, kode: msg });
  }
});

router.get('/agen/:pesananId/catatan', async (req, res, next) => {
  try {
    const db = getDb();
    const rows = await db.queryAll<Record<string, unknown>>(
      `SELECT * FROM catatan_agen WHERE pesanan_id = ? ORDER BY langkah ASC, waktu ASC`,
      [req.params.pesananId]
    );
    res.json({
      ok: true,
      data: rows.map((r) => ({
        ...r,
        masukan: parseJson(r.masukan, {}),
        hasil: parseJson(r.hasil, {}),
      })),
    });
  } catch (err) {
    next(err);
  }
});

router.get('/persetujuan', async (req, res, next) => {
  try {
    const db = getDb();
    const status = req.query.keputusan as string | undefined;
    const peran = req.query.peran as string | undefined;

    let sql = `SELECT * FROM persetujuan WHERE 1=1`;
    const params: unknown[] = [];

    if (status) {
      sql += ` AND keputusan = ?`;
      params.push(status.toUpperCase());
    }
    if (peran) {
      sql += ` AND peran_penyetuju = ?`;
      params.push(peran.toUpperCase());
    }
    sql += ` ORDER BY waktu DESC`;

    const rows = await db.queryAll<Record<string, unknown>>(sql, params);
    res.json({ ok: true, data: rows.map((r) => ({ ...r, isi: parseJson(r.isi, {}) })) });
  } catch (err) {
    next(err);
  }
});

router.get('/persetujuan/:id', async (req, res, next) => {
  try {
    const db = getDb();
    const row = await db.queryOne<Record<string, unknown>>(`SELECT * FROM persetujuan WHERE id = ?`, [req.params.id]);
    if (!row) return res.status(404).json({ ok: false, kode: 'PERSETUJUAN_TIDAK_DITEMUKAN' });
    return res.json({ ok: true, data: { ...row, isi: parseJson(row.isi, {}) } });
  } catch (err) {
    next(err);
  }
});

const keputusanSchema = z.object({
  keputusan: z.enum(['SETUJU', 'TOLAK']),
  catatan: z.string().optional(),
  pilihan_pemulihan: z.enum(['PERLUAS_RADIUS', 'UBAH_TENGGAT', 'KIRIM_SEBAGIAN']).optional(),
});

router.post('/persetujuan/:id', async (req, res, next) => {
  try {
    const parsed = keputusanSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ ok: false, kode: 'VALIDASI_GAGAL', error: parsed.error.flatten() });
    }

    const db = getDb();
    const pst = await db.queryOne<{
      id: string;
      jenis: string;
      objek_id: string;
      isi: unknown;
      diminta_dari: string;
      peran_penyetuju: string;
      keputusan: string;
    }>(`SELECT * FROM persetujuan WHERE id = ?`, [req.params.id]);

    if (!pst) return res.status(404).json({ ok: false, kode: 'PERSETUJUAN_TIDAK_DITEMUKAN' });

    const isi = parseJson<Record<string, unknown>>(pst.isi, {});

    if (pst.keputusan === 'SETUJU' && parsed.data.keputusan === 'SETUJU') {
      if (pst.jenis === 'PENCAIRAN_BAHAN' || pst.jenis === 'SENGKETA_BERAT') {
        const replay = await cairkanPengantaranBahan(pst.objek_id);
        return res.json({
          ok: true,
          persetujuan_id: pst.id,
          keputusan: 'SETUJU',
          idempotent_replay: true,
          pesan: 'Persetujuan ini sudah diproses sebelumnya. Dana hanya cair satu kali.',
          hasil: replay,
        });
      }
      return res.json({
        ok: true,
        persetujuan_id: pst.id,
        keputusan: 'SETUJU',
        idempotent_replay: true,
        pesan: 'Persetujuan ini sudah diproses sebelumnya.',
      });
    }

    if (parsed.data.keputusan === 'TOLAK') {
      await db.execute(
        `UPDATE persetujuan SET keputusan = 'TOLAK', catatan_keputusan = ?, waktu_keputusan = CURRENT_TIMESTAMP WHERE id = ?`,
        [parsed.data.catatan || 'Ditolak oleh pengguna', pst.id]
      );
      return res.json({
        ok: true,
        persetujuan_id: pst.id,
        keputusan: 'TOLAK',
        pesan: 'Usulan ditolak. Tidak ada dana yang dipindahkan.',
      });
    }

    await db.execute(
      `UPDATE persetujuan SET keputusan = 'SETUJU', catatan_keputusan = ?, waktu_keputusan = CURRENT_TIMESTAMP WHERE id = ?`,
      [parsed.data.catatan || 'Disetujui', pst.id]
    );

    if (pst.jenis === 'RENCANA_AGEN' || pst.jenis === 'GANTI_PENYETOR') {
      const pesananId = pst.objek_id;
      const setoranBaru = (isi.setoran_baru as string[]) || [];
      const cadangan = (isi.cadangan as Array<{ setoran_id: string }>) || [];
      const urutanRute = (isi.urutan_rute as Array<{ id: string }>) || [];
      const kurirId = String(isi.kurir_disarankan || 'USR-SENO');
      const jarakKm = Number(isi.jarak_total_km || 0);
      const totalGram = Math.round(Number(isi.total_kg || 0) * 1000);

      for (const sid of setoranBaru) {
        await db.execute(
          `UPDATE setoran
           SET pesanan_id = ?, cadangan = FALSE, status = 'DIJADWALKAN', batas_berat_bayar_gram = berat_perkiraan_gram, updated_at = CURRENT_TIMESTAMP
           WHERE id = ?`,
          [pesananId, sid]
        );
        const st = await db.queryOne<{ warga_id: string; berat_perkiraan_gram: number }>(
          `SELECT warga_id, berat_perkiraan_gram FROM setoran WHERE id = ?`,
          [sid]
        );
        if (st) {
          await kirimNotifikasi(
            st.warga_id,
            `Tawaran jemput ${Number(st.berat_perkiraan_gram) / 1000} kg kardus disetujui! Batas berat dibayar maks ${Number(st.berat_perkiraan_gram) / 1000} kg. Jadwal: Hari ini, 15.00–16.00.`,
            `/setoran/${sid}`
          );
        }
      }

      for (const c of cadangan) {
        await db.execute(`UPDATE setoran SET cadangan = TRUE WHERE id = ? AND status = 'DIAJUKAN'`, [c.setoran_id]);
      }

      await db.execute(`UPDATE pesanan_bahan SET status = 'MENGUMPULKAN', updated_at = CURRENT_TIMESTAMP WHERE id = ?`, [
        pesananId,
      ]);

      const existingPg = await db.queryOne<{ id: string }>(
        `SELECT id FROM pengantaran WHERE pesanan_id = ? AND status != 'CAIR' ORDER BY created_at DESC LIMIT 1`,
        [pesananId]
      );

      const allActiveIds = urutanRute.length > 0 ? urutanRute.map((u) => u.id) : setoranBaru;
      let pengantaranId: string;

      if (existingPg) {
        pengantaranId = existingPg.id;
        await db.execute(
          `UPDATE pengantaran SET urutan_setoran = ?, jarak_total_km = ?, berat_rencana_gram = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
          [JSON.stringify(allActiveIds), jarakKm, totalGram, pengantaranId]
        );
      } else {
        pengantaranId = generateId('PNG');
        await db.execute(
          `INSERT INTO pengantaran (id, pesanan_id, kurir_id, urutan_setoran, jarak_total_km, berat_rencana_gram, status)
           VALUES (?, ?, ?, ?, ?, ?, 'DITAWARKAN')`,
          [pengantaranId, pesananId, kurirId, JSON.stringify(allActiveIds), jarakKm, totalGram]
        );
      }

      await kirimNotifikasi(
        kurirId,
        `Tugas jemput baru (${allActiveIds.length} titik, ~${jarakKm} km) untuk pesanan ${pesananId}.`,
        '/kurir'
      );

      return res.json({
        ok: true,
        persetujuan_id: pst.id,
        keputusan: 'SETUJU',
        pesanan_id: pesananId,
        pengantaran_id: pengantaranId,
        setoran_dijadwalkan: allActiveIds,
        pesan: 'Rencana agen disetujui! Tawaran dikirim ke warga dan tugas dikirim ke kurir.',
      });
    }

    if (pst.jenis === 'UBAH_TENGGAT' || pst.jenis === 'PERLUAS_RADIUS' || pst.jenis === 'KIRIM_SEBAGIAN') {
      const pilihan = parsed.data.pilihan_pemulihan || pst.jenis;
      const pesananId = pst.objek_id;

      if (pilihan === 'UBAH_TENGGAT') {
        const tenggatBaru = String(isi.tenggat_baru || new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString());
        await db.execute(
          `UPDATE pesanan_bahan SET tenggat = ?, status = 'MENGUMPULKAN', updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
          [tenggatBaru, pesananId]
        );
        return res.json({
          ok: true,
          persetujuan_id: pst.id,
          keputusan: 'SETUJU',
          tindakan: 'UBAH_TENGGAT',
          tenggat_baru: tenggatBaru,
          pesan: 'Tenggat pesanan berhasil diperpanjang 1 hari tanpa tambahan ongkos.',
        });
      }

      if (pilihan === 'KIRIM_SEBAGIAN') {
        await db.execute(`UPDATE pesanan_bahan SET status = 'DIJEMPUT', updated_at = CURRENT_TIMESTAMP WHERE id = ?`, [
          pesananId,
        ]);
        return res.json({
          ok: true,
          persetujuan_id: pst.id,
          keputusan: 'SETUJU',
          tindakan: 'KIRIM_SEBAGIAN',
          pesan: 'Pengiriman sebagian disetujui. Pembayaran akan dihitung sesuai berat yang terkumpul dan sisanya dikembalikan.',
        });
      }

      const pilihanPerajin = (isi.pilihan_perajin as Record<string, Record<string, unknown>>) || {};
      const perluas = pilihanPerajin.perluas_radius || {};
      const calonLuar = (perluas.calon_luar_radius as Array<{ setoran_id: string }>) || [];
      if (calonLuar.length > 0) {
        await db.execute(
          `UPDATE setoran SET pesanan_id = ?, status = 'DIJADWALKAN', updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
          [pesananId, calonLuar[0].setoran_id]
        );
        await db.execute(`UPDATE pesanan_bahan SET status = 'MENGUMPULKAN', updated_at = CURRENT_TIMESTAMP WHERE id = ?`, [
          pesananId,
        ]);
      }
      return res.json({
        ok: true,
        persetujuan_id: pst.id,
        keputusan: 'SETUJU',
        tindakan: 'PERLUAS_RADIUS',
        pesan: 'Perluasan radius disetujui dan penyetor pengganti ditambahkan.',
      });
    }

    if (pst.jenis === 'PENCAIRAN_BAHAN' || pst.jenis === 'SENGKETA_BERAT') {
      const hasil = await cairkanPengantaranBahan(pst.objek_id);
      return res.json({ ok: true, persetujuan_id: pst.id, keputusan: 'SETUJU', ...hasil });
    }

    if (pst.jenis === 'PENCAIRAN_KARYA') {
      const hasil = await cairkanPesananKarya(pst.objek_id);
      return res.json({ ok: true, persetujuan_id: pst.id, keputusan: 'SETUJU', ...hasil });
    }

    if (pst.jenis === 'PENCAIRAN_PRELOVED') {
      const hasil = await cairkanPreloved(pst.objek_id);
      return res.json({ ok: true, persetujuan_id: pst.id, keputusan: 'SETUJU', ...hasil });
    }

    return res.json({ ok: true, persetujuan_id: pst.id, keputusan: 'SETUJU' });
  } catch (err) {
    next(err);
  }
});

export default router;
