// ============================================================================
// LahirLagi v3 — Shared Domain Types & Status Constants
// Exact status names from Spesifikasi Produk v3 (Halaman 13 & Lampiran R1-R10)
// ============================================================================

export type Peran =
  | 'WARGA'
  | 'KURIR'
  | 'PERAJIN'
  | 'PEMBELI_BAHAN'
  | 'PEMBELI_KARYA'
  | 'PRELOVED'
  | 'OPERATOR';

export type JenisBahan = 'kardus' | 'botol_pet' | 'minyak_jelantah';
export type Mutu = 'A' | 'B' | 'C';

export type StatusPesananBahan =
  | 'DRAF'
  | 'DANA_DITAHAN'
  | 'MENGUMPULKAN'
  | 'DIJEMPUT'
  | 'DIPERIKSA'
  | 'SELESAI'
  | 'KURANG'
  | 'SELISIH'
  | 'BATAL';

export type StatusSetoran =
  | 'DIAJUKAN'
  | 'DITAWARI'
  | 'DIJADWALKAN'
  | 'DITIMBANG'
  | 'DITERIMA'
  | 'DIBAYAR'
  | 'DITOLAK'
  | 'BATAL';

export type StatusPengantaran =
  | 'DITAWARKAN'
  | 'DITERIMA_KURIR'
  | 'BERJALAN'
  | 'SAMPAI'
  | 'CAIR'
  | 'DITAHAN';

export type StatusPesananKarya =
  | 'PENAWARAN'
  | 'DANA_DITAHAN'
  | 'DIPRODUKSI'
  | 'DIKIRIM'
  | 'SELESAI'
  | 'BATAL';

export type StatusBarangPreloved =
  | 'DRAF'
  | 'TERBIT'
  | 'DANA_DITAHAN'
  | 'DIKIRIM'
  | 'SELESAI'
  | 'DITARIK'
  | 'DIKEMBALIKAN';

export type KeputusanPersetujuan = 'MENUNGGU' | 'SETUJU' | 'TOLAK';

export type JenisPersetujuan =
  | 'PESANAN_BAHAN'
  | 'RENCANA_AGEN'
  | 'GANTI_PENYETOR'
  | 'PERLUAS_RADIUS'
  | 'UBAH_TENGGAT'
  | 'KIRIM_SEBAGIAN'
  | 'TAWARAN_WARGA'
  | 'BERAT_SETORAN'
  | 'TUGAS_KURIR'
  | 'PENCAIRAN_BAHAN'
  | 'SENGKETA_BERAT'
  | 'PILIH_MEREK'
  | 'PESANAN_KARYA'
  | 'PENCAIRAN_KARYA'
  | 'PENCAIRAN_PRELOVED';

export interface Pengguna {
  id: string;
  nama: string;
  email?: string | null;
  peran: Peran[];
  kecamatan: string;
  alamat_lengkap: string;
  no_hp: string;
  terverifikasi_hp: boolean;
  lat: number;
  lon: number;
  saldo_simulasi: number;
  saldo_tertunda: number;
  poin_total: number;
  kendaraan?: string | null;
  kapasitas_gram?: number | null;
  kurir_siap?: boolean;
  skor_keandalan: number;
  transaksi_berhasil: number;
  perajin_terlatih_jelantah: boolean;
  created_at: string;
}

export interface Tarif {
  jenis: JenisBahan;
  nama_tampil: string;
  satuan: 'kg' | 'liter';
  tarif_warga: number;
  tarif_kurir: number;
  tarif_app: number;
  harga_grosir: number;
  min_beli_gram: number;
  kelipatan_gram: number;
  min_setor_gram: number;
}

export interface PesananBahan {
  id: string;
  pembeli_id: string;
  jenis: JenisBahan;
  jumlah_gram: number;
  jumlah_kg: number;
  mutu_min: 'A' | 'B';
  tenggat: string;
  tarif_warga_terkunci: number;
  tarif_kurir_terkunci: number;
  tarif_app_terkunci: number;
  dana_ditahan: number;
  status: StatusPesananBahan;
  catatan?: string | null;
  created_at: string;
  updated_at: string;
}

export interface Setoran {
  id: string;
  warga_id: string;
  pesanan_id: string | null;
  jenis: JenisBahan;
  foto_url: string;
  foto_hash?: string | null;
  berat_perkiraan_gram: number;
  berat_perkiraan_kg: number;
  berat_timbang_gram: number | null;
  berat_timbang_kg: number | null;
  batas_berat_bayar_gram: number | null;
  mutu: Mutu;
  jam_jemput: string;
  foto_timbangan_url?: string | null;
  alasan_tolak?: string | null;
  cadangan: boolean;
  warga_setuju_berat: boolean;
  status: StatusSetoran;
  created_at: string;
  updated_at: string;
}

export interface Pengantaran {
  id: string;
  pesanan_id: string;
  kurir_id: string;
  urutan_setoran: string[];
  jarak_total_km: number;
  berat_rencana_gram: number;
  berat_timbang_total_gram: number;
  berat_diterima_gram: number | null;
  foto_serah_terima_url?: string | null;
  status: StatusPengantaran;
  created_at: string;
  updated_at: string;
}

export interface Persetujuan {
  id: string;
  jenis: JenisPersetujuan;
  objek_id: string;
  isi: Record<string, unknown>;
  diminta_dari: string;
  peran_penyetuju: Peran;
  keputusan: KeputusanPersetujuan;
  catatan_keputusan?: string | null;
  waktu: string;
  waktu_keputusan?: string | null;
}

export interface HargaTingkat {
  min_jumlah: number;
  max_jumlah: number | null;
  harga_satuan: number;
}

export interface OpsiMerek {
  nama: string;
  slogan: string;
  cerita: string;
  isi_label: string;
  penawaran_kantor: string;
  penawaran_acara: string;
  klaim_terverifikasi: string[];
}

export interface Karya {
  id: string;
  perajin_id: string;
  nama: string;
  deskripsi: string;
  foto_url: string;
  jenis_bahan: JenisBahan;
  berat_bahan_per_buah_gram: number;
  sumber_pesanan_id: string | null;
  harga_tingkat: HargaTingkat[];
  merek: OpsiMerek | null;
  pilihan_merek: OpsiMerek[];
  stok: number;
  waktu_produksi_hari: number;
  min_beli: number;
  kelipatan_beli: number;
  kode_akta: string;
  status: 'DRAF' | 'TERBIT';
  created_at: string;
}

export interface Resep {
  id: string;
  produk: string;
  jenis_bahan: JenisBahan;
  kebutuhan_per_buah_gram: number;
  cadangan_persen: number;
  sudah_diuji: boolean;
  peringatan_keamanan?: string | null;
}

export interface BarangPreloved {
  id: string;
  penjual_id: string;
  foto_url: string[];
  judul: string;
  deskripsi: string;
  kategori: string;
  kondisi: string;
  cacat: string;
  berat_gram: number;
  harga: number;
  ongkir: number;
  paket_kardus_pindahan: boolean;
  status: StatusBarangPreloved;
  waktu_terbit: string;
}

export interface Notifikasi {
  id: string;
  penerima_id: string;
  pesan: string;
  tujuan: string;
  sudah_dibaca: boolean;
  waktu: string;
}
