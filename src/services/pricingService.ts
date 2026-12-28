import { HargaTingkat, Mutu, Resep, Tarif } from '../types/domain';

// ============================================================================
// Deterministic Server-Side Pricing & Financial Formulas
// Spec Section 2: "Penentu harga: Rumus di server. AI tidak boleh menetapkan atau mengubah angka."
// Spec Section 10 & R3: Exact Rupiah integer math, invariant always balanced!
// ============================================================================

export const FAKTOR_MUTU: Record<Mutu, number> = {
  A: 1.0,
  B: 0.7,
  C: 0.0,
};

export const POIN_PER_KG = 3;
export const RUPIAH_PER_POIN = 10;
export const KOMISI_KARYA_PERSEN = 5;
export const KOMISI_PRELOVED_PERSEN = 5;
export const BATAS_SELISIH_BERAT_PERSEN = 2;
export const BIAYA_TPA_PER_KG = 217;
export const USULAN_PEMERINTAH_PER_KG = 200;

export function hitungFaktorMutu(mutu: Mutu): number {
  return FAKTOR_MUTU[mutu] ?? 0;
}

export function hitungUangWarga(beratGram: number, tarifWargaPerKg: number, mutu: Mutu): number {
  if (mutu === 'C' || beratGram <= 0) return 0;
  const faktor = hitungFaktorMutu(mutu);
  return Math.round((beratGram / 1000) * tarifWargaPerKg * faktor);
}

export function hitungUpahKurir(beratGram: number, tarifKurirPerKg: number): number {
  if (beratGram <= 0) return 0;
  return Math.round((beratGram / 1000) * tarifKurirPerKg);
}

export function hitungBagianApp(beratGram: number, tarifAppPerKg: number): number {
  if (beratGram <= 0) return 0;
  return Math.round((beratGram / 1000) * tarifAppPerKg);
}

export function hitungDanaDitahan(
  jumlahGram: number,
  tarifWarga: number,
  tarifKurir: number,
  tarifApp: number
): number {
  const hargaGrosir = tarifWarga + tarifKurir + tarifApp;
  return Math.round((jumlahGram / 1000) * hargaGrosir);
}

export interface ItemSetoranPembagian {
  setoran_id: string;
  warga_id: string;
  warga_nama: string;
  berat_timbang_gram: number;
  mutu: Mutu;
}

export interface HasilPembagianBahan {
  dana_ditahan: number;
  total_berat_timbang_gram: number;
  total_berat_dibayar_gram: number;
  rincian_warga: Array<{
    setoran_id: string;
    warga_id: string;
    warga_nama: string;
    berat_bayar_gram: number;
    berat_bayar_kg: number;
    mutu: Mutu;
    uang_warga: number;
    poin: number;
  }>;
  total_uang_warga: number;
  upah_kurir: number;
  bagian_app: number;
  biaya_poin_dari_app: number;
  bagian_app_bersih: number;
  total_poin_warga: number;
  sisa_pembeli: number;
  jumlah_keluar: number;
  seimbang: boolean;
  dampak_pemerintah: {
    biaya_tpa_dihemat: number;
    usulan_dukungan_kurir: number;
    total_kurir_dengan_dukungan: number;
  };
}

/**
 * Computes exact money split for a wholesale material delivery.
 * Enforces R3: Paid weight never exceeds ordered weight (jumlah_pesanan_gram).
 * Enforces F9 invariant: total_uang_warga + upah_kurir + bagian_app + sisa_pembeli === dana_ditahan.
 */
export function hitungPembagianPesananBahan(params: {
  dana_ditahan: number;
  jumlah_pesanan_gram: number;
  tarif_warga: number;
  tarif_kurir: number;
  tarif_app: number;
  setoran: ItemSetoranPembagian[];
}): HasilPembagianBahan {
  let sisaKuotaBayar = params.jumlah_pesanan_gram;
  let totalBeratTimbang = 0;
  let totalBeratDibayar = 0;
  let totalUangWarga = 0;
  let totalPoin = 0;

  const rincian_warga = params.setoran.map((s) => {
    totalBeratTimbang += s.berat_timbang_gram;
    // R3: Cap paid weight so total never exceeds pesanan
    const beratBayar = Math.max(0, Math.min(s.berat_timbang_gram, sisaKuotaBayar));
    sisaKuotaBayar = Math.max(0, sisaKuotaBayar - beratBayar);
    totalBeratDibayar += beratBayar;

    const uang = hitungUangWarga(beratBayar, params.tarif_warga, s.mutu);
    const poin = s.mutu === 'C' ? 0 : Math.round((beratBayar / 1000) * POIN_PER_KG);

    totalUangWarga += uang;
    totalPoin += poin;

    return {
      setoran_id: s.setoran_id,
      warga_id: s.warga_id,
      warga_nama: s.warga_nama,
      berat_bayar_gram: beratBayar,
      berat_bayar_kg: beratBayar / 1000,
      mutu: s.mutu,
      uang_warga: uang,
      poin,
    };
  });

  const upah_kurir = hitungUpahKurir(totalBeratDibayar, params.tarif_kurir);
  const bagian_app = hitungBagianApp(totalBeratDibayar, params.tarif_app);
  const biaya_poin_dari_app = totalPoin * RUPIAH_PER_POIN;
  const bagian_app_bersih = Math.max(0, bagian_app - biaya_poin_dari_app);
  const sisa_pembeli = params.dana_ditahan - totalUangWarga - upah_kurir - bagian_app;
  const jumlah_keluar = totalUangWarga + upah_kurir + bagian_app + sisa_pembeli;

  const kgDibayar = totalBeratDibayar / 1000;
  const biaya_tpa_dihemat = Math.round(kgDibayar * BIAYA_TPA_PER_KG);
  const usulan_dukungan_kurir = Math.round(kgDibayar * USULAN_PEMERINTAH_PER_KG);

  return {
    dana_ditahan: params.dana_ditahan,
    total_berat_timbang_gram: totalBeratTimbang,
    total_berat_dibayar_gram: totalBeratDibayar,
    rincian_warga,
    total_uang_warga: totalUangWarga,
    upah_kurir,
    bagian_app,
    biaya_poin_dari_app,
    bagian_app_bersih,
    total_poin_warga: totalPoin,
    sisa_pembeli,
    jumlah_keluar,
    seimbang: jumlah_keluar === params.dana_ditahan && sisa_pembeli >= 0,
    dampak_pemerintah: {
      biaya_tpa_dihemat,
      usulan_dukungan_kurir,
      total_kurir_dengan_dukungan: upah_kurir + usulan_dukungan_kurir,
    },
  };
}

/**
 * F8 Cocok Berat: Compares ordered weight, sum of home scale weights, and buyer received weight.
 * Discrepancy > 2% holds disbursement!
 */
export function hitungCocokBerat(
  pesananGram: number,
  timbanganRumahGram: number,
  diterimaPembeliGram: number
): {
  pesanan_kg: number;
  timbangan_rumah_kg: number;
  diterima_pembeli_kg: number;
  selisih_gram: number;
  selisih_persen: number;
  cocok: boolean;
  tahan_pencairan: boolean;
  ringkasan: string;
} {
  const dasar = Math.max(timbanganRumahGram, 1);
  const selisihGram = Math.abs(timbanganRumahGram - diterimaPembeliGram);
  const selisihPersen = Math.round((selisihGram / dasar) * 10000) / 100;
  const tahanPencairan = selisihPersen > BATAS_SELISIH_BERAT_PERSEN;

  return {
    pesanan_kg: pesananGram / 1000,
    timbangan_rumah_kg: timbanganRumahGram / 1000,
    diterima_pembeli_kg: diterimaPembeliGram / 1000,
    selisih_gram: selisihGram,
    selisih_persen: selisihPersen,
    cocok: !tahanPencairan,
    tahan_pencairan: tahanPencairan,
    ringkasan: tahanPencairan
      ? `Selisih ${selisihPersen}% melebihi batas 2%. Pencairan ditahan untuk pemeriksaan operator.`
      : `Berat cocok, selisih ${selisihPersen}% (di bawah batas 2%).`,
  };
}

/**
 * F13 Mau Buat Apa? — Calculates exact raw material needed from recipe table,
 * rounded UP to wholesale minimum and kelipatan!
 */
export function hitungKebutuhanBahanDariResep(
  resep: Resep,
  jumlahBuah: number,
  tarif: Tarif
): {
  produk: string;
  jumlah_buah: number;
  jenis_bahan: string;
  satuan: string;
  kebutuhan_bersih_gram: number;
  kebutuhan_bersih_kg: number;
  cadangan_persen: number;
  cadangan_gram: number;
  cadangan_kg: number;
  kebutuhan_total_gram: number;
  kebutuhan_total_kg: number;
  dipesan_gram: number;
  dipesan_kg: number;
  harga_per_satuan: number;
  rincian_biaya: {
    bahan_warga: number;
    upah_kurir: number;
    biaya_aplikasi: number;
    total_biaya: number;
  };
  sudah_diuji: boolean;
  peringatan_keamanan: string | null;
} {
  const bersihGram = Math.round(resep.kebutuhan_per_buah_gram * jumlahBuah);
  const cadanganGram = Math.round((bersihGram * resep.cadangan_persen) / 100);
  const totalGram = bersihGram + cadanganGram;

  // Round up to kelipatan_gram and at least min_beli_gram
  let dipesanGram = Math.ceil(totalGram / tarif.kelipatan_gram) * tarif.kelipatan_gram;
  if (dipesanGram < tarif.min_beli_gram) {
    dipesanGram = tarif.min_beli_gram;
  }

  const hargaGrosir = tarif.tarif_warga + tarif.tarif_kurir + tarif.tarif_app;
  const bahanWarga = Math.round((dipesanGram / 1000) * tarif.tarif_warga);
  const upahKurir = Math.round((dipesanGram / 1000) * tarif.tarif_kurir);
  const biayaAplikasi = Math.round((dipesanGram / 1000) * tarif.tarif_app);

  return {
    produk: resep.produk,
    jumlah_buah: jumlahBuah,
    jenis_bahan: resep.jenis_bahan,
    satuan: tarif.satuan,
    kebutuhan_bersih_gram: bersihGram,
    kebutuhan_bersih_kg: bersihGram / 1000,
    cadangan_persen: resep.cadangan_persen,
    cadangan_gram: cadanganGram,
    cadangan_kg: cadanganGram / 1000,
    kebutuhan_total_gram: totalGram,
    kebutuhan_total_kg: totalGram / 1000,
    dipesan_gram: dipesanGram,
    dipesan_kg: dipesanGram / 1000,
    harga_per_satuan: hargaGrosir,
    rincian_biaya: {
      bahan_warga: bahanWarga,
      upah_kurir: upahKurir,
      biaya_aplikasi: biayaAplikasi,
      total_biaya: bahanWarga + upahKurir + biayaAplikasi,
    },
    sudah_diuji: resep.sudah_diuji,
    peringatan_keamanan: resep.peringatan_keamanan || null,
  };
}

/**
 * F11 Tiered Wholesale Pricing for Karya Perajin
 */
export function hitungHargaKarya(
  hargaTingkat: HargaTingkat[],
  jumlah: number
): {
  jumlah: number;
  harga_satuan: number;
  total: number;
  bagian_app: number;
  pendapatan_perajin: number;
  tingkat_berikutnya: { min_jumlah: number; harga_satuan: number } | null;
} {
  const sorted = [...hargaTingkat].sort((a, b) => a.min_jumlah - b.min_jumlah);
  let matched = sorted[0];

  for (const tier of sorted) {
    if (jumlah >= tier.min_jumlah && (tier.max_jumlah === null || jumlah <= tier.max_jumlah)) {
      matched = tier;
      break;
    }
    if (jumlah >= tier.min_jumlah) {
      matched = tier;
    }
  }

  const nextTier = sorted.find((t) => t.min_jumlah > jumlah) || null;
  const total = matched.harga_satuan * jumlah;
  const bagianApp = Math.round((total * KOMISI_KARYA_PERSEN) / 100);
  const pendapatanPerajin = total - bagianApp;

  return {
    jumlah,
    harga_satuan: matched.harga_satuan,
    total,
    bagian_app: bagianApp,
    pendapatan_perajin: pendapatanPerajin,
    tingkat_berikutnya: nextTier
      ? { min_jumlah: nextTier.min_jumlah, harga_satuan: nextTier.harga_satuan }
      : null,
  };
}

/**
 * F14 Preloved Money Split (Page 11: Buyer pays harga + ongkir; App 5% of harga; Penjual 95% of harga; Kurir 100% ongkir)
 */
export function hitungPembagianPreloved(harga: number, ongkir: number): {
  dibayar_pembeli: number;
  penjual: number;
  kurir: number;
  aplikasi: number;
  jumlah_keluar: number;
  seimbang: boolean;
} {
  const dibayarPembeli = harga + ongkir;
  const aplikasi = Math.round((harga * KOMISI_PRELOVED_PERSEN) / 100);
  const penjual = harga - aplikasi;
  const kurir = ongkir;
  const jumlahKeluar = penjual + kurir + aplikasi;

  return {
    dibayar_pembeli: dibayarPembeli,
    penjual,
    kurir,
    aplikasi,
    jumlah_keluar: jumlahKeluar,
    seimbang: jumlahKeluar === dibayarPembeli,
  };
}
