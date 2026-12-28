import type { Request, Response } from 'express';
import { createApp } from '../src/app';
import { ensureInitialized } from '../src/db/database';
import { resetAndSeedDatabase } from '../src/db/seed';

const app = createApp();
let readyPromise: Promise<void> | null = null;

async function ensureReady(): Promise<void> {
  if (!readyPromise) {
    readyPromise = (async () => {
      const db = await ensureInitialized();
      const row = await db.queryOne<{ c: number }>(`SELECT COUNT(*) as c FROM pengguna`);
      if (Number(row?.c ?? 0) === 0) {
        await resetAndSeedDatabase(db);
      }
    })();
  }
  return readyPromise;
}

export default async function handler(req: Request, res: Response) {
  await ensureReady();
  return app(req, res);
}
