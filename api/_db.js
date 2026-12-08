import { neon } from '@neondatabase/serverless';

export const sql = neon(process.env.DATABASE_URL);

// Teks Al-Qur'an tidak berubah: simpan di cache Vercel 1 hari, boleh dipakai sampai 7 hari
export function cacheLama(res) {
  res.setHeader('Cache-Control', 'public, s-maxage=86400, stale-while-revalidate=604800');
}

export function gagal(res, e) {
  console.error(e);
  res.status(500).json({ code: 500, message: 'Gagal mengambil data dari database' });
}
