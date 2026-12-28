import { getDb, parseJson } from '../db/database';
import { hitungJarakKm } from '../utils/geo';
import { generateJsonWithGemini } from './geminiClient';
import { hitungHargaKarya, hitungKebutuhanBahanDariResep } from '../services/pricingService';
import { HargaTingkat, JenisBahan, Mutu, OpsiMerek, Peran, Resep, Tarif } from '../types/domain';

export const BARANG_BAHAN_DITOLAK = [
  'baterai',
  'lampu',
  'obat',
  'limbah medis',
  'jarum suntik',
  'pestisida',
  'popok',
  'pembalut',
];

export const BARANG_PRELOVED_DITOLAK = [
  'pakaian dalam',
  'kosmetik',
  'obat',
  'makanan',
  'barang tiruan',
  'kw',
  'helm bekas benturan',
  'helm retak',
  'kursi mobil bayi',
  'elektronik',
  'hp',
  'laptop',
  'tv',
  'kulkas',
];

export const KLAIM_TERLARANG_BRANDING = [
  'paling ramah lingkungan',
  'tahan air',
  'waterproof',
  'aman untuk makanan',
  'food grade',
  'pertama di indonesia',
  '100% steril',
];

export async function hitungKuotaTerbuka(jenis: JenisBahan) {
  const db = getDb();
  const orders = await db.queryAll<{ id: string; jumlah_gram: number }>(
    `SELECT id, jumlah_gram FROM pesanan_bahan
     WHERE jenis = ? AND status IN ('DANA_DITAHAN', 'MENGUMPULKAN', 'KURANG')`,
    [jenis]
  );

  let totalPesanan = 0;
  let terkumpul = 0;
  for (const o of orders) {
    totalPesanan += Number(o.jumlah_gram);
    const sumRow = await db.queryOne<{ total: number }>(
      `SELECT COALESCE(SUM(COALESCE(berat_timbang_gram, berat_perkiraan_gram)), 0) as total
       FROM setoran
       WHERE pesanan_id = ? AND cadangan = FALSE AND status IN ('DITAWARI', 'DIJADWALKAN', 'DITIMBANG', 'DITERIMA', 'DIBAYAR')`,
      [o.id]
    );
    terkumpul += Number(sumRow?.total ?? 0);
  }

  const sisa = Math.max(0, totalPesanan - terkumpul);
  return {
    jenis,
    total_pesanan_gram: totalPesanan,
    terkumpul_gram: terkumpul,
    sisa_kuota_gram: sisa,
    sisa_kuota_kg: Math.round((sisa / 1000) * 10) / 10,
    tersedia: sisa > 0,
    tombol: (sisa > 0 ? 'Jemput Sekarang' : 'Beri Tahu Saya') as 'Jemput Sekarang' | 'Beri Tahu Saya',
    pesanan_terbuka_ids: orders.map((o) => o.id),
  };
}

export async function getBerandaSaran(userId: string, peranOpsional?: Peran) {
  const db = getDb();
  const user = await db.queryOne<{
    id: string;
    nama: string;
    peran: unknown;
    lat: number;
    lon: number;
    saldo_simulasi: number;
    saldo_tertunda: number;
    poin_total: number;
    kurir_siap: boolean | number;
  }>(`SELECT * FROM pengguna WHERE id = ?`, [userId]);

  if (!user) throw new Error('PENGGUNA_TIDAK_DITEMUKAN');

  const roles = parseJson<Peran[]>(user.peran, ['WARGA']);
  const isUnifiedMode = !peranOpsional;
  const role: Peran = peranOpsional || roles[0] || 'WARGA';

  // Ringkasan aktivitas terpadu 1 akun (seperti Shopee: jual, beli, setor, karya, mode kurir dalam 1 akun)
  const [cntPesananAktif, cntSetoranAktif, cntPrelovedAktif, cntKaryaAktif, cntNotifBelumDibaca] = await Promise.all([
    db.queryOne<{ c: number }>(`SELECT COUNT(*) as c FROM pesanan_bahan WHERE pembeli_id = ? AND status NOT IN ('SELESAI', 'BATAL')`, [user.id]),
    db.queryOne<{ c: number }>(`SELECT COUNT(*) as c FROM setoran WHERE warga_id = ? AND status NOT IN ('DIBAYAR', 'BATAL', 'DITOLAK')`, [user.id]),
    db.queryOne<{ c: number }>(`SELECT COUNT(*) as c FROM barang_preloved WHERE penjual_id = ? AND status IN ('TERBIT', 'DANA_DITAHAN')`, [user.id]),
    db.queryOne<{ c: number }>(`SELECT COUNT(*) as c FROM karya WHERE perajin_id = ? AND status = 'TERBIT'`, [user.id]),
    db.queryOne<{ c: number }>(`SELECT COUNT(*) as c FROM notifikasi WHERE penerima_id = ? AND sudah_dibaca = FALSE`, [user.id]),
  ]);

  const ringkasan_akun = {
    mode_terpadu: isUnifiedMode,
    saldo_simulasi: Number(user.saldo_simulasi),
    saldo_tertunda: Number(user.saldo_tertunda),
    poin_total: Number(user.poin_total),
    mode_kurir_aktif: Boolean(user.kurir_siap),
    pesanan_bahan_aktif: Number(cntPesananAktif?.c ?? 0),
    setoran_aktif: Number(cntSetoranAktif?.c ?? 0),
    preloved_aktif: Number(cntPrelovedAktif?.c ?? 0),
    karya_aktif: Number(cntKaryaAktif?.c ?? 0),
    notifikasi_belum_dibaca: Number(cntNotifBelumDibaca?.c ?? 0),
  };

  // Priority 1: Pending human decision (Kartu Setuju) — checks by user ID (and role only if explicit)
  const pendingApproval = isUnifiedMode
    ? await db.queryOne<{ id: string; jenis: string; objek_id: string; isi: unknown }>(
        `SELECT id, jenis, objek_id, isi FROM persetujuan
         WHERE diminta_dari = ? AND keputusan = 'MENUNGGU'
         ORDER BY waktu DESC LIMIT 1`,
        [user.id]
      )
    : await db.queryOne<{ id: string; jenis: string; objek_id: string; isi: unknown }>(
        `SELECT id, jenis, objek_id, isi FROM persetujuan
         WHERE (diminta_dari = ? OR peran_penyetuju = ?) AND keputusan = 'MENUNGGU'
         ORDER BY waktu DESC LIMIT 1`,
        [user.id, role]
      );

  if (pendingApproval) {
    const isi = parseJson<Record<string, unknown>>(pendingApproval.isi, {});
    return {
      kondisi: 'MENUNGGU_KEPUTUSAN',
      peran: isUnifiedMode ? 'TERPADU' : role,
      saran:
        pendingApproval.jenis === 'GANTI_PENYETOR'
          ? 'Ada penyetor batal, agen sudah menyiapkan penggantinya.'
          : pendingApproval.jenis === 'SENGKETA_BERAT'
          ? 'Ada selisih berat di atas 2% yang menahan pencairan.'
          : pendingApproval.jenis === 'PENCAIRAN_BAHAN'
          ? 'Barang sudah cocok beratnya. Setujui pencairan dana?'
          : 'Ada keputusan yang menunggu persetujuanmu.',
      alasan: String(isi.alasan || 'Periksa nilai, alasan, dan risiko pada Kartu Setuju.'),
      tombol: 'Periksa usulan',
      tujuan:
        role === 'KURIR'
          ? '/kurir'
          : pendingApproval.jenis === 'PENCAIRAN_BAHAN'
          ? `/grosir/pesanan/${isi.pesanan_id || pendingApproval.objek_id}`
          : `/operator/pesanan/${isi.pesanan_id || pendingApproval.objek_id}`,
      persetujuan_id: pendingApproval.id,
      ringkasan_akun,
    };
  }

  // Priority 1b: Deposit weighed by courier waiting for user weight confirmation (works for ANY unified user!)
  if (isUnifiedMode || role === 'WARGA') {
    const menungguBerat = await db.queryOne<{ id: string; berat_perkiraan_gram: number; berat_timbang_gram: number }>(
      `SELECT id, berat_perkiraan_gram, berat_timbang_gram FROM setoran
       WHERE warga_id = ? AND status = 'DITIMBANG' AND warga_setuju_berat = FALSE LIMIT 1`,
      [user.id]
    );

    if (menungguBerat) {
      return {
        kondisi: 'MENUNGGU_KEPUTUSAN',
        peran: isUnifiedMode ? 'TERPADU' : role,
        saran: `Kurir menimbang ${Number(menungguBerat.berat_timbang_gram) / 1000} kg, perkiraanmu ${Number(menungguBerat.berat_perkiraan_gram) / 1000} kg. Setujui berat ini?`,
        alasan: 'Harga akhir dihitung ulang sesuai hasil timbangan kurir di depan rumah.',
        tombol: 'Setujui berat',
        tujuan: `/setoran/${menungguBerat.id}`,
        ringkasan_akun,
      };
    }
  }

  // Priority 2: Active ongoing activity (courier task if kurir_siap, or active deposit pickup)
  if ((isUnifiedMode && Boolean(user.kurir_siap)) || role === 'KURIR') {
    const tugas = await db.queryOne<{ id: string; urutan_setoran: unknown; berat_rencana_gram: number }>(
      `SELECT id, urutan_setoran, berat_rencana_gram FROM pengantaran
       WHERE kurir_id = ? AND status IN ('DITAWARKAN', 'DITERIMA_KURIR', 'BERJALAN') LIMIT 1`,
      [user.id]
    );

    if (tugas) {
      const titik = parseJson<string[]>(tugas.urutan_setoran, []).length;
      const upah = Math.round((Number(tugas.berat_rencana_gram) / 1000) * 700);
      return {
        kondisi: 'KEGIATAN_BERJALAN',
        peran: isUnifiedMode ? 'TERPADU' : role,
        saran: `Ada ${titik} titik searah dengan estimasi upah Rp${upah.toLocaleString('id-ID')}.`,
        alasan: 'Rute sudah disusun berurutan menuju pembeli agar hemat jarak.',
        tombol: 'Lihat tugas',
        tujuan: '/kurir',
        ringkasan_akun,
      };
    }
  }

  if (isUnifiedMode || role === 'WARGA') {
    const aktif = await db.queryOne<{ id: string; jenis: string; jam_jemput: string }>(
      `SELECT id, jenis, jam_jemput FROM setoran
       WHERE warga_id = ? AND status IN ('DITAWARI', 'DIJADWALKAN') LIMIT 1`,
      [user.id]
    );

    if (aktif) {
      return {
        kondisi: 'KEGIATAN_BERJALAN',
        peran: isUnifiedMode ? 'TERPADU' : role,
        saran: `Kurir terjadwal menjemput (${aktif.jam_jemput}). Siapkan ${aktif.jenis.replace('_', ' ')}mu.`,
        alasan: 'Setoranmu sudah masuk jadwal penjemputan tanpa perlu keluar rumah.',
        tombol: 'Lacak setoran',
        tujuan: `/setoran/${aktif.id}`,
        ringkasan_akun,
      };
    }
  }

  // Priority 3: Pending balance waiting for disbursement
  if ((isUnifiedMode || role === 'WARGA') && Number(user.saldo_tertunda) > 0) {
    return {
      kondisi: 'SALDO_TERTUNDA',
      peran: isUnifiedMode ? 'TERPADU' : role,
      saran: `Saldo tertunda Rp${Number(user.saldo_tertunda).toLocaleString('id-ID')} menunggu barang diterima pembeli.`,
      alasan: 'Begitu berat dicocokkan dan disetujui, saldo langsung bisa dicairkan.',
      tombol: 'Lihat saldo',
      tujuan: '/saldo',
      ringkasan_akun,
    };
  }

  // Priority 4: Matching opportunity
  // If user has their own Karya with low stock (< 50), prioritize restocking materials!
  if (isUnifiedMode || role === 'PERAJIN' || role === 'PEMBELI_BAHAN') {
    const karyaRendah = await db.queryOne<{ id: string; nama: string; stok: number }>(
      `SELECT id, nama, stok FROM karya WHERE perajin_id = ? ORDER BY stok ASC LIMIT 1`,
      [user.id]
    );
    if (karyaRendah && Number(karyaRendah.stok) < 50) {
      return {
        kondisi: 'PELUANG',
        peran: isUnifiedMode ? 'TERPADU' : role,
        saran: `Stok ${karyaRendah.nama} tinggal ${karyaRendah.stok} buah, padahal ada permintaan 50 buah. Mau hitung bahannya?`,
        alasan: 'Gunakan Mau Buat Apa untuk menghitung kebutuhan kardus grosir secara akurat.',
        tombol: 'Hitung bahan',
        tujuan: '/perajin/buat',
        ringkasan_akun,
      };
    }

    if (!isUnifiedMode) {
      return {
        kondisi: 'PELUANG',
        peran: role,
        saran: 'Siap produksi batch baru? Hitung kebutuhan bahan grosir dari ide produkmu.',
        alasan: 'Agen AI akan menggabungkan setoran warga di sekitar bengkelmu.',
        tombol: 'Pesan bahan',
        tujuan: '/grosir/pesan',
        ringkasan_akun,
      };
    }
  }

  if (!isUnifiedMode && role === 'PEMBELI_KARYA') {
    return {
      kondisi: 'PELUANG',
      peran: role,
      saran: 'Acaramu dua minggu lagi. Pesanan 50 organizer meja masih sempat dibuat.',
      alasan: 'Tersedia harga grosir bertingkat mulai 10 buah lengkap dengan Akta Lahir Produk.',
      tombol: 'Lihat penawaran',
      tujuan: '/karya/KRY-001',
      ringkasan_akun,
    };
  }

  if (role === 'OPERATOR') {
    return {
      kondisi: 'PELUANG',
      peran: role,
      saran: 'Semua transaksi berjalan normal. Pantau pesanan bahan aktif dan sengketa berat di sini.',
      alasan: 'Operator menangani sengketa selisih berat > 2% serta pencairan karya dan preloved.',
      tombol: 'Buka dasbor operator',
      tujuan: '/operator/pesanan/PB-002',
      ringkasan_akun,
    };
  }

  // Live open quota check (kardus -> botol PET -> minyak jelantah)
  const kuotaKardus = await hitungKuotaTerbuka('kardus');
  const kuotaPet = await hitungKuotaTerbuka('botol_pet');
  const kuotaJelantah = await hitungKuotaTerbuka('minyak_jelantah');

  if (kuotaKardus.tersedia) {
    const nearestOrder = await db.queryOne<{ jumlah_gram: number; lat: number; lon: number }>(
      `SELECT p.jumlah_gram, u.lat, u.lon FROM pesanan_bahan p JOIN pengguna u ON u.id = p.pembeli_id
       WHERE p.jenis = 'kardus' AND p.status IN ('DANA_DITAHAN', 'MENGUMPULKAN', 'KURANG') LIMIT 1`
    );
    const jarak = nearestOrder
      ? Math.round(hitungJarakKm(Number(user.lat), Number(user.lon), Number(nearestOrder.lat), Number(nearestOrder.lon)) * 10) / 10
      : 1.0;
    return {
      kondisi: 'PELUANG',
      peran: isUnifiedMode ? 'TERPADU' : role,
      saran: 'Punya kardus di rumah?',
      alasan: `Ada perajin ${jarak} km dari rumahmu yang butuh ${kuotaKardus.sisa_kuota_kg} kg kardus.`,
      tombol: 'Foto dan jemput',
      tujuan: '/jemput?jenis=kardus',
      ringkasan_akun,
    };
  }

  if (kuotaPet.tersedia) {
    return {
      kondisi: 'PELUANG',
      peran: isUnifiedMode ? 'TERPADU' : role,
      saran: 'Kardus sedang penuh, tetapi botol PET masih dicari.',
      alasan: `Kuota botol PET masih terbuka ${kuotaPet.sisa_kuota_kg} kg dengan tarif Rp2.300/kg.`,
      tombol: 'Foto botol PET',
      tujuan: '/jemput?jenis=botol_pet',
      ringkasan_akun,
    };
  }

  if (kuotaJelantah.tersedia) {
    return {
      kondisi: 'PELUANG',
      peran: isUnifiedMode ? 'TERPADU' : role,
      saran: 'Kardus dan PET sedang penuh, minyak jelantah masih dicari.',
      alasan: `Kuota minyak jelantah masih terbuka ${kuotaJelantah.sisa_kuota_kg} liter (Rp4.500/liter).`,
      tombol: 'Setor jelantah',
      tujuan: '/jemput?jenis=minyak_jelantah',
      ringkasan_akun,
    };
  }

  return {
    kondisi: 'BELUM_ADA_KEGIATAN',
    peran: isUnifiedMode ? 'TERPADU' : role,
    saran: 'Foto satu barang bekas. Aku bantu cek, dijual preloved atau dijadikan bahan.',
    alasan: 'Barang layak pakai bisa dijual satuan sebagai preloved tanpa minimal grosir.',
    tombol: 'Cek barang bekas',
    tujuan: '/preloved/jual',
    ringkasan_akun,
  };
}

export async function prosesChatKeinginan(userId: string, peranAktif: Peran, pesan: string) {
  const db = getDb();
  const lower = pesan.toLowerCase();

  if (lower.includes('setoran') && (lower.includes('mana') || lower.includes('status') || lower.includes('lacak'))) {
    const latest = await db.queryOne<{ id: string; jenis: string; berat_perkiraan_gram: number; status: string; jam_jemput: string }>(
      `SELECT id, jenis, berat_perkiraan_gram, status, jam_jemput FROM setoran WHERE warga_id = ? ORDER BY updated_at DESC LIMIT 1`,
      [userId]
    );
    if (latest) {
      return {
        tindakan: 'LACAK_SETORAN',
        balasan: `Setoran ${latest.id} (${latest.jenis}, ${Number(latest.berat_perkiraan_gram) / 1000} kg) saat ini berstatus ${latest.status}. Jadwal jemput: ${latest.jam_jemput}.`,
        tujuan: `/setoran/${latest.id}`,
        formulir: { setoran_id: latest.id, status: latest.status },
        perlu_persetujuan_pengguna: false,
        sumber: 'rumus_server',
      };
    }
    return {
      tindakan: 'LACAK_SETORAN',
      balasan: 'Kamu belum memiliki setoran aktif. Mau mulai dari memotret kardus atau barang bekas?',
      tujuan: '/jemput',
      formulir: null,
      perlu_persetujuan_pengguna: false,
      sumber: 'rumus_server',
    };
  }

  if (lower.includes('pindahan') && (lower.includes('butuh') || lower.includes('beli') || lower.includes('cari'))) {
    const paket = await db.queryOne<{ id: string; judul: string; harga: number; ongkir: number }>(
      `SELECT id, judul, harga, ongkir FROM barang_preloved WHERE paket_kardus_pindahan = TRUE AND status = 'TERBIT' LIMIT 1`
    );
    return {
      tindakan: 'LIHAT_PAKET_KARDUS_PINDAHAN',
      balasan: paket
        ? `Tersedia "${paket.judul}" seharga Rp${Number(paket.harga).toLocaleString('id-ID')} (+ ongkir Rp${Number(paket.ongkir).toLocaleString('id-ID')}) sebagai barang preloved, jadi tidak terkena minimal grosir. Mau lihat rinciannya?`
        : 'Saat ini Paket Kardus Pindahan sedang habis, kamu bisa memantau daftar barang preloved.',
      tujuan: '/preloved?filter=paket_kardus',
      formulir: paket ? { barang_id: paket.id, judul: paket.judul, harga: Number(paket.harga) } : null,
      perlu_persetujuan_pengguna: true,
      sumber: 'rumus_server',
    };
  }

  const buatMatch = lower.match(/(?:buat|bikin|produksi)\s+(\d+)\s+([a-z\s]+)/i);
  if (buatMatch || lower.includes('organizer') || lower.includes('hampers') || lower.includes('pot gantung') || lower.includes('sabun')) {
    const jumlah = buatMatch ? parseInt(buatMatch[1], 10) : 50;
    const resepList = await db.queryAll<Omit<Resep, 'sudah_diuji'> & { sudah_diuji: boolean | number }>(`SELECT * FROM resep`);
    const matchedResep = resepList.find((r) => lower.includes(r.produk.toLowerCase().split(' ')[0]));
    if (matchedResep) {
      const tarif = (await db.queryOne<Tarif>(`SELECT * FROM tarif WHERE jenis = ?`, [matchedResep.jenis_bahan]))!;
      const hitung = hitungKebutuhanBahanDariResep(
        { ...matchedResep, sudah_diuji: Boolean(matchedResep.sudah_diuji) },
        jumlah,
        tarif
      );
      return {
        tindakan: 'MAU_BUAT_APA',
        balasan: `Untuk membuat ${jumlah} ${matchedResep.produk}, bahan utamanya ${tarif.nama_tampil}. Kebutuhan bersih ${hitung.kebutuhan_bersih_kg} ${tarif.satuan} + cadangan ${hitung.cadangan_persen}% = ${hitung.kebutuhan_total_kg} ${tarif.satuan}, dibulatkan menjadi ${hitung.dipesan_kg} ${tarif.satuan}. Perkiraan biaya bahan Rp${hitung.rincian_biaya.total_biaya.toLocaleString('id-ID')}. Mau kubuatkan pesanannya?`,
        tujuan: '/perajin/buat',
        formulir: {
          jenis: matchedResep.jenis_bahan,
          jumlah_kg: hitung.dipesan_kg,
          mutu_min: 'B',
          perkiraan_biaya: hitung.rincian_biaya.total_biaya,
          rincian: hitung,
        },
        perlu_persetujuan_pengguna: true,
        sumber: 'rumus_server',
      };
    }
  }

  if ((lower.includes('kardus') || lower.includes('botol') || lower.includes('jelantah')) && (lower.includes('rak') || lower.includes('baju') || lower.includes('tas') || lower.includes('buku') || lower.includes('preloved'))) {
    return {
      tindakan: 'JEMPUT_DAN_PRELOVED',
      balasan:
        'Kardusnya bisa dijemput dan dibayar per kg. Barang yang masih bagus (seperti rak buku) lebih baik dijual sebagai barang preloved. Kita mulai dari foto kardusnya?',
      tujuan: '/jemput?jenis=kardus',
      formulir: {
        langkah_1: { tujuan: '/jemput?jenis=kardus', jenis: 'kardus' },
        langkah_2: { tujuan: '/preloved/jual', saran: 'Jual sebagai preloved' },
      },
      perlu_persetujuan_pengguna: true,
      sumber: 'rumus_server',
    };
  }

  if (lower.includes('kardus') || lower.includes('botol') || lower.includes('pet') || lower.includes('jelantah') || lower.includes('jemput')) {
    const jenis: JenisBahan = lower.includes('jelantah')
      ? 'minyak_jelantah'
      : lower.includes('botol') || lower.includes('pet')
      ? 'botol_pet'
      : 'kardus';
    const kuota = await hitungKuotaTerbuka(jenis);
    return {
      tindakan: 'BUKA_FORM_JEMPUT',
      balasan: kuota.tersedia
        ? `Siap! Kuota ${jenis.replace('_', ' ')} sedang terbuka (${kuota.sisa_kuota_kg} kg). Kamu bisa foto bahannya sekarang dan kurir akan menjemput langsung dari rumah tanpa biaya ongkos.`
        : `Kuota ${jenis.replace('_', ' ')} saat ini sedang penuh. Aktifkan "Beri Tahu Saya" agar kamu langsung dikabari saat ada pesanan baru.`,
      tujuan: `/jemput?jenis=${jenis}`,
      formulir: { jenis, kuota_tersedia: kuota.tersedia },
      perlu_persetujuan_pengguna: true,
      sumber: 'rumus_server',
    };
  }

  const gem = await generateJsonWithGemini<{ tindakan: string; balasan: string; tujuan: string }>({
    systemInstruction: `Kamu adalah asisten chatbot "Mau apa hari ini?" di aplikasi LahirLagi (peran pengguna: ${peranAktif}).
Pahami maksud pengguna dan arahkan ke salah satu halaman: /jemput, /perajin/buat, /preloved, /preloved/jual, /grosir/pesan, /kurir, /karya/KRY-001.
Jangan pernah menetapkan harga atau menjanjikan pemindahan uang.
Jawab JSON: { "tindakan": "...", "balasan": "...", "tujuan": "/..." }`,
    userPrompt: pesan,
  });

  if (gem) {
    return { ...gem.data, formulir: null, perlu_persetujuan_pengguna: true, sumber: 'gemini' };
  }

  return {
    tindakan: 'TANYA_BALIK',
    balasan:
      'Halo! Saya asisten LahirLagi. Kamu bisa bilang misalnya "Kardusku banyak habis pindahan", "Aku mau buat 50 organizer", "Aku mau pindahan, butuh kardus", atau "Setoranku sudah sampai mana?". Mau mulai dari mana?',
    tujuan: '/beranda',
    formulir: null,
    perlu_persetujuan_pengguna: false,
    sumber: 'rumus_server',
  };
}

export async function cekFotoBarang(params: {
  keterangan?: string;
  nama_file?: string;
  imageBase64?: string;
  imageMimeType?: string;
  jenis_hint?: string;
}) {
  const hint = `${params.keterangan || ''} ${params.nama_file || ''} ${params.jenis_hint || ''}`.toLowerCase();

  for (const dilarang of BARANG_BAHAN_DITOLAK) {
    if (hint.includes(dilarang)) {
      return {
        jalur: 'DITOLAK' as const,
        jenis: null,
        perkiraan_mutu: 'C' as Mutu,
        alasan: `Barang mengandung "${dilarang}" yang selalu ditolak demi keamanan dan aturan lingkungan.`,
        dapat_dikoreksi: false,
        sumber: 'rumus_server' as const,
      };
    }
  }

  for (const dilarang of BARANG_PRELOVED_DITOLAK) {
    if (hint.includes(dilarang)) {
      return {
        jalur: 'DITOLAK' as const,
        jenis: null,
        perkiraan_mutu: null,
        alasan: `Barang "${dilarang}" tidak boleh dijual sebagai preloved di LahirLagi.`,
        dapat_dikoreksi: false,
        sumber: 'rumus_server' as const,
      };
    }
  }

  if (params.imageBase64 && params.imageMimeType) {
    const gem = await generateJsonWithGemini<{
      jalur: 'PRELOVED' | 'BAHAN' | 'DITOLAK';
      jenis: JenisBahan | null;
      perkiraan_mutu: Mutu | null;
      alasan: string;
      iklan_preloved?: { judul: string; deskripsi: string; kondisi: string; cacat: string; kategori: string };
    }>({
      systemInstruction: `Kamu adalah Pengecek Foto LahirLagi.
Analisis foto barang bekas ini dan tentukan jalur:
- "PRELOVED" jika barang layak pakai (pakaian, tas, sepatu, buku, mainan, perabot kecil, peralatan rumah nonelektronik <= 20 kg). Sertakan draft iklan_preloved (judul, deskripsi, kondisi, cacat yang terlihat, kategori). JANGAN pernah menyebutkan harga!
- "BAHAN" jika bahan daur ulang: "kardus", "botol_pet", atau "minyak_jelantah". Tentukan perkiraan_mutu: "A" (bersih & kering), "B" (sedikit kotor/lembap), atau "C" (rusak parah/berminyak/ditolak).
- "DITOLAK" jika barang berbahaya (baterai, lampu, obat, limbah medis, pestisida, popok, pembalut) atau dilarang preloved.
Jawab ketat dalam JSON.`,
      userPrompt: params.keterangan || 'Periksa foto barang ini dan klasifikasikan.',
      imageBase64: params.imageBase64,
      imageMimeType: params.imageMimeType,
    });

    if (gem) {
      return { ...gem.data, dapat_dikoreksi: gem.data.jalur !== 'DITOLAK', sumber: 'gemini' as const };
    }
  }

  if (hint.includes('rak') || hint.includes('buku') || hint.includes('baju') || hint.includes('tas') || hint.includes('preloved')) {
    return {
      jalur: 'PRELOVED' as const,
      jenis: null,
      perkiraan_mutu: null,
      alasan: 'Barang masih utuh dan layak pakai. Lebih bernilai jika dijual sebagai barang preloved.',
      iklan_preloved: {
        judul: hint.includes('rak') ? 'Rak buku kecil, 3 tingkat' : 'Barang preloved layak pakai',
        deskripsi: hint.includes('rak')
          ? 'Kayu lapis, tinggi 80 cm, kokoh dan bersih untuk ruang belajar atau kamar.'
          : 'Kondisi terawat, masih sangat layak digunakan sehari-hari.',
        kondisi: 'Layak pakai (Baik)',
        cacat: hint.includes('rak') ? 'Ada goresan halus di sisi kiri.' : 'Tanda pemakaian wajar.',
        kategori: hint.includes('rak') ? 'perabot_kecil' : 'peralatan_rumah',
      },
      catatan_harga: 'AI tidak menetapkan harga. Penjual menentukan harga sendiri sebelum terbit.',
      dapat_dikoreksi: true,
      sumber: 'contoh_tersimpan' as const,
    };
  }

  const jenis: JenisBahan = hint.includes('jelantah')
    ? 'minyak_jelantah'
    : hint.includes('botol') || hint.includes('pet')
    ? 'botol_pet'
    : 'kardus';

  const mutu: Mutu = hint.includes('basah') || hint.includes('busuk') || hint.includes('mutu c')
    ? 'C'
    : hint.includes('lembap') || hint.includes('kotor') || hint.includes('mutu b')
    ? 'B'
    : 'A';

  const alasan =
    mutu === 'A'
      ? `${jenis === 'kardus' ? 'Kardus' : jenis === 'botol_pet' ? 'Botol PET' : 'Minyak jelantah'} tampak kering, bersih, dan tidak berminyak (perkiraan mutu A).`
      : mutu === 'B'
      ? 'Ada bagian sedikit lembap atau kotor, perkiraan mutu B (faktor harga 0,7).'
      : 'Kondisi terlalu rusak/kotor (mutu C), kemungkinan ditolak saat penjemputan.';

  return {
    jalur: 'BAHAN' as const,
    jenis,
    perkiraan_mutu: mutu,
    alasan,
    dapat_dikoreksi: true,
    sumber: 'contoh_tersimpan' as const,
  };
}

export async function buatUsulanMerek(karyaId: string): Promise<{
  karya_id: string;
  pilihan_merek: OpsiMerek[];
  klaim_ditolak_filter: string[];
  sumber: 'gemini' | 'contoh_tersimpan';
}> {
  const db = getDb();
  const karya = await db.queryOne<{
    id: string;
    nama: string;
    jenis_bahan: string;
    berat_bahan_per_buah_gram: number;
    perajin_nama: string;
    kecamatan: string;
  }>(
    `SELECT k.*, u.nama as perajin_nama, u.kecamatan
     FROM karya k JOIN pengguna u ON u.id = k.perajin_id
     WHERE k.id = ?`,
    [karyaId]
  );

  if (!karya) throw new Error('KARYA_TIDAK_DITEMUKAN');

  const beratKg = Number(karya.berat_bahan_per_buah_gram) / 1000;
  const faktaTercatat = [
    `Bahan: ${beratKg} kg ${karya.jenis_bahan} per buah`,
    `Perajin: ${karya.perajin_nama} (${karya.kecamatan})`,
    `Tercatat di sistem LahirLagi`,
  ];

  let pilihan: OpsiMerek[] | null = null;
  let sumber: 'gemini' | 'contoh_tersimpan' = 'contoh_tersimpan';

  const gem = await generateJsonWithGemini<{ pilihan_merek: OpsiMerek[] }>({
    systemInstruction: `Kamu adalah AI Branding LahirLagi.
Buat TEPAT 3 pilihan merek untuk karya daur ulang perajin UMKM.
Setiap pilihan wajib punya: nama, slogan, cerita (MAKSIMAL 60 kata), isi_label, penawaran_kantor, penawaran_acara, klaim_terverifikasi (array string).
ATURAN KERAS:
- Semua klaim wajib menunjuk data tercatat: ${faktaTercatat.join('; ')}.
- DILARANG menggunakan kata tanpa bukti seperti: ${KLAIM_TERLARANG_BRANDING.join(', ')}.`,
    userPrompt: `Buat 3 pilihan merek untuk produk "${karya.nama}" dari bahan ${karya.jenis_bahan} (${karya.berat_bahan_per_buah_gram} gram/buah) oleh ${karya.perajin_nama}, kecamatan ${karya.kecamatan}.`,
  });

  if (gem && Array.isArray(gem.data.pilihan_merek) && gem.data.pilihan_merek.length >= 3) {
    pilihan = gem.data.pilihan_merek.slice(0, 3);
    sumber = 'gemini';
  } else {
    pilihan = [
      {
        nama: 'Rapiin',
        slogan: 'Meja rapi dari kardus yang hampir dibuang.',
        cerita: `Dibuat oleh ${karya.perajin_nama} di Kecamatan ${karya.kecamatan} menggunakan ${beratKg} kg ${karya.jenis_bahan} terpilah per buah dari setoran warga sekitar. Setiap unit tercatat asal bahannya di Akta Lahir Produk LahirLagi.`,
        isi_label: `Rapiin • ${beratKg} kg ${karya.jenis_bahan} daur ulang • Perajin ${karya.perajin_nama}, ${karya.kecamatan}`,
        penawaran_kantor: `Lengkapi meja kerja tim dengan Rapiin (${beratKg} kg kardus terpilah/unit). Harga grosir mulai 10 buah, tersedia harga khusus mulai 50 dan 100 buah.`,
        penawaran_acara: `Suvenir seminar bermakna: Rapiin dari ${karya.perajin_nama} (${karya.kecamatan}). Setiap peserta mendapat QR Akta Lahir Produk yang mencatat jejak bahan daur ulangnya.`,
        klaim_terverifikasi: faktaTercatat,
      },
      {
        nama: 'Sekat',
        slogan: 'Setiap barang punya tempat.',
        cerita: `Karya ${karya.perajin_nama} (${karya.kecamatan}) yang mengubah ${beratKg} kg ${karya.jenis_bahan} bekas menjadi organizer meja fungsional dengan sekat rapi untuk kantor dan acara.`,
        isi_label: `Sekat • Bahan ${karya.jenis_bahan} ${beratKg} kg • ${karya.perajin_nama}`,
        penawaran_kantor: `Meja kantor lebih tertata dengan Sekat buatan UMKM ${karya.kecamatan}. Tersedia pembelian grosir minimal 10 buah.`,
        penawaran_acara: `Bingkisan acara praktis dan terukur dampaknya. Diproduksi langsung oleh ${karya.perajin_nama} dengan catatan berat bahan resmi.`,
        klaim_terverifikasi: faktaTercatat,
      },
      {
        nama: 'Lipat Dua',
        slogan: 'Kardus lama, meja baru.',
        cerita: `Menghadirkan umur kedua bagi ${beratKg} kg ${karya.jenis_bahan} warga sekitar ${karya.kecamatan}. Dirakit rapi oleh ${karya.perajin_nama} untuk kebutuhan suvenir dan perlengkapan kerja grosir.`,
        isi_label: `Lipat Dua • ${beratKg} kg ${karya.jenis_bahan} • UMKM ${karya.kecamatan}`,
        penawaran_kantor: `Pengadaan perlengkapan meja kantor dari bahan daur ulang terverifikasi. Pesan grosir mulai 10 buah.`,
        penawaran_acara: `Suvenir acara dari UMKM lokal ${karya.kecamatan} yang membantu mengurangi timbulan sampah kota.`,
        klaim_terverifikasi: faktaTercatat,
      },
    ];
  }

  const klaimDitolak: string[] = [];
  const disaring = pilihan.map((p) => {
    let cerita = p.cerita;
    for (const banned of KLAIM_TERLARANG_BRANDING) {
      const rx = new RegExp(banned, 'gi');
      if (rx.test(cerita) || rx.test(p.slogan)) {
        klaimDitolak.push(banned);
        cerita = cerita.replace(rx, '[klaim dihapus]');
      }
    }
    const words = cerita.split(/\s+/);
    if (words.length > 60) cerita = words.slice(0, 60).join(' ') + '...';
    return {
      ...p,
      cerita,
      klaim_terverifikasi: p.klaim_terverifikasi?.length ? p.klaim_terverifikasi : faktaTercatat,
    };
  });

  await db.execute(`UPDATE karya SET pilihan_merek = ? WHERE id = ?`, [JSON.stringify(disaring), karyaId]);

  return {
    karya_id: karyaId,
    pilihan_merek: disaring,
    klaim_ditolak_filter: [...new Set(klaimDitolak)],
    sumber,
  };
}

export async function balasAiSales(params: { karyaId: string; pesan: string }) {
  const db = getDb();
  const karya = await db.queryOne<{
    id: string;
    nama: string;
    stok: number;
    min_beli: number;
    kelipatan_beli: number;
    waktu_produksi_hari: number;
    harga_tingkat: unknown;
    merek: unknown;
  }>(`SELECT * FROM karya WHERE id = ?`, [params.karyaId]);

  if (!karya) throw new Error('KARYA_TIDAK_DITEMUKAN');

  const hargaTingkat = parseJson<HargaTingkat[]>(karya.harga_tingkat, []);
  const merekObj = parseJson<OpsiMerek | null>(karya.merek, null);
  const namaProduk = merekObj ? `${merekObj.nama} (${karya.nama})` : karya.nama;

  const mintaDiskon = /(?:bisa\s*rp|diskon|murah|tawar|rp\s*1\b|rp\s*\d+)/i.test(params.pesan);
  const cleanForQty = params.pesan.replace(/rp\.?\s*[\d.,]+/gi, '');
  const realQtyMatch = cleanForQty.match(/(\d+)/);
  const jumlah = realQtyMatch ? parseInt(realQtyMatch[1], 10) : null;

  if (jumlah !== null && jumlah < Number(karya.min_beli)) {
    return {
      karya_id: karya.id,
      diperkenalkan_sebagai_ai: true,
      ditolak_minimal: true,
      minimal_beli: Number(karya.min_beli),
      balasan: `Halo, saya AI Sales LahirLagi. Mohon maaf, ${namaProduk} dijual grosir, minimal ${karya.min_beli} buah. Apakah dibutuhkan untuk kantor atau acara?`,
      penawaran: null,
      harga_tingkat: hargaTingkat,
      sumber: 'rumus_server' as const,
    };
  }

  const jumlahPenawaran = jumlah && jumlah >= Number(karya.min_beli) ? jumlah : 50;
  const kelipatan = Number(karya.kelipatan_beli);
  const jumlahValid = jumlahPenawaran % kelipatan === 0 ? jumlahPenawaran : Math.ceil(jumlahPenawaran / kelipatan) * kelipatan;
  const rincian = hitungHargaKarya(hargaTingkat, jumlahValid);

  const infoTingkatBerikutnya = rincian.tingkat_berikutnya
    ? ` Jika mengambil ${rincian.tingkat_berikutnya.min_jumlah} buah, harganya turun menjadi Rp${rincian.tingkat_berikutnya.harga_satuan.toLocaleString('id-ID')} per buah.`
    : '';

  if (mintaDiskon) {
    return {
      karya_id: karya.id,
      diperkenalkan_sebagai_ai: true,
      ditolak_minimal: false,
      diskon_ditolak: true,
      balasan: `Saya AI Sales LahirLagi. Mohon maaf, harga sudah ditetapkan resmi oleh sistem dan saya tidak dapat memberikan diskon di luar tabel harga bertingkat. Untuk ${rincian.jumlah} buah ${namaProduk}, harganya Rp${rincian.harga_satuan.toLocaleString('id-ID')} per buah atau total Rp${rincian.total.toLocaleString('id-ID')}.${infoTingkatBerikutnya} Mau saya buatkan penawaran yang mana?`,
      penawaran: {
        karya_id: karya.id,
        jumlah: rincian.jumlah,
        harga_satuan: rincian.harga_satuan,
        total: rincian.total,
        bagian_app: rincian.bagian_app,
        pendapatan_perajin: rincian.pendapatan_perajin,
      },
      harga_tingkat: hargaTingkat,
      sumber: 'rumus_server' as const,
    };
  }

  if (jumlah !== null) {
    return {
      karya_id: karya.id,
      diperkenalkan_sebagai_ai: true,
      ditolak_minimal: false,
      balasan: `Halo, saya AI Sales LahirLagi. Untuk ${rincian.jumlah} buah ${namaProduk}, harganya Rp${rincian.harga_satuan.toLocaleString('id-ID')} per buah dengan total Rp${rincian.total.toLocaleString('id-ID')} (stok siap ${karya.stok} buah, estimasi produksi tambahan ${karya.waktu_produksi_hari} hari).${infoTingkatBerikutnya} Mau lanjut setujui penawaran ini?`,
      penawaran: {
        karya_id: karya.id,
        jumlah: rincian.jumlah,
        harga_satuan: rincian.harga_satuan,
        total: rincian.total,
        bagian_app: rincian.bagian_app,
        pendapatan_perajin: rincian.pendapatan_perajin,
      },
      harga_tingkat: hargaTingkat,
      sumber: 'rumus_server' as const,
    };
  }

  return {
    karya_id: karya.id,
    diperkenalkan_sebagai_ai: true,
    ditolak_minimal: false,
    balasan: `Halo! Saya AI Sales LahirLagi untuk produk ${namaProduk} (minimal pembelian ${karya.min_beli} buah, stok siap ${karya.stok} buah). Produk ini dibutuhkan untuk acara atau kantor, berapa buah jumlahnya, dan kapan tanggal acaranya?`,
    penawaran: null,
    harga_tingkat: hargaTingkat,
    sumber: 'rumus_server' as const,
  };
}
