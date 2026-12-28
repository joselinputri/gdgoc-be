import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import path from 'path';
import { env } from './config/env';
import { getDb } from './db/database';
import { attachDemoUser } from './middleware/auth';
import berandaRoutes from './routes/berandaRoutes';
import pesananBahanRoutes from './routes/pesananBahanRoutes';
import setoranKurirRoutes from './routes/setoranKurirRoutes';
import agenPersetujuanRoutes from './routes/agenPersetujuanRoutes';
import karyaPrelovedRoutes from './routes/karyaPrelovedRoutes';
import ekstraDemoRoutes from './routes/ekstraDemoRoutes';
import petaUploadRoutes from './routes/petaUploadRoutes';

export function createApp() {
  const app = express();

  app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
  app.use(
    cors({
      origin: env.corsOrigin === '*' ? true : env.corsOrigin.split(','),
      credentials: true,
    })
  );
  app.use(express.json({ limit: '10mb' }));
  app.use(express.urlencoded({ extended: true, limit: '10mb' }));

  if (env.nodeEnv !== 'test') {
    app.use(morgan('dev'));
  }

  // Static uploads folder
  app.use('/uploads', express.static(path.resolve(process.cwd(), 'uploads')));

  // Attach demo user & active role from x-user-id / x-role headers
  app.use('/api', attachDemoUser);

  // Health & API discovery
  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      service: 'LahirLagi Backend API v3',
      status: 'SEHAT',
      database: getDb().dialect,
      demo_mode: env.demoMode,
      timestamp: new Date().toISOString(),
    });
  });

  app.get('/api', (_req, res) => {
    res.json({
      ok: true,
      nama: 'LahirLagi API v3 (GDGoC Tech League 2026)',
      endpoints: {
        beranda: 'GET /api/beranda',
        chat: 'POST /api/chat | POST /api/keinginan',
        rekomendasi_bahan: 'POST /api/bahan/rekomendasi',
        kuota: 'GET /api/kuota?jenis=kardus',
        pesanan_bahan: 'GET/POST /api/pesanan-bahan',
        tahan_dana: 'POST /api/pesanan-bahan/:id/tahan-dana',
        terima_barang: 'POST /api/pesanan-bahan/:id/terima',
        setoran: 'GET/POST /api/setoran',
        cek_foto: 'POST /api/setoran/cek-foto',
        batal_setoran: 'POST /api/setoran/:id/batal',
        timbang_setoran: 'POST /api/setoran/:id/timbang',
        agen: 'POST /api/agen/:pesananId/jalan',
        persetujuan: 'GET/POST /api/persetujuan/:id',
        kurir: 'GET /api/kurir/tugas',
        karya: 'GET/POST /api/karya',
        branding: 'POST /api/karya/:id/merek',
        sales: 'POST /api/karya/:id/sales',
        pesanan_karya: 'POST /api/pesanan-karya',
        preloved: 'GET/POST /api/preloved',
        beli_preloved: 'POST /api/preloved/:id/beli',
        akta: 'GET /api/akta/:kode',
        saldo: 'GET /api/saldo',
        peringkat_daerah: 'GET /api/peringkat-daerah',
        notifikasi: 'GET /api/notifikasi | GET /api/notifikasi/stream (SSE)',
        peta_indonesia: 'GET /api/peta/config | GET /api/peta/pesanan/:id',
        upload_foto: 'POST /api/upload',
        demo_reset: 'POST /api/demo/reset',
      },
    });
  });

  // Mount feature routers
  app.use('/api', berandaRoutes);
  app.use('/api', pesananBahanRoutes);
  app.use('/api', setoranKurirRoutes);
  app.use('/api', agenPersetujuanRoutes);
  app.use('/api', karyaPrelovedRoutes);
  app.use('/api', ekstraDemoRoutes);
  app.use('/api', petaUploadRoutes);

  // 404 handler
  app.use((_req, res) => {
    res.status(404).json({ ok: false, kode: 'ENDPOINT_TIDAK_DITEMUKAN' });
  });

  // Centralized error handler
  app.use(
    (err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      if (env.nodeEnv !== 'test') {
        console.error('[LahirLagi Error]', err);
      }
      res.status(500).json({
        ok: false,
        kode: 'KESALAHAN_SERVER',
        pesan: err.message || 'Terjadi kesalahan internal server.',
      });
    }
  );

  return app;
}
