import { Request, Response, NextFunction } from 'express';
import { ensureInitialized, parseJson } from '../db/database';
import { verifyAuthToken } from '../utils/authToken';
import { Pengguna, Peran } from '../types/domain';

declare global {
  namespace Express {
    interface Request {
      user?: Pengguna;
      /**
       * Optional explicit role filter (e.g. if FE sends x-role for demo/operator view).
       * Undefined in normal unified single-account mode (Shopee-style: 1 account can do everything!).
       */
      activeRole?: Peran;
      authMethod?: 'jwt' | 'demo_header' | 'default_demo';
    }
  }
}

export async function attachDemoUser(req: Request, _res: Response, next: NextFunction): Promise<void> {
  try {
    const db = await ensureInitialized();

    // 1. Commercial Auth: Check Authorization: Bearer <jwt> first!
    let userId: string | null = null;
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      const token = authHeader.slice(7).trim();
      const payload = verifyAuthToken(token);
      if (payload?.sub) {
        userId = payload.sub;
        req.authMethod = 'jwt';
      }
    }

    // 2. Fallback for demo/smoke test: x-user-id header or query param
    if (!userId) {
      const headerUid = (req.headers['x-user-id'] as string) || (req.query.user_id as string);
      if (headerUid) {
        userId = headerUid;
        req.authMethod = 'demo_header';
      } else {
        userId = 'USR-ANI';
        req.authMethod = 'default_demo';
      }
    }

    const rawRole = ((req.headers['x-role'] as string) || (req.query.peran as string) || '').trim().toUpperCase();

    const row = await db.queryOne<
      Omit<Pengguna, 'peran' | 'terverifikasi_hp' | 'kurir_siap' | 'perajin_terlatih_jelantah'> & {
        peran: unknown;
        terverifikasi_hp: boolean | number;
        kurir_siap: boolean | number;
        perajin_terlatih_jelantah: boolean | number;
      }
    >(
      `SELECT id, nama, email, peran, kecamatan, alamat_lengkap, no_hp, terverifikasi_hp,
              lat, lon, saldo_simulasi, saldo_tertunda, poin_total,
              kendaraan, kapasitas_gram, kurir_siap, skor_keandalan, transaksi_berhasil,
              perajin_terlatih_jelantah, created_at
       FROM pengguna WHERE id = ?`,
      [userId]
    );

    if (row) {
      const parsedRoles = parseJson<Peran[]>(row.peran, ['WARGA']);
      req.user = {
        ...row,
        saldo_simulasi: Number(row.saldo_simulasi),
        saldo_tertunda: Number(row.saldo_tertunda),
        poin_total: Number(row.poin_total),
        peran: parsedRoles,
        terverifikasi_hp: Boolean(row.terverifikasi_hp),
        kurir_siap: Boolean(row.kurir_siap),
        perajin_terlatih_jelantah: Boolean(row.perajin_terlatih_jelantah),
      };
      if (rawRole) {
        req.activeRole = rawRole as Peran;
      } else if (parsedRoles.length === 1 && parsedRoles[0] === 'OPERATOR') {
        req.activeRole = 'OPERATOR';
      } else if (parsedRoles.length === 1 && parsedRoles[0] === 'KURIR') {
        req.activeRole = 'KURIR';
      } else {
        req.activeRole = undefined;
      }
    }

    next();
  } catch (err) {
    next(err);
  }
}
