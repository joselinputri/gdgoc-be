import { Router } from 'express';
import multer from 'multer';
import fs from 'fs';
import path from 'path';
import { z } from 'zod';
import { getDb, parseJson } from '../db/database';
import { env } from '../config/env';
import { generateId, hitungJarakKm, sha256Hash } from '../utils/geo';

const router = Router();

export const INDONESIA_BOUNDS: [[number, number], [number, number]] = [
  [-11.0, 95.0],
  [6.1, 141.0],
];

export const PRESET_KOTA_INDONESIA = [
  { kode: 'surabaya', nama: 'Surabaya (Rungkut — Area Demo Default)', lat: -7.3205, lon: 112.78, zoom: 13 },
  { kode: 'bogor', nama: 'Bogor (IPB Dramaga)', lat: -6.5569, lon: 106.7263, zoom: 13 },
  { kode: 'jakarta', nama: 'Jakarta Selatan', lat: -6.2615, lon: 106.8106, zoom: 12 },
  { kode: 'bandung', nama: 'Bandung', lat: -6.9175, lon: 107.6191, zoom: 13 },
  { kode: 'yogyakarta', nama: 'Yogyakarta', lat: -7.7956, lon: 110.3695, zoom: 13 },
  { kode: 'semarang', nama: 'Semarang', lat: -6.9667, lon: 110.4167, zoom: 13 },
  { kode: 'denpasar', nama: 'Denpasar, Bali', lat: -8.6705, lon: 115.2126, zoom: 13 },
  { kode: 'makassar', nama: 'Makassar', lat: -5.1477, lon: 119.4327, zoom: 13 },
  { kode: 'medan', nama: 'Medan', lat: 3.5952, lon: 98.6722, zoom: 13 },
];

router.get('/peta/config', (_req, res) => {
  res.json({
    ok: true,
    provider: 'OpenStreetMap (Leaflet)',
    butuh_api_key: false,
    tile_url: 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',
    attribution: '&copy; OpenStreetMap contributors',
    indonesia_bounds: INDONESIA_BOUNDS,
    min_zoom: 5,
    max_zoom: 18,
    default_center: PRESET_KOTA_INDONESIA[0],
    preset_kota_indonesia: PRESET_KOTA_INDONESIA,
  });
});

router.get('/peta/pesanan/:id', async (req, res, next) => {
  try {
    const db = getDb();
    const pesananId = req.params.id;
    const pesanan = await db.queryOne<{
      id: string;
      jenis: string;
      jumlah_gram: number;
      status: string;
      pembeli_id: string;
      pembeli_nama: string;
      pembeli_kecamatan: string;
      pembeli_lat: number;
      pembeli_lon: number;
    }>(
      `SELECT p.*, u.nama as pembeli_nama, u.kecamatan as pembeli_kecamatan, u.lat as pembeli_lat, u.lon as pembeli_lon
       FROM pesanan_bahan p JOIN pengguna u ON u.id = p.pembeli_id
       WHERE p.id = ?`,
      [pesananId]
    );
    if (!pesanan) return res.status(404).json({ ok: false, kode: 'PESANAN_TIDAK_DITEMUKAN' });

    const isPrivileged = req.activeRole === 'OPERATOR' || req.activeRole === 'KURIR';

    const semuaSetoran = await db.queryAll<{
      id: string;
      warga_id: string;
      pesanan_id: string | null;
      berat_perkiraan_gram: number;
      berat_timbang_gram: number | null;
      mutu: string;
      status: string;
      cadangan: boolean | number;
      warga_nama: string;
      kecamatan: string;
      alamat_lengkap: string;
      lat: number;
      lon: number;
    }>(
      `SELECT s.id, s.warga_id, s.pesanan_id, s.berat_perkiraan_gram, s.berat_timbang_gram, s.mutu, s.status, s.cadangan,
              u.nama as warga_nama, u.kecamatan, u.alamat_lengkap, u.lat, u.lon
       FROM setoran s JOIN pengguna u ON u.id = s.warga_id
       WHERE s.pesanan_id = ? OR (s.pesanan_id IS NULL AND s.jenis = ?)`,
      [pesananId, pesanan.jenis]
    );

    const pengantaran = await db.queryOne<{
      id: string;
      kurir_id: string;
      kurir_nama: string;
      kurir_lat: number;
      kurir_lon: number;
      kendaraan: string;
      urutan_setoran: unknown;
      jarak_total_km: number;
      status: string;
    }>(
      `SELECT pg.*, u.nama as kurir_nama, u.lat as kurir_lat, u.lon as kurir_lon, u.kendaraan
       FROM pengantaran pg JOIN pengguna u ON u.id = pg.kurir_id
       WHERE pg.pesanan_id = ? ORDER BY pg.created_at DESC LIMIT 1`,
      [pesananId]
    );

    const urutanIds = pengantaran ? parseJson<string[]>(pengantaran.urutan_setoran, []) : [];
    const pLat = Number(pesanan.pembeli_lat);
    const pLon = Number(pesanan.pembeli_lon);

    const markersPenyetor = semuaSetoran.map((s) => {
      const jarakKm = hitungJarakKm(pLat, pLon, Number(s.lat), Number(s.lon));
      let kategoriPeta: 'DIPILIH' | 'BATAL' | 'CADANGAN' | 'GUGUR' | 'TERSEDIA' = 'TERSEDIA';

      if (s.status === 'BATAL') kategoriPeta = 'BATAL';
      else if (s.pesanan_id === pesananId) kategoriPeta = 'DIPILIH';
      else if (s.cadangan) kategoriPeta = 'CADANGAN';
      else if (Number(s.berat_perkiraan_gram) < 2000 || jarakKm > 5 || s.mutu === 'C') kategoriPeta = 'GUGUR';

      return {
        setoran_id: s.id,
        warga_nama: s.warga_nama,
        kecamatan: s.kecamatan,
        alamat_lengkap: isPrivileged ? s.alamat_lengkap : undefined,
        lat: Number(s.lat),
        lon: Number(s.lon),
        jarak_km: jarakKm,
        berat_kg: Number(s.berat_timbang_gram ?? s.berat_perkiraan_gram) / 1000,
        mutu: s.mutu,
        status: s.status,
        kategori_peta: kategoriPeta,
        urutan_rute: urutanIds.indexOf(s.id) >= 0 ? urutanIds.indexOf(s.id) + 1 : null,
      };
    });

    const polylineRute: Array<[number, number]> = [];
    if (pengantaran) polylineRute.push([Number(pengantaran.kurir_lat), Number(pengantaran.kurir_lon)]);
    for (const sid of urutanIds) {
      const found = semuaSetoran.find((s) => s.id === sid);
      if (found) polylineRute.push([Number(found.lat), Number(found.lon)]);
    }
    if (polylineRute.length > 0) polylineRute.push([pLat, pLon]);

    return res.json({
      ok: true,
      pesanan_id: pesanan.id,
      indonesia_bounds: INDONESIA_BOUNDS,
      center: { lat: pLat, lon: pLon, zoom: 13 },
      radius_pencarian_meter: 5000,
      pembeli: { id: pesanan.pembeli_id, nama: pesanan.pembeli_nama, kecamatan: pesanan.pembeli_kecamatan, lat: pLat, lon: pLon },
      kurir: pengantaran
        ? {
            id: pengantaran.kurir_id,
            nama: pengantaran.kurir_nama,
            kendaraan: pengantaran.kendaraan,
            lat: Number(pengantaran.kurir_lat),
            lon: Number(pengantaran.kurir_lon),
            jarak_total_km: Number(pengantaran.jarak_total_km),
            status: pengantaran.status,
          }
        : null,
      markers_penyetor: markersPenyetor,
      polyline_rute: polylineRute,
    });
  } catch (err) {
    next(err);
  }
});

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (file.mimetype.startsWith('image/')) cb(null, true);
    else cb(new Error('HANYA_FILE_GAMBAR'));
  },
});

router.post('/upload', upload.single('file'), async (req, res, next) => {
  try {
    if (!req.file) return res.status(400).json({ ok: false, kode: 'FILE_WAJIB_DIUNGGAH' });

    const ext = path.extname(req.file.originalname || '.jpg') || '.jpg';
    const fileName = `${generateId('IMG')}${ext}`;
    const hash = sha256Hash(req.file.buffer);

    const db = getDb();
    const dup = await db.queryOne(`SELECT setoran_id FROM foto_hash WHERE hash = ?`, [hash]);
    if (dup) {
      return res.status(422).json({
        ok: false,
        kode: 'FOTO_DUPLIKAT',
        pesan: 'Foto ini sudah pernah diunggah sebelumnya. Gunakan foto asli baru dari kamera.',
      });
    }

    if (env.supabaseUrl && env.supabaseServiceRoleKey) {
      try {
        const storageUrl = `${env.supabaseUrl.replace(/\/$/, '')}/storage/v1/object/${env.supabaseBucket}/${fileName}`;
        const uploadRes = await fetch(storageUrl, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${env.supabaseServiceRoleKey}`,
            'Content-Type': req.file.mimetype,
            'x-upsert': 'true',
          },
          body: new Uint8Array(req.file.buffer),
        });

        if (uploadRes.ok) {
          const publicUrl = `${env.supabaseUrl.replace(/\/$/, '')}/storage/v1/object/public/${env.supabaseBucket}/${fileName}`;
          return res.status(201).json({
            ok: true,
            penyimpanan: 'supabase_storage',
            url: publicUrl,
            hash,
            mime_type: req.file.mimetype,
          });
        }
      } catch {
        // fallback to local/base64
      }
    }

    // On Vercel serverless (read-only filesystem), return data URL fallback if Supabase Storage not configured
    if (process.env.VERCEL === '1') {
      const dataUrl = `data:${req.file.mimetype};base64,${req.file.buffer.toString('base64')}`;
      return res.status(201).json({ ok: true, penyimpanan: 'inline_serverless', url: dataUrl, hash, mime_type: req.file.mimetype });
    }

    const uploadDir = path.resolve(process.cwd(), 'uploads');
    if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir, { recursive: true });
    fs.writeFileSync(path.join(uploadDir, fileName), req.file.buffer);

    return res.status(201).json({ ok: true, penyimpanan: 'lokal', url: `/uploads/${fileName}`, hash, mime_type: req.file.mimetype });
  } catch (err) {
    next(err);
  }
});

router.post('/notifikasi/fcm-token', async (req, res, next) => {
  try {
    const schema = z.object({
      token: z.string().min(10),
      platform: z.enum(['web', 'android', 'ios']).default('web'),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ ok: false, kode: 'VALIDASI_GAGAL' });

    const db = getDb();
    const userId = req.user?.id || 'USR-ANI';
    await db.execute(
      `INSERT INTO fcm_tokens (token, pengguna_id, platform)
       VALUES (?, ?, ?)
       ON CONFLICT (token) DO UPDATE SET pengguna_id = excluded.pengguna_id, platform = excluded.platform, waktu = CURRENT_TIMESTAMP`,
      [parsed.data.token, userId, parsed.data.platform]
    );

    return res.status(201).json({
      ok: true,
      pengguna_id: userId,
      platform: parsed.data.platform,
      pesan: 'Token Firebase Push Notification berhasil disimpan.',
    });
  } catch (err) {
    next(err);
  }
});

export default router;
