import { getDb, parseJson } from '../db/database';
import { generateId } from '../utils/geo';
import {
  hitungPembagianPesananBahan,
  hitungPembagianPreloved,
  hitungHargaKarya,
  ItemSetoranPembagian,
  RUPIAH_PER_POIN,
} from './pricingService';
import { kirimNotifikasi } from './notificationService';
import { HargaTingkat, Mutu } from '../types/domain';

// ============================================================================
// Escrow & Append-Only Ledger Service (buku_kas) — Postgres & SQLite Compatible
// ============================================================================

export async function tahanDanaPesananBahan(pesananId: string, pembeliId: string): Promise<{
  sudah_ditahan: boolean;
  dana_ditahan: number;
  saldo_pembeli_sisa: number;
}> {
  const db = getDb();

  return db.transaction(async (tx) => {
    const pesanan = await tx.queryOne<{
      id: string;
      pembeli_id: string;
      jumlah_gram: number;
      tarif_warga_terkunci: number;
      tarif_kurir_terkunci: number;
      tarif_app_terkunci: number;
      dana_ditahan: number;
      status: string;
    }>(`SELECT * FROM pesanan_bahan WHERE id = ?`, [pesananId]);

    if (!pesanan) throw new Error('PESANAN_TIDAK_DITEMUKAN');
    if (pesanan.pembeli_id !== pembeliId) throw new Error('BUKAN_PEMILIK_PESANAN');

    const existingLock = await tx.queryOne(`SELECT id FROM buku_kas WHERE kunci_unik = ?`, [
      `TAHAN:${pesananId}:KELUAR`,
    ]);
    if (existingLock || pesanan.status !== 'DRAF') {
      const buyer = (await tx.queryOne<{ saldo_simulasi: number }>(
        `SELECT saldo_simulasi FROM pengguna WHERE id = ?`,
        [pembeliId]
      ))!;
      return {
        sudah_ditahan: true,
        dana_ditahan: Number(pesanan.dana_ditahan),
        saldo_pembeli_sisa: Number(buyer.saldo_simulasi),
      };
    }

    const total = Math.round(
      (Number(pesanan.jumlah_gram) / 1000) *
        (Number(pesanan.tarif_warga_terkunci) +
          Number(pesanan.tarif_kurir_terkunci) +
          Number(pesanan.tarif_app_terkunci))
    );

    const buyer = await tx.queryOne<{ saldo_simulasi: number }>(
      `SELECT saldo_simulasi FROM pengguna WHERE id = ?`,
      [pembeliId]
    );
    if (!buyer || Number(buyer.saldo_simulasi) < total) {
      throw new Error('SALDO_TIDAK_CUKUP');
    }

    await tx.execute(`UPDATE pengguna SET saldo_simulasi = saldo_simulasi - ? WHERE id = ?`, [total, pembeliId]);

    const insertKasSql = `
      INSERT INTO buku_kas (id, transaksi_id, kunci_unik, akun, arah, nilai, keterangan)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `;
    await tx.execute(insertKasSql, [
      generateId('KAS'),
      pesananId,
      `TAHAN:${pesananId}:KELUAR`,
      pembeliId,
      'KELUAR',
      total,
      `Dana ditahan untuk pesanan bahan ${pesananId}`,
    ]);
    await tx.execute(insertKasSql, [
      generateId('KAS'),
      pesananId,
      `TAHAN:${pesananId}:MASUK`,
      `ESCROW:${pesananId}`,
      'MASUK',
      total,
      `Escrow terkunci untuk pesanan bahan ${pesananId}`,
    ]);

    await tx.execute(
      `UPDATE pesanan_bahan SET dana_ditahan = ?, status = 'DANA_DITAHAN', updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
      [total, pesananId]
    );

    return {
      sudah_ditahan: false,
      dana_ditahan: total,
      saldo_pembeli_sisa: Number(buyer.saldo_simulasi) - total,
    };
  });
}

export async function cairkanPengantaranBahan(pengantaranId: string): Promise<{
  idempotent_replay: boolean;
  pembagian: ReturnType<typeof hitungPembagianPesananBahan>;
}> {
  const db = getDb();

  return db.transaction(async (tx) => {
    const pengantaran = await tx.queryOne<{
      id: string;
      pesanan_id: string;
      kurir_id: string;
      urutan_setoran: unknown;
      status: string;
    }>(`SELECT * FROM pengantaran WHERE id = ?`, [pengantaranId]);

    if (!pengantaran) throw new Error('PENGANTARAN_TIDAK_DITEMUKAN');

    const pesanan = (await tx.queryOne<{
      id: string;
      pembeli_id: string;
      jumlah_gram: number;
      tarif_warga_terkunci: number;
      tarif_kurir_terkunci: number;
      tarif_app_terkunci: number;
      dana_ditahan: number;
      status: string;
    }>(`SELECT * FROM pesanan_bahan WHERE id = ?`, [pengantaran.pesanan_id]))!;

    const setoranIds = parseJson<string[]>(pengantaran.urutan_setoran, []);
    const items: ItemSetoranPembagian[] = [];

    for (const sid of setoranIds) {
      const r = await tx.queryOne<{
        id: string;
        warga_id: string;
        warga_nama: string;
        berat_timbang_gram: number | null;
        berat_perkiraan_gram: number;
        mutu: Mutu;
      }>(
        `SELECT s.*, u.nama as warga_nama
         FROM setoran s JOIN pengguna u ON u.id = s.warga_id
         WHERE s.id = ? AND s.status IN ('DITIMBANG', 'DITERIMA', 'DIBAYAR')`,
        [sid]
      );
      if (r) {
        items.push({
          setoran_id: r.id,
          warga_id: r.warga_id,
          warga_nama: r.warga_nama,
          berat_timbang_gram: Number(r.berat_timbang_gram ?? r.berat_perkiraan_gram),
          mutu: r.mutu,
        });
      }
    }

    const pembagian = hitungPembagianPesananBahan({
      dana_ditahan: Number(pesanan.dana_ditahan),
      jumlah_pesanan_gram: Number(pesanan.jumlah_gram),
      tarif_warga: Number(pesanan.tarif_warga_terkunci),
      tarif_kurir: Number(pesanan.tarif_kurir_terkunci),
      tarif_app: Number(pesanan.tarif_app_terkunci),
      setoran: items,
    });

    if (!pembagian.seimbang) {
      throw new Error('PEMBAGIAN_DANA_TIDAK_SEIMBANG');
    }

    const existing = await tx.queryOne(`SELECT id FROM buku_kas WHERE kunci_unik = ?`, [
      `CAIR:${pengantaranId}:ESCROW`,
    ]);
    if (existing || pengantaran.status === 'CAIR') {
      return { idempotent_replay: true, pembagian };
    }

    const insertKasSql = `
      INSERT INTO buku_kas (id, transaksi_id, kunci_unik, akun, arah, nilai, keterangan)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `;

    await tx.execute(insertKasSql, [
      generateId('KAS'),
      pengantaranId,
      `CAIR:${pengantaranId}:ESCROW`,
      `ESCROW:${pesanan.id}`,
      'KELUAR',
      Number(pesanan.dana_ditahan),
      `Pencairan dana ditahan pesanan ${pesanan.id}`,
    ]);

    for (const w of pembagian.rincian_warga) {
      if (w.uang_warga > 0) {
        await tx.execute(insertKasSql, [
          generateId('KAS'),
          pengantaranId,
          `CAIR:${pengantaranId}:WARGA:${w.setoran_id}`,
          w.warga_id,
          'MASUK',
          w.uang_warga,
          `Pembayaran setoran ${w.setoran_id} (${w.berat_bayar_kg} kg, mutu ${w.mutu})`,
        ]);
        await tx.execute(
          `UPDATE pengguna
           SET saldo_simulasi = saldo_simulasi + ?,
               saldo_tertunda = CASE WHEN saldo_tertunda - ? < 0 THEN 0 ELSE saldo_tertunda - ? END,
               poin_total = poin_total + ?,
               transaksi_berhasil = transaksi_berhasil + 1
           WHERE id = ?`,
          [w.uang_warga, w.uang_warga, w.uang_warga, w.poin, w.warga_id]
        );
      }

      if (w.poin > 0) {
        await tx.execute(
          `INSERT INTO poin (id, warga_id, setoran_id, jumlah, keterangan) VALUES (?, ?, ?, ?, ?)`,
          [generateId('PNT'), w.warga_id, w.setoran_id, w.poin, `Poin setoran ${w.setoran_id} (${w.berat_bayar_kg} kg)`]
        );
      }

      await tx.execute(`UPDATE setoran SET status = 'DIBAYAR', updated_at = CURRENT_TIMESTAMP WHERE id = ?`, [
        w.setoran_id,
      ]);

      await kirimNotifikasi(
        w.warga_id,
        `Saldo Rp${w.uang_warga.toLocaleString('id-ID')} dan +${w.poin} poin sudah masuk dari setoran ${w.setoran_id}.`,
        `/setoran/${w.setoran_id}`,
        tx
      );
    }

    if (pembagian.upah_kurir > 0) {
      await tx.execute(insertKasSql, [
        generateId('KAS'),
        pengantaranId,
        `CAIR:${pengantaranId}:KURIR`,
        pengantaran.kurir_id,
        'MASUK',
        pembagian.upah_kurir,
        `Upah kurir pengantaran ${pengantaranId} (${pembagian.total_berat_dibayar_gram / 1000} kg)`,
      ]);
      await tx.execute(
        `UPDATE pengguna SET saldo_simulasi = saldo_simulasi + ?, transaksi_berhasil = transaksi_berhasil + 1 WHERE id = ?`,
        [pembagian.upah_kurir, pengantaran.kurir_id]
      );

      await kirimNotifikasi(
        pengantaran.kurir_id,
        `Upah pengantaran Rp${pembagian.upah_kurir.toLocaleString('id-ID')} telah cair ke saldomu.`,
        '/kurir',
        tx
      );
    }

    if (pembagian.bagian_app > 0) {
      await tx.execute(insertKasSql, [
        generateId('KAS'),
        pengantaranId,
        `CAIR:${pengantaranId}:APP`,
        'APP:LAHIRLAGI',
        'MASUK',
        pembagian.bagian_app,
        `Bagian aplikasi pesanan ${pesanan.id} (termasuk Rp${pembagian.biaya_poin_dari_app} alokasi ${pembagian.total_poin_warga} poin)`,
      ]);
    }

    if (pembagian.sisa_pembeli > 0) {
      await tx.execute(insertKasSql, [
        generateId('KAS'),
        pengantaranId,
        `CAIR:${pengantaranId}:REFUND`,
        pesanan.pembeli_id,
        'MASUK',
        pembagian.sisa_pembeli,
        `Pengembalian sisa dana pesanan ${pesanan.id}`,
      ]);
      await tx.execute(`UPDATE pengguna SET saldo_simulasi = saldo_simulasi + ? WHERE id = ?`, [
        pembagian.sisa_pembeli,
        pesanan.pembeli_id,
      ]);
    }

    await tx.execute(`UPDATE pengantaran SET status = 'CAIR', updated_at = CURRENT_TIMESTAMP WHERE id = ?`, [
      pengantaranId,
    ]);
    await tx.execute(`UPDATE pesanan_bahan SET status = 'SELESAI', updated_at = CURRENT_TIMESTAMP WHERE id = ?`, [
      pesanan.id,
    ]);

    await kirimNotifikasi(
      pesanan.pembeli_id,
      `Pesanan ${pesanan.id} selesai! Sisa dana Rp${pembagian.sisa_pembeli.toLocaleString('id-ID')} dikembalikan ke saldo.`,
      `/grosir/pesanan/${pesanan.id}`,
      tx
    );

    return { idempotent_replay: false, pembagian };
  });
}

export async function beliBarangPreloved(barangId: string, pembeliId: string): Promise<{
  pesanan_preloved_id: string;
  pembagian: ReturnType<typeof hitungPembagianPreloved>;
}> {
  const db = getDb();

  return db.transaction(async (tx) => {
    const barang = await tx.queryOne<{
      id: string;
      penjual_id: string;
      judul: string;
      harga: number;
      ongkir: number;
      status: string;
    }>(`SELECT * FROM barang_preloved WHERE id = ?`, [barangId]);

    if (!barang) throw new Error('BARANG_TIDAK_DITEMUKAN');
    if (barang.penjual_id === pembeliId) throw new Error('TIDAK_BISA_BELI_BARANG_SENDIRI');

    const lockRes = await tx.execute(
      `UPDATE barang_preloved SET status = 'DANA_DITAHAN' WHERE id = ? AND status = 'TERBIT'`,
      [barangId]
    );
    if (lockRes.changes === 0) throw new Error('BARANG_SUDAH_DIBELI');

    const pembagian = hitungPembagianPreloved(Number(barang.harga), Number(barang.ongkir));

    const buyer = await tx.queryOne<{ saldo_simulasi: number }>(
      `SELECT saldo_simulasi FROM pengguna WHERE id = ?`,
      [pembeliId]
    );
    if (!buyer || Number(buyer.saldo_simulasi) < pembagian.dibayar_pembeli) {
      throw new Error('SALDO_TIDAK_CUKUP');
    }

    const pesananId = generateId('PPR');
    await tx.execute(`UPDATE pengguna SET saldo_simulasi = saldo_simulasi - ? WHERE id = ?`, [
      pembagian.dibayar_pembeli,
      pembeliId,
    ]);

    await tx.execute(
      `INSERT INTO pesanan_preloved (id, barang_id, pembeli_id, kurir_id, harga, ongkir, status)
       VALUES (?, ?, ?, 'USR-SENO', ?, ?, 'DANA_DITAHAN')`,
      [pesananId, barangId, pembeliId, Number(barang.harga), Number(barang.ongkir)]
    );

    const insertKasSql = `
      INSERT INTO buku_kas (id, transaksi_id, kunci_unik, akun, arah, nilai, keterangan)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `;
    await tx.execute(insertKasSql, [
      generateId('KAS'),
      pesananId,
      `TAHAN:${pesananId}:KELUAR`,
      pembeliId,
      'KELUAR',
      pembagian.dibayar_pembeli,
      `Dana ditahan preloved "${barang.judul}"`,
    ]);
    await tx.execute(insertKasSql, [
      generateId('KAS'),
      pesananId,
      `TAHAN:${pesananId}:MASUK`,
      `ESCROW:${pesananId}`,
      'MASUK',
      pembagian.dibayar_pembeli,
      `Escrow preloved ${pesananId}`,
    ]);

    await kirimNotifikasi(
      barang.penjual_id,
      `Barang preloved "${barang.judul}" dibeli! Dana Rp${pembagian.dibayar_pembeli.toLocaleString('id-ID')} sudah ditahan.`,
      '/preloved',
      tx
    );

    return { pesanan_preloved_id: pesananId, pembagian };
  });
}

export async function cairkanPreloved(pesananPrelovedId: string): Promise<{
  idempotent_replay: boolean;
  pembagian: ReturnType<typeof hitungPembagianPreloved>;
}> {
  const db = getDb();

  return db.transaction(async (tx) => {
    const p = await tx.queryOne<{
      id: string;
      barang_id: string;
      pembeli_id: string;
      penjual_id: string;
      kurir_id: string;
      judul: string;
      harga: number;
      ongkir: number;
      status: string;
    }>(
      `SELECT pp.*, b.penjual_id, b.judul
       FROM pesanan_preloved pp JOIN barang_preloved b ON b.id = pp.barang_id
       WHERE pp.id = ?`,
      [pesananPrelovedId]
    );

    if (!p) throw new Error('PESANAN_PRELOVED_TIDAK_DITEMUKAN');

    const pembagian = hitungPembagianPreloved(Number(p.harga), Number(p.ongkir));

    const existing = await tx.queryOne(`SELECT id FROM buku_kas WHERE kunci_unik = ?`, [`CAIR:${p.id}:ESCROW`]);
    if (existing || p.status === 'SELESAI') {
      return { idempotent_replay: true, pembagian };
    }

    const insertKasSql = `
      INSERT INTO buku_kas (id, transaksi_id, kunci_unik, akun, arah, nilai, keterangan)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `;
    await tx.execute(insertKasSql, [generateId('KAS'), p.id, `CAIR:${p.id}:ESCROW`, `ESCROW:${p.id}`, 'KELUAR', pembagian.dibayar_pembeli, `Pencairan preloved ${p.id}`]);
    await tx.execute(insertKasSql, [generateId('KAS'), p.id, `CAIR:${p.id}:PENJUAL`, p.penjual_id, 'MASUK', pembagian.penjual, `Hasil jual preloved "${p.judul}"`]);
    await tx.execute(insertKasSql, [generateId('KAS'), p.id, `CAIR:${p.id}:KURIR`, p.kurir_id || 'USR-SENO', 'MASUK', pembagian.kurir, `Ongkir preloved ${p.id}`]);
    await tx.execute(insertKasSql, [generateId('KAS'), p.id, `CAIR:${p.id}:APP`, 'APP:LAHIRLAGI', 'MASUK', pembagian.aplikasi, `Komisi 5% preloved ${p.id}`]);

    await tx.execute(`UPDATE pengguna SET saldo_simulasi = saldo_simulasi + ? WHERE id = ?`, [pembagian.penjual, p.penjual_id]);
    await tx.execute(`UPDATE pengguna SET saldo_simulasi = saldo_simulasi + ? WHERE id = ?`, [pembagian.kurir, p.kurir_id || 'USR-SENO']);
    await tx.execute(`UPDATE pesanan_preloved SET status = 'SELESAI', updated_at = CURRENT_TIMESTAMP WHERE id = ?`, [p.id]);
    await tx.execute(`UPDATE barang_preloved SET status = 'SELESAI' WHERE id = ?`, [p.barang_id]);

    await kirimNotifikasi(
      p.penjual_id,
      `Dana preloved Rp${pembagian.penjual.toLocaleString('id-ID')} telah cair ke saldomu.`,
      '/preloved',
      tx
    );

    return { idempotent_replay: false, pembagian };
  });
}

export async function kembalikanDanaPreloved(pesananPrelovedId: string, alasan: string): Promise<{
  idempotent_replay: boolean;
  dana_dikembalikan: number;
}> {
  const db = getDb();

  return db.transaction(async (tx) => {
    const p = await tx.queryOne<{
      id: string;
      barang_id: string;
      pembeli_id: string;
      penjual_id: string;
      judul: string;
      harga: number;
      ongkir: number;
      status: string;
    }>(
      `SELECT pp.*, b.penjual_id, b.judul
       FROM pesanan_preloved pp JOIN barang_preloved b ON b.id = pp.barang_id
       WHERE pp.id = ? OR pp.barang_id = ? ORDER BY pp.created_at DESC LIMIT 1`,
      [pesananPrelovedId, pesananPrelovedId]
    );

    if (!p) throw new Error('PESANAN_PRELOVED_TIDAK_DITEMUKAN');

    const totalRefund = Number(p.harga) + Number(p.ongkir);
    const existing = await tx.queryOne(`SELECT id FROM buku_kas WHERE kunci_unik = ?`, [`REFUND:${p.id}:ESCROW`]);
    if (existing || p.status === 'DIKEMBALIKAN') {
      return { idempotent_replay: true, dana_dikembalikan: totalRefund };
    }

    const insertKasSql = `
      INSERT INTO buku_kas (id, transaksi_id, kunci_unik, akun, arah, nilai, keterangan)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `;
    await tx.execute(insertKasSql, [generateId('KAS'), p.id, `REFUND:${p.id}:ESCROW`, `ESCROW:${p.id}`, 'KELUAR', totalRefund, `Pengembalian dana preloved ditolak: ${alasan}`]);
    await tx.execute(insertKasSql, [generateId('KAS'), p.id, `REFUND:${p.id}:PEMBELI`, p.pembeli_id, 'MASUK', totalRefund, `Dana dikembalikan untuk preloved "${p.judul}" (${alasan})`]);

    await tx.execute(`UPDATE pengguna SET saldo_simulasi = saldo_simulasi + ? WHERE id = ?`, [totalRefund, p.pembeli_id]);
    await tx.execute(`UPDATE pesanan_preloved SET status = 'DIKEMBALIKAN', updated_at = CURRENT_TIMESTAMP WHERE id = ?`, [p.id]);
    await tx.execute(`UPDATE barang_preloved SET status = 'DIKEMBALIKAN' WHERE id = ?`, [p.barang_id]);

    await kirimNotifikasi(
      p.penjual_id,
      `Barang preloved "${p.judul}" ditolak pembeli karena tidak sesuai foto (${alasan}). Dana dikembalikan ke pembeli.`,
      '/preloved',
      tx
    );

    return { idempotent_replay: false, dana_dikembalikan: totalRefund };
  });
}

export async function batalPesananBahan(pesananId: string, alasan: string): Promise<{
  idempotent_replay: boolean;
  dikenai_biaya_upah_kurir: boolean;
  upah_kurir_dibayar: number;
  dikembalikan_ke_pembeli: number;
}> {
  const db = getDb();

  return db.transaction(async (tx) => {
    const pesanan = await tx.queryOne<{
      id: string;
      pembeli_id: string;
      jumlah_gram: number;
      tarif_kurir_terkunci: number;
      dana_ditahan: number;
      status: string;
    }>(`SELECT * FROM pesanan_bahan WHERE id = ?`, [pesananId]);

    if (!pesanan) throw new Error('PESANAN_TIDAK_DITEMUKAN');
    if (pesanan.status === 'SELESAI') throw new Error('PESANAN_SUDAH_SELESAI');

    const existing = await tx.queryOne(`SELECT id FROM buku_kas WHERE kunci_unik = ?`, [`BATAL:${pesananId}:ESCROW`]);
    if (existing || pesanan.status === 'BATAL') {
      return {
        idempotent_replay: true,
        dikenai_biaya_upah_kurir: false,
        upah_kurir_dibayar: 0,
        dikembalikan_ke_pembeli: 0,
      };
    }

    if (pesanan.status === 'DRAF' || Number(pesanan.dana_ditahan) === 0) {
      await tx.execute(`UPDATE pesanan_bahan SET status = 'BATAL', updated_at = CURRENT_TIMESTAMP WHERE id = ?`, [pesananId]);
      return {
        idempotent_replay: false,
        dikenai_biaya_upah_kurir: false,
        upah_kurir_dibayar: 0,
        dikembalikan_ke_pembeli: 0,
      };
    }

    const pg = await tx.queryOne<{ id: string; kurir_id: string; status: string }>(
      `SELECT id, kurir_id, status FROM pengantaran WHERE pesanan_id = ? ORDER BY created_at DESC LIMIT 1`,
      [pesananId]
    );

    const danaDitahan = Number(pesanan.dana_ditahan);
    const kurirSudahJalan = pesanan.status === 'DIJEMPUT' || pg?.status === 'BERJALAN';
    const upahKurir = kurirSudahJalan
      ? Math.min(danaDitahan, Math.round((Number(pesanan.jumlah_gram) / 1000) * Number(pesanan.tarif_kurir_terkunci)))
      : 0;
    const refundPembeli = danaDitahan - upahKurir;

    const insertKasSql = `
      INSERT INTO buku_kas (id, transaksi_id, kunci_unik, akun, arah, nilai, keterangan)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `;
    await tx.execute(insertKasSql, [generateId('KAS'), pesananId, `BATAL:${pesananId}:ESCROW`, `ESCROW:${pesananId}`, 'KELUAR', danaDitahan, `Pembatalan pesanan ${pesananId}: ${alasan}`]);

    if (upahKurir > 0 && pg) {
      await tx.execute(insertKasSql, [generateId('KAS'), pesananId, `BATAL:${pesananId}:KURIR`, pg.kurir_id, 'MASUK', upahKurir, `Kompensasi upah kurir akibat pembatalan setelah kurir berjalan (${pesananId})`]);
      await tx.execute(`UPDATE pengguna SET saldo_simulasi = saldo_simulasi + ? WHERE id = ?`, [upahKurir, pg.kurir_id]);
      await kirimNotifikasi(pg.kurir_id, `Pesanan ${pesananId} dibatalkan setelah kamu jalan. Upah Rp${upahKurir.toLocaleString('id-ID')} tetap dibayarkan.`, '/kurir', tx);
    }

    if (refundPembeli > 0) {
      await tx.execute(insertKasSql, [generateId('KAS'), pesananId, `BATAL:${pesananId}:REFUND`, pesanan.pembeli_id, 'MASUK', refundPembeli, `Pengembalian sisa dana batal pesanan ${pesananId}`]);
      await tx.execute(`UPDATE pengguna SET saldo_simulasi = saldo_simulasi + ? WHERE id = ?`, [refundPembeli, pesanan.pembeli_id]);
    }

    await tx.execute(`UPDATE pesanan_bahan SET status = 'BATAL', updated_at = CURRENT_TIMESTAMP WHERE id = ?`, [pesananId]);
    await tx.execute(`UPDATE setoran SET pesanan_id = NULL, status = 'DIAJUKAN', updated_at = CURRENT_TIMESTAMP WHERE pesanan_id = ? AND status IN ('DITAWARI', 'DIJADWALKAN')`, [pesananId]);

    return {
      idempotent_replay: false,
      dikenai_biaya_upah_kurir: kurirSudahJalan,
      upah_kurir_dibayar: upahKurir,
      dikembalikan_ke_pembeli: refundPembeli,
    };
  });
}

export async function buatDanTahanPesananKarya(params: {
  karyaId: string;
  pembeliId: string;
  jumlah: number;
}): Promise<{
  pesanan_karya_id: string;
  rincian: ReturnType<typeof hitungHargaKarya>;
}> {
  const db = getDb();

  return db.transaction(async (tx) => {
    const karya = await tx.queryOne<{
      id: string;
      perajin_id: string;
      nama: string;
      harga_tingkat: unknown;
      min_beli: number;
      kelipatan_beli: number;
      stok: number;
    }>(`SELECT * FROM karya WHERE id = ?`, [params.karyaId]);

    if (!karya) throw new Error('KARYA_TIDAK_DITEMUKAN');

    const hargaTingkat = parseJson<HargaTingkat[]>(karya.harga_tingkat, []);
    const rincian = hitungHargaKarya(hargaTingkat, params.jumlah);

    const buyer = await tx.queryOne<{ saldo_simulasi: number }>(
      `SELECT saldo_simulasi FROM pengguna WHERE id = ?`,
      [params.pembeliId]
    );
    if (!buyer || Number(buyer.saldo_simulasi) < rincian.total) {
      throw new Error('SALDO_TIDAK_CUKUP');
    }

    const id = generateId('PKY');
    await tx.execute(`UPDATE pengguna SET saldo_simulasi = saldo_simulasi - ? WHERE id = ?`, [
      rincian.total,
      params.pembeliId,
    ]);

    await tx.execute(
      `INSERT INTO pesanan_karya (id, karya_id, pembeli_id, jumlah, harga_satuan, total, status)
       VALUES (?, ?, ?, ?, ?, ?, 'DANA_DITAHAN')`,
      [id, karya.id, params.pembeliId, params.jumlah, rincian.harga_satuan, rincian.total]
    );

    const insertKasSql = `
      INSERT INTO buku_kas (id, transaksi_id, kunci_unik, akun, arah, nilai, keterangan)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `;
    await tx.execute(insertKasSql, [generateId('KAS'), id, `TAHAN:${id}:KELUAR`, params.pembeliId, 'KELUAR', rincian.total, `Dana ditahan pesanan karya ${karya.nama} (${params.jumlah} buah)`]);
    await tx.execute(insertKasSql, [generateId('KAS'), id, `TAHAN:${id}:MASUK`, `ESCROW:${id}`, 'MASUK', rincian.total, `Escrow pesanan karya ${id}`]);

    await kirimNotifikasi(
      karya.perajin_id,
      `Pesanan grosir baru: ${params.jumlah} buah "${karya.nama}" senilai Rp${rincian.total.toLocaleString('id-ID')} (dana ditahan).`,
      `/karya/${karya.id}`,
      tx
    );

    return { pesanan_karya_id: id, rincian };
  });
}

export async function cairkanPesananKarya(pesananKaryaId: string): Promise<{
  idempotent_replay: boolean;
  total: number;
  pendapatan_perajin: number;
  bagian_app: number;
}> {
  const db = getDb();

  return db.transaction(async (tx) => {
    const pk = await tx.queryOne<{
      id: string;
      karya_id: string;
      perajin_id: string;
      karya_nama: string;
      jumlah: number;
      total: number;
      status: string;
    }>(
      `SELECT pk.*, k.perajin_id, k.nama as karya_nama
       FROM pesanan_karya pk JOIN karya k ON k.id = pk.karya_id
       WHERE pk.id = ?`,
      [pesananKaryaId]
    );

    if (!pk) throw new Error('PESANAN_KARYA_TIDAK_DITEMUKAN');

    const total = Number(pk.total);
    const bagianApp = Math.round(total * 0.05);
    const pendapatanPerajin = total - bagianApp;

    const existing = await tx.queryOne(`SELECT id FROM buku_kas WHERE kunci_unik = ?`, [`CAIR:${pk.id}:ESCROW`]);
    if (existing || pk.status === 'SELESAI') {
      return { idempotent_replay: true, total, pendapatan_perajin: pendapatanPerajin, bagian_app: bagianApp };
    }

    const insertKasSql = `
      INSERT INTO buku_kas (id, transaksi_id, kunci_unik, akun, arah, nilai, keterangan)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `;
    await tx.execute(insertKasSql, [generateId('KAS'), pk.id, `CAIR:${pk.id}:ESCROW`, `ESCROW:${pk.id}`, 'KELUAR', total, `Pencairan pesanan karya ${pk.id}`]);
    await tx.execute(insertKasSql, [generateId('KAS'), pk.id, `CAIR:${pk.id}:PERAJIN`, pk.perajin_id, 'MASUK', pendapatanPerajin, `Pendapatan penjualan ${pk.jumlah} "${pk.karya_nama}"`]);
    await tx.execute(insertKasSql, [generateId('KAS'), pk.id, `CAIR:${pk.id}:APP`, 'APP:LAHIRLAGI', 'MASUK', bagianApp, `Komisi 5% karya ${pk.id}`]);

    await tx.execute(`UPDATE pengguna SET saldo_simulasi = saldo_simulasi + ? WHERE id = ?`, [pendapatanPerajin, pk.perajin_id]);
    await tx.execute(`UPDATE pesanan_karya SET status = 'SELESAI', updated_at = CURRENT_TIMESTAMP WHERE id = ?`, [pk.id]);

    await kirimNotifikasi(
      pk.perajin_id,
      `Dana penjualan karya Rp${pendapatanPerajin.toLocaleString('id-ID')} telah cair ke saldomu.`,
      `/karya/${pk.karya_id}`,
      tx
    );

    return { idempotent_replay: false, total, pendapatan_perajin: pendapatanPerajin, bagian_app: bagianApp };
  });
}

export async function tukarPoinWarga(wargaId: string, jumlahPoin: number): Promise<{
  poin_ditukar: number;
  nilai_rupiah: number;
  sisa_poin: number;
  saldo_baru: number;
}> {
  const db = getDb();

  return db.transaction(async (tx) => {
    const u = await tx.queryOne<{ poin_total: number; saldo_simulasi: number }>(
      `SELECT poin_total, saldo_simulasi FROM pengguna WHERE id = ?`,
      [wargaId]
    );
    if (!u) throw new Error('PENGGUNA_TIDAK_DITEMUKAN');
    if (jumlahPoin <= 0 || Number(u.poin_total) < jumlahPoin) {
      throw new Error('POIN_TIDAK_CUKUP');
    }

    const nilaiRupiah = jumlahPoin * RUPIAH_PER_POIN;
    const txId = generateId('TKP');

    await tx.execute(
      `UPDATE pengguna SET poin_total = poin_total - ?, saldo_simulasi = saldo_simulasi + ? WHERE id = ?`,
      [jumlahPoin, nilaiRupiah, wargaId]
    );

    await tx.execute(
      `INSERT INTO poin (id, warga_id, setoran_id, jumlah, keterangan) VALUES (?, ?, NULL, ?, ?)`,
      [generateId('PNT'), wargaId, -jumlahPoin, `Tukar ${jumlahPoin} poin menjadi potongan/saldo Rp${nilaiRupiah}`]
    );

    const insertKasSql = `
      INSERT INTO buku_kas (id, transaksi_id, kunci_unik, akun, arah, nilai, keterangan)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `;
    await tx.execute(insertKasSql, [generateId('KAS'), txId, `POIN:${txId}:APP`, 'APP:LAHIRLAGI', 'KELUAR', nilaiRupiah, `Penukaran ${jumlahPoin} poin warga ${wargaId}`]);
    await tx.execute(insertKasSql, [generateId('KAS'), txId, `POIN:${txId}:WARGA`, wargaId, 'MASUK', nilaiRupiah, `Hasil tukar ${jumlahPoin} poin`]);

    return {
      poin_ditukar: jumlahPoin,
      nilai_rupiah: nilaiRupiah,
      sisa_poin: Number(u.poin_total) - jumlahPoin,
      saldo_baru: Number(u.saldo_simulasi) + nilaiRupiah,
    };
  });
}
