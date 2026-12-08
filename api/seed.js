import { sql } from './_db.js';

// Mengisi database dari equran.id (data Kemenag). Dipanggil oleh /seed.html.
// GET /api/seed?key=RAHASIA&n=1   -> mengisi surah nomor n (surah, ayat, tafsir)
// GET /api/seed?key=RAHASIA&cek=1 -> jumlah data yang sudah masuk
const SUMBER = 'https://equran.id/api/v2';

export default async function handler(req, res) {
  if (!process.env.SEED_KEY || req.query.key !== process.env.SEED_KEY) {
    return res.status(401).json({ ok: false, message: 'Kunci salah atau SEED_KEY belum diisi di Vercel' });
  }
  try {
    if (req.query.cek) {
      const [c] = await sql`SELECT (SELECT count(*) FROM surat)::int AS surat,
        (SELECT count(*) FROM ayat)::int AS ayat, (SELECT count(*) FROM tafsir)::int AS tafsir`;
      return res.json({ ok: true, ...c });
    }

    const n = parseInt(req.query.n, 10);
    if (!(n >= 1 && n <= 114)) return res.status(400).json({ ok: false, message: 'n harus 1-114' });

    const [rS, rT] = await Promise.all([
      fetch(`${SUMBER}/surat/${n}`), fetch(`${SUMBER}/tafsir/${n}`)
    ]);
    if (!rS.ok) throw new Error('equran.id surat ' + rS.status);
    const s = (await rS.json()).data;
    const t = rT.ok ? (await rT.json()).data : null;

    await sql`
      INSERT INTO surat (nomor, nama, nama_latin, jumlah_ayat, tempat_turun, arti, deskripsi, audio_full)
      VALUES (${s.nomor}, ${s.nama}, ${s.namaLatin}, ${s.jumlahAyat}, ${s.tempatTurun}, ${s.arti},
              ${s.deskripsi}, ${JSON.stringify(s.audioFull || {})}::jsonb)
      ON CONFLICT (nomor) DO UPDATE SET nama = EXCLUDED.nama, nama_latin = EXCLUDED.nama_latin,
        jumlah_ayat = EXCLUDED.jumlah_ayat, tempat_turun = EXCLUDED.tempat_turun, arti = EXCLUDED.arti,
        deskripsi = EXCLUDED.deskripsi, audio_full = EXCLUDED.audio_full`;

    const A = s.ayat;
    await sql.query(
      `INSERT INTO ayat (surat, nomor_ayat, teks_arab, teks_latin, teks_indonesia, audio)
       SELECT $1, x.no, x.ar, x.lat, x.id, x.au::jsonb
       FROM unnest($2::smallint[], $3::text[], $4::text[], $5::text[], $6::text[]) AS x(no, ar, lat, id, au)
       ON CONFLICT (surat, nomor_ayat) DO UPDATE SET teks_arab = EXCLUDED.teks_arab,
         teks_latin = EXCLUDED.teks_latin, teks_indonesia = EXCLUDED.teks_indonesia, audio = EXCLUDED.audio`,
      [n, A.map(a => a.nomorAyat), A.map(a => a.teksArab), A.map(a => a.teksLatin),
       A.map(a => a.teksIndonesia), A.map(a => JSON.stringify(a.audio || {}))]
    );

    let jmlTafsir = 0;
    if (t && Array.isArray(t.tafsir) && t.tafsir.length) {
      const T = t.tafsir;
      await sql.query(
        `INSERT INTO tafsir (surat, ayat, teks)
         SELECT $1, x.a, x.t FROM unnest($2::smallint[], $3::text[]) AS x(a, t)
         ON CONFLICT (surat, ayat) DO UPDATE SET teks = EXCLUDED.teks`,
        [n, T.map(x => x.ayat), T.map(x => x.teks)]
      );
      jmlTafsir = T.length;
    }

    res.json({ ok: true, n, nama: s.namaLatin, ayat: A.length, tafsir: jmlTafsir });
  } catch (e) {
    console.error(e);
    res.status(500).json({ ok: false, n: req.query.n, message: String(e.message || e) });
  }
}
