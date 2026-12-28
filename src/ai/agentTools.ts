import { getDb, parseJson } from '../db/database';
import { generateId, hitungJarakKm, susunRuteTerdekat } from '../utils/geo';
import { hitungCocokBerat, hitungPembagianPesananBahan, hitungUangWarga, hitungUpahKurir } from '../services/pricingService';
import { kirimNotifikasi } from '../services/notificationService';
import { Mutu } from '../types/domain';

export async function logLangkahAgen(
  pesananId: string,
  langkah: number,
  fungsi: string,
  masukan: Record<string, unknown>,
  hasil: Record<string, unknown>
): Promise<void> {
  const db = getDb();
  await db.execute(
    `INSERT INTO catatan_agen (id, pesanan_id, langkah, fungsi, masukan, hasil)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [generateId('LOG'), pesananId, langkah, fungsi, JSON.stringify(masukan), JSON.stringify(hasil)]
  );
}

export async function toolBacaPesanan(pesananId: string) {
  const db = getDb();
  const pesanan = await db.queryOne<{
    id: string;
    pembeli_id: string;
    pembeli_nama: string;
    pembeli_lat: number;
    pembeli_lon: number;
    pembeli_kecamatan: string;
    jenis: string;
    jumlah_gram: number;
    mutu_min: 'A' | 'B';
    tenggat: string;
    tarif_warga_terkunci: number;
    tarif_kurir_terkunci: number;
    tarif_app_terkunci: number;
    dana_ditahan: number;
    status: string;
  }>(
    `SELECT p.*, u.nama as pembeli_nama, u.lat as pembeli_lat, u.lon as pembeli_lon, u.kecamatan as pembeli_kecamatan
     FROM pesanan_bahan p JOIN pengguna u ON u.id = p.pembeli_id
     WHERE p.id = ?`,
    [pesananId]
  );

  if (!pesanan) {
    return { ok: false, error: 'PESANAN_TIDAK_DITEMUKAN' };
  }

  const aktif = await db.queryAll<{
    id: string;
    warga_id: string;
    berat_perkiraan_gram: number;
    berat_timbang_gram: number | null;
    mutu: Mutu;
    status: string;
  }>(
    `SELECT id, warga_id, berat_perkiraan_gram, berat_timbang_gram, mutu, status
     FROM setoran
     WHERE pesanan_id = ? AND cadangan = FALSE AND status IN ('DITAWARI', 'DIJADWALKAN', 'DITIMBANG', 'DITERIMA', 'DIBAYAR')`,
    [pesananId]
  );

  const terkumpulGram = aktif.reduce((acc, s) => acc + Number(s.berat_timbang_gram ?? s.berat_perkiraan_gram), 0);
  const jumlahGram = Number(pesanan.jumlah_gram);
  const sisaKebutuhanGram = Math.max(0, jumlahGram - terkumpulGram);

  return {
    ok: true,
    pesanan_id: pesanan.id,
    pembeli_id: pesanan.pembeli_id,
    pembeli_nama: pesanan.pembeli_nama,
    pembeli_lat: Number(pesanan.pembeli_lat),
    pembeli_lon: Number(pesanan.pembeli_lon),
    jenis: pesanan.jenis,
    jumlah_gram: jumlahGram,
    jumlah_kg: jumlahGram / 1000,
    terkumpul_gram: terkumpulGram,
    terkumpul_kg: terkumpulGram / 1000,
    sisa_kebutuhan_gram: sisaKebutuhanGram,
    sisa_kebutuhan_kg: sisaKebutuhanGram / 1000,
    mutu_min: pesanan.mutu_min,
    tenggat: pesanan.tenggat,
    dana_ditahan: Number(pesanan.dana_ditahan),
    status: pesanan.status,
    setoran_aktif: aktif,
  };
}

export interface CalonSetoran {
  setoran_id: string;
  warga_id: string;
  warga_nama: string;
  kecamatan: string;
  lat: number;
  lon: number;
  berat_gram: number;
  berat_kg: number;
  mutu: Mutu;
  jarak_km: number;
  skor_keandalan: number;
}

export interface GugurSetoran {
  setoran_id: string;
  warga_nama: string;
  berat_kg: number;
  mutu: Mutu;
  jarak_km: number;
  alasan: string;
}

export async function toolCariSetoran(pesananId: string, radiusKm = 5, excludeIds: string[] = []) {
  const db = getDb();
  const info = await toolBacaPesanan(pesananId);
  if (!info.ok || info.pembeli_lat === undefined || info.pembeli_lon === undefined) {
    return { ok: false, error: 'PESANAN_TIDAK_DITEMUKAN', layak: [] as CalonSetoran[], gugur: [] as GugurSetoran[] };
  }

  const tarif = await db.queryOne<{ min_setor_gram: number }>(`SELECT min_setor_gram FROM tarif WHERE jenis = ?`, [
    info.jenis,
  ]);
  const minSetorGram = Number(tarif?.min_setor_gram ?? 2000);

  const semuaDiajukan = await db.queryAll<{
    id: string;
    warga_id: string;
    warga_nama: string;
    kecamatan: string;
    lat: number;
    lon: number;
    berat_perkiraan_gram: number;
    mutu: Mutu;
    skor_keandalan: number;
  }>(
    `SELECT s.*, u.nama as warga_nama, u.kecamatan, u.lat, u.lon, u.skor_keandalan
     FROM setoran s JOIN pengguna u ON u.id = s.warga_id
     WHERE s.jenis = ? AND s.status = 'DIAJUKAN' AND (s.pesanan_id IS NULL OR s.pesanan_id = ?)`,
    [info.jenis, pesananId]
  );

  const layak: CalonSetoran[] = [];
  const gugur: GugurSetoran[] = [];

  for (const s of semuaDiajukan) {
    if (excludeIds.includes(s.id)) continue;

    const beratGram = Number(s.berat_perkiraan_gram);
    const jarak = hitungJarakKm(info.pembeli_lat, info.pembeli_lon, Number(s.lat), Number(s.lon));
    const alasanGugur: string[] = [];

    if (beratGram < minSetorGram) alasanGugur.push(`di bawah ${minSetorGram / 1000} kg`);
    if (jarak > radiusKm) alasanGugur.push(`lebih dari ${radiusKm} km (${jarak} km)`);
    if (s.mutu === 'C') alasanGugur.push('mutu C');
    else if (info.mutu_min === 'A' && s.mutu !== 'A') alasanGugur.push('mutu di bawah A');

    if (alasanGugur.length > 0) {
      gugur.push({
        setoran_id: s.id,
        warga_nama: s.warga_nama,
        berat_kg: beratGram / 1000,
        mutu: s.mutu,
        jarak_km: jarak,
        alasan: alasanGugur.join(', '),
      });
    } else {
      layak.push({
        setoran_id: s.id,
        warga_id: s.warga_id,
        warga_nama: s.warga_nama,
        kecamatan: s.kecamatan,
        lat: Number(s.lat),
        lon: Number(s.lon),
        berat_gram: beratGram,
        berat_kg: beratGram / 1000,
        mutu: s.mutu,
        jarak_km: jarak,
        skor_keandalan: Number(s.skor_keandalan),
      });
    }
  }

  layak.sort((a, b) => {
    if (Math.abs(a.jarak_km - b.jarak_km) > 0.05) return a.jarak_km - b.jarak_km;
    return b.skor_keandalan - a.skor_keandalan;
  });

  return {
    ok: true,
    radius_km: radiusKm,
    jumlah_diperiksa: layak.length + gugur.length,
    layak,
    gugur,
  };
}

export async function toolBuatRencana(pesananId: string, radiusKm = 5, kapasitasGram = 150000) {
  const db = getDb();
  const info = await toolBacaPesanan(pesananId);
  if (!info.ok || info.pembeli_lat === undefined || info.pembeli_lon === undefined) {
    return { ok: false, error: 'PESANAN_TIDAK_DITEMUKAN' };
  }

  const pencarian = await toolCariSetoran(pesananId, radiusKm);
  const targetGram = info.jumlah_gram!;
  const maxPlanGram = Math.round(targetGram * 1.05);

  let totalGram = info.terkumpul_gram!;
  const dipilihBaru: CalonSetoran[] = [];

  for (const s of pencarian.layak) {
    if (totalGram >= targetGram) break;
    if (totalGram + s.berat_gram <= maxPlanGram && totalGram + s.berat_gram <= kapasitasGram) {
      dipilihBaru.push(s);
      totalGram += s.berat_gram;
    }
  }

  const existingPoints: Array<{ id: string; nama: string; lat: number; lon: number }> = [];
  for (const a of info.setoran_aktif || []) {
    const u = await db.queryOne<{ nama: string; lat: number; lon: number }>(
      `SELECT nama, lat, lon FROM pengguna WHERE id = ?`,
      [a.warga_id]
    );
    if (u) existingPoints.push({ id: a.id, nama: u.nama, lat: Number(u.lat), lon: Number(u.lon) });
  }

  const newPoints = dipilihBaru.map((s) => ({ id: s.setoran_id, nama: s.warga_nama, lat: s.lat, lon: s.lon }));
  const kurir = await db.queryOne<{ id: string; nama: string; lat: number; lon: number }>(
    `SELECT id, nama, lat, lon FROM pengguna WHERE kurir_siap = TRUE LIMIT 1`
  );

  const rute = susunRuteTerdekat(
    [...existingPoints, ...newPoints],
    { id: info.pembeli_id!, nama: info.pembeli_nama!, lat: info.pembeli_lat, lon: info.pembeli_lon },
    kurir ? { lat: Number(kurir.lat), lon: Number(kurir.lon) } : undefined
  );

  const tarif = (await db.queryOne<{ tarif_warga: number; tarif_kurir: number; tarif_app: number }>(
    `SELECT tarif_warga, tarif_kurir, tarif_app FROM tarif WHERE jenis = ?`,
    [info.jenis]
  ))!;

  const beratBayarGram = Math.min(totalGram, targetGram);
  const estimasiUpahKurir = hitungUpahKurir(beratBayarGram, Number(tarif.tarif_kurir));
  const terjauhKm = dipilihBaru.reduce((max, s) => Math.max(max, s.jarak_km), 0);

  return {
    ok: true,
    terpenuhi: totalGram >= targetGram,
    target_kg: targetGram / 1000,
    total_kg: totalGram / 1000,
    kurang_kg: Math.max(0, (targetGram - totalGram) / 1000),
    setoran_baru: dipilihBaru.map((s) => s.setoran_id),
    detail_dipilih: dipilihBaru,
    gugur: pencarian.gugur,
    urutan_rute: rute.urutan,
    jarak_total_km: rute.jarakTotalKm,
    titik_terjauh_km: terjauhKm,
    estimasi_upah_kurir: estimasiUpahKurir,
    kurir_disarankan: kurir?.id || 'USR-SENO',
  };
}

export async function toolCariCadangan(pesananId: string, excludeSetoranIds: string[], radiusKm = 5) {
  const pencarian = await toolCariSetoran(pesananId, radiusKm, excludeSetoranIds);
  const cadangan = pencarian.layak.slice(0, 2);
  return {
    ok: true,
    jumlah_cadangan: cadangan.length,
    cadangan: cadangan.map((c) => ({
      setoran_id: c.setoran_id,
      warga_nama: c.warga_nama,
      berat_kg: c.berat_kg,
      jarak_km: c.jarak_km,
    })),
  };
}

export async function toolPerluasRadius(pesananId: string, radiusBaruKm = 10) {
  const pencarian = await toolCariSetoran(pesananId, radiusBaruKm);
  const diLuar5Km = pencarian.layak.filter((s) => s.jarak_km > 5);
  const biayaTambahanPerKm = 2500;
  const opsi = diLuar5Km.map((s) => {
    const ekstraKm = Math.round((s.jarak_km - 5) * 10) / 10;
    const tambahanOngkos = Math.round(ekstraKm * biayaTambahanPerKm * 2);
    return {
      ...s,
      ekstra_km: ekstraKm,
      tambahan_ongkos: tambahanOngkos,
      layak_ekonomis: tambahanOngkos <= s.berat_kg * 1000,
    };
  });

  return {
    ok: true,
    radius_baru_km: radiusBaruKm,
    calon_luar_radius: opsi,
    perlu_persetujuan: 'PERAJIN',
  };
}

export async function toolUbahTenggat(pesananId: string, tambahHari = 1) {
  const info = await toolBacaPesanan(pesananId);
  if (!info.ok || !info.tenggat) return { ok: false, error: 'PESANAN_TIDAK_DITEMUKAN' };

  const current = new Date(info.tenggat);
  const baru = new Date(current.getTime() + tambahHari * 24 * 60 * 60 * 1000);

  return {
    ok: true,
    tenggat_lama: info.tenggat,
    tenggat_baru: baru.toISOString(),
    tambah_hari: tambahHari,
    tambahan_ongkos: 0,
    alasan: `Menunda tenggat ${tambahHari} hari memberi waktu penyetor dalam radius 5 km tanpa tambahan ongkos kurir.`,
    perlu_persetujuan: 'PERAJIN',
  };
}

export async function toolKirimSebagian(pesananId: string) {
  const info = await toolBacaPesanan(pesananId);
  if (!info.ok) return { ok: false, error: 'PESANAN_TIDAK_DITEMUKAN' };

  return {
    ok: true,
    terkumpul_kg: info.terkumpul_kg,
    target_kg: info.jumlah_kg,
    kurang_kg: info.sisa_kebutuhan_kg,
    alasan: `Kirim ${info.terkumpul_kg} kg yang sudah terkumpul sekarang. Sisa dana dari kekurangan ${info.sisa_kebutuhan_kg} kg otomatis dikembalikan ke pembeli.`,
    perlu_persetujuan: 'PERAJIN',
  };
}

export async function toolBuatPersetujuanRencana(params: {
  pesananId: string;
  pembeliId: string;
  jenis: 'RENCANA_AGEN' | 'GANTI_PENYETOR' | 'PERLUAS_RADIUS' | 'UBAH_TENGGAT' | 'KIRIM_SEBAGIAN';
  isi: Record<string, unknown>;
  pesanNotif: string;
}) {
  const db = getDb();
  const id = generateId('PST');

  await db.execute(
    `UPDATE persetujuan SET keputusan = 'TOLAK', catatan_keputusan = 'Digantikan usulan agen terbaru', waktu_keputusan = CURRENT_TIMESTAMP
     WHERE objek_id = ? AND jenis IN ('RENCANA_AGEN', 'GANTI_PENYETOR', 'PERLUAS_RADIUS', 'UBAH_TENGGAT', 'KIRIM_SEBAGIAN') AND keputusan = 'MENUNGGU'`,
    [params.pesananId]
  );

  await db.execute(
    `INSERT INTO persetujuan (id, jenis, objek_id, isi, diminta_dari, peran_penyetuju, keputusan)
     VALUES (?, ?, ?, ?, ?, 'PERAJIN', 'MENUNGGU')`,
    [id, params.jenis, params.pesananId, JSON.stringify(params.isi), params.pembeliId]
  );

  await kirimNotifikasi(params.pembeliId, params.pesanNotif, `/operator/pesanan/${params.pesananId}`);
  return { persetujuan_id: id, perlu_persetujuan: 'PERAJIN' };
}

export async function toolAjukanPencairan(pengantaranId: string) {
  const db = getDb();
  const pengantaran = await db.queryOne<{
    id: string;
    pesanan_id: string;
    kurir_id: string;
    urutan_setoran: unknown;
    berat_timbang_total_gram: number;
    berat_diterima_gram: number | null;
    status: string;
  }>(`SELECT * FROM pengantaran WHERE id = ?`, [pengantaranId]);

  if (!pengantaran) return { ok: false, error: 'PENGANTARAN_TIDAK_DITEMUKAN' };

  const pesanan = (await db.queryOne<{
    id: string;
    pembeli_id: string;
    jumlah_gram: number;
    tarif_warga_terkunci: number;
    tarif_kurir_terkunci: number;
    tarif_app_terkunci: number;
    dana_ditahan: number;
  }>(`SELECT * FROM pesanan_bahan WHERE id = ?`, [pengantaran.pesanan_id]))!;

  const setoranIds = parseJson<string[]>(pengantaran.urutan_setoran, []);
  const rows: Array<{
    id: string;
    warga_id: string;
    warga_nama: string;
    berat_perkiraan_gram: number;
    berat_timbang_gram: number | null;
    mutu: Mutu;
  }> = [];

  for (const sid of setoranIds) {
    const r = await db.queryOne<{
      id: string;
      warga_id: string;
      warga_nama: string;
      berat_perkiraan_gram: number;
      berat_timbang_gram: number | null;
      mutu: Mutu;
    }>(
      `SELECT s.*, u.nama as warga_nama FROM setoran s JOIN pengguna u ON u.id = s.warga_id
       WHERE s.id = ? AND s.status IN ('DITIMBANG', 'DITERIMA')`,
      [sid]
    );
    if (r) rows.push(r);
  }

  const timbangRumahGram = rows.reduce((acc, r) => acc + Number(r.berat_timbang_gram ?? r.berat_perkiraan_gram), 0);
  const diterimaGram = Number(pengantaran.berat_diterima_gram ?? timbangRumahGram);
  const cocokBerat = hitungCocokBerat(Number(pesanan.jumlah_gram), timbangRumahGram, diterimaGram);

  const pembagian = hitungPembagianPesananBahan({
    dana_ditahan: Number(pesanan.dana_ditahan),
    jumlah_pesanan_gram: Number(pesanan.jumlah_gram),
    tarif_warga: Number(pesanan.tarif_warga_terkunci),
    tarif_kurir: Number(pesanan.tarif_kurir_terkunci),
    tarif_app: Number(pesanan.tarif_app_terkunci),
    setoran: rows.map((r) => ({
      setoran_id: r.id,
      warga_id: r.warga_id,
      warga_nama: r.warga_nama,
      berat_timbang_gram: Number(r.berat_timbang_gram ?? r.berat_perkiraan_gram),
      mutu: r.mutu,
    })),
  });

  const setoranPerluDiperiksa = cocokBerat.tahan_pencairan
    ? rows
        .filter((r) => Math.abs(Number(r.berat_timbang_gram ?? r.berat_perkiraan_gram) - Number(r.berat_perkiraan_gram)) > 0)
        .map((r) => ({
          setoran_id: r.id,
          warga_nama: r.warga_nama,
          perkiraan_kg: Number(r.berat_perkiraan_gram) / 1000,
          timbangan_kg: Number(r.berat_timbang_gram ?? r.berat_perkiraan_gram) / 1000,
        }))
    : [];

  const pstId = generateId('PST');
  const jenisPst = cocokBerat.tahan_pencairan ? 'SENGKETA_BERAT' : 'PENCAIRAN_BAHAN';
  const dimintaDari = cocokBerat.tahan_pencairan ? 'USR-OPERATOR' : pesanan.pembeli_id;
  const peranPenyetuju = cocokBerat.tahan_pencairan ? 'OPERATOR' : 'PERAJIN';

  const isi = {
    pengantaran_id: pengantaran.id,
    pesanan_id: pesanan.id,
    cocok_berat: cocokBerat,
    pembagian,
    tombol_setuju_aktif: !cocokBerat.tahan_pencairan,
    setoran_perlu_diperiksa: setoranPerluDiperiksa,
    alasan: cocokBerat.ringkasan,
    risiko: cocokBerat.tahan_pencairan
      ? `Selisih berat ${cocokBerat.selisih_persen}% melebihi batas 2%. Perlu verifikasi operator sebelum dana dicairkan.`
      : 'Semua berat cocok dalam batas toleransi 2%. Total keluar sama persis dengan dana ditahan.',
  };

  await db.execute(
    `INSERT INTO persetujuan (id, jenis, objek_id, isi, diminta_dari, peran_penyetuju, keputusan)
     VALUES (?, ?, ?, ?, ?, ?, 'MENUNGGU')`,
    [pstId, jenisPst, pengantaran.id, JSON.stringify(isi), dimintaDari, peranPenyetuju]
  );

  if (cocokBerat.tahan_pencairan) {
    await db.execute(`UPDATE pengantaran SET status = 'DITAHAN', updated_at = CURRENT_TIMESTAMP WHERE id = ?`, [
      pengantaran.id,
    ]);
    await db.execute(`UPDATE pesanan_bahan SET status = 'SELISIH', updated_at = CURRENT_TIMESTAMP WHERE id = ?`, [
      pesanan.id,
    ]);
    await kirimNotifikasi(
      'USR-OPERATOR',
      `Sengketa berat pada ${pesanan.id}: selisih ${cocokBerat.selisih_persen}%. Pencairan ditahan.`,
      `/operator/pesanan/${pesanan.id}`
    );
  } else {
    await kirimNotifikasi(
      pesanan.pembeli_id,
      `Barang pesanan ${pesanan.id} cocok (${cocokBerat.diterima_pembeli_kg} kg). Setujui pencairan dana Rp${Number(pesanan.dana_ditahan).toLocaleString('id-ID')}.`,
      `/grosir/pesanan/${pesanan.id}`
    );
  }

  return {
    ok: true,
    persetujuan_id: pstId,
    jenis: jenisPst,
    perlu_persetujuan: peranPenyetuju,
    cocok_berat: cocokBerat,
    pembagian,
  };
}

export function hitungEstimasiHargaSetoran(beratGram: number, tarifWarga: number, mutu: Mutu): number {
  return hitungUangWarga(beratGram, tarifWarga, mutu);
}
