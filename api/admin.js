import { sql } from './_db.js';

// Pengaturan pengurus, dikunci dengan SEED_KEY. Dipanggil oleh /admin.html.
// POST {key, aksi:'simpan', pr:[{no,nama}...13], ramadhan_mulai:'YYYY-MM-DD', ramadhan_tahun:1448}
// POST {key, aksi:'rekap'} -> jumlah jamaah terdaftar
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ ok: false, message: 'Gunakan POST' });
  const b = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
  if (!process.env.SEED_KEY || b.key !== process.env.SEED_KEY)
    return res.status(401).json({ ok: false, message: 'Kunci pengurus salah' });
  try {
    if (b.aksi === 'simpan') {
      const pr = Array.isArray(b.pr) ? b.pr : [];
      for (const x of pr) {
        const no = parseInt(x.no, 10), nama = String(x.nama || '').trim().slice(0, 120);
        if (no >= 1 && no <= 13 && nama) await sql`UPDATE pr_item SET nama = ${nama} WHERE no = ${no}`;
      }
      if (/^\d{4}-\d{2}-\d{2}$/.test(b.ramadhan_mulai || ''))
        await sql`UPDATE pengaturan SET nilai = ${b.ramadhan_mulai} WHERE kunci = 'ramadhan_mulai'`;
      const th = parseInt(b.ramadhan_tahun, 10);
      if (th > 1400 && th < 1600)
        await sql`UPDATE pengaturan SET nilai = ${String(th)} WHERE kunci = 'ramadhan_tahun'`;
    }
    const [r] = await sql`SELECT count(*)::int AS jamaah FROM jamaah`;
    res.json({ ok: true, ...r });
  } catch (e) {
    console.error(e);
    res.status(500).json({ ok: false, message: 'Terjadi kesalahan di server' });
  }
}
