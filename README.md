# Al-Qur'an Jamaah Candi Badut

Aplikasi baca Al-Qur'an + catatan ibadah jamaah. Hosting di Vercel, data di Neon (proyek `quran-candi-badut`).

## Halaman
- `index.html`: halaman pembungkus (ikon CANDI BADUT, bisa dipasang ke layar HP)
- `quran-app.html`: aplikasi. Menu: Al-Qur'an, Utang Puasa, 5 Sukses, PR Harian
- `seed.html`: mengisi data Al-Qur'an (sekali saja)
- `admin.html`: pengurus mengisi nama 13 PR dan tanggal 1 Ramadhan berikutnya

## API
- `api/surat.js`, `api/tafsir.js`: data Al-Qur'an
- `api/ibadah.js`: login nama + PIN, utang puasa, 5 sukses, PR harian
- `api/admin.js`, `api/seed.js`: dikunci SEED_KEY

## Variabel lingkungan di Vercel
- `DATABASE_URL`: connection string Neon (pooled)
- `SEED_KEY`: kunci pengurus untuk seed.html dan admin.html
