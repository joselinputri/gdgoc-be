import { EventEmitter } from 'events';
import { DbExecutor, getDb } from '../db/database';
import { generateId } from '../utils/geo';
import { Notifikasi } from '../types/domain';

export const notificationBus = new EventEmitter();
notificationBus.setMaxListeners(100);

export async function kirimNotifikasi(
  penerimaId: string,
  pesan: string,
  tujuan = '/beranda',
  executor?: DbExecutor
): Promise<Notifikasi> {
  const db = executor || getDb();
  const id = generateId('NTF');
  const waktu = new Date().toISOString();

  await db.execute(
    `INSERT INTO notifikasi (id, penerima_id, pesan, tujuan, sudah_dibaca, waktu)
     VALUES (?, ?, ?, ?, FALSE, ?)`,
    [id, penerimaId, pesan, tujuan, waktu]
  );

  const notif: Notifikasi = {
    id,
    penerima_id: penerimaId,
    pesan,
    tujuan,
    sudah_dibaca: false,
    waktu,
  };

  notificationBus.emit(`notif:${penerimaId}`, notif);
  notificationBus.emit('notif:*', notif);
  return notif;
}

export async function daftarNotifikasi(penerimaId: string, limit = 30): Promise<Notifikasi[]> {
  const db = getDb();
  const rows = await db.queryAll<{
    id: string;
    penerima_id: string;
    pesan: string;
    tujuan: string;
    sudah_dibaca: boolean | number;
    waktu: string;
  }>(
    `SELECT id, penerima_id, pesan, tujuan, sudah_dibaca, waktu
     FROM notifikasi
     WHERE penerima_id = ?
     ORDER BY waktu DESC
     LIMIT ?`,
    [penerimaId, limit]
  );

  return rows.map((r) => ({
    ...r,
    sudah_dibaca: Boolean(r.sudah_dibaca),
  }));
}

export async function tandaiDibaca(notifId: string): Promise<boolean> {
  const db = getDb();
  const res = await db.execute(`UPDATE notifikasi SET sudah_dibaca = TRUE WHERE id = ?`, [notifId]);
  return res.changes > 0;
}

export async function tandaiSemuaDibaca(penerimaId: string): Promise<number> {
  const db = getDb();
  const res = await db.execute(
    `UPDATE notifikasi SET sudah_dibaca = TRUE WHERE penerima_id = ? AND sudah_dibaca = FALSE`,
    [penerimaId]
  );
  return res.changes;
}
