import { sql, cacheLama, gagal } from './_db.js';

// GET /api/tafsir?n=56&a=92 -> tafsir satu ayat
export default async function handler(req, res) {
  try {
    const n = parseInt(req.query.n, 10), a = parseInt(req.query.a, 10);
    if (!n || !a) return res.status(400).json({ code: 400, message: 'Parameter n dan a wajib' });
    const [t] = await sql`SELECT teks FROM tafsir WHERE surat = ${n} AND ayat = ${a}`;
    if (!t) return res.status(404).json({ code: 404, message: 'Tafsir belum tersedia' });
    cacheLama(res);
    res.json({ code: 200, data: { surat: n, ayat: a, teks: t.teks } });
  } catch (e) { gagal(res, e); }
}
