import fs from 'fs';
import path from 'path';
import { Pool, PoolClient, types as pgTypes } from 'pg';
import { env } from '../config/env';

// Parse PostgreSQL BIGINT (OID 20) as JS integer (safe for Rupiah & grams up to 9e15)
pgTypes.setTypeParser(20, (val: string) => parseInt(val, 10));

export interface DbExecutor {
  queryOne<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T | undefined>;
  queryAll<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  execute(sql: string, params?: unknown[]): Promise<{ changes: number }>;
  execRaw(sql: string): Promise<void>;
}

export interface DbClient extends DbExecutor {
  readonly dialect: 'postgres' | 'sqlite';
  transaction<T>(fn: (tx: DbExecutor) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

/**
 * Safely parses JSON values regardless of whether they come from SQLite (TEXT string)
 * or PostgreSQL (already-parsed JSONB object/array).
 */
export function parseJson<T>(value: unknown, fallback: T): T {
  if (value === null || value === undefined) return fallback;
  if (typeof value === 'string') {
    if (!value.trim()) return fallback;
    try {
      return JSON.parse(value) as T;
    } catch {
      return fallback;
    }
  }
  return value as T;
}

/**
 * Converts SQLite-style `?` positional placeholders to PostgreSQL `$1, $2, ...`
 */
function toPgPlaceholders(sql: string): string {
  let idx = 0;
  return sql.replace(/\?/g, () => `$${++idx}`);
}

function normalizeSqliteParams(params: unknown[] = []): unknown[] {
  return params.map((p) => (typeof p === 'boolean' ? (p ? 1 : 0) : p));
}

// ============================================================================
// PostgreSQL (Supabase / Vercel Serverless) Adapter
// ============================================================================

export function createPostgresClient(connectionString: string): DbClient {
  const pool = new Pool({
    connectionString,
    ssl: connectionString.includes('localhost') || connectionString.includes('127.0.0.1')
      ? false
      : { rejectUnauthorized: false },
    max: 5, // Ideal for Vercel Serverless + Supabase Transaction Pooler (port 6543)
    idleTimeoutMillis: 15000,
    connectionTimeoutMillis: 10000,
  });

  const wrapRunner = (runner: Pool | PoolClient): DbExecutor => ({
    async queryOne<T>(sql: string, params: unknown[] = []): Promise<T | undefined> {
      const res = await runner.query(toPgPlaceholders(sql), params);
      return res.rows[0] as T | undefined;
    },
    async queryAll<T>(sql: string, params: unknown[] = []): Promise<T[]> {
      const res = await runner.query(toPgPlaceholders(sql), params);
      return res.rows as T[];
    },
    async execute(sql: string, params: unknown[] = []): Promise<{ changes: number }> {
      const res = await runner.query(toPgPlaceholders(sql), params);
      return { changes: res.rowCount ?? 0 };
    },
    async execRaw(sql: string): Promise<void> {
      await runner.query(sql);
    },
  });

  const base = wrapRunner(pool);

  return {
    dialect: 'postgres',
    ...base,
    async transaction<T>(fn: (tx: DbExecutor) => Promise<T>): Promise<T> {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await fn(wrapRunner(client));
        await client.query('COMMIT');
        return result;
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    },
    async close(): Promise<void> {
      await pool.end();
    },
  };
}

// ============================================================================
// SQLite (Local Offline DEMO_MODE=1 / Unit Tests) Adapter — Lazy Loaded!
// ============================================================================

export function createSqliteClient(customPath?: string): DbClient {
  // Lazy-require better-sqlite3 so Vercel serverless never fails if native addon isn't built
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const BetterSqlite3 = require('better-sqlite3');
  const dbPath = customPath || env.databasePath;

  if (dbPath !== ':memory:') {
    const dir = path.dirname(dbPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }

  const sqlite = new BetterSqlite3(dbPath);
  sqlite.pragma('journal_mode = WAL');
  sqlite.pragma('foreign_keys = ON');

  // Serialize async transactions on SQLite to avoid nested BEGIN conflicts during Promise.all
  let txChain: Promise<unknown> = Promise.resolve();

  const executor: DbExecutor = {
    async queryOne<T>(sql: string, params: unknown[] = []): Promise<T | undefined> {
      return sqlite.prepare(sql).get(...normalizeSqliteParams(params)) as T | undefined;
    },
    async queryAll<T>(sql: string, params: unknown[] = []): Promise<T[]> {
      return sqlite.prepare(sql).all(...normalizeSqliteParams(params)) as T[];
    },
    async execute(sql: string, params: unknown[] = []): Promise<{ changes: number }> {
      const info = sqlite.prepare(sql).run(...normalizeSqliteParams(params));
      return { changes: Number(info.changes || 0) };
    },
    async execRaw(sql: string): Promise<void> {
      sqlite.exec(sql);
    },
  };

  return {
    dialect: 'sqlite',
    ...executor,
    transaction<T>(fn: (tx: DbExecutor) => Promise<T>): Promise<T> {
      const next = txChain.then(async () => {
        sqlite.exec('BEGIN IMMEDIATE');
        try {
          const result = await fn(executor);
          sqlite.exec('COMMIT');
          return result;
        } catch (err) {
          if (sqlite.inTransaction) {
            sqlite.exec('ROLLBACK');
          }
          throw err;
        }
      });
      txChain = next.catch(() => undefined);
      return next;
    },
    async close(): Promise<void> {
      sqlite.close();
    },
  };
}

// ============================================================================
// Portable DDL Schema (works on BOTH SQLite and PostgreSQL!)
// ============================================================================

const SQLITE_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS pengguna (
    id TEXT PRIMARY KEY,
    nama TEXT NOT NULL,
    email TEXT UNIQUE,
    password_hash TEXT NOT NULL DEFAULT '',
    peran TEXT NOT NULL,
    kecamatan TEXT NOT NULL,
    alamat_lengkap TEXT NOT NULL,
    no_hp TEXT NOT NULL DEFAULT '',
    terverifikasi_hp BOOLEAN NOT NULL DEFAULT TRUE,
    lat DOUBLE PRECISION NOT NULL,
    lon DOUBLE PRECISION NOT NULL,
    saldo_simulasi BIGINT NOT NULL DEFAULT 0,
    saldo_tertunda BIGINT NOT NULL DEFAULT 0,
    poin_total INTEGER NOT NULL DEFAULT 0,
    kendaraan TEXT,
    kapasitas_gram INTEGER,
    kurir_siap BOOLEAN NOT NULL DEFAULT FALSE,
    skor_keandalan INTEGER NOT NULL DEFAULT 100,
    transaksi_berhasil INTEGER NOT NULL DEFAULT 1,
    perajin_terlatih_jelantah BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS tarif (
    jenis TEXT PRIMARY KEY,
    nama_tampil TEXT NOT NULL,
    satuan TEXT NOT NULL DEFAULT 'kg',
    tarif_warga INTEGER NOT NULL,
    tarif_kurir INTEGER NOT NULL,
    tarif_app INTEGER NOT NULL,
    min_beli_gram INTEGER NOT NULL,
    kelipatan_gram INTEGER NOT NULL,
    min_setor_gram INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS pesanan_bahan (
    id TEXT PRIMARY KEY,
    pembeli_id TEXT NOT NULL REFERENCES pengguna(id),
    jenis TEXT NOT NULL REFERENCES tarif(jenis),
    jumlah_gram INTEGER NOT NULL,
    mutu_min TEXT NOT NULL DEFAULT 'B',
    tenggat TEXT NOT NULL,
    tarif_warga_terkunci INTEGER NOT NULL,
    tarif_kurir_terkunci INTEGER NOT NULL,
    tarif_app_terkunci INTEGER NOT NULL,
    dana_ditahan BIGINT NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'DRAF',
    catatan TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS setoran (
    id TEXT PRIMARY KEY,
    warga_id TEXT NOT NULL REFERENCES pengguna(id),
    pesanan_id TEXT REFERENCES pesanan_bahan(id),
    jenis TEXT NOT NULL REFERENCES tarif(jenis),
    foto_url TEXT NOT NULL DEFAULT '',
    foto_hash TEXT,
    berat_perkiraan_gram INTEGER NOT NULL,
    berat_timbang_gram INTEGER,
    batas_berat_bayar_gram INTEGER,
    mutu TEXT NOT NULL DEFAULT 'A',
    jam_jemput TEXT NOT NULL DEFAULT 'Hari ini, 15.00–16.00',
    foto_timbangan_url TEXT,
    alasan_tolak TEXT,
    cadangan BOOLEAN NOT NULL DEFAULT FALSE,
    warga_setuju_berat BOOLEAN NOT NULL DEFAULT FALSE,
    status TEXT NOT NULL DEFAULT 'DIAJUKAN',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS pengantaran (
    id TEXT PRIMARY KEY,
    pesanan_id TEXT NOT NULL REFERENCES pesanan_bahan(id),
    kurir_id TEXT NOT NULL REFERENCES pengguna(id),
    urutan_setoran TEXT NOT NULL,
    jarak_total_km DOUBLE PRECISION NOT NULL DEFAULT 0,
    berat_rencana_gram INTEGER NOT NULL DEFAULT 0,
    berat_timbang_total_gram INTEGER NOT NULL DEFAULT 0,
    berat_diterima_gram INTEGER,
    foto_serah_terima_url TEXT,
    status TEXT NOT NULL DEFAULT 'DITAWARKAN',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS persetujuan (
    id TEXT PRIMARY KEY,
    jenis TEXT NOT NULL,
    objek_id TEXT NOT NULL,
    isi TEXT NOT NULL,
    diminta_dari TEXT NOT NULL REFERENCES pengguna(id),
    peran_penyetuju TEXT NOT NULL,
    keputusan TEXT NOT NULL DEFAULT 'MENUNGGU',
    catatan_keputusan TEXT,
    waktu TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    waktu_keputusan TEXT
  );

  CREATE TABLE IF NOT EXISTS buku_kas (
    id TEXT PRIMARY KEY,
    transaksi_id TEXT NOT NULL,
    kunci_unik TEXT UNIQUE,
    akun TEXT NOT NULL,
    arah TEXT NOT NULL CHECK (arah IN ('MASUK', 'KELUAR')),
    nilai BIGINT NOT NULL,
    keterangan TEXT NOT NULL,
    waktu TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS catatan_agen (
    id TEXT PRIMARY KEY,
    pesanan_id TEXT NOT NULL REFERENCES pesanan_bahan(id),
    langkah INTEGER NOT NULL,
    fungsi TEXT NOT NULL,
    masukan TEXT NOT NULL,
    hasil TEXT NOT NULL,
    waktu TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS karya (
    id TEXT PRIMARY KEY,
    perajin_id TEXT NOT NULL REFERENCES pengguna(id),
    nama TEXT NOT NULL,
    deskripsi TEXT NOT NULL DEFAULT '',
    foto_url TEXT NOT NULL DEFAULT '',
    jenis_bahan TEXT NOT NULL REFERENCES tarif(jenis),
    berat_bahan_per_buah_gram INTEGER NOT NULL,
    sumber_pesanan_id TEXT REFERENCES pesanan_bahan(id),
    harga_tingkat TEXT NOT NULL,
    merek TEXT,
    pilihan_merek TEXT NOT NULL DEFAULT '[]',
    stok INTEGER NOT NULL DEFAULT 0,
    waktu_produksi_hari INTEGER NOT NULL DEFAULT 5,
    min_beli INTEGER NOT NULL DEFAULT 10,
    kelipatan_beli INTEGER NOT NULL DEFAULT 5,
    kode_akta TEXT UNIQUE NOT NULL,
    status TEXT NOT NULL DEFAULT 'TERBIT',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS resep (
    id TEXT PRIMARY KEY,
    produk TEXT NOT NULL,
    jenis_bahan TEXT NOT NULL REFERENCES tarif(jenis),
    kebutuhan_per_buah_gram INTEGER NOT NULL,
    cadangan_persen INTEGER NOT NULL,
    sudah_diuji BOOLEAN NOT NULL DEFAULT TRUE,
    peringatan_keamanan TEXT
  );

  CREATE TABLE IF NOT EXISTS barang_preloved (
    id TEXT PRIMARY KEY,
    penjual_id TEXT NOT NULL REFERENCES pengguna(id),
    foto_url TEXT NOT NULL,
    judul TEXT NOT NULL,
    deskripsi TEXT NOT NULL,
    kategori TEXT NOT NULL DEFAULT 'perabot_kecil',
    kondisi TEXT NOT NULL,
    cacat TEXT NOT NULL DEFAULT '',
    berat_gram INTEGER NOT NULL DEFAULT 5000,
    harga BIGINT NOT NULL,
    ongkir BIGINT NOT NULL DEFAULT 10000,
    paket_kardus_pindahan BOOLEAN NOT NULL DEFAULT FALSE,
    status TEXT NOT NULL DEFAULT 'TERBIT',
    waktu_terbit TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS pesanan_preloved (
    id TEXT PRIMARY KEY,
    barang_id TEXT NOT NULL UNIQUE REFERENCES barang_preloved(id),
    pembeli_id TEXT NOT NULL REFERENCES pengguna(id),
    kurir_id TEXT REFERENCES pengguna(id),
    harga BIGINT NOT NULL,
    ongkir BIGINT NOT NULL,
    status TEXT NOT NULL DEFAULT 'DANA_DITAHAN',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS pesanan_karya (
    id TEXT PRIMARY KEY,
    karya_id TEXT NOT NULL REFERENCES karya(id),
    pembeli_id TEXT NOT NULL REFERENCES pengguna(id),
    jumlah INTEGER NOT NULL,
    harga_satuan BIGINT NOT NULL,
    total BIGINT NOT NULL,
    status TEXT NOT NULL DEFAULT 'PENAWARAN',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS poin (
    id TEXT PRIMARY KEY,
    warga_id TEXT NOT NULL REFERENCES pengguna(id),
    setoran_id TEXT REFERENCES setoran(id),
    jumlah INTEGER NOT NULL,
    keterangan TEXT NOT NULL DEFAULT 'Poin setoran',
    waktu TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS notifikasi (
    id TEXT PRIMARY KEY,
    penerima_id TEXT NOT NULL REFERENCES pengguna(id),
    pesan TEXT NOT NULL,
    tujuan TEXT NOT NULL DEFAULT '/beranda',
    sudah_dibaca BOOLEAN NOT NULL DEFAULT FALSE,
    waktu TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS rating (
    id TEXT PRIMARY KEY,
    pengantaran_id TEXT REFERENCES pengantaran(id),
    penilai_id TEXT NOT NULL REFERENCES pengguna(id),
    dinilai_id TEXT NOT NULL REFERENCES pengguna(id),
    skor INTEGER NOT NULL CHECK (skor >= 1 AND skor <= 5),
    komentar TEXT NOT NULL DEFAULT '',
    waktu TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS foto_hash (
    hash TEXT PRIMARY KEY,
    pengguna_id TEXT NOT NULL,
    setoran_id TEXT,
    waktu TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS antrean_kuota (
    id TEXT PRIMARY KEY,
    warga_id TEXT NOT NULL REFERENCES pengguna(id),
    jenis TEXT NOT NULL REFERENCES tarif(jenis),
    waktu TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS fcm_tokens (
    token TEXT PRIMARY KEY,
    pengguna_id TEXT NOT NULL REFERENCES pengguna(id),
    platform TEXT NOT NULL DEFAULT 'web',
    waktu TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE INDEX IF NOT EXISTS idx_setoran_jenis_status ON setoran(jenis, status);
  CREATE INDEX IF NOT EXISTS idx_setoran_pesanan ON setoran(pesanan_id);
  CREATE INDEX IF NOT EXISTS idx_pesanan_status ON pesanan_bahan(status);
  CREATE INDEX IF NOT EXISTS idx_notifikasi_penerima ON notifikasi(penerima_id, sudah_dibaca);
  CREATE INDEX IF NOT EXISTS idx_catatan_agen_pesanan ON catatan_agen(pesanan_id, langkah);
`;

let dbInstance: DbClient | null = null;
let initialized = false;

export function getDb(): DbClient {
  if (dbInstance) {
    return dbInstance;
  }
  if (env.databaseUrl && !env.demoMode) {
    dbInstance = createPostgresClient(env.databaseUrl);
  } else if (env.databaseUrl && process.env.VERCEL === '1') {
    // On Vercel serverless, always prefer DATABASE_URL even if DEMO_MODE=1 for AI fallback
    dbInstance = createPostgresClient(env.databaseUrl);
  } else {
    dbInstance = createSqliteClient(env.databasePath);
  }
  return dbInstance;
}

export async function initSchema(db: DbClient = getDb()): Promise<void> {
  if (db.dialect === 'sqlite') {
    await db.execRaw(SQLITE_SCHEMA_SQL);
  } else {
    // On Supabase PostgreSQL, schema is applied via supabase/schema.sql,
    // but we also run idempotent CREATE TABLE IF NOT EXISTS as safety net.
    await db.execRaw(SQLITE_SCHEMA_SQL);
  }
  initialized = true;
}

export async function ensureInitialized(): Promise<DbClient> {
  const db = getDb();
  if (!initialized) {
    await initSchema(db);
  }
  return db;
}

export function setDbInstance(db: DbClient): void {
  dbInstance = db;
  initialized = true;
}

export async function closeDb(): Promise<void> {
  if (dbInstance) {
    await dbInstance.close();
    dbInstance = null;
    initialized = false;
  }
}
