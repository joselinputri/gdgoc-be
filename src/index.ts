import { env } from './config/env';
import { ensureInitialized } from './db/database';
import { resetAndSeedDatabase } from './db/seed';
import { createApp } from './app';

async function bootstrap() {
  const db = await ensureInitialized();

  const row = await db.queryOne<{ c: number }>(`SELECT COUNT(*) as c FROM pengguna`);
  if (Number(row?.c ?? 0) === 0) {
    const seeded = await resetAndSeedDatabase(db);
    console.log(`[LahirLagi] Database (${db.dialect}) kosong -> auto-seed demo selesai:`, seeded.ringkasan);
  }

  const app = createApp();
  app.listen(env.port, () => {
    console.log(`[LahirLagi Backend v3] Berjalan di http://localhost:${env.port}`);
    console.log(`[LahirLagi] Database: ${db.dialect.toUpperCase()} | DEMO_MODE=${env.demoMode ? '1 (Offline-safe)' : '0 (Live Gemini)'}`);
  });
}

bootstrap().catch((err) => {
  console.error('[LahirLagi] Gagal memulai server:', err);
  process.exit(1);
});
