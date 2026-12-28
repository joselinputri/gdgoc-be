import { Type, FunctionDeclaration } from '@google/genai';
import { getDb } from '../db/database';
import { env } from '../config/env';
import { getGeminiClient, withAiTimeout } from './geminiClient';
import {
  logLangkahAgen,
  toolBacaPesanan,
  toolBuatPersetujuanRencana,
  toolBuatRencana,
  toolCariCadangan,
  toolCariSetoran,
  toolKirimSebagian,
  toolPerluasRadius,
  toolUbahTenggat,
} from './agentTools';

const MAX_AGENT_STEPS = 8;

const AGENT_FUNCTION_DECLARATIONS: FunctionDeclaration[] = [
  {
    name: 'baca_pesanan',
    description: 'Membaca detail pesanan bahan grosir, target berat, yang sudah terkumpul, dan sisa kekurangan.',
    parameters: {
      type: Type.OBJECT,
      properties: { pesanan_id: { type: Type.STRING } },
      required: ['pesanan_id'],
    },
  },
  {
    name: 'cari_setoran',
    description: 'Mencari calon setoran warga yang layak dan daftar yang gugur beserta alasannya dalam radius km.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        pesanan_id: { type: Type.STRING },
        radius_km: { type: Type.NUMBER },
      },
      required: ['pesanan_id'],
    },
  },
  {
    name: 'buat_rencana',
    description: 'Menyusun rencana pemilihan penyetor dan rute kurir terdekat dari server secara deterministik.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        pesanan_id: { type: Type.STRING },
        radius_km: { type: Type.NUMBER },
      },
      required: ['pesanan_id'],
    },
  },
  {
    name: 'cari_cadangan',
    description: 'Menyiapkan 1-2 penyetor cadangan sebelum ada yang batal (tidak perlu persetujuan).',
    parameters: {
      type: Type.OBJECT,
      properties: {
        pesanan_id: { type: Type.STRING },
        exclude_ids: { type: Type.ARRAY, items: { type: Type.STRING } },
      },
      required: ['pesanan_id'],
    },
  },
  {
    name: 'perluas_radius',
    description: 'Mencari calon penyetor di luar radius 5 km dan menghitung tambahan ongkos kurir.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        pesanan_id: { type: Type.STRING },
        radius_baru_km: { type: Type.NUMBER },
      },
      required: ['pesanan_id'],
    },
  },
  {
    name: 'ubah_tenggat',
    description: 'Mengusulkan perpanjangan tenggat pesanan (misal mundur 1 hari) tanpa tambahan ongkos.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        pesanan_id: { type: Type.STRING },
        tambah_hari: { type: Type.NUMBER },
      },
      required: ['pesanan_id'],
    },
  },
  {
    name: 'kirim_sebagian',
    description: 'Mengusulkan pengiriman sebagian sesuai berat yang sudah terkumpul saat ini.',
    parameters: {
      type: Type.OBJECT,
      properties: { pesanan_id: { type: Type.STRING } },
      required: ['pesanan_id'],
    },
  },
];

export interface HasilSiklusAgen {
  pesanan_id: string;
  tindakan: 'BUAT_RENCANA' | 'GANTI_PENYETOR' | 'PERLUAS_RADIUS' | 'UBAH_TENGGAT' | 'KIRIM_SEBAGIAN';
  alasan: string;
  setoran_baru: string[];
  cadangan: Array<{ setoran_id: string; warga_nama: string; berat_kg: number; jarak_km: number }>;
  total_kg: number;
  kurang_kg: number;
  jarak_total_km: number;
  risiko: string;
  perlu_persetujuan: 'PERAJIN' | 'OPERATOR';
  persetujuan_id: string;
  opsi_alternatif?: Record<string, unknown>;
  sumber: 'gemini' | 'rumus_server';
  jumlah_langkah: number;
}

export async function jalankanSiklusAgen(
  pesananId: string,
  pemicu = 'RENCANA_AWAL'
): Promise<HasilSiklusAgen> {
  const db = getDb();
  let langkah = 0;

  langkah += 1;
  const info = await toolBacaPesanan(pesananId);
  if (!info.ok) throw new Error('PESANAN_TIDAK_DITEMUKAN');
  await logLangkahAgen(pesananId, langkah, 'baca_pesanan', { pesanan_id: pesananId, pemicu }, info);

  const isRecovery = (info.setoran_aktif && info.setoran_aktif.length > 0) || pemicu !== 'RENCANA_AWAL';

  let geminiPenjelasan: string | null = null;
  let sumber: 'gemini' | 'rumus_server' = 'rumus_server';

  const ai = getGeminiClient();
  if (ai) {
    try {
      const chat = ai.chats.create({
        model: env.geminiModel,
        config: {
          systemInstruction: `Kamu adalah Agen Pengatur LahirLagi.
Tugasmu: menganalisis pesanan bahan grosir yang masuk atau mengalami pembatalan penyetor, memanggil fungsi (tools) yang tersedia untuk memeriksa setoran layak, menyusun rencana, menyiapkan cadangan, atau memilih pemulihan terbaik (perluas_radius, ubah_tenggat, kirim_sebagian).
Aturan keras:
1. Jangan pernah mengarang angka berat, jarak, atau harga. Selalu gunakan hasil fungsi.
2. Jika pengganti dalam 5 km tidak ada, panggil perluas_radius dan ubah_tenggat; jika tambahan ongkos di luar 5 km terlalu besar dibanding nilai barang, rekomendasikan ubah_tenggat (+1 hari).
3. Berikan ringkasan alasan singkat dalam Bahasa Indonesia yang jelas untuk perajin.`,
          tools: [{ functionDeclarations: AGENT_FUNCTION_DECLARATIONS }],
          temperature: 0.1,
        },
      });

      let response = await withAiTimeout(
        chat.sendMessage({
          message: `Pemicu: ${pemicu}. Tolong analisis pesanan ${pesananId} (target ${info.jumlah_kg} kg, terkumpul ${info.terkumpul_kg} kg, kurang ${info.sisa_kebutuhan_kg} kg) menggunakan fungsi yang tersedia dan rekomendasikan tindakan terbaik.`,
        })
      );

      let iter = 0;
      while (response.functionCalls && response.functionCalls.length > 0 && iter < 4 && langkah < MAX_AGENT_STEPS - 2) {
        iter += 1;
        const call = response.functionCalls[0];
        const fnName = call.name || '';
        const fnArgs = (call.args || {}) as Record<string, unknown>;
        let fnResult: Record<string, unknown> = { ok: false };

        if (fnName === 'baca_pesanan') {
          fnResult = await toolBacaPesanan(String(fnArgs.pesanan_id || pesananId));
        } else if (fnName === 'cari_setoran') {
          fnResult = await toolCariSetoran(String(fnArgs.pesanan_id || pesananId), Number(fnArgs.radius_km || 5));
        } else if (fnName === 'buat_rencana') {
          fnResult = await toolBuatRencana(String(fnArgs.pesanan_id || pesananId), Number(fnArgs.radius_km || 5));
        } else if (fnName === 'cari_cadangan') {
          fnResult = await toolCariCadangan(
            String(fnArgs.pesanan_id || pesananId),
            Array.isArray(fnArgs.exclude_ids) ? (fnArgs.exclude_ids as string[]) : []
          );
        } else if (fnName === 'perluas_radius') {
          fnResult = await toolPerluasRadius(String(fnArgs.pesanan_id || pesananId), Number(fnArgs.radius_baru_km || 10));
        } else if (fnName === 'ubah_tenggat') {
          fnResult = await toolUbahTenggat(String(fnArgs.pesanan_id || pesananId), Number(fnArgs.tambah_hari || 1));
        } else if (fnName === 'kirim_sebagian') {
          fnResult = await toolKirimSebagian(String(fnArgs.pesanan_id || pesananId));
        }

        langkah += 1;
        await logLangkahAgen(pesananId, langkah, `gemini:${fnName}`, fnArgs, fnResult);

        response = await withAiTimeout(
          chat.sendMessage({
            message: [{ functionResponse: { name: fnName, response: fnResult } }],
          })
        );
      }

      if (response.text && response.text.trim().length > 0) {
        geminiPenjelasan = response.text.trim();
        sumber = 'gemini';
      }
    } catch {
      sumber = 'rumus_server';
    }
  }

  langkah += 1;
  const rencana = await toolBuatRencana(pesananId, 5, 150000);
  if (!rencana.ok) throw new Error('GAGAL_MENYUSUN_RENCANA');
  await logLangkahAgen(pesananId, langkah, 'buat_rencana', { pesanan_id: pesananId, radius_km: 5 }, {
    terpenuhi: rencana.terpenuhi,
    total_kg: rencana.total_kg,
    setoran_baru: rencana.setoran_baru,
    jumlah_gugur: rencana.gugur?.length ?? 0,
    gugur: rencana.gugur,
  });

  if (rencana.terpenuhi && (rencana.setoran_baru?.length ?? 0) > 0) {
    langkah += 1;
    const cadanganRes = await toolCariCadangan(pesananId, rencana.setoran_baru || [], 5);
    await logLangkahAgen(pesananId, langkah, 'cari_cadangan', { pesanan_id: pesananId }, cadanganRes);

    const tindakan = isRecovery ? 'GANTI_PENYETOR' : 'BUAT_RENCANA';
    const jenisPst = isRecovery ? 'GANTI_PENYETOR' : 'RENCANA_AGEN';

    const ringkasanGugur =
      (rencana.gugur || []).length > 0
        ? (rencana.gugur || []).map((g) => `${g.warga_nama} gugur (${g.alasan})`).join('; ')
        : 'Tidak ada setoran yang gugur.';

    const alasanDefault = isRecovery
      ? `${pemicu}. Terkumpul ${info.terkumpul_kg} kg, kurang ${info.sisa_kebutuhan_kg} kg. Usul pengganti: ${(rencana.detail_dipilih || [])
          .map((d) => `${d.warga_nama} (${d.berat_kg} kg, ${d.jarak_km} km)`)
          .join(', ')}. Total menjadi ${rencana.total_kg} kg. ${ringkasanGugur}`
      : `Agen memilih ${rencana.setoran_baru!.length} penyetor dalam radius 5 km dengan total ${rencana.total_kg} kg dan rute ${rencana.jarak_total_km} km. ${ringkasanGugur}`;

    const alasanFinal = geminiPenjelasan ? `${geminiPenjelasan} (${alasanDefault})` : alasanDefault;
    const risiko =
      rencana.titik_terjauh_km! > 0
        ? `Titik terjauh ${rencana.titik_terjauh_km} km dari pembeli. Toleransi perencanaan maks 105%; berat dibayar tetap maks ${info.jumlah_kg} kg.`
        : 'Semua titik berada di sekitar pembeli.';

    const pst = await toolBuatPersetujuanRencana({
      pesananId,
      pembeliId: info.pembeli_id!,
      jenis: jenisPst,
      isi: {
        pesanan_id: pesananId,
        tindakan,
        alasan: alasanFinal,
        setoran_baru: rencana.setoran_baru,
        detail_dipilih: rencana.detail_dipilih,
        gugur: rencana.gugur,
        cadangan: cadanganRes.cadangan,
        urutan_rute: rencana.urutan_rute,
        jarak_total_km: rencana.jarak_total_km,
        total_kg: rencana.total_kg,
        risiko,
        kurir_disarankan: rencana.kurir_disarankan,
        estimasi_upah_kurir: rencana.estimasi_upah_kurir,
        perlu_persetujuan: 'PERAJIN',
      },
      pesanNotif: isRecovery
        ? `Penyetor batal pada ${pesananId}. Agen mengusulkan pengganti (${rencana.total_kg} kg). Periksa & setujui.`
        : `Rencana pengumpulan ${pesananId} siap (${rencana.setoran_baru!.length} penyetor, ${rencana.total_kg} kg). Setujui untuk kirim tawaran.`,
    });

    langkah += 1;
    await logLangkahAgen(pesananId, langkah, 'ajukan_persetujuan', { jenis: jenisPst, persetujuan_id: pst.persetujuan_id }, {
      perlu_persetujuan: 'PERAJIN',
      total_kg: rencana.total_kg,
    });

    return {
      pesanan_id: pesananId,
      tindakan,
      alasan: alasanFinal,
      setoran_baru: rencana.setoran_baru || [],
      cadangan: cadanganRes.cadangan,
      total_kg: rencana.total_kg!,
      kurang_kg: 0,
      jarak_total_km: rencana.jarak_total_km!,
      risiko,
      perlu_persetujuan: 'PERAJIN',
      persetujuan_id: pst.persetujuan_id,
      sumber,
      jumlah_langkah: langkah,
    };
  }

  // Case 2: Skenario Demo B (R2)
  langkah += 1;
  const perluasRes = await toolPerluasRadius(pesananId, 10);
  await logLangkahAgen(pesananId, langkah, 'perluas_radius', { pesanan_id: pesananId, radius_baru_km: 10 }, perluasRes);

  langkah += 1;
  const tenggatRes = await toolUbahTenggat(pesananId, 1);
  await logLangkahAgen(pesananId, langkah, 'ubah_tenggat', { pesanan_id: pesananId, tambah_hari: 1 }, tenggatRes);

  langkah += 1;
  const sebagianRes = await toolKirimSebagian(pesananId);
  await logLangkahAgen(pesananId, langkah, 'kirim_sebagian', { pesanan_id: pesananId }, sebagianRes);

  const calonLuar = perluasRes.calon_luar_radius || [];
  const adaLayakEkonomis = calonLuar.some((c) => c.layak_ekonomis);

  let tindakanRekomendasi: 'PERLUAS_RADIUS' | 'UBAH_TENGGAT' | 'KIRIM_SEBAGIAN' = 'UBAH_TENGGAT';
  let alasanRekomendasi = '';
  let risikoRekomendasi = '';

  if (calonLuar.length > 0 && adaLayakEkonomis) {
    const terbaik = calonLuar[0];
    tindakanRekomendasi = 'PERLUAS_RADIUS';
    alasanRekomendasi = `Tidak ada pengganti dalam 5 km. Calon terdekat di luar radius adalah ${terbaik.warga_nama} (${terbaik.berat_kg} kg, ${terbaik.jarak_km} km) dengan tambahan ongkos Rp${terbaik.tambahan_ongkos.toLocaleString('id-ID')}.`;
    risikoRekomendasi = `Tambahan jarak ${terbaik.ekstra_km} km dan tambahan ongkos Rp${terbaik.tambahan_ongkos.toLocaleString('id-ID')}.`;
  } else if (calonLuar.length > 0) {
    const terdekatLuar = calonLuar[0];
    tindakanRekomendasi = 'UBAH_TENGGAT';
    alasanRekomendasi = `Tidak ada pengganti dalam 5 km (kurang ${info.sisa_kebutuhan_kg} kg). Agen memeriksa perluas radius dan menemukan ${terdekatLuar.warga_nama} (${terdekatLuar.jarak_km} km), tetapi tambahan ongkos Rp${terdekatLuar.tambahan_ongkos.toLocaleString('id-ID')} terlalu besar dibanding nilai barang. Disarankan mundur tenggat 1 hari (tanpa tambahan ongkos).`;
    risikoRekomendasi = `Pengiriman mundur 1 hari menjadi ${tenggatRes.tenggat_baru}, namun bebas tambahan ongkos kurir.`;
  } else {
    tindakanRekomendasi = 'UBAH_TENGGAT';
    alasanRekomendasi = `Tidak ada pengganti yang tersedia dalam radius 10 km (terkumpul ${info.terkumpul_kg} kg, kurang ${info.sisa_kebutuhan_kg} kg). Disarankan mundur tenggat 1 hari atau kirim sebagian.`;
    risikoRekomendasi = `Tenggat bergeser 1 hari atau jumlah bahan yang diterima lebih sedikit (${info.terkumpul_kg} kg).`;
  }

  if (geminiPenjelasan) alasanRekomendasi = `${geminiPenjelasan} (${alasanRekomendasi})`;

  await db.execute(`UPDATE pesanan_bahan SET status = 'KURANG', updated_at = CURRENT_TIMESTAMP WHERE id = ?`, [pesananId]);

  const pst = await toolBuatPersetujuanRencana({
    pesananId,
    pembeliId: info.pembeli_id!,
    jenis: tindakanRekomendasi,
    isi: {
      pesanan_id: pesananId,
      tindakan: tindakanRekomendasi,
      alasan: alasanRekomendasi,
      risiko: risikoRekomendasi,
      terkumpul_kg: info.terkumpul_kg,
      kurang_kg: info.sisa_kebutuhan_kg,
      tenggat_baru: tenggatRes.tenggat_baru,
      pilihan_perajin: {
        perluas_radius: perluasRes,
        ubah_tenggat: tenggatRes,
        kirim_sebagian: sebagianRes,
      },
      perlu_persetujuan: 'PERAJIN',
    },
    pesanNotif: `Pengganti dalam 5 km tidak tersedia untuk ${pesananId}. Agen menyarankan ${tindakanRekomendasi.replace('_', ' ').toLowerCase()}.`,
  });

  langkah += 1;
  await logLangkahAgen(pesananId, langkah, 'ajukan_keputusan_pemulihan', { tindakan: tindakanRekomendasi, persetujuan_id: pst.persetujuan_id }, {
    perlu_persetujuan: 'PERAJIN',
  });

  return {
    pesanan_id: pesananId,
    tindakan: tindakanRekomendasi,
    alasan: alasanRekomendasi,
    setoran_baru: [],
    cadangan: [],
    total_kg: info.terkumpul_kg!,
    kurang_kg: info.sisa_kebutuhan_kg!,
    jarak_total_km: rencana.jarak_total_km || 0,
    risiko: risikoRekomendasi,
    perlu_persetujuan: 'PERAJIN',
    persetujuan_id: pst.persetujuan_id,
    opsi_alternatif: {
      perluas_radius: perluasRes,
      ubah_tenggat: tenggatRes,
      kirim_sebagian: sebagianRes,
    },
    sumber,
    jumlah_langkah: langkah,
  };
}
