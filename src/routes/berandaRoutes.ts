import { Router } from 'express';
import { z } from 'zod';
import { getDb, parseJson } from '../db/database';
import { getBerandaSaran, hitungKuotaTerbuka, prosesChatKeinginan } from '../ai/aiHelpers';
import { hitungKebutuhanBahanDariResep } from '../services/pricingService';
import { generateId } from '../utils/geo';
import { hashPassword, signAuthToken, verifyPassword } from '../utils/authToken';
import { JenisBahan, Peran, Resep, Tarif } from '../types/domain';

const router = Router();

// POST /api/auth/register — Daftar akun komersial (Email/No HP + Password ter-hash scrypt + JWT token)
router.post('/auth/register', async (req, res, next) => {
  try {
    const schema = z.object({
      nama: z.string().min(2),
      email: z.string().email().optional(),
      no_hp: z.string().min(8),
      password: z.string().min(6, 'Password minimal 6 karakter').default('lahirlagi123'),
      kecamatan: z.string().default('Rungkut'),
      alamat_lengkap: z.string().default('Surabaya, Jawa Timur'),
      lat: z.number().default(-7.3185),
      lon: z.number().default(112.782),
      daftar_kurir: z.boolean().default(false),
      kendaraan: z.string().optional(),
      kapasitas_kg: z.number().positive().optional(),
      saldo_simulasi: z.number().int().nonnegative().default(500000),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ ok: false, kode: 'VALIDASI_GAGAL', error: parsed.error.flatten() });

    const db = getDb();
    const d = parsed.data;
    const normalizedEmail = d.email ? d.email.trim().toLowerCase() : null;

    if (normalizedEmail) {
      const existingEmail = await db.queryOne(`SELECT id FROM pengguna WHERE LOWER(email) = ?`, [normalizedEmail]);
      if (existingEmail) {
        return res.status(409).json({ ok: false, kode: 'EMAIL_SUDAH_TERDAFTAR', pesan: 'Email sudah terdaftar.' });
      }
    }

    const existingHp = await db.queryOne(`SELECT id FROM pengguna WHERE no_hp = ?`, [d.no_hp]);
    if (existingHp) {
      return res.status(409).json({ ok: false, kode: 'NO_HP_SUDAH_TERDAFTAR', pesan: 'Nomor HP sudah terdaftar.' });
    }

    const id = generateId('USR');
    const passwordHash = hashPassword(d.password);
    // 1 akun terpadu (seperti Shopee) + opsional langsung jadi mitra kurir
    const kapabilitas: Peran[] = d.daftar_kurir
      ? ['WARGA', 'PERAJIN', 'PEMBELI_BAHAN', 'PEMBELI_KARYA', 'PRELOVED', 'KURIR']
      : ['WARGA', 'PERAJIN', 'PEMBELI_BAHAN', 'PEMBELI_KARYA', 'PRELOVED'];

    await db.execute(
      `INSERT INTO pengguna (
        id, nama, email, password_hash, peran, kecamatan, alamat_lengkap, no_hp, terverifikasi_hp,
        lat, lon, saldo_simulasi, saldo_tertunda, poin_total, kendaraan, kapasitas_gram, kurir_siap, skor_keandalan, transaksi_berhasil
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, TRUE, ?, ?, ?, 0, 0, ?, ?, ?, 100, 0)`,
      [
        id,
        d.nama,
        normalizedEmail,
        passwordHash,
        JSON.stringify(kapabilitas),
        d.kecamatan,
        d.alamat_lengkap,
        d.no_hp,
        d.lat,
        d.lon,
        d.saldo_simulasi,
        d.daftar_kurir ? d.kendaraan || 'Motor Box' : null,
        d.daftar_kurir ? Math.round((d.kapasitas_kg || 50) * 1000) : null,
        d.daftar_kurir,
      ]
    );

    const token = signAuthToken({ sub: id, nama: d.nama, email: normalizedEmail || undefined, peran: kapabilitas });

    return res.status(201).json({
      ok: true,
      token,
      data: {
        id,
        nama: d.nama,
        email: normalizedEmail,
        no_hp: d.no_hp,
        kecamatan: d.kecamatan,
        peran: kapabilitas,
        kurir_siap: d.daftar_kurir,
        saldo_simulasi: d.saldo_simulasi,
        mode_terpadu: true,
        pesan: 'Akun berhasil dibuat! Simpan token dan kirim di header Authorization: Bearer <token>.',
      },
    });
  } catch (err) {
    next(err);
  }
});

// POST /api/auth/login — Login komersial (Email/No HP + Password -> JWT Bearer token) + support 1-klik demo via user_id
router.post('/auth/login', async (req, res, next) => {
  try {
    const schema = z.object({
      identifier: z.string().optional(), // email atau no_hp
      email: z.string().optional(),
      no_hp: z.string().optional(),
      password: z.string().optional(),
      user_id: z.string().optional(), // opsional untuk tombol 1-klik Demo Login
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ ok: false, kode: 'VALIDASI_GAGAL', error: parsed.error.flatten() });
    }

    const { identifier, email, no_hp, password, user_id } = parsed.data;
    const lookup = (identifier || email || no_hp || '').trim();
    if (!lookup && !user_id) {
      return res.status(400).json({ ok: false, kode: 'VALIDASI_GAGAL', pesan: 'Masukkan email/no_hp dan password.' });
    }

    const db = getDb();
    let u: Record<string, unknown> | undefined;
    if (user_id) {
      u = await db.queryOne<Record<string, unknown>>(`SELECT * FROM pengguna WHERE id = ?`, [user_id]);
    } else if (lookup.includes('@')) {
      u = await db.queryOne<Record<string, unknown>>(`SELECT * FROM pengguna WHERE LOWER(email) = ?`, [lookup.toLowerCase()]);
    } else {
      u = await db.queryOne<Record<string, unknown>>(`SELECT * FROM pengguna WHERE no_hp = ? OR id = ?`, [lookup, lookup]);
    }

    if (!u) {
      return res.status(401).json({ ok: false, kode: 'KREDENSIAL_SALAH', pesan: 'Akun tidak ditemukan atau password salah.' });
    }

    // Verify password when logging in via email/no_hp (skip only for explicit 1-click demo user_id)
    if (!user_id) {
      const storedHash = String(u.password_hash || '');
      if (!password || !storedHash || !verifyPassword(password, storedHash)) {
        return res.status(401).json({ ok: false, kode: 'KREDENSIAL_SALAH', pesan: 'Email/No HP atau password salah.' });
      }
    }

    const roles = parseJson<Peran[]>(u.peran, ['WARGA']);
    const token = signAuthToken({
      sub: String(u.id),
      nama: String(u.nama),
      email: u.email ? String(u.email) : undefined,
      peran: roles,
    });

    const { password_hash: _hidden, ...safeUser } = u;

    return res.json({
      ok: true,
      token,
      data: {
        ...safeUser,
        peran: roles,
        saldo_simulasi: Number(u.saldo_simulasi),
        saldo_tertunda: Number(u.saldo_tertunda),
        poin_total: Number(u.poin_total),
        kurir_siap: Boolean(u.kurir_siap),
      },
    });
  } catch (err) {
    next(err);
  }
});

// GET /api/auth/me — Cek sesi pengguna aktif dari JWT Bearer token
router.get('/auth/me', (req, res) => {
  if (!req.user) {
    return res.status(401).json({ ok: false, kode: 'TIDAK_TERAUTENTIKASI' });
  }
  return res.json({
    ok: true,
    auth_method: req.authMethod || 'demo_header',
    data: { ...req.user, peran_aktif: req.activeRole || 'TERPADU' },
  });
});

router.get('/pengguna', async (_req, res, next) => {
  try {
    const db = getDb();
    const rows = await db.queryAll<Record<string, unknown>>(
      `SELECT id, nama, peran, kecamatan, lat, lon, saldo_simulasi, saldo_tertunda, poin_total,
              kendaraan, kapasitas_gram, kurir_siap, skor_keandalan, transaksi_berhasil
       FROM pengguna ORDER BY id ASC`
    );
    const data = rows.map((r) => ({
      ...r,
      peran: parseJson<Peran[]>(r.peran, ['WARGA']),
      saldo_simulasi: Number(r.saldo_simulasi),
      saldo_tertunda: Number(r.saldo_tertunda),
      poin_total: Number(r.poin_total),
      kurir_siap: Boolean(r.kurir_siap),
    }));
    res.json({ ok: true, data });
  } catch (err) {
    next(err);
  }
});

router.get('/pengguna/me', (req, res) => {
  if (!req.user) {
    return res.status(404).json({ ok: false, kode: 'PENGGUNA_TIDAK_DITEMUKAN' });
  }
  return res.json({ ok: true, data: { ...req.user, peran_aktif: req.activeRole } });
});

router.get('/tarif', async (_req, res, next) => {
  try {
    const db = getDb();
    const rows = await db.queryAll<Omit<Tarif, 'harga_grosir'>>(`SELECT * FROM tarif`);
    const data = rows.map((t) => ({
      ...t,
      harga_grosir: Number(t.tarif_warga) + Number(t.tarif_kurir) + Number(t.tarif_app),
      min_beli_kg: Number(t.min_beli_gram) / 1000,
      kelipatan_kg: Number(t.kelipatan_gram) / 1000,
      min_setor_kg: Number(t.min_setor_gram) / 1000,
    }));
    res.json({ ok: true, data });
  } catch (err) {
    next(err);
  }
});

router.get('/resep', async (_req, res, next) => {
  try {
    const db = getDb();
    const rows = await db.queryAll<Record<string, unknown>>(`SELECT * FROM resep`);
    res.json({ ok: true, data: rows.map((r) => ({ ...r, sudah_diuji: Boolean(r.sudah_diuji) })) });
  } catch (err) {
    next(err);
  }
});

router.get('/beranda', async (req, res) => {
  try {
    const userId = req.user?.id || 'USR-ANI';
    // Pass req.activeRole (undefined in unified Shopee-like mode, or explicit role if requested)
    const saran = await getBerandaSaran(userId, req.activeRole);
    res.json({ ok: true, ...saran });
  } catch (err) {
    res.status(404).json({ ok: false, kode: 'PENGGUNA_TIDAK_DITEMUKAN', pesan: String(err) });
  }
});

const chatSchema = z.object({
  pesan: z.string().min(1, 'Pesan tidak boleh kosong'),
  peran: z.string().optional(),
});

async function handleChat(req: import('express').Request, res: import('express').Response, next: import('express').NextFunction) {
  try {
    const parsed = chatSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ ok: false, kode: 'VALIDASI_GAGAL', error: parsed.error.flatten() });
    }
    const userId = req.user?.id || 'USR-ANI';
    const peran = ((parsed.data.peran || req.activeRole || 'WARGA').toUpperCase()) as Peran;
    const hasil = await prosesChatKeinginan(userId, peran, parsed.data.pesan);
    return res.json({ ok: true, ...hasil });
  } catch (err) {
    next(err);
  }
}

router.post('/keinginan', handleChat);
router.post('/chat', handleChat);

router.get('/kuota', async (req, res, next) => {
  try {
    const jenisParam = String(req.query.jenis || '').toLowerCase();
    if (jenisParam && ['kardus', 'botol_pet', 'minyak_jelantah'].includes(jenisParam)) {
      const kuota = await hitungKuotaTerbuka(jenisParam as JenisBahan);
      return res.json({ ok: true, ...kuota });
    }

    return res.json({
      ok: true,
      data: {
        kardus: await hitungKuotaTerbuka('kardus'),
        botol_pet: await hitungKuotaTerbuka('botol_pet'),
        minyak_jelantah: await hitungKuotaTerbuka('minyak_jelantah'),
      },
    });
  } catch (err) {
    next(err);
  }
});

router.post('/kuota/beri-tahu-saya', async (req, res, next) => {
  try {
    const schema = z.object({ jenis: z.enum(['kardus', 'botol_pet', 'minyak_jelantah']) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ ok: false, kode: 'VALIDASI_GAGAL' });

    const db = getDb();
    const id = generateId('ANT');
    await db.execute(`INSERT INTO antrean_kuota (id, warga_id, jenis) VALUES (?, ?, ?)`, [
      id,
      req.user?.id || 'USR-ANI',
      parsed.data.jenis,
    ]);
    return res.status(201).json({
      ok: true,
      id,
      pesan: `Kami akan memberi tahu kamu segera setelah ada kuota baru untuk ${parsed.data.jenis.replace('_', ' ')}.`,
    });
  } catch (err) {
    next(err);
  }
});

const rekomendasiSchema = z.object({
  teks: z.string().optional(),
  produk: z.string().optional(),
  jumlah: z.number().int().positive().optional(),
  jenis_bahan: z.enum(['kardus', 'botol_pet', 'minyak_jelantah']).optional(),
  berat_bahan_kg: z.number().positive().optional(),
  kebutuhan_per_buah_gram: z.number().positive().optional(),
});

router.post('/bahan/rekomendasi', async (req, res, next) => {
  try {
    const parsed = rekomendasiSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ ok: false, kode: 'VALIDASI_GAGAL', error: parsed.error.flatten() });
    }

    const db = getDb();
    const { teks, produk, jumlah, jenis_bahan, berat_bahan_kg, kebutuhan_per_buah_gram } = parsed.data;
    const resepRows = await db.queryAll<Omit<Resep, 'sudah_diuji'> & { sudah_diuji: boolean | number }>(`SELECT * FROM resep`);

    const lowerTeks = (teks || '').toLowerCase();
    const punyaBahanMatch = lowerTeks.match(/punya\s+(\d+(?:[.,]\d+)?)\s*(kg|liter)\s*(kardus|botol\s*pet|pet|jelantah)/i);

    if (jenis_bahan && berat_bahan_kg) {
      const cocok = resepRows.filter((r) => r.jenis_bahan === jenis_bahan);
      const rekomendasiProduk = cocok.map((r) => {
        const efektifGram = (berat_bahan_kg * 1000) / (1 + Number(r.cadangan_persen) / 100);
        return {
          produk: r.produk,
          estimasi_hasil_buah: Math.floor(efektifGram / Number(r.kebutuhan_per_buah_gram)),
          kebutuhan_per_buah_gram: Number(r.kebutuhan_per_buah_gram),
          cadangan_persen: Number(r.cadangan_persen),
          peringatan_keamanan: r.peringatan_keamanan,
        };
      });
      return res.json({ ok: true, arah: 'BAHAN_KE_PRODUK', jenis_bahan, berat_bahan_kg, rekomendasi_produk: rekomendasiProduk });
    } else if (punyaBahanMatch) {
      const berat = parseFloat(punyaBahanMatch[1].replace(',', '.'));
      const rawJenis = punyaBahanMatch[3].toLowerCase();
      const mappedJenis: JenisBahan = rawJenis.includes('jelantah')
        ? 'minyak_jelantah'
        : rawJenis.includes('pet')
        ? 'botol_pet'
        : 'kardus';
      const cocok = resepRows.filter((r) => r.jenis_bahan === mappedJenis);
      const rekomendasiProduk = cocok.map((r) => {
        const efektifGram = (berat * 1000) / (1 + Number(r.cadangan_persen) / 100);
        return {
          produk: r.produk,
          estimasi_hasil_buah: Math.floor(efektifGram / Number(r.kebutuhan_per_buah_gram)),
          kebutuhan_per_buah_gram: Number(r.kebutuhan_per_buah_gram),
          cadangan_persen: Number(r.cadangan_persen),
          peringatan_keamanan: r.peringatan_keamanan,
        };
      });
      return res.json({ ok: true, arah: 'BAHAN_KE_PRODUK', jenis_bahan: mappedJenis, berat_bahan_kg: berat, rekomendasi_produk: rekomendasiProduk });
    }

    let targetJumlah = jumlah || 50;
    let targetProduk = produk || '';
    if (teks) {
      const qtyMatch = teks.match(/(\d+)/);
      if (qtyMatch) targetJumlah = parseInt(qtyMatch[1], 10);
      targetProduk = teks.replace(/\d+/g, '').trim();
    }

    const normalizedQuery = targetProduk.toLowerCase();
    const matched = resepRows.find((r) => {
      const words = r.produk.toLowerCase().split(/\s+/);
      return normalizedQuery.includes(r.produk.toLowerCase()) || words.some((w) => w.length > 3 && normalizedQuery.includes(w));
    });

    if (matched) {
      const tarif = (await db.queryOne<Tarif>(`SELECT * FROM tarif WHERE jenis = ?`, [matched.jenis_bahan]))!;
      const hasil = hitungKebutuhanBahanDariResep(
        { ...matched, sudah_diuji: Boolean(matched.sudah_diuji) },
        targetJumlah,
        tarif
      );

      const countRow = await db.queryOne<{ c: number }>(
        `SELECT COUNT(*) as c FROM setoran
         WHERE jenis = ? AND status = 'DIAJUKAN' AND mutu IN ('A', 'B') AND berat_perkiraan_gram >= ?`,
        [matched.jenis_bahan, Number(tarif.min_setor_gram)]
      );

      return res.json({
        ok: true,
        arah: 'PRODUK_KE_BAHAN',
        ...hasil,
        butuh_pelatihan_jelantah:
          matched.jenis_bahan === 'minyak_jelantah' ? !req.user?.perajin_terlatih_jelantah : false,
        setoran_cocok_sekitar: Number(countRow?.c ?? 0),
        tombol_pesan: {
          jenis: matched.jenis_bahan,
          jumlah_kg: hasil.dipesan_kg,
          mutu_min: 'B',
          perkiraan_biaya: hasil.rincian_biaya.total_biaya,
        },
      });
    }

    const fallbackTarif = (await db.queryOne<Tarif>(`SELECT * FROM tarif WHERE jenis = 'kardus'`))!;
    const estPerBuah = kebutuhan_per_buah_gram || 500;
    const hasilPerkiraan = hitungKebutuhanBahanDariResep(
      {
        id: 'CUSTOM',
        produk: targetProduk || 'Produk Kustom',
        jenis_bahan: 'kardus',
        kebutuhan_per_buah_gram: estPerBuah,
        cadangan_persen: 20,
        sudah_diuji: false,
      },
      targetJumlah,
      fallbackTarif
    );

    return res.json({
      ok: true,
      arah: 'PRODUK_KE_BAHAN',
      label: 'perkiraan, belum diuji',
      pesan: 'Produk belum ada di tabel resep. Silakan sesuaikan kebutuhan gram per buah sebelum memesan.',
      ...hasilPerkiraan,
    });
  } catch (err) {
    next(err);
  }
});

export default router;
