# Al-Qur'an Candi Badut

Aplikasi baca Al-Qur'an (Arab, latin, terjemahan Kemenag, tafsir, murottal).
Hosting di Vercel, data di Neon (proyek `quran-candi-badut`).

## Isi folder
- `index.html` — halaman pembungkus (ikon CANDI BADUT, bisa dipasang ke layar HP)
- `quran-app.html` — aplikasi
- `seed.html` — halaman untuk mengisi database (sekali saja)
- `api/surat.js` — `/api/surat` dan `/api/surat/36`
- `api/tafsir.js` — `/api/tafsir?n=36&a=1`
- `api/seed.js` — dipanggil oleh seed.html, dikunci dengan SEED_KEY

## Variabel lingkungan di Vercel
- `DATABASE_URL` — connection string Neon (pooled)
- `SEED_KEY` — kata kunci bebas untuk halaman seed.html
