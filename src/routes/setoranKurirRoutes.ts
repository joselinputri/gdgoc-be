import { Router } from 'express';
import { z } from 'zod';
import { getDb, parseJson } from '../db/database';
import { generateId, sha256Hash } from '../utils/geo';
import { BARANG_BAHAN_DITOLAK, cekFotoBarang, hitungKuotaTerbuka } from '../ai/aiHelpers';
import { hitungUangWarga } from '../services/pricingService';
import { jalankanSiklusAgen } from '../ai/orchestratorAgent';
import { kirimNotifikasi } from '../services/notificationService';
import { Mutu, Tarif } from '../types/domain';

const router = Router();

router.post('/setoran/cek-foto', async (req, res, next) => {
  try {
    const schema = z.object({
      keterangan: z.string().optional(),
      nama_file: z.string().optional(),
      image_base64: z.string().optional(),
      image_mime_type: z.string().optional(),
      jenis_hint: z.string().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ ok: false, kode: 'VALIDASI_GAGAL', error: parsed.error.flatten() });
    }

    const hasil = await cekFotoBarang({
      keterangan: parsed.data.keterangan,
      nama_file: parsed.data.nama_file,
      imageBase64: parsed.data.image_base64,
      imageMimeType: parsed.data.image_mime_type,
      jenis_hint: parsed.data.jenis_hint,
    });
    return res.json({ ok: true, ...hasil });
  } catch (err) {
    next(err);
  }
});

router.get('/setoran', async (req, res, next) => {
  try {
    const db = getDb();
    const isPrivileged = req.activeRole === 'OPERATOR' || req.activeRole === 'KURIR';
    const wargaId = req.query.warga_id as string | undefined;

    let sql = `SELECT s.*, u.nama as warga_nama, u.kecamatan, u.alamat_lengkap, u.lat, u.lon
               FROM setoran s JOIN pengguna u ON u.id = s.warga_id WHERE 1=1`;
    const params: unknown[] = [];

    if (wargaId) {
      sql += ` AND s.warga_id = ?`;
      params.push(wargaId);
    } else if (!isPrivileged && req.query.semua !== '1' && req.user) {
      sql += ` AND s.warga_id = ?`;
      params.push(req.user.id);
    }
    sql += ` ORDER BY s.created_at DESC`;

    const rows = await db.queryAll<Record<string, unknown>>(sql, params);
    res.json({
      ok: true,
      data: rows.map((r) => ({
        ...r,
        berat_perkiraan_kg: Number(r.berat_perkiraan_gram) / 1000,
        berat_timbang_kg: r.berat_timbang_gram ? Number(r.berat_timbang_gram) / 1000 : null,
        alamat_lengkap: isPrivileged || r.warga_id === req.user?.id ? r.alamat_lengkap : undefined,
      })),
    });
  } catch (err) {
    next(err);
  }
});

router.get('/setoran/:id', async (req, res, next) => {
  try {
    const db = getDb();
    const row = await db.queryOne<Record<string, unknown>>(
      `SELECT s.*, u.nama as warga_nama, u.kecamatan, u.alamat_lengkap, u.lat, u.lon
       FROM setoran s JOIN pengguna u ON u.id = s.warga_id
       WHERE s.id = ?`,
      [req.params.id]
    );
    if (!row) return res.status(404).json({ ok: false, kode: 'SETORAN_TIDAK_DITEMUKAN' });

    const isAllowedAddress =
      req.activeRole === 'OPERATOR' || req.activeRole === 'KURIR' || row.warga_id === req.user?.id;

    const tarif = (await db.queryOne<Tarif>(`SELECT * FROM tarif WHERE jenis = ?`, [row.jenis]))!;
    const beratAktif = Number(row.berat_timbang_gram ?? row.berat_perkiraan_gram);
    const estimasiUang = hitungUangWarga(beratAktif, Number(tarif.tarif_warga), row.mutu as Mutu);

    const karya = row.pesanan_id
      ? await db.queryOne<{ id: string; nama: string; kode_akta: string; merek: unknown }>(
          `SELECT id, nama, kode_akta, merek FROM karya WHERE sumber_pesanan_id = ? LIMIT 1`,
          [row.pesanan_id]
        )
      : undefined;

    const urutanStatus = ['DIAJUKAN', 'DITAWARI', 'DIJADWALKAN', 'DITIMBANG', 'DITERIMA', 'DIBAYAR'];
    const currentIdx = urutanStatus.indexOf(String(row.status));

    res.json({
      ok: true,
      data: {
        ...row,
        berat_perkiraan_kg: Number(row.berat_perkiraan_gram) / 1000,
        berat_timbang_kg: row.berat_timbang_gram ? Number(row.berat_timbang_gram) / 1000 : null,
        estimasi_uang: estimasiUang,
        alamat_lengkap: isAllowedAddress ? row.alamat_lengkap : undefined,
        jejak_status: urutanStatus.map((st, idx) => ({ status: st, selesai: currentIdx >= idx })),
        menjadi_produk: karya
          ? { karya_id: karya.id, nama: karya.nama, kode_akta: karya.kode_akta, tautan_akta: `/akta/${karya.kode_akta}` }
          : null,
      },
    });
  } catch (err) {
    next(err);
  }
});

const createSetoranSchema = z.object({
  warga_id: z.string().optional(),
  jenis: z.enum(['kardus', 'botol_pet', 'minyak_jelantah']),
  berat_perkiraan_kg: z.number().positive(),
  mutu: z.enum(['A', 'B', 'C']).default('A'),
  foto_url: z.string().default('/uploads/setoran-kamera.jpg'),
  foto_base64: z.string().optional(),
  jam_jemput: z.string().default('Hari ini, 15.00–16.00'),
  keterangan: z.string().optional(),
  masuk_ke_pesanan_aktif: z.boolean().default(true),
});

router.post('/setoran', async (req, res, next) => {
  try {
    const parsed = createSetoranSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ ok: false, kode: 'VALIDASI_GAGAL', error: parsed.error.flatten() });
    }

    const db = getDb();
    const data = parsed.data;
    const wargaId = data.warga_id || req.user?.id || 'USR-ANI';
    const tarif = (await db.queryOne<Tarif>(`SELECT * FROM tarif WHERE jenis = ?`, [data.jenis]))!;
    const beratGram = Math.round(data.berat_perkiraan_kg * 1000);

    if (beratGram < Number(tarif.min_setor_gram)) {
      return res.status(422).json({
        ok: false,
        kode: 'DI_BAWAH_MINIMAL_SETOR',
        pesan: `Minimal setor ${tarif.nama_tampil} adalah ${Number(tarif.min_setor_gram) / 1000} ${tarif.satuan}.`,
        minimal_kg: Number(tarif.min_setor_gram) / 1000,
      });
    }

    if (data.keterangan) {
      const low = data.keterangan.toLowerCase();
      for (const banned of BARANG_BAHAN_DITOLAK) {
        if (low.includes(banned)) {
          return res.status(422).json({
            ok: false,
            kode: 'BARANG_DITOLAK',
            pesan: `Barang berbahaya (${banned}) selalu ditolak sistem.`,
          });
        }
      }
    }

    const warga = await db.queryOne<{ transaksi_berhasil: number }>(
      `SELECT transaksi_berhasil FROM pengguna WHERE id = ?`,
      [wargaId]
    );
    if (warga && Number(warga.transaksi_berhasil) === 0) {
      if (beratGram > 10000) {
        return res.status(422).json({
          ok: false,
          kode: 'BATAS_AKUN_BARU',
          pesan: 'Akun baru dibatasi maksimal 10 kg sampai transaksi pertama berhasil.',
        });
      }
      const activeCount = await db.queryOne<{ c: number }>(
        `SELECT COUNT(*) as c FROM setoran WHERE warga_id = ? AND status IN ('DIAJUKAN', 'DITAWARI', 'DIJADWALKAN')`,
        [wargaId]
      );
      if (Number(activeCount?.c ?? 0) >= 1) {
        return res.status(422).json({
          ok: false,
          kode: 'BATAS_AKUN_BARU',
          pesan: 'Akun baru hanya boleh memiliki satu jemputan aktif sampai transaksi pertama berhasil.',
        });
      }
    }

    let fotoHash: string | null = null;
    if (data.foto_base64 && data.foto_base64.length > 20) {
      fotoHash = sha256Hash(data.foto_base64);
      const dup = await db.queryOne(`SELECT setoran_id FROM foto_hash WHERE hash = ?`, [fotoHash]);
      if (dup) {
        return res.status(422).json({
          ok: false,
          kode: 'FOTO_DUPLIKAT',
          pesan: 'Foto ini sudah pernah digunakan pada setoran sebelumnya. Ambil foto baru langsung dari kamera.',
        });
      }
    }

    const kuota = await hitungKuotaTerbuka(data.jenis);
    if (!kuota.tersedia) {
      return res.status(409).json({
        ok: false,
        kode: 'KUOTA_HABIS',
        pesan: `Kuota ${tarif.nama_tampil} sedang penuh. Gunakan fitur "Beri Tahu Saya" agar dikabari saat ada pesanan baru.`,
        tombol: 'Beri Tahu Saya',
      });
    }

    let targetPesananId: string | null = null;
    let initialStatus = 'DIAJUKAN';
    if (data.masuk_ke_pesanan_aktif && kuota.pesanan_terbuka_ids.length > 0) {
      targetPesananId = kuota.pesanan_terbuka_ids.includes('PB-002') ? 'PB-002' : kuota.pesanan_terbuka_ids[0];
      initialStatus = 'DIJADWALKAN';
    }

    const setoranId = generateId('ST');
    await db.execute(
      `INSERT INTO setoran (
        id, warga_id, pesanan_id, jenis, foto_url, foto_hash,
        berat_perkiraan_gram, batas_berat_bayar_gram, mutu, jam_jemput, status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [setoranId, wargaId, targetPesananId, data.jenis, data.foto_url, fotoHash, beratGram, beratGram, data.mutu, data.jam_jemput, initialStatus]
    );

    if (fotoHash) {
      await db.execute(`INSERT INTO foto_hash (hash, pengguna_id, setoran_id) VALUES (?, ?, ?)`, [
        fotoHash,
        wargaId,
        setoranId,
      ]);
    }

    const perkiraanUang = hitungUangWarga(beratGram, Number(tarif.tarif_warga), data.mutu);
    return res.status(201).json({
      ok: true,
      data: {
        id: setoranId,
        warga_id: wargaId,
        pesanan_id: targetPesananId,
        jenis: data.jenis,
        berat_perkiraan_kg: data.berat_perkiraan_kg,
        mutu: data.mutu,
        perkiraan_uang: perkiraanUang,
        jam_jemput: data.jam_jemput,
        status: initialStatus,
      },
    });
  } catch (err) {
    next(err);
  }
});

router.post('/setoran/:id/terima-tawaran', async (req, res, next) => {
  try {
    const db = getDb();
    const s = await db.queryOne<{ id: string }>(`SELECT id FROM setoran WHERE id = ?`, [req.params.id]);
    if (!s) return res.status(404).json({ ok: false, kode: 'SETORAN_TIDAK_DITEMUKAN' });

    await db.execute(`UPDATE setoran SET status = 'DIJADWALKAN', updated_at = CURRENT_TIMESTAMP WHERE id = ?`, [s.id]);
    return res.json({ ok: true, id: s.id, status: 'DIJADWALKAN' });
  } catch (err) {
    next(err);
  }
});

router.post('/setoran/:id/batal', async (req, res, next) => {
  try {
    const db = getDb();
    const s = await db.queryOne<{
      id: string;
      warga_id: string;
      warga_nama: string;
      pesanan_id: string | null;
      berat_perkiraan_gram: number;
    }>(
      `SELECT s.*, u.nama as warga_nama FROM setoran s JOIN pengguna u ON u.id = s.warga_id WHERE s.id = ?`,
      [req.params.id]
    );
    if (!s) return res.status(404).json({ ok: false, kode: 'SETORAN_TIDAK_DITEMUKAN' });

    await db.execute(`UPDATE setoran SET status = 'BATAL', updated_at = CURRENT_TIMESTAMP WHERE id = ?`, [s.id]);
    await db.execute(
      `UPDATE pengguna SET skor_keandalan = CASE WHEN skor_keandalan - 10 < 10 THEN 10 ELSE skor_keandalan - 10 END WHERE id = ?`,
      [s.warga_id]
    );

    if (s.pesanan_id) {
      const pg = await db.queryOne<{ id: string; urutan_setoran: unknown }>(
        `SELECT id, urutan_setoran FROM pengantaran WHERE pesanan_id = ? AND status != 'CAIR'`,
        [s.pesanan_id]
      );
      if (pg) {
        const updated = parseJson<string[]>(pg.urutan_setoran, []).filter((sid) => sid !== s.id);
        await db.execute(`UPDATE pengantaran SET urutan_setoran = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`, [
          JSON.stringify(updated),
          pg.id,
        ]);
      }

      const pemicu = `${s.warga_nama} membatalkan setoran ${Number(s.berat_perkiraan_gram) / 1000} kg`;
      const hasilAgen = await jalankanSiklusAgen(s.pesanan_id, pemicu);
      return res.json({ ok: true, setoran_id: s.id, status: 'BATAL', agen: hasilAgen });
    }

    return res.json({ ok: true, setoran_id: s.id, status: 'BATAL', agen: null });
  } catch (err) {
    next(err);
  }
});

const timbangSchema = z.object({
  berat_timbang_kg: z.number().positive(),
  mutu: z.enum(['A', 'B', 'C']),
  foto_timbangan_url: z.string().default('/uploads/timbangan-kurir.jpg'),
  otomatis_setuju_warga: z.boolean().optional(),
});

router.post('/setoran/:id/timbang', async (req, res, next) => {
  try {
    const parsed = timbangSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ ok: false, kode: 'VALIDASI_GAGAL', error: parsed.error.flatten() });
    }

    const db = getDb();
    const s = await db.queryOne<{ id: string; warga_id: string; jenis: string; berat_perkiraan_gram: number }>(
      `SELECT * FROM setoran WHERE id = ?`,
      [req.params.id]
    );
    if (!s) return res.status(404).json({ ok: false, kode: 'SETORAN_TIDAK_DITEMUKAN' });

    const { berat_timbang_kg, mutu, foto_timbangan_url, otomatis_setuju_warga } = parsed.data;
    const beratGram = Math.round(berat_timbang_kg * 1000);

    if (s.jenis === 'minyak_jelantah' && mutu === 'B') {
      return res.status(422).json({
        ok: false,
        kode: 'JELANTAH_TANPA_MUTU_B',
        pesan: 'Khusus minyak jelantah hanya ada Diterima (mutu A) atau Ditolak (mutu C), tidak ada mutu B.',
      });
    }

    if (mutu === 'C') {
      await db.execute(
        `UPDATE setoran SET berat_timbang_gram = ?, mutu = 'C', foto_timbangan_url = ?, status = 'DITOLAK', alasan_tolak = 'Mutu C ditolak kurir', updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
        [beratGram, foto_timbangan_url, s.id]
      );
      return res.json({
        ok: true,
        setoran_id: s.id,
        status: 'DITOLAK',
        uang_warga: 0,
        pesan: 'Barang bermutu C ditolak. Agen dapat mencari penyetor pengganti.',
      });
    }

    const tarif = (await db.queryOne<Tarif>(`SELECT * FROM tarif WHERE jenis = ?`, [s.jenis]))!;
    const uangWarga = hitungUangWarga(beratGram, Number(tarif.tarif_warga), mutu);
    const setujuFlag = Boolean(otomatis_setuju_warga);

    await db.execute(
      `UPDATE setoran
       SET berat_timbang_gram = ?, mutu = ?, foto_timbangan_url = ?, warga_setuju_berat = ?, status = 'DITIMBANG', updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      [beratGram, mutu, foto_timbangan_url, setujuFlag, s.id]
    );

    if (setujuFlag) {
      await db.execute(`UPDATE pengguna SET saldo_tertunda = saldo_tertunda + ? WHERE id = ?`, [uangWarga, s.warga_id]);
    } else {
      await kirimNotifikasi(
        s.warga_id,
        `Kurir menimbang ${berat_timbang_kg} kg (mutu ${mutu}), perkiraanmu ${Number(s.berat_perkiraan_gram) / 1000} kg. Nilai akhir Rp${uangWarga.toLocaleString('id-ID')}. Setujui berat ini?`,
        `/setoran/${s.id}`
      );
    }

    return res.json({
      ok: true,
      setoran_id: s.id,
      berat_timbang_kg,
      mutu,
      uang_warga: uangWarga,
      warga_setuju_berat: setujuFlag,
      status: 'DITIMBANG',
    });
  } catch (err) {
    next(err);
  }
});

router.post('/setoran/:id/setujui-berat', async (req, res, next) => {
  try {
    const db = getDb();
    const s = await db.queryOne<{
      id: string;
      warga_id: string;
      jenis: string;
      berat_timbang_gram: number | null;
      mutu: Mutu;
      warga_setuju_berat: boolean | number;
    }>(`SELECT * FROM setoran WHERE id = ?`, [req.params.id]);
    if (!s) return res.status(404).json({ ok: false, kode: 'SETORAN_TIDAK_DITEMUKAN' });

    const tarif = (await db.queryOne<Tarif>(`SELECT * FROM tarif WHERE jenis = ?`, [s.jenis]))!;
    const uangWarga = hitungUangWarga(Number(s.berat_timbang_gram ?? 0), Number(tarif.tarif_warga), s.mutu);

    if (!s.warga_setuju_berat) {
      await db.execute(`UPDATE setoran SET warga_setuju_berat = TRUE, updated_at = CURRENT_TIMESTAMP WHERE id = ?`, [s.id]);
      await db.execute(`UPDATE pengguna SET saldo_tertunda = saldo_tertunda + ? WHERE id = ?`, [uangWarga, s.warga_id]);
    }

    return res.json({ ok: true, setoran_id: s.id, uang_tertunda: uangWarga, status: 'DITIMBANG' });
  } catch (err) {
    next(err);
  }
});

router.post('/setoran/:id/tolak-kurir', async (req, res, next) => {
  try {
    const schema = z.object({ alasan: z.string().min(3), foto_url: z.string().optional() });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ ok: false, kode: 'VALIDASI_GAGAL' });

    const db = getDb();
    const s = await db.queryOne<{ id: string; pesanan_id: string | null }>(`SELECT id, pesanan_id FROM setoran WHERE id = ?`, [
      req.params.id,
    ]);
    if (!s) return res.status(404).json({ ok: false, kode: 'SETORAN_TIDAK_DITEMUKAN' });

    await db.execute(
      `UPDATE setoran SET status = 'DITOLAK', alasan_tolak = ?, foto_timbangan_url = COALESCE(?, foto_timbangan_url), updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
      [parsed.data.alasan, parsed.data.foto_url || null, s.id]
    );

    let agen = null;
    if (s.pesanan_id) {
      agen = await jalankanSiklusAgen(s.pesanan_id, `Barang setoran ${s.id} ditolak kurir: ${parsed.data.alasan}`);
    }
    return res.json({ ok: true, setoran_id: s.id, status: 'DITOLAK', agen });
  } catch (err) {
    next(err);
  }
});

router.get('/kurir/tugas', async (req, res, next) => {
  try {
    const db = getDb();
    const kurirId = (req.query.kurir_id as string) || req.user?.id || 'USR-SENO';

    const tasks = await db.queryAll<Record<string, unknown>>(
      `SELECT pg.*, p.jenis, p.jumlah_gram, p.tarif_kurir_terkunci,
              u.nama as pembeli_nama, u.alamat_lengkap as pembeli_alamat, u.lat as pembeli_lat, u.lon as pembeli_lon
       FROM pengantaran pg
       JOIN pesanan_bahan p ON p.id = pg.pesanan_id
       JOIN pengguna u ON u.id = p.pembeli_id
       WHERE pg.kurir_id = ?
       ORDER BY pg.created_at DESC`,
      [kurirId]
    );

    const enriched = [];
    for (const t of tasks) {
      const ids = parseJson<string[]>(t.urutan_setoran, []);
      const titik = [];
      for (const sid of ids) {
        const st = await db.queryOne<Record<string, unknown>>(
          `SELECT s.id, s.warga_id, s.berat_perkiraan_gram, s.berat_timbang_gram, s.mutu, s.status, s.jam_jemput,
                  u.nama as warga_nama, u.alamat_lengkap, u.kecamatan, u.lat, u.lon
           FROM setoran s JOIN pengguna u ON u.id = s.warga_id WHERE s.id = ?`,
          [sid]
        );
        if (st) titik.push(st);
      }
      enriched.push({
        ...t,
        urutan_setoran: ids,
        titik_jemput: titik,
        estimasi_upah: Math.round((Number(t.jumlah_gram) / 1000) * Number(t.tarif_kurir_terkunci)),
      });
    }

    res.json({ ok: true, data: enriched });
  } catch (err) {
    next(err);
  }
});

router.patch('/kurir/status', async (req, res, next) => {
  try {
    const schema = z.object({
      kurir_siap: z.boolean(),
      kendaraan: z.string().optional(),
      kapasitas_kg: z.number().positive().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ ok: false, kode: 'VALIDASI_GAGAL' });

    const db = getDb();
    const kurirId = req.user?.id || 'USR-SENO';
    await db.execute(
      `UPDATE pengguna SET kurir_siap = ?, kendaraan = COALESCE(?, kendaraan), kapasitas_gram = COALESCE(?, kapasitas_gram) WHERE id = ?`,
      [
        parsed.data.kurir_siap,
        parsed.data.kendaraan || null,
        parsed.data.kapasitas_kg ? Math.round(parsed.data.kapasitas_kg * 1000) : null,
        kurirId,
      ]
    );

    res.json({ ok: true, kurir_id: kurirId, kurir_siap: parsed.data.kurir_siap });
  } catch (err) {
    next(err);
  }
});

router.post('/pengantaran/:id/terima', async (req, res, next) => {
  try {
    const db = getDb();
    const pg = await db.queryOne<{ id: string; pesanan_id: string }>(`SELECT id, pesanan_id FROM pengantaran WHERE id = ?`, [
      req.params.id,
    ]);
    if (!pg) return res.status(404).json({ ok: false, kode: 'PENGANTARAN_TIDAK_DITEMUKAN' });

    await db.execute(`UPDATE pengantaran SET status = 'BERJALAN', updated_at = CURRENT_TIMESTAMP WHERE id = ?`, [pg.id]);
    await db.execute(`UPDATE pesanan_bahan SET status = 'DIJEMPUT', updated_at = CURRENT_TIMESTAMP WHERE id = ?`, [
      pg.pesanan_id,
    ]);
    res.json({ ok: true, id: pg.id, status: 'BERJALAN' });
  } catch (err) {
    next(err);
  }
});

router.post('/pengantaran/:id/tolak', async (req, res, next) => {
  try {
    const db = getDb();
    await db.execute(`UPDATE pengantaran SET status = 'DITAWARKAN', updated_at = CURRENT_TIMESTAMP WHERE id = ?`, [
      req.params.id,
    ]);
    res.json({ ok: true, id: req.params.id, pesan: 'Tugas ditolak kurir dan akan ditawarkan ke kurir lain.' });
  } catch (err) {
    next(err);
  }
});

export default router;
