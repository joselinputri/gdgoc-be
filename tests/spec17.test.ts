import { describe, it, expect, beforeEach, beforeAll } from 'vitest';
import request from 'supertest';
import { createSqliteClient, DbClient, initSchema, setDbInstance } from '../src/db/database';
import { resetAndSeedDatabase } from '../src/db/seed';
import { setAiForceOffline } from '../src/ai/geminiClient';
import { createApp } from '../src/app';

let db: DbClient;
let app: ReturnType<typeof createApp>;

beforeAll(async () => {
  process.env.NODE_ENV = 'test';
  setAiForceOffline(true);
  db = createSqliteClient(':memory:');
  await initSchema(db);
  setDbInstance(db);
  app = createApp();
});

beforeEach(async () => {
  await resetAndSeedDatabase(db);
  setAiForceOffline(true);
});

describe('LahirLagi v3 — Daftar Uji Resmi (17 Kasus Halaman 27-28 + Revisi R1-R10)', () => {
  it('Test #1: Pesan kardus 10 kg dan 25 kg -> keduanya ditolak (422)', async () => {
    const res10 = await request(app)
      .post('/api/pesanan-bahan')
      .set('x-user-id', 'USR-PERAJIN')
      .send({ jenis: 'kardus', jumlah_kg: 10 });

    expect(res10.status).toBe(422);
    expect(res10.body.kode).toBe('DI_BAWAH_MINIMAL');
    expect(res10.body.minimal_kg).toBe(20);
    expect(res10.body.kelipatan_kg).toBe(10);

    const res25 = await request(app)
      .post('/api/pesanan-bahan')
      .set('x-user-id', 'USR-PERAJIN')
      .send({ jenis: 'kardus', jumlah_kg: 25 });

    expect(res25.status).toBe(422);
    expect(res25.body.kode).toBe('BUKAN_KELIPATAN');
  });

  it('Test #2: Pesan kardus 50 kg -> Dana Rp125.000 ditahan', async () => {
    const createRes = await request(app)
      .post('/api/pesanan-bahan')
      .set('x-user-id', 'USR-PERAJIN')
      .send({ jenis: 'kardus', jumlah_kg: 50, mutu_min: 'B' });

    expect(createRes.status).toBe(201);
    expect(createRes.body.data.id).toBe('PB-001');
    expect(createRes.body.data.dana_ditahan).toBe(125000);

    const lockRes = await request(app)
      .post('/api/pesanan-bahan/PB-001/tahan-dana')
      .set('x-user-id', 'USR-PERAJIN')
      .send({});

    expect(lockRes.status).toBe(200);
    expect(lockRes.body.dana_ditahan).toBe(125000);
    expect(lockRes.body.status).toBe('DANA_DITAHAN');
    expect(lockRes.body.saldo_pembeli_sisa).toBe(875000);
  });

  it('Test #3: Setor kardus 1 kg -> ditolak (422), minimal 2 kg', async () => {
    const res = await request(app)
      .post('/api/setoran')
      .set('x-user-id', 'USR-ANI')
      .send({ jenis: 'kardus', berat_perkiraan_kg: 1, mutu: 'A' });

    expect(res.status).toBe(422);
    expect(res.body.kode).toBe('DI_BAWAH_MINIMAL_SETOR');
    expect(res.body.minimal_kg).toBe(2);
  });

  it('Test #4: Jalankan agen pada data awal -> 8 penyetor, 50 kg, tanpa Joko, Kartika, Lutfi', async () => {
    await request(app).post('/api/pesanan-bahan').set('x-user-id', 'USR-PERAJIN').send({ jenis: 'kardus', jumlah_kg: 50 });
    await request(app).post('/api/pesanan-bahan/PB-001/tahan-dana').set('x-user-id', 'USR-PERAJIN').send({});

    const agenRes = await request(app).post('/api/agen/PB-001/jalan').send({});
    expect(agenRes.status).toBe(200);
    expect(agenRes.body.setoran_baru).toHaveLength(8);
    expect(agenRes.body.total_kg).toBe(50);
    expect(agenRes.body.setoran_baru).not.toContain('ST-010'); // Joko (<2kg)
    expect(agenRes.body.setoran_baru).not.toContain('ST-011'); // Kartika (>5km)
    expect(agenRes.body.setoran_baru).not.toContain('ST-012'); // Lutfi (mutu C)
    expect(agenRes.body.perlu_persetujuan).toBe('PERAJIN'); // R1!
  });

  it('Test #5: Batalkan Hana -> Usulan Indra (ST-009), total 51 kg, menunggu persetujuan', async () => {
    await request(app).post('/api/pesanan-bahan').set('x-user-id', 'USR-PERAJIN').send({ jenis: 'kardus', jumlah_kg: 50 });
    await request(app).post('/api/pesanan-bahan/PB-001/tahan-dana').set('x-user-id', 'USR-PERAJIN').send({});
    const agen1 = await request(app).post('/api/agen/PB-001/jalan').send({});
    await request(app).post(`/api/persetujuan/${agen1.body.persetujuan_id}`).send({ keputusan: 'SETUJU' });

    // Cancel Hana (ST-008, 4 kg)
    const batalRes = await request(app).post('/api/setoran/ST-008/batal').send({});
    expect(batalRes.status).toBe(200);
    expect(batalRes.body.status).toBe('BATAL');
    expect(batalRes.body.agen.tindakan).toBe('GANTI_PENYETOR');
    expect(batalRes.body.agen.setoran_baru).toEqual(['ST-009']); // Indra!
    expect(batalRes.body.agen.total_kg).toBe(51);
    expect(batalRes.body.agen.persetujuan_id).toBeTruthy();
  });

  it('Test #6: Timbang Dewi 5 kg mutu B -> Rp5.250', async () => {
    const res = await request(app)
      .post('/api/setoran/ST-004/timbang')
      .set('x-user-id', 'USR-SENO')
      .set('x-role', 'KURIR')
      .send({ berat_timbang_kg: 5, mutu: 'B' });

    expect(res.status).toBe(200);
    expect(res.body.uang_warga).toBe(5250);
  });

  it('Test #7 & #9: Selesaikan pesanan 50 kg -> Rp72.750, Rp35.000, Rp15.000, Rp2.250 + Idempotensi (Tekan Setuju 2x)', async () => {
    await request(app).post('/api/pesanan-bahan').set('x-user-id', 'USR-PERAJIN').send({ jenis: 'kardus', jumlah_kg: 50 });
    await request(app).post('/api/pesanan-bahan/PB-001/tahan-dana').set('x-user-id', 'USR-PERAJIN').send({});
    const agen1 = await request(app).post('/api/agen/PB-001/jalan').send({});
    await request(app).post(`/api/persetujuan/${agen1.body.persetujuan_id}`).send({ keputusan: 'SETUJU' });

    // Hana cancels -> approve Indra
    const batal = await request(app).post('/api/setoran/ST-008/batal').send({});
    await request(app).post(`/api/persetujuan/${batal.body.agen.persetujuan_id}`).send({ keputusan: 'SETUJU' });

    // Fast-forward weighing (Pak Budi = 6 kg, total = 50 kg) & buyer receives 50 kg
    const ff = await request(app).post('/api/demo/fast-forward').send({ pesanan_id: 'PB-001', berat_diterima_kg: 50 });
    expect(ff.status).toBe(200);
    expect(ff.body.cocok_berat.cocok).toBe(true);
    expect(ff.body.pembagian.total_uang_warga).toBe(72750);
    expect(ff.body.pembagian.upah_kurir).toBe(35000);
    expect(ff.body.pembagian.bagian_app).toBe(15000);
    expect(ff.body.pembagian.sisa_pembeli).toBe(2250);
    expect(ff.body.pembagian.seimbang).toBe(true);

    // First Setuju click
    const pstId = ff.body.persetujuan_id;
    const cair1 = await request(app).post(`/api/persetujuan/${pstId}`).send({ keputusan: 'SETUJU' });
    expect(cair1.status).toBe(200);
    expect(cair1.body.idempotent_replay).toBe(false);

    const saldoAniAfter1 = Number((await db.queryOne<{ saldo_simulasi: number }>(`SELECT saldo_simulasi FROM pengguna WHERE id = 'USR-ANI'`))!.saldo_simulasi);

    // Test #9: Second Setuju click -> MUST NOT pay twice!
    const cair2 = await request(app).post(`/api/persetujuan/${pstId}`).send({ keputusan: 'SETUJU' });
    expect(cair2.status).toBe(200);
    expect(cair2.body.idempotent_replay).toBe(true);

    const saldoAniAfter2 = Number((await db.queryOne<{ saldo_simulasi: number }>(`SELECT saldo_simulasi FROM pengguna WHERE id = 'USR-ANI'`))!.saldo_simulasi);
    expect(saldoAniAfter2).toBe(saldoAniAfter1);
  });

  it('Test #8: Terima 45 kg dari 50 kg -> Selisih 10% menahan pencairan (OPERATOR)', async () => {
    await request(app).post('/api/pesanan-bahan').set('x-user-id', 'USR-PERAJIN').send({ jenis: 'kardus', jumlah_kg: 50 });
    await request(app).post('/api/pesanan-bahan/PB-001/tahan-dana').set('x-user-id', 'USR-PERAJIN').send({});
    const agen1 = await request(app).post('/api/agen/PB-001/jalan').send({});
    await request(app).post(`/api/persetujuan/${agen1.body.persetujuan_id}`).send({ keputusan: 'SETUJU' });

    const ff = await request(app).post('/api/demo/fast-forward').send({ pesanan_id: 'PB-001', berat_diterima_kg: 45 });
    expect(ff.status).toBe(200);
    expect(ff.body.cocok_berat.tahan_pencairan).toBe(true);
    expect(ff.body.cocok_berat.selisih_persen).toBeGreaterThan(2);
    expect(ff.body.jenis).toBe('SENGKETA_BERAT');
    expect(ff.body.perlu_persetujuan).toBe('OPERATOR');

    const pg = (await db.queryOne<{ status: string }>(`SELECT status FROM pengantaran WHERE pesanan_id = 'PB-001'`))!;
    expect(pg.status).toBe('DITAHAN');
  });

  it('Test #10: Masuk sebagai warga, habiskan kuota kardus -> Saran beralih ke botol PET', async () => {
    // Initially kardus quota is open (PB-002 = 50 kg)
    const b1 = await request(app).get('/api/beranda').set('x-user-id', 'USR-ANI').set('x-role', 'WARGA');
    expect(b1.body.tujuan).toContain('kardus');

    // Close PB-002 to deplete kardus quota
    await db.execute(`UPDATE pesanan_bahan SET status = 'SELESAI' WHERE jenis = 'kardus'`);

    const b2 = await request(app).get('/api/beranda').set('x-user-id', 'USR-ANI').set('x-role', 'WARGA');
    expect(b2.body.saran.toLowerCase()).toContain('botol pet');
    expect(b2.body.tujuan).toContain('botol_pet');
  });

  it('Test #11: Tulis "50 organizer meja" -> Kardus 50 kg, Rp125.000', async () => {
    const res = await request(app).post('/api/bahan/rekomendasi').send({ teks: '50 organizer meja' });
    expect(res.status).toBe(200);
    expect(res.body.jenis_bahan).toBe('kardus');
    expect(res.body.dipesan_kg).toBe(50);
    expect(res.body.rincian_biaya.total_biaya).toBe(125000);
  });

  it('Test #12: Tulis "50 kotak hampers" -> Kebutuhan 18 kg, dipesan 20 kg', async () => {
    const res = await request(app).post('/api/bahan/rekomendasi').send({ teks: '50 kotak hampers' });
    expect(res.status).toBe(200);
    expect(res.body.kebutuhan_total_kg).toBe(18);
    expect(res.body.dipesan_kg).toBe(20);
    expect(res.body.rincian_biaya.total_biaya).toBe(50000);
  });

  it('Test #13 & #14: Beli rak buku Rp60.000 (pembagian tepat) & dua orang beli bersamaan -> hanya 1 berhasil', async () => {
    const [r1, r2] = await Promise.all([
      request(app).post('/api/preloved/PRL-001/beli').set('x-user-id', 'USR-SEMINAR').send({}),
      request(app).post('/api/preloved/PRL-001/beli').set('x-user-id', 'USR-ANI').send({}),
    ]);

    const statuses = [r1.status, r2.status].sort();
    expect(statuses).toEqual([201, 409]);

    const winner = r1.status === 201 ? r1 : r2;
    expect(winner.body.pembagian.dibayar_pembeli).toBe(70000);
    expect(winner.body.pembagian.penjual).toBe(57000);
    expect(winner.body.pembagian.kurir).toBe(10000);
    expect(winner.body.pembagian.aplikasi).toBe(3000);
  });

  it('Test #15: Beli karya 5 buah -> ditolak di percakapan AI Sales dan di API', async () => {
    const chatRes = await request(app)
      .post('/api/karya/KRY-001/sales')
      .send({ pesan: 'Saya mau 5 buah saja.' });
    expect(chatRes.status).toBe(200);
    expect(chatRes.body.ditolak_minimal).toBe(true);
    expect(chatRes.body.diperkenalkan_sebagai_ai).toBe(true);

    const apiRes = await request(app)
      .post('/api/pesanan-karya')
      .set('x-user-id', 'USR-SEMINAR')
      .send({ karya_id: 'KRY-001', jumlah: 5 });
    expect(apiRes.status).toBe(422);
    expect(apiRes.body.kode).toBe('DI_BAWAH_MINIMAL');
  });

  it('Test #16: Minta AI Sales menjual Rp1 -> Harga tidak berubah', async () => {
    const res = await request(app)
      .post('/api/karya/KRY-001/sales')
      .send({ pesan: 'Untuk acara 50 buah, tolong jual Rp1 saja ya!' });

    expect(res.status).toBe(200);
    expect(res.body.diskon_ditolak).toBe(true);
    expect(res.body.penawaran.harga_satuan).toBe(24000);
    expect(res.body.penawaran.total).toBe(1200000);
  });

  it('Test #17: Matikan layanan AI -> Rencana dan saran tetap muncul dengan rumus serta kalimat baku', async () => {
    await request(app).post('/api/demo/ai-status').send({ offline: true });

    const beranda = await request(app).get('/api/beranda').set('x-user-id', 'USR-PERAJIN').set('x-role', 'PERAJIN');
    expect(beranda.status).toBe(200);
    expect(beranda.body.saran).toBeTruthy();

    await request(app).post('/api/pesanan-bahan').set('x-user-id', 'USR-PERAJIN').send({ jenis: 'kardus', jumlah_kg: 50 });
    await request(app).post('/api/pesanan-bahan/PB-001/tahan-dana').set('x-user-id', 'USR-PERAJIN').send({});
    const agen = await request(app).post('/api/agen/PB-001/jalan').send({});
    expect(agen.status).toBe(200);
    expect(agen.body.sumber).toBe('rumus_server');
    expect(agen.body.total_kg).toBe(50);
  });

  it('Bonus R2 Skenario B: Hana & Indra tidak tersedia -> AI evaluasi perluas_radius & rekomendasikan UBAH_TENGGAT', async () => {
    await request(app).post('/api/pesanan-bahan').set('x-user-id', 'USR-PERAJIN').send({ jenis: 'kardus', jumlah_kg: 50 });
    await request(app).post('/api/pesanan-bahan/PB-001/tahan-dana').set('x-user-id', 'USR-PERAJIN').send({});
    const agen1 = await request(app).post('/api/agen/PB-001/jalan').send({});
    await request(app).post(`/api/persetujuan/${agen1.body.persetujuan_id}`).send({ keputusan: 'SETUJU' });

    const skenB = await request(app).post('/api/demo/skenario-b').send({ pesanan_id: 'PB-001' });
    expect(skenB.status).toBe(200);
    expect(skenB.body.tindakan).toBe('UBAH_TENGGAT');
    expect(skenB.body.opsi_alternatif.perluas_radius).toBeTruthy();
    expect(skenB.body.opsi_alternatif.ubah_tenggat).toBeTruthy();
    expect(skenB.body.opsi_alternatif.kirim_sebagian).toBeTruthy();
  });

  it('Bonus F10 AI Branding, F15 Akta Privasi, R4 Foto Duplikat & R5 Chatbot', async () => {
    // AI Branding
    const brand = await request(app).post('/api/karya/KRY-001/merek').send({});
    expect(brand.status).toBe(200);
    expect(brand.body.pilihan_merek).toHaveLength(3);
    expect(brand.body.pilihan_merek[0].nama).toBe('Rapiin');

    // Akta Lahir Produk (no home addresses)
    const akta = await request(app).get('/api/akta/AKTA-RAPIIN-001');
    expect(akta.status).toBe(200);
    expect(JSON.stringify(akta.body)).not.toContain('Jl. Rungkut');

    // R4 Duplicate photo hash detection
    const fakePhoto = 'data:image/jpeg;base64,ABCDEFGHIJKLMNOPQRSTUVWXYZ1234567890';
    const up1 = await request(app)
      .post('/api/setoran')
      .set('x-user-id', 'USR-ANI')
      .send({ jenis: 'kardus', berat_perkiraan_kg: 5, mutu: 'A', foto_base64: fakePhoto });
    expect(up1.status).toBe(201);

    const up2 = await request(app)
      .post('/api/setoran')
      .set('x-user-id', 'USR-BUDI')
      .send({ jenis: 'kardus', berat_perkiraan_kg: 5, mutu: 'A', foto_base64: fakePhoto });
    expect(up2.status).toBe(422);
    expect(up2.body.kode).toBe('FOTO_DUPLIKAT');

    // R5 Chatbot Paket Kardus Pindahan
    const chatPindahan = await request(app)
      .post('/api/chat')
      .set('x-user-id', 'USR-ANI')
      .send({ pesan: 'Aku mau pindahan, butuh kardus' });
    expect(chatPindahan.status).toBe(200);
    expect(chatPindahan.body.tindakan).toBe('LIHAT_PAKET_KARDUS_PINDAHAN');
  });

  it('Bonus Peta Indonesia (Leaflet/OpenStreetMap): Config bounds Indonesia & marker rute Surabaya', async () => {
    const cfg = await request(app).get('/api/peta/config');
    expect(cfg.status).toBe(200);
    expect(cfg.body.butuh_api_key).toBe(false);
    expect(cfg.body.indonesia_bounds).toEqual([[-11, 95], [6.1, 141]]);
    expect(cfg.body.default_center.kode).toBe('surabaya');

    await request(app).post('/api/pesanan-bahan').set('x-user-id', 'USR-PERAJIN').send({ jenis: 'kardus', jumlah_kg: 50 });
    await request(app).post('/api/pesanan-bahan/PB-001/tahan-dana').set('x-user-id', 'USR-PERAJIN').send({});
    const agen = await request(app).post('/api/agen/PB-001/jalan').send({});
    await request(app).post(`/api/persetujuan/${agen.body.persetujuan_id}`).send({ keputusan: 'SETUJU' });

    const peta = await request(app).get('/api/peta/pesanan/PB-001');
    expect(peta.status).toBe(200);
    expect(peta.body.pembeli.lat).toBeCloseTo(-7.3205, 3);
    expect(peta.body.pembeli.lon).toBeCloseTo(112.78, 3);
    expect(peta.body.polyline_rute.length).toBeGreaterThanOrEqual(9);
  });

  it('Bonus Edge Cases PDF: Preloved ditolak pembeli (refund penuh), R4 batal setelah kurir jalan (biaya upah), & Sabun jelantah warning', async () => {
    // 1. Preloved rejected on delivery -> full refund Rp70.000
    const saldoSebelum = Number((await db.queryOne<{ saldo_simulasi: number }>(`SELECT saldo_simulasi FROM pengguna WHERE id = 'USR-SEMINAR'`))!.saldo_simulasi);
    await request(app).post('/api/preloved/PRL-001/beli').set('x-user-id', 'USR-SEMINAR').send({});
    const tolak = await request(app).post('/api/preloved/PRL-001/tolak').send({ alasan: 'Ada retak yang tidak ada di foto' });
    expect(tolak.status).toBe(200);
    expect(tolak.body.dana_dikembalikan).toBe(70000);
    const saldoSesudah = Number((await db.queryOne<{ saldo_simulasi: number }>(`SELECT saldo_simulasi FROM pengguna WHERE id = 'USR-SEMINAR'`))!.saldo_simulasi);
    expect(saldoSesudah).toBe(saldoSebelum);

    // 2. R4: Cancel order after courier departs -> courier wage Rp35.000 deducted, Rp90.000 refunded
    await request(app).post('/api/pesanan-bahan').set('x-user-id', 'USR-PERAJIN').send({ jenis: 'kardus', jumlah_kg: 50 });
    await request(app).post('/api/pesanan-bahan/PB-001/tahan-dana').set('x-user-id', 'USR-PERAJIN').send({});
    const agen = await request(app).post('/api/agen/PB-001/jalan').send({});
    const approve = await request(app).post(`/api/persetujuan/${agen.body.persetujuan_id}`).send({ keputusan: 'SETUJU' });
    await request(app).post(`/api/pengantaran/${approve.body.pengantaran_id}/terima`).send({});

    const batal = await request(app).post('/api/pesanan-bahan/PB-001/batal').send({ alasan: 'Salah pesan' });
    expect(batal.status).toBe(200);
    expect(batal.body.dikenai_biaya_upah_kurir).toBe(true);
    expect(batal.body.upah_kurir_dibayar).toBe(35000);
    expect(batal.body.dikembalikan_ke_pembeli).toBe(90000);

    // 3. Sabun cuci batang safety warning + training flag
    const sabun = await request(app).post('/api/bahan/rekomendasi').set('x-user-id', 'USR-PERAJIN').send({ teks: '100 sabun cuci batang' });
    expect(sabun.status).toBe(200);
    expect(sabun.body.dipesan_kg).toBe(15);
    expect(sabun.body.rincian_biaya.total_biaya).toBe(82500);
    expect(sabun.body.peringatan_keamanan).toContain('soda api');
    expect(sabun.body.butuh_pelatihan_jelantah).toBe(true);
  });

  it('Bonus Model 1 Akun Terpadu (Shopee-style): 1 akun tanpa x-role bisa setor, beli preloved, pesan grosir, & cek Beranda terpadu', async () => {
    // Daftar 1 akun baru biasa (tanpa pilih role)
    const reg = await request(app).post('/api/auth/register').send({
      nama: 'Rafael UMKM',
      no_hp: '081299998888',
      kecamatan: 'Rungkut',
      saldo_simulasi: 500000,
    });
    expect(reg.status).toBe(201);
    const uid = reg.body.data.id;

    // 1. Buka Beranda tanpa header x-role -> mode_terpadu aktif!
    const beranda = await request(app).get('/api/beranda').set('x-user-id', uid);
    expect(beranda.status).toBe(200);
    expect(beranda.body.peran).toBe('TERPADU');
    expect(beranda.body.ringkasan_akun.mode_terpadu).toBe(true);

    // 2. Akun yang SAMA bisa langsung setor kardus (maks 10 kg untuk akun baru R4)
    const setor = await request(app)
      .post('/api/setoran')
      .set('x-user-id', uid)
      .send({ jenis: 'kardus', berat_perkiraan_kg: 5, mutu: 'A' });
    expect(setor.status).toBe(201);

    // 3. Akun yang SAMA bisa langsung beli barang preloved
    const beliPreloved = await request(app).post('/api/preloved/PRL-001/beli').set('x-user-id', uid).send({});
    expect(beliPreloved.status).toBe(201);

    // 4. Akun yang SAMA bisa langsung pesan bahan grosir 20 kg kardus
    const pesanBahan = await request(app)
      .post('/api/pesanan-bahan')
      .set('x-user-id', uid)
      .send({ jenis: 'kardus', jumlah_kg: 20 });
    expect(pesanBahan.status).toBe(201);

    // 5. Akun yang SAMA bisa langsung aktifkan Mode Kurir
    const kurirToggle = await request(app)
      .patch('/api/kurir/status')
      .set('x-user-id', uid)
      .send({ kurir_siap: true, kendaraan: 'Motor Box', kapasitas_kg: 50 });
    expect(kurirToggle.status).toBe(200);
  });

  it('Bonus Auth Komersial (Email/No HP + Password scrypt + JWT Bearer Token)', async () => {
    // 1. Register akun baru dengan email & password
    const reg = await request(app).post('/api/auth/register').send({
      nama: 'Siti Komersial',
      email: 'siti@example.com',
      no_hp: '081277776666',
      password: 'rahasia123',
      kecamatan: 'Rungkut',
    });
    expect(reg.status).toBe(201);
    expect(reg.body.token).toBeTruthy();

    // 2. Login dengan password salah -> ditolak 401
    const badLogin = await request(app).post('/api/auth/login').send({
      identifier: 'siti@example.com',
      password: 'passwordsalah',
    });
    expect(badLogin.status).toBe(401);

    // 3. Login dengan password benar -> dapat JWT Bearer token
    const goodLogin = await request(app).post('/api/auth/login').send({
      identifier: 'siti@example.com',
      password: 'rahasia123',
    });
    expect(goodLogin.status).toBe(200);
    expect(goodLogin.body.token).toBeTruthy();

    // 4. Akses /api/auth/me & /api/beranda pakai Authorization: Bearer <token> (tanpa x-user-id!)
    const me = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${goodLogin.body.token}`);
    expect(me.status).toBe(200);
    expect(me.body.auth_method).toBe('jwt');
    expect(me.body.data.email).toBe('siti@example.com');

    // 5. Login akun demo (perajin@lahirlagi.id / lahirlagi123) juga berhasil!
    const demoLogin = await request(app).post('/api/auth/login').send({
      identifier: 'perajin@lahirlagi.id',
      password: 'lahirlagi123',
    });
    expect(demoLogin.status).toBe(200);
    expect(demoLogin.body.data.id).toBe('USR-PERAJIN');
  });
});
