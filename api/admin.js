import { sql } from './_db.js';

// Halaman pengurus, dikunci dengan SEED_KEY. Dipanggil oleh /admin.html.
// POST {key, aksi:'statistik'}            -> angka ringkasan + pengaturan
// POST {key, aksi:'simpan', ...pengaturan} -> simpan pengaturan, lalu kembalikan statistik
const hariIniWIB = () => new Date(Date.now() + 7 * 36e5).toISOString().slice(0, 10);
const mundur = (t, n) => { const d = new Date(t + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() - n); return d.toISOString().slice(0, 10); };
const KUNCI_TEKS = ['sodaqoh_bank', 'sodaqoh_rek', 'sodaqoh_nama', 'sodaqoh_ket'];

async function simpan(b) {
  const set = async (k, v) => sql`INSERT INTO pengaturan (kunci, nilai) VALUES (${k}, ${v})
    ON CONFLICT (kunci) DO UPDATE SET nilai = EXCLUDED.nilai`;
  if (Array.isArray(b.pr)) for (const x of b.pr) {
    const no = parseInt(x.no, 10), nama = String(x.nama || '').trim().slice(0, 120);
    if (no >= 1 && no <= 13 && nama) await sql`UPDATE pr_item SET nama = ${nama} WHERE no = ${no}`;
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(b.ramadhan_mulai || '')) await set('ramadhan_mulai', b.ramadhan_mulai);
  const th = parseInt(b.ramadhan_tahun, 10);
  if (th > 1400 && th < 1600) await set('ramadhan_tahun', String(th));
  if ('sodaqoh_aktif' in b) await set('sodaqoh_aktif', b.sodaqoh_aktif ? '1' : '0');
  for (const k of KUNCI_TEKS) if (k in b) {
    let v = String(b[k] || '').trim().slice(0, k === 'sodaqoh_ket' ? 400 : 60);
    if (k === 'sodaqoh_rek') v = v.replace(/[^\d -]/g, '');
    await set(k, v);
  }
}

async function statistik() {
  const t = hariIniWIB(), d7 = mundur(t, 6), d30 = mundur(t, 29), d14 = mundur(t, 13);
  const [[pg], [ak], seri, [bc], [pr], [lk], [sd], [ut], p, prItem, [tj], [dm], daftar, [wr]] = await Promise.all([
    sql`SELECT count(*)::int AS total,
      count(*) FILTER (WHERE (dibuat AT TIME ZONE 'Asia/Jakarta')::date >= ${d7})::int AS baru7 FROM jamaah`,
    sql`SELECT
      count(DISTINCT jamaah_id) FILTER (WHERE tanggal = ${t})::int AS hari_ini,
      count(DISTINCT jamaah_id) FILTER (WHERE tanggal >= ${d7})::int AS h7,
      count(DISTINCT jamaah_id) FILTER (WHERE tanggal >= ${d30})::int AS h30 FROM harian`,
    sql`SELECT to_char(g::date,'YYYY-MM-DD') AS tanggal,
      (SELECT count(*) FROM harian h WHERE h.tanggal = g::date)::int AS n
      FROM generate_series(${d14}::date, ${t}::date, interval '1 day') g ORDER BY g`,
    sql`SELECT (SELECT count(*) FROM tanda)::int AS pernah,
      count(DISTINCT jamaah_id) FILTER (WHERE (waktu AT TIME ZONE 'Asia/Jakarta')::date >= ${d7})::int AS h7,
      count(*) FILTER (WHERE (waktu AT TIME ZONE 'Asia/Jakarta')::date >= ${d7})::int AS klik7,
      count(*)::int AS klik FROM aktivitas WHERE jenis = 'tandai'`,
    sql`SELECT count(DISTINCT jamaah_id)::int AS pernah,
      count(DISTINCT jamaah_id) FILTER (WHERE tanggal = ${t})::int AS hari_ini,
      count(DISTINCT jamaah_id) FILTER (WHERE tanggal >= ${d7})::int AS h7,
      COALESCE(round(count(*) FILTER (WHERE tanggal >= ${d7})::numeric
        / NULLIF(count(DISTINCT (jamaah_id, tanggal)) FILTER (WHERE tanggal >= ${d7}), 0), 1), 0)::float AS rata7
      FROM pr_ceklis`,
    sql`SELECT count(*)::int AS lengkap FROM (SELECT jamaah_id FROM pr_ceklis WHERE tanggal = ${t}
      GROUP BY jamaah_id HAVING count(*) = 13) x`,
    sql`SELECT count(DISTINCT jamaah_id)::int AS orang, count(*)::int AS kali,
      count(DISTINCT jamaah_id) FILTER (WHERE (waktu AT TIME ZONE 'Asia/Jakarta')::date = ${t})::int AS orang_hari_ini,
      count(DISTINCT jamaah_id) FILTER (WHERE (waktu AT TIME ZONE 'Asia/Jakarta')::date >= ${d7})::int AS orang7,
      count(*) FILTER (WHERE (waktu AT TIME ZONE 'Asia/Jakarta')::date >= ${d7})::int AS kali7
      FROM aktivitas WHERE jenis = 'buka_sodaqoh'`,
    sql`WITH x AS (SELECT u.jamaah_id, u.jumlah - count(q.*) AS sisa, count(q.*) AS sudah
        FROM utang u LEFT JOIN qadha q ON q.utang_id = u.id GROUP BY u.id),
      p AS (SELECT jamaah_id, sum(sisa) AS sisa, sum(sudah) AS sudah FROM x GROUP BY jamaah_id)
      SELECT count(*)::int AS punya_catatan, count(*) FILTER (WHERE sisa > 0)::int AS masih,
        COALESCE(sum(sisa),0)::int AS total_sisa, COALESCE(sum(sudah),0)::int AS total_qadha,
        COALESCE(round(avg(sisa) FILTER (WHERE sisa > 0), 1), 0)::float AS rata_berutang,
        COALESCE(max(sisa),0)::int AS terbanyak FROM p`,
    sql`SELECT kunci, nilai FROM pengaturan`,
    sql`SELECT no, nama FROM pr_item ORDER BY no`,
    sql`SELECT count(DISTINCT jamaah_id) FILTER (WHERE tanggal = ${t} AND sholat)::int AS sholat_hari_ini,
      count(DISTINCT jamaah_id) FILTER (WHERE tanggal = ${t} AND doa)::int AS doa_hari_ini,
      count(DISTINCT jamaah_id) FILTER (WHERE tanggal >= ${d7} AND sholat)::int AS sholat7,
      count(DISTINCT jamaah_id) FILTER (WHERE tanggal >= ${d7} AND doa)::int AS doa7 FROM tahajud`,
    sql`WITH x AS (SELECT gender, CASE WHEN tgl_lahir IS NULL THEN NULL ELSE date_part('year', age(${t}::date, tgl_lahir))::int END AS usia FROM jamaah)
      SELECT count(*) FILTER (WHERE gender = 'L')::int AS laki, count(*) FILTER (WHERE gender = 'P')::int AS perempuan,
        count(*) FILTER (WHERE gender IS NULL)::int AS gender_kosong,
        count(*) FILTER (WHERE usia < 13)::int AS u_anak, count(*) FILTER (WHERE usia BETWEEN 13 AND 17)::int AS u_remaja,
        count(*) FILTER (WHERE usia BETWEEN 18 AND 25)::int AS u_18_25, count(*) FILTER (WHERE usia BETWEEN 26 AND 40)::int AS u_26_40,
        count(*) FILTER (WHERE usia BETWEEN 41 AND 60)::int AS u_41_60, count(*) FILTER (WHERE usia > 60)::int AS u_60,
        count(*) FILTER (WHERE usia IS NULL)::int AS usia_kosong,
        COALESCE(round(avg(usia), 1), 0)::float AS rata_usia, min(usia) AS termuda, max(usia) AS tertua FROM x`,
    // daftar pengguna: tanpa PIN dan tanpa tanggal lahir lengkap (hanya usia)
    sql`SELECT j.id, j.nama, j.gender,
        CASE WHEN j.tgl_lahir IS NULL THEN NULL ELSE date_part('year', age(${t}::date, j.tgl_lahir))::int END AS usia,
        to_char((j.dibuat AT TIME ZONE 'Asia/Jakarta')::date, 'YYYY-MM-DD') AS daftar,
        to_char(max(h.tanggal), 'YYYY-MM-DD') AS terakhir,
        to_char((array_agg(h.waktu ORDER BY h.tanggal DESC))[1] AT TIME ZONE 'Asia/Jakarta', 'HH24:MI') AS jam,
        count(h.tanggal) FILTER (WHERE h.tanggal >= ${d7})::int AS aktif7
      FROM jamaah j LEFT JOIN harian h ON h.jamaah_id = j.id
      GROUP BY j.id ORDER BY max(h.tanggal) DESC NULLS LAST, (array_agg(h.waktu ORDER BY h.tanggal DESC))[1] DESC NULLS LAST, j.nama`,
    sql`SELECT count(DISTINCT jamaah_id) FILTER (WHERE tanggal = ${t})::int AS hari_ini,
      count(DISTINCT jamaah_id) FILTER (WHERE tanggal >= ${d7})::int AS h7,
      count(DISTINCT jamaah_id) FILTER (WHERE tanggal >= ${d7} AND item = 'kahfi')::int AS kahfi7,
      COALESCE(round(count(*) FILTER (WHERE tanggal = ${t})::numeric / NULLIF(count(DISTINCT jamaah_id) FILTER (WHERE tanggal = ${t}), 0), 1), 0)::float AS rata_hari_ini
      FROM wirid WHERE tanggal >= ${d7}`,
  ]);
  return { hari_ini: t, tahajud: tj, wirid: wr, demografi: dm, daftar, pengguna: pg, aktif: { ...ak, seri }, baca: bc, pr: { ...pr, ...lk }, sodaqoh: sd,
    utang: { ...ut, rata_semua: pg.total ? Math.round(ut.total_sisa / pg.total * 10) / 10 : 0 },
    pengaturan: Object.fromEntries(p.map(x => [x.kunci, x.nilai])), pr_item: prItem };
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ ok: false, message: 'Gunakan POST' });
  let b = {};
  try { b = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {}); } catch (e) {}
  if (!process.env.SEED_KEY || b.key !== process.env.SEED_KEY)
    return res.status(401).json({ ok: false, message: 'Kunci pengurus salah' });
  try {
    if (b.aksi === 'simpan') await simpan(b);
    res.json({ ok: true, ...(await statistik()) });
  } catch (e) {
    console.error(e);
    res.status(500).json({ ok: false, message: 'Terjadi kesalahan di server' });
  }
}
