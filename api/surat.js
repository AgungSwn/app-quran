import { sql, cacheLama, gagal } from './_db.js';

// GET /api/surat        -> daftar 114 surah
// GET /api/surat/36     -> satu surah lengkap dengan ayat (lewat rewrite ke ?n=36)
export default async function handler(req, res) {
  try {
    // GET /api/surat?huruf=1 -> jumlah huruf Arab tiap ayat (tanpa harakat & tanda waqaf), urut dari Al-Fatihah 1 sampai An-Nas 6
    if (req.query.huruf) {
      const rows = await sql`SELECT length(regexp_replace(teks_arab, '[^ء-غف-يٱ-ۓ]', '', 'g')) AS n FROM ayat ORDER BY surat, nomor_ayat`;
      if (rows.length === 6236) cacheLama(res); else res.setHeader('Cache-Control', 'no-store');
      return res.json({ code: 200, data: rows.map(r => r.n) });
    }

    const n = parseInt(req.query.n, 10);

    if (!n) {
      const rows = await sql`
        SELECT nomor, nama, nama_latin, jumlah_ayat, tempat_turun, arti
        FROM surat ORDER BY nomor`;
      // daftar kosong (database belum diisi) jangan disimpan di cache
      if (rows.length === 114) cacheLama(res); else res.setHeader('Cache-Control', 'no-store');
      return res.json({
        code: 200,
        data: rows.map(r => ({
          nomor: r.nomor, nama: r.nama, namaLatin: r.nama_latin,
          jumlahAyat: r.jumlah_ayat, tempatTurun: r.tempat_turun, arti: r.arti
        }))
      });
    }

    if (n < 1 || n > 114) return res.status(404).json({ code: 404, message: 'Surah tidak ada' });

    const [s] = await sql`SELECT * FROM surat WHERE nomor = ${n}`;
    if (!s) return res.status(404).json({ code: 404, message: 'Data surah belum diisi. Jalankan /seed.html' });

    const ayat = await sql`
      SELECT nomor_ayat, teks_arab, teks_latin, teks_indonesia, audio
      FROM ayat WHERE surat = ${n} ORDER BY nomor_ayat`;
    const tetangga = await sql`
      SELECT nomor, nama_latin, jumlah_ayat FROM surat WHERE nomor IN (${n - 1}, ${n + 1})`;
    const ambil = x => {
      const t = tetangga.find(r => r.nomor === x);
      return t ? { nomor: t.nomor, namaLatin: t.nama_latin, jumlahAyat: t.jumlah_ayat } : false;
    };

    cacheLama(res);
    res.json({
      code: 200,
      data: {
        nomor: s.nomor, nama: s.nama, namaLatin: s.nama_latin, jumlahAyat: s.jumlah_ayat,
        tempatTurun: s.tempat_turun, arti: s.arti, deskripsi: s.deskripsi, audioFull: s.audio_full,
        ayat: ayat.map(a => ({
          nomorAyat: a.nomor_ayat, teksArab: a.teks_arab, teksLatin: a.teks_latin,
          teksIndonesia: a.teks_indonesia, audio: a.audio
        })),
        suratSebelumnya: ambil(n - 1),
        suratSelanjutnya: ambil(n + 1)
      }
    });
  } catch (e) { gagal(res, e); }
}
