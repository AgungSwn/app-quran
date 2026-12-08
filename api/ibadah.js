import { sql } from './_db.js';
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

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
const tgl = v => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? v : null;
const bulat = (v, min, max) => { const n = parseInt(v, 10); return n >= min && n <= max ? n : null; };
class Salah extends Error { constructor(m, s = 400) { super(m); this.status = s; } }

async function siapa(req) {
  const t = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!t) throw new Salah('Silakan masuk dulu', 401);
  const [r] = await sql`SELECT j.id, j.nama FROM sesi s JOIN jamaah j ON j.id = s.jamaah_id WHERE s.token = ${t}`;
  if (!r) throw new Salah('Sesi habis, silakan masuk lagi', 401);
  return r;
}

const aksi = {
  // ---------- umum ----------
  async info() {
    const pr = await sql`SELECT no, nama FROM pr_item ORDER BY no`;
    const p = await sql`SELECT kunci, nilai FROM pengaturan`;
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
      [j] = await sql`INSERT INTO jamaah (nama, nama_kunci, pin_hash) VALUES (${nama}, ${k}, ${hashPin(pin)}) RETURNING *`;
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
    return { token, nama: j.nama };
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
    const tahun = bulat(b.tahun, 1400, 1600), jumlah = bulat(b.jumlah, 1, 30);
    if (!tahun || !jumlah) throw new Salah('Tahun (H) dan jumlah hari 1–30 wajib');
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
    const hari = await sql`SELECT hari, puasa, tarawih, quran::float AS quran, malam FROM sukses_harian
      WHERE jamaah_id = ${u.id} AND tahun = ${tahun} ORDER BY hari`;
    const [t] = await sql`SELECT target_khatam, zakat, to_char(zakat_tgl,'YYYY-MM-DD') AS zakat_tgl FROM sukses_target
      WHERE jamaah_id = ${u.id} AND tahun = ${tahun}`;
    return { tahun, hari, target: t || { target_khatam: 1, zakat: false, zakat_tgl: null } };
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
    res.json({ ok: true, ...(await f(b, req, u)) });
  } catch (e) {
    if (!(e instanceof Salah)) console.error(e);
    res.status(e.status || 500).json({ ok: false, message: e instanceof Salah ? e.message : 'Terjadi kesalahan di server' });
  }
}
