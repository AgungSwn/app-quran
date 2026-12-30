import { sql } from './_db.js';
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
const WIRID = ['mulk', 'waqiah', 'baqarah', 'kursi', 'kahfi', 'ikhlas', 'falaq', 'nas'];

// Satu pintu untuk fitur jamaah: login nama + PIN, Utang Puasa, 5 Sukses, PR harian.
// POST /api/ibadah  body JSON {aksi, ...}  header Authorization: Bearer <token>

const hashPin = (pin, salt = randomBytes(16).toString('hex')) =>
  salt + ':' + scryptSync(String(pin), salt, 32).toString('hex');
const cocokPin = (pin, simpan) => {
  const [salt, h] = simpan.split(':');
  const a = Buffer.from(h, 'hex'), b = scryptSync(String(pin), salt, 32);
  return a.length === b.length && timingSafeEqual(a, b);
};
const kunciNama = n => String(n || '').trim().toLowerCase().replace(/\s+/g, ' ');
// tanggal lahir wajar: 1920 sampai hari ini
const tglLahir = v => { const t = /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? v : null;
  return t && t >= '1920-01-01' && t <= new Date(Date.now() + 7 * 36e5).toISOString().slice(0, 10) ? t : null; };
const tgl = v => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? v : null;
const bulat = (v, min, max) => { const n = parseInt(v, 10); return n >= min && n <= max ? n : null; };
const hariIniWIB = () => new Date(Date.now() + 7 * 36e5).toISOString().slice(0, 10);
const JUZ30 = 5673, JUZ1_AKHIR = 148, TOTAL_AYAT = 6236;
async function pengaturan() {
  const p = await sql`SELECT kunci, nilai FROM pengaturan`;
  return Object.fromEntries(p.map(x => [x.kunci, x.nilai]));
}
// tanggal hari ini masuk Ramadhan yang diatur pengurus? (30 hari mulai tanggal 1 Ramadhan)
function dalamRamadhan(p) {
  const m = p.ramadhan_mulai; if (!m) return false;
  const akhir = new Date(m + 'T00:00:00Z'); akhir.setUTCDate(akhir.getUTCDate() + 29);
  const t = hariIniWIB();
  return t >= m && t <= akhir.toISOString().slice(0, 10);
}
// ---------- target khatam (beberapa per jamaah, bernama, masanya tidak boleh bertumpuk) ----------
// posisi = batas baca terakhir (0 = belum mulai dari Al-Fatihah), terbaca = jumlah ayat yang sudah dilalui sejak titik awal
const ambilTarget = id => sql`SELECT id, nama, kali, mulai, akhir, dari_awal, awal, posisi, terbaca FROM target_baca WHERE jamaah_id = ${id} ORDER BY mulai`;
const lewat = (o, idx) => idx - o + (idx < o && o >= JUZ30 && idx <= JUZ1_AKHIR ? TOTAL_AYAT : 0);
async function majukanTarget(id, idx) {
  const kini = new Date();
  await Promise.all((await ambilTarget(id)).map(t => {
    if (new Date(t.akhir) <= kini) return null; // masanya sudah berakhir: hasilnya tetap
    if (new Date(t.mulai) <= kini) return sql`UPDATE target_baca SET posisi = ${idx}, terbaca = ${Math.max(0, t.terbaca + lewat(t.posisi, idx))} WHERE id = ${t.id}`;
    // belum mulai: yang "lanjut bacaan terakhir" ikut bergeser, yang dari Al-Fatihah tetap 0
    return t.dari_awal ? null : sql`UPDATE target_baca SET awal = ${idx}, posisi = ${idx}, terbaca = 0 WHERE id = ${t.id}`;
  }));
  return ambilTarget(id);
}
class Salah extends Error { constructor(m, s = 400) { super(m); this.status = s; } }

async function siapa(req) {
  const t = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!t) throw new Salah('Silakan masuk dulu', 401);
  const [r] = await sql`SELECT j.id, j.nama, j.gender, to_char(j.tgl_lahir,'YYYY-MM-DD') AS tgl_lahir FROM sesi s JOIN jamaah j ON j.id = s.jamaah_id WHERE s.token = ${t}`;
  if (!r) throw new Salah('Sesi habis, silakan masuk lagi', 401);
  return r;
}

const aksi = {
  // ---------- umum ----------
  async info() {
    const [pr, p] = await Promise.all([sql`SELECT no, nama FROM pr_item ORDER BY no`, sql`SELECT kunci, nilai FROM pengaturan`]);
    return { pr, pengaturan: Object.fromEntries(p.map(x => [x.kunci, x.nilai])) };
  },

  async masuk(b) {
    const nama = String(b.nama || '').trim().replace(/\s+/g, ' ');
    const pin = String(b.pin || '');
    if (nama.length < 3 || nama.length > 60) throw new Salah('Nama 3–60 huruf');
    if (!/^\d{4,6}$/.test(pin)) throw new Salah('PIN harus 4–6 angka');
    const k = kunciNama(nama);
    let [j] = await sql`SELECT * FROM jamaah WHERE nama_kunci = ${k}`;
    if (!j) {
      if (!b.daftar) throw new Salah('Nama belum terdaftar. Pilih "Daftar baru" kalau ini pertama kali.', 404);
      const g = ['L', 'P'].includes(b.gender) ? b.gender : null;
      if (!g) throw new Salah('Pilih jenis kelamin: laki-laki atau perempuan');
      const lahir = tglLahir(b.tgl_lahir);
      if (!lahir) throw new Salah('Isi tanggal lahir dengan benar');
      [j] = await sql`INSERT INTO jamaah (nama, nama_kunci, pin_hash, gender, tgl_lahir) VALUES (${nama}, ${k}, ${hashPin(pin)}, ${g}, ${lahir}) RETURNING *`;
    } else {
      if (b.daftar) throw new Salah('Nama ini sudah dipakai. Pilih "Masuk", atau tambahkan keterangan, mis. "Budi RT 2".', 409);
      if (j.kunci_sampai && new Date(j.kunci_sampai) > new Date())
        throw new Salah('Terlalu banyak PIN salah. Coba lagi 15 menit lagi.', 429);
      if (!cocokPin(pin, j.pin_hash)) {
        await sql`UPDATE jamaah SET
          kunci_sampai = CASE WHEN gagal + 1 >= 5 THEN now() + interval '15 minutes' END,
          gagal = CASE WHEN gagal + 1 >= 5 THEN 0 ELSE gagal + 1 END WHERE id = ${j.id}`;
        throw new Salah('PIN salah', 401);
      }
      await sql`UPDATE jamaah SET gagal = 0, kunci_sampai = NULL WHERE id = ${j.id}`;
    }
    const token = randomBytes(24).toString('hex');
    await sql`INSERT INTO sesi (token, jamaah_id) VALUES (${token}, ${j.id})`;
    await sql`INSERT INTO harian (jamaah_id, tanggal, waktu) VALUES (${j.id}, ${hariIniWIB()}, now())
      ON CONFLICT (jamaah_id, tanggal) DO UPDATE SET waktu = now()`;
    const [jj] = await sql`SELECT gender, to_char(tgl_lahir,'YYYY-MM-DD') AS tgl_lahir FROM jamaah WHERE id = ${j.id}`;
    return { token, nama: j.nama, gender: jj.gender, tgl_lahir: jj.tgl_lahir };
  },

  async keluar(b, req) {
    const t = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    if (t) await sql`DELETE FROM sesi WHERE token = ${t}`;
    return {};
  },

  // ---------- Utang Puasa ----------
  async utang_list(b, req, u) {
    const rows = await sql`
      SELECT u.id, u.tahun, u.jumlah, u.catatan,
        COALESCE(array_agg(to_char(q.tanggal,'YYYY-MM-DD') ORDER BY q.tanggal) FILTER (WHERE q.tanggal IS NOT NULL), '{}') AS qadha
      FROM utang u LEFT JOIN qadha q ON q.utang_id = u.id
      WHERE u.jamaah_id = ${u.id} GROUP BY u.id ORDER BY u.tahun, u.id`;
    return { utang: rows };
  },
  async utang_simpan(b, req, u) {
    const tahun = bulat(b.tahun, 1900, 2100), jumlah = bulat(b.jumlah, 1, 30);
    if (!tahun || !jumlah) throw new Salah('Tahun dan jumlah hari 1–30 wajib');
    const cat = String(b.catatan || '').slice(0, 200), id = bulat(b.id, 1, 2e9);
    if (id) await sql`UPDATE utang SET tahun = ${tahun}, jumlah = ${jumlah}, catatan = ${cat} WHERE id = ${id} AND jamaah_id = ${u.id}`;
    else await sql`INSERT INTO utang (jamaah_id, tahun, jumlah, catatan) VALUES (${u.id}, ${tahun}, ${jumlah}, ${cat})`;
    return aksi.utang_list(b, req, u);
  },
  async utang_hapus(b, req, u) {
    await sql`DELETE FROM utang WHERE id = ${bulat(b.id, 1, 2e9)} AND jamaah_id = ${u.id}`;
    return aksi.utang_list(b, req, u);
  },
  async qadha(b, req, u) {
    const t = tgl(b.tanggal), uid = bulat(b.utang_id, 1, 2e9);
    if (!t || !uid) throw new Salah('Tanggal tidak valid');
    const [x] = await sql`SELECT u.jumlah, count(q.*)::int AS sudah FROM utang u LEFT JOIN qadha q ON q.utang_id = u.id
      WHERE u.id = ${uid} AND u.jamaah_id = ${u.id} GROUP BY u.id`;
    if (!x) throw new Salah('Data utang tidak ditemukan', 404);
    if (b.hapus) await sql`DELETE FROM qadha WHERE utang_id = ${uid} AND tanggal = ${t}`;
    else {
      if (x.sudah >= x.jumlah) throw new Salah('Utang tahun ini sudah lunas');
      await sql`INSERT INTO qadha (utang_id, tanggal) VALUES (${uid}, ${t}) ON CONFLICT DO NOTHING`;
    }
    return aksi.utang_list(b, req, u);
  },

  // ---------- 5 Sukses ----------
  async sukses_get(b, req, u) {
    const tahun = bulat(b.tahun, 1400, 1600); if (!tahun) throw new Salah('Tahun tidak valid');
    const [targets, hari, [t], [bc], [td]] = await Promise.all([
      ambilTarget(u.id),
      sql`SELECT hari, puasa, tarawih, quran::float AS quran, malam FROM sukses_harian
        WHERE jamaah_id = ${u.id} AND tahun = ${tahun} ORDER BY hari`,
      sql`SELECT target_khatam, zakat, to_char(zakat_tgl,'YYYY-MM-DD') AS zakat_tgl FROM sukses_target
        WHERE jamaah_id = ${u.id} AND tahun = ${tahun}`,
      sql`SELECT khatam, idx FROM baca WHERE jamaah_id = ${u.id} AND tahun = ${tahun}`,
      sql`SELECT surat, ayat FROM tanda WHERE jamaah_id = ${u.id}`,
    ]);
    return { tahun, hari, targets, target: t || { target_khatam: 1, zakat: false, zakat_tgl: null },
      baca: bc || { khatam: 0, idx: 0 }, tanda: td || null };
  },
  async sukses_hari(b, req, u) {
    const tahun = bulat(b.tahun, 1400, 1600), hari = bulat(b.hari, 1, 30);
    if (!tahun || !hari) throw new Salah('Hari tidak valid');
    const puasa = !!b.puasa, tarawih = !!b.tarawih, malam = !!b.malam;
    const quran = Math.max(0, Math.min(30, Math.round((parseFloat(b.quran) || 0) * 10) / 10));
    await sql`INSERT INTO sukses_harian (jamaah_id, tahun, hari, puasa, tarawih, quran, malam)
      VALUES (${u.id}, ${tahun}, ${hari}, ${puasa}, ${tarawih}, ${quran}, ${malam})
      ON CONFLICT (jamaah_id, tahun, hari) DO UPDATE SET puasa = EXCLUDED.puasa, tarawih = EXCLUDED.tarawih,
        quran = EXCLUDED.quran, malam = EXCLUDED.malam`;
    return { ok: true };
  },
  async sukses_target(b, req, u) {
    const tahun = bulat(b.tahun, 1400, 1600); if (!tahun) throw new Salah('Tahun tidak valid');
    const target = bulat(b.target_khatam, 1, 30) || 1;
    await sql`INSERT INTO sukses_target (jamaah_id, tahun, target_khatam, zakat, zakat_tgl)
      VALUES (${u.id}, ${tahun}, ${target}, ${!!b.zakat}, ${tgl(b.zakat_tgl)})
      ON CONFLICT (jamaah_id, tahun) DO UPDATE SET target_khatam = EXCLUDED.target_khatam,
        zakat = EXCLUDED.zakat, zakat_tgl = EXCLUDED.zakat_tgl`;
    return { ok: true };
  },

  // ---------- Batas baca Al-Qur'an ----------
  async profil(b, req, u) {
    const [[td], targets] = await Promise.all([sql`SELECT surat, ayat FROM tanda WHERE jamaah_id = ${u.id}`, ambilTarget(u.id)]);
    return { nama: u.nama, gender: u.gender, tgl_lahir: u.tgl_lahir, tanda: td || null, targets };
  },
  async target_simpan(b, req, u) {
    const nama = String(b.nama || '').trim().replace(/\s+/g, ' ').slice(0, 40), id = bulat(b.id, 1, 2e9);
    if (!nama) throw new Salah('Isi nama target');
    const kali = bulat(b.kali, 1, 30), mulai = new Date(b.mulai), akhir = new Date(b.akhir), dariAwal = !!b.dari_awal;
    if (!kali) throw new Salah('Pilih berapa kali khatam');
    if (isNaN(mulai) || isNaN(akhir)) throw new Salah('Isi waktu mulai dan berakhir');
    const jam = (akhir - mulai) / 36e5;
    if (jam < 1) throw new Salah('Waktu berakhir harus setelah waktu mulai');
    if (jam > 24 * 1100) throw new Salah('Jangka waktu paling lama 3 tahun');
    if (akhir <= new Date()) throw new Salah('Waktu berakhir sudah lewat');
    const m = mulai.toISOString(), a = akhir.toISOString();
    const semua = await ambilTarget(u.id), lama = id ? semua.find(t => t.id === id) : null;
    if (id && !lama) throw new Salah('Target tidak ditemukan', 404);
    if (!id && semua.length >= 50) throw new Salah('Target sudah terlalu banyak. Hapus yang lama dulu.');
    const tabrak = semua.find(t => t.id !== id && new Date(t.mulai) < akhir && new Date(t.akhir) > mulai);
    if (tabrak) throw new Salah(`Waktunya bertumpuk dengan target "${tabrak.nama}". Ubah waktu mulai atau berakhirnya.`, 409);
    const hasil = async simpan => {
      let r; try { [r] = await simpan; } catch (e) {
        if (e.code === '23P01') throw new Salah('Waktunya bertumpuk dengan target lain. Ubah waktu mulai atau berakhirnya.', 409);
        throw e; }
      if (!r) throw new Salah('Target tidak ditemukan', 404);
      return { id: r.id, targets: await ambilTarget(u.id) };
    };
    // waktu mulai & titik awal tidak berubah: kemajuan bacaan tetap
    if (lama && +new Date(lama.mulai) === +mulai && lama.dari_awal === dariAwal)
      return hasil(sql`UPDATE target_baca SET nama = ${nama}, kali = ${kali}, akhir = ${a}, diubah = now() WHERE id = ${id} AND jamaah_id = ${u.id} RETURNING id`);
    const [[td], [lg]] = await Promise.all([
      sql`SELECT (SELECT COALESCE(sum(jumlah_ayat),0) FROM surat WHERE nomor < t.surat)::int + t.ayat AS idx FROM tanda t WHERE t.jamaah_id = ${u.id}`,
      // bacaan pertama yang tercatat sejak waktu mulai (kalau waktu mulainya sudah lewat)
      sql`SELECT dari FROM baca_log WHERE jamaah_id = ${u.id} AND waktu >= ${m} ORDER BY waktu, id LIMIT 1`]);
    const kini = td ? td.idx : 0;
    let awal = 0, posisi = 0;
    if (!dariAwal) { awal = lg ? lg.dari : kini; posisi = kini; }
    else if (lg && lg.dari <= JUZ1_AKHIR) posisi = kini;
    const terbaca = Math.max(0, lewat(awal, posisi));
    if (lama) return hasil(sql`UPDATE target_baca SET nama = ${nama}, kali = ${kali}, mulai = ${m}, akhir = ${a}, dari_awal = ${dariAwal},
      awal = ${awal}, posisi = ${posisi}, terbaca = ${terbaca}, diubah = now() WHERE id = ${id} AND jamaah_id = ${u.id} RETURNING id`);
    return hasil(sql`INSERT INTO target_baca (jamaah_id, nama, kali, mulai, akhir, dari_awal, awal, posisi, terbaca)
      VALUES (${u.id}, ${nama}, ${kali}, ${m}, ${a}, ${dariAwal}, ${awal}, ${posisi}, ${terbaca}) RETURNING id`);
  },
  async target_hapus(b, req, u) {
    await sql`DELETE FROM target_baca WHERE id = ${bulat(b.id, 1, 2e9)} AND jamaah_id = ${u.id}`;
    return { targets: await ambilTarget(u.id) };
  },
  async set_profil(b, req, u) {
    if (!['L', 'P'].includes(b.gender)) throw new Salah('Pilih jenis kelamin');
    const lahir = tglLahir(b.tgl_lahir); if (!lahir) throw new Salah('Isi tanggal lahir dengan benar');
    await sql`UPDATE jamaah SET gender = ${b.gender}, tgl_lahir = ${lahir} WHERE id = ${u.id}`;
    return { gender: b.gender, tgl_lahir: lahir };
  },
  async tandai(b, req, u) {
    const s = bulat(b.surat, 1, 114), a = bulat(b.ayat, 1, 286);
    if (!s || !a) throw new Salah('Ayat tidak valid');
    const [x] = await sql`SELECT jumlah_ayat, (SELECT COALESCE(sum(jumlah_ayat),0) FROM surat WHERE nomor < ${s})::int AS sebelum
      FROM surat WHERE nomor = ${s}`;
    if (!x || a > x.jumlah_ayat) throw new Salah('Ayat tidak valid');
    const idx = x.sebelum + a;
    await sql`INSERT INTO aktivitas (jamaah_id, jenis) VALUES (${u.id}, 'tandai')`;
    // laporan baca: berapa ayat sejak tanda sebelumnya (maju), termasuk sambung dari akhir An-Nas ke awal
    const [lama] = await sql`SELECT (SELECT COALESCE(sum(jumlah_ayat),0) FROM surat WHERE nomor < t.surat)::int + t.ayat AS idx
      FROM tanda t WHERE t.jamaah_id = ${u.id}`;
    if (lama) {
      const o = lama.idx;
      const n = idx > o ? idx - o : (o >= JUZ30 && idx <= JUZ1_AKHIR ? TOTAL_AYAT - o + idx : 0);
      if (n > 0) await sql`INSERT INTO baca_log (jamaah_id, dari, sampai, ayat) VALUES (${u.id}, ${o}, ${idx}, ${n})`;
    }
    await sql`INSERT INTO tanda (jamaah_id, surat, ayat) VALUES (${u.id}, ${s}, ${a})
      ON CONFLICT (jamaah_id) DO UPDATE SET surat = EXCLUDED.surat, ayat = EXCLUDED.ayat, diubah = now()`;
    const targets = await majukanTarget(u.id, idx);
    const p = await pengaturan();
    let baca = null;
    if (dalamRamadhan(p)) {
      const th = parseInt(p.ramadhan_tahun, 10);
      // khatam bertambah saat sampai ayat terakhir An-Nas, atau saat batas pindah dari juz 30 kembali ke awal
      [baca] = await sql`INSERT INTO baca (jamaah_id, tahun, khatam, idx)
        VALUES (${u.id}, ${th}, ${idx === TOTAL_AYAT ? 1 : 0}, ${idx})
        ON CONFLICT (jamaah_id, tahun) DO UPDATE SET
          khatam = baca.khatam + CASE
            WHEN EXCLUDED.idx = ${TOTAL_AYAT} AND baca.idx < ${TOTAL_AYAT} THEN 1
            WHEN baca.idx >= ${JUZ30} AND baca.idx < ${TOTAL_AYAT} AND EXCLUDED.idx <= ${JUZ1_AKHIR} THEN 1
            ELSE 0 END,
          idx = EXCLUDED.idx, diubah = now()
        RETURNING khatam, idx`;
    }
    return { tanda: { surat: s, ayat: a }, baca, ramadhan: !!baca, targets };
  },

  // ---------- Catatan klik (untuk statistik pengurus) ----------
  async catat(b, req, u) {
    if (!['salin_rek', 'buka_sodaqoh'].includes(b.jenis)) throw new Salah('Jenis tidak dikenal');
    await sql`INSERT INTO aktivitas (jamaah_id, jenis) VALUES (${u.id}, ${b.jenis})`;
    return {};
  },

  // ---------- Dashboard ----------
  async dashboard(b, req, u) {
    const sampai = hariIniWIB(), d = new Date(sampai + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() - 29);
    const dari = d.toISOString().slice(0, 10);
    const d7 = new Date(sampai + 'T00:00:00Z'); d7.setUTCDate(d7.getUTCDate() - 6); const s7 = d7.toISOString().slice(0, 10);
    const p = await pengaturan(), th = parseInt(p.ramadhan_tahun, 10) || 1448;
    // semua query berjalan bersamaan (sekali tunggu, bukan antre satu-satu)
    const [targets, pr, [ut], [sk], [tg], [bc], [td], [bl], [th7], wr, [dh], [kr]] = await Promise.all([
      ambilTarget(u.id),
      sql`SELECT to_char(tanggal,'YYYY-MM-DD') AS tanggal, count(*)::int AS n FROM pr_ceklis
        WHERE jamaah_id = ${u.id} AND tanggal BETWEEN ${dari} AND ${sampai} GROUP BY tanggal`,
      sql`SELECT COALESCE(sum(u.jumlah),0)::int AS total,
        (SELECT count(*) FROM qadha q JOIN utang x ON x.id = q.utang_id WHERE x.jamaah_id = ${u.id})::int AS sudah
        FROM utang u WHERE u.jamaah_id = ${u.id}`,
      sql`SELECT count(*) FILTER (WHERE puasa)::int AS puasa, count(*) FILTER (WHERE tarawih)::int AS tarawih,
        count(*) FILTER (WHERE malam AND hari >= 21)::int AS itikaf FROM sukses_harian WHERE jamaah_id = ${u.id} AND tahun = ${th}`,
      sql`SELECT target_khatam, zakat FROM sukses_target WHERE jamaah_id = ${u.id} AND tahun = ${th}`,
      sql`SELECT khatam, idx FROM baca WHERE jamaah_id = ${u.id} AND tahun = ${th}`,
      sql`SELECT surat, ayat FROM tanda WHERE jamaah_id = ${u.id}`,
      sql`SELECT
        COALESCE(sum(ayat) FILTER (WHERE (waktu AT TIME ZONE 'Asia/Jakarta')::date = ${sampai}), 0)::int AS hari_ini,
        COALESCE(sum(ayat) FILTER (WHERE (waktu AT TIME ZONE 'Asia/Jakarta')::date >= ${s7}), 0)::int AS h7,
        (array_agg(dari ORDER BY waktu) FILTER (WHERE (waktu AT TIME ZONE 'Asia/Jakarta')::date = ${sampai}))[1] AS dari,
        (array_agg(sampai ORDER BY waktu DESC) FILTER (WHERE (waktu AT TIME ZONE 'Asia/Jakarta')::date = ${sampai}))[1] AS sampai,
        (array_agg(dari ORDER BY waktu DESC))[1] AS akhir_dari, (array_agg(sampai ORDER BY waktu DESC))[1] AS akhir_sampai,
        (array_agg(ayat ORDER BY waktu DESC))[1] AS akhir_ayat,
        to_char((max(waktu) AT TIME ZONE 'Asia/Jakarta')::date, 'YYYY-MM-DD') AS akhir_tgl
        FROM baca_log WHERE jamaah_id = ${u.id}`,
      sql`SELECT bool_or(sholat) FILTER (WHERE tanggal = ${sampai}) AS sholat, bool_or(doa) FILTER (WHERE tanggal = ${sampai}) AS doa,
        count(*) FILTER (WHERE sholat AND tanggal >= ${s7})::int AS sholat7, count(*) FILTER (WHERE doa AND tanggal >= ${s7})::int AS doa7
        FROM tahajud WHERE jamaah_id = ${u.id}`,
      sql`SELECT item FROM wirid WHERE jamaah_id = ${u.id} AND tanggal = ${sampai}`,
      sql`SELECT max(rakaat) FILTER (WHERE tanggal = ${sampai})::int AS rakaat, count(*) FILTER (WHERE tanggal >= ${s7})::int AS hari7
        FROM dhuha WHERE jamaah_id = ${u.id}`,
      sql`SELECT count(*) FILTER (WHERE tanggal = ${sampai})::int AS n FROM karakter WHERE jamaah_id = ${u.id} AND tanggal >= ${s7}`,
    ]);
    return { hari_ini: sampai, dari, pengaturan: p, tahun: th, targets, baca_log: bl,
      tahajud: { sholat: !!th7.sholat, doa: !!th7.doa, sholat7: th7.sholat7, doa7: th7.doa7 },
      wirid: wr.map(r => r.item),
      dhuha: { rakaat: dh.rakaat || 0, hari7: dh.hari7 }, karakter: kr.n,
      pr: Object.fromEntries(pr.map(r => [r.tanggal, r.n])),
      utang: ut, sukses: { ...sk, target_khatam: tg ? tg.target_khatam : 1, zakat: tg ? tg.zakat : false },
      baca: bc || { khatam: 0, idx: 0 }, tanda: td || null };
  },

  // ---------- Tahajud ----------
  async tahajud_get(b, req, u) {
    const dari = tgl(b.dari), sampai = tgl(b.sampai);
    if (!dari || !sampai) throw new Salah('Rentang tanggal tidak valid');
    const rows = await sql`SELECT to_char(tanggal,'YYYY-MM-DD') AS tanggal, sholat, doa FROM tahajud
      WHERE jamaah_id = ${u.id} AND tanggal BETWEEN ${dari} AND ${sampai}`;
    return { hari: Object.fromEntries(rows.map(r => [r.tanggal, { sholat: r.sholat, doa: r.doa }])) };
  },
  async tahajud_set(b, req, u) {
    const t = tgl(b.tanggal); if (!t) throw new Salah('Tanggal tidak valid');
    const sholat = !!b.sholat, doa = !!b.doa;
    if (!sholat && !doa) await sql`DELETE FROM tahajud WHERE jamaah_id = ${u.id} AND tanggal = ${t}`;
    else await sql`INSERT INTO tahajud (jamaah_id, tanggal, sholat, doa) VALUES (${u.id}, ${t}, ${sholat}, ${doa})
      ON CONFLICT (jamaah_id, tanggal) DO UPDATE SET sholat = EXCLUDED.sholat, doa = EXCLUDED.doa`;
    return { ok: true };
  },

  // ---------- Bacaan surat harian (Al-Mulk, Al-Waqi'ah, dst.; Al-Kahfi khusus Jum'at) ----------
  async wirid_get(b, req, u) {
    const dari = tgl(b.dari), sampai = tgl(b.sampai);
    if (!dari || !sampai) throw new Salah('Rentang tanggal tidak valid');
    const rows = await sql`SELECT to_char(tanggal,'YYYY-MM-DD') AS tanggal, array_agg(item) AS item FROM wirid
      WHERE jamaah_id = ${u.id} AND tanggal BETWEEN ${dari} AND ${sampai} GROUP BY tanggal`;
    return { hari: Object.fromEntries(rows.map(r => [r.tanggal, r.item])) };
  },
  async wirid_set(b, req, u) {
    const t = tgl(b.tanggal); if (!t) throw new Salah('Tanggal tidak valid');
    const item = String(b.item || '');
    if (!WIRID.includes(item)) throw new Salah('Bacaan tidak dikenal');
    if (b.sudah) await sql`INSERT INTO wirid (jamaah_id, tanggal, item) VALUES (${u.id}, ${t}, ${item}) ON CONFLICT DO NOTHING`;
    else await sql`DELETE FROM wirid WHERE jamaah_id = ${u.id} AND tanggal = ${t} AND item = ${item}`;
    return { ok: true };
  },

  // ---------- Sholat Dhuha (2, 4, 6, 8, 10 atau 12 rakaat) ----------
  async dhuha_get(b, req, u) {
    const dari = tgl(b.dari), sampai = tgl(b.sampai);
    if (!dari || !sampai) throw new Salah('Rentang tanggal tidak valid');
    const rows = await sql`SELECT to_char(tanggal,'YYYY-MM-DD') AS tanggal, rakaat FROM dhuha
      WHERE jamaah_id = ${u.id} AND tanggal BETWEEN ${dari} AND ${sampai}`;
    return { hari: Object.fromEntries(rows.map(r => [r.tanggal, r.rakaat])) };
  },
  async dhuha_set(b, req, u) {
    const t = tgl(b.tanggal); if (!t) throw new Salah('Tanggal tidak valid');
    const r = parseInt(b.rakaat, 10) || 0;
    if (r && ![2, 4, 6, 8, 10, 12].includes(r)) throw new Salah('Rakaat harus 2, 4, 6, 8, 10 atau 12');
    if (!r) await sql`DELETE FROM dhuha WHERE jamaah_id = ${u.id} AND tanggal = ${t}`;
    else await sql`INSERT INTO dhuha (jamaah_id, tanggal, rakaat) VALUES (${u.id}, ${t}, ${r})
      ON CONFLICT (jamaah_id, tanggal) DO UPDATE SET rakaat = EXCLUDED.rakaat`;
    return { ok: true };
  },

  // ---------- 29 Karakter Luhur ----------
  async karakter_get(b, req, u) {
    const dari = tgl(b.dari), sampai = tgl(b.sampai);
    if (!dari || !sampai) throw new Salah('Rentang tanggal tidak valid');
    const rows = await sql`SELECT to_char(tanggal,'YYYY-MM-DD') AS tanggal, array_agg(no ORDER BY no) AS no
      FROM karakter WHERE jamaah_id = ${u.id} AND tanggal BETWEEN ${dari} AND ${sampai} GROUP BY tanggal`;
    return { ceklis: Object.fromEntries(rows.map(r => [r.tanggal, r.no])) };
  },
  async karakter_set(b, req, u) {
    const t = tgl(b.tanggal), no = bulat(b.no, 1, 29);
    if (!t || !no) throw new Salah('Data tidak valid');
    if (b.val) await sql`INSERT INTO karakter (jamaah_id, tanggal, no) VALUES (${u.id}, ${t}, ${no}) ON CONFLICT DO NOTHING`;
    else await sql`DELETE FROM karakter WHERE jamaah_id = ${u.id} AND tanggal = ${t} AND no = ${no}`;
    return { ok: true };
  },

  // ---------- PR harian ----------
  async pr_get(b, req, u) {
    const dari = tgl(b.dari), sampai = tgl(b.sampai);
    if (!dari || !sampai) throw new Salah('Rentang tanggal tidak valid');
    const rows = await sql`SELECT to_char(tanggal,'YYYY-MM-DD') AS tanggal, array_agg(no ORDER BY no) AS no
      FROM pr_ceklis WHERE jamaah_id = ${u.id} AND tanggal BETWEEN ${dari} AND ${sampai} GROUP BY tanggal`;
    return { ceklis: Object.fromEntries(rows.map(r => [r.tanggal, r.no])) };
  },
  async pr_set(b, req, u) {
    const t = tgl(b.tanggal), no = bulat(b.no, 1, 13);
    if (!t || !no) throw new Salah('Data tidak valid');
    if (b.val) await sql`INSERT INTO pr_ceklis (jamaah_id, tanggal, no) VALUES (${u.id}, ${t}, ${no}) ON CONFLICT DO NOTHING`;
    else await sql`DELETE FROM pr_ceklis WHERE jamaah_id = ${u.id} AND tanggal = ${t} AND no = ${no}`;
    return { ok: true };
  },
};

const tanpaLogin = new Set(['info', 'masuk', 'keluar']);

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ message: 'Gunakan POST' });
  try {
    const b = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
    const f = aksi[b.aksi];
    if (!f) throw new Salah('Aksi tidak dikenal');
    const u = tanpaLogin.has(b.aksi) ? null : await siapa(req);
    // catat hari aktif (satu baris per hari per pengguna, waktu = jam terakhir aktif), dijalankan bersamaan dengan aksinya
    const catatHari = u ? sql`INSERT INTO harian (jamaah_id, tanggal, waktu) VALUES (${u.id}, ${hariIniWIB()}, now())
      ON CONFLICT (jamaah_id, tanggal) DO UPDATE SET waktu = now()` : null;
    const hasil = await f(b, req, u);
    if (catatHari) await catatHari.catch(e => console.error(e));
    res.json({ ok: true, ...hasil });
  } catch (e) {
    if (!(e instanceof Salah)) console.error(e);
    res.status(e.status || 500).json({ ok: false, message: e instanceof Salah ? e.message : 'Terjadi kesalahan di server' });
  }
}
