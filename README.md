# GDSS KKN — Sistem Pendukung Keputusan Pemilihan Lokasi KKN

Aplikasi web **Group Decision Support System (GDSS)** untuk membantu penentuan lokasi Kuliah Kerja Nyata (KKN) secara objektif dan transparan oleh beberapa pengambil keputusan (*Decision Maker*) menggunakan metode **TOPSIS** dan **Metode Borda**.

- **Website Live:** [https://gdss-kkn.vercel.app](https://gdss-kkn.vercel.app)
- **Repository:** [https://github.com/Refki515/gdss-kkn](https://github.com/Refki515/gdss-kkn)

---

## Tentang Project

Dalam pemilihan lokasi KKN, keputusan tidak diambil oleh satu pihak saja karena terdapat sudut pandang berbeda antara pembimbing lapangan, kebijakan kampus, dan kondisi mahasiswa di lapangan. Aplikasi ini memfasilitasi penilaian masing-masing pihak secara terpisah lalu menggabungkannya menjadi satu keputusan kelompok.

### Alur Kerja Sistem

1. **Pengaturan Data Master (Admin)**  
   Administrator mengelola periode KKN, daftar alternatif lokasi, kriteria penilaian (jenis *benefit* atau *cost* beserta bobot relatifnya), kelompok KKN, serta akun pengguna.
2. **Penilaian Mandiri 3 Decision Maker**  
   Setiap kelompok memiliki 3 pengambil keputusan sejajar yang mengisi matriks nilai lokasi terhadap seluruh kriteria:
   - **DPL (Dosen Pembimbing Lapangan)** — aspek akademik & lapangan
   - **Dosen LP2M** — aspek kebijakan kampus
   - **Ketua Kelompok (Mahasiswa)** — aspek biaya & posko kelompok
3. **Perangkingan Individual (TOPSIS)**  
   Untuk setiap Decision Maker, sistem menghitung normalisasi vektor, matriks keputusan terbobot, solusi ideal positif (`A+`) dan negatif (`A-`), jarak Euclidean (`D+` dan `D-`), skor preferensi, hingga peringkat masing-masing lokasi.
4. **Konsensus Kelompok (Metode Borda)**  
   Peringkat dari ketiga Decision Maker dikonversi menjadi poin Borda (`jumlah lokasi - peringkat + 1`) dan diakumulasikan. Lokasi dengan total poin Borda tertinggi menempati peringkat 1 konsensus. Jika terjadi poin seri, sistem memecahnya secara objektif menggunakan akumulasi skor preferensi TOPSIS tertinggi.
5. **Persetujuan & Pengesahan Keputusan**  
   Setelah ketiga Decision Maker selesai menilai, masing-masing dapat menandai persetujuan hasil Borda (*Setujui* / *Batalkan Persetujuan*). Administrator kemudian memeriksa rincian perhitungan dan mengesahkan keputusan lokasi KKN terpilih (`published`), atau membatalkan pengesahan (`unpublish`) bila diperlukan revisi.

---

## Peran Pengguna

| Peran | Hak Akses Utama |
| --- | --- |
| **Administrator** (`admin`) | Mengelola Periode, Lokasi, Kriteria & Bobot, Kelompok, Pengguna; memantau kelompok; mengesahkan atau membatalkan keputusan akhir |
| **Dosen Pembimbing Lapangan** (`dpl`) | Mengisi matriks penilaian TOPSIS dan menyetujui hasil konsensus Borda kelompok bimbingannya |
| **Dosen LP2M** (`lp2m`) | Mengisi matriks penilaian TOPSIS dan menyetujui hasil konsensus Borda kelompok terkait |
| **Ketua Kelompok KKN** (`mahasiswa`) | Mengisi matriks penilaian TOPSIS dan menyetujui hasil konsensus Borda kelompoknya |

*(Akun simulasi demo untuk keempat peran tercantum langsung di halaman `/index.php?page=login`.)*

---

## Teknologi yang Digunakan

- **Backend:** Node.js + Express (`express`, `cookie-session` untuk sesi serverless, proteksi CSRF token, header keamanan CSP)
- **Frontend & View:** EJS template (`views/*.ejs`), CSS custom, font lokal (*Source Sans 3* & *Archivo Black*), serta animasi lokal GSAP, ScrollTrigger, dan Lenis (`public/assets/`)
- **Database & Autentikasi:** Google Firebase (Cloud Firestore & Firebase Auth via Service Account)
- **Deployment:** GitHub → Vercel Serverless (`api/index.js` & `vercel.json`)

---

## Struktur Direktori

```text
gdss-kkn-node/
├── api/
│   └── index.js          # Entrypoint serverless function untuk Vercel
├── lib/
│   ├── admin.js          # CRUD data master admin (periode, lokasi, kriteria, kelompok, pengguna)
│   ├── auth.js           # Autentikasi Firebase Auth & manajemen password/user
│   ├── decision.js       # Penilaian TOPSIS per DM, agregasi Borda, persetujuan, & pengesahan
│   ├── firebase.js       # Transport REST API Cloud Firestore & Firebase Auth
│   ├── helpers.js        # Validasi input, CSRF, kontrol akses, & query helper
│   ├── topsis.js         # Mesin hitung TOPSIS dan Metode Borda
│   └── viewHelpers.js    # Helper rendering form, tabel, dan format angka untuk EJS
├── public/
│   └── assets/           # Stylesheet, script UI, font, gambar latar, dan vendor GSAP/Lenis
├── tests/
│   └── run.js            # Unit test perhitungan TOPSIS & Metode Borda
├── views/                # Halaman EJS (home, login, dashboard, groups, group, admin, profile, setup, error)
├── server.js             # Server Express utama & routing aplikasi
├── vercel.json           # Konfigurasi deployment & rewrite Vercel
└── package.json
```

---

## Menjalankan Secara Lokal

### Prasyarat
- Node.js (disarankan v18 atau lebih baru)
- Project Firebase dengan Cloud Firestore & Firebase Auth aktif, beserta file kunci Service Account (`firebase-admin.json`)

### Langkah Menjalankan
1. Install dependensi:
   ```bash
   npm install
   ```
2. Siapkan konfigurasi Firebase melalui `config.local.json` (diabaikan oleh `.gitignore`) atau environment variables:
   - `FIREBASE_PROJECT_ID`
   - `FIREBASE_API_KEY`
   - `FIREBASE_SERVICE_ACCOUNT` (path ke `firebase-admin.json`) atau `FIREBASE_SERVICE_ACCOUNT_JSON` (isi JSON)
   - `SESSION_SECRET` (opsional di lokal; wajib diisi acak saat production)
3. Jalankan server lokal:
   ```bash
   npm start
   ```
   Buka di browser: `http://localhost:3000`

### Menjalankan Unit Test
```bash
npm test
```

---

## Deploy ke Vercel

Project ini sudah dikonfigurasi untuk berjalan di Vercel menggunakan `vercel.json`, `api/index.js`, dan `cookie-session`:

1. Hubungkan repository GitHub ke [vercel.com](https://vercel.com) (**Add New Project**).
2. Tambahkan 4 **Environment Variables** pada project Vercel:
   - `FIREBASE_PROJECT_ID`
   - `FIREBASE_API_KEY`
   - `FIREBASE_SERVICE_ACCOUNT_JSON` *(isi JSON Service Account dalam satu string)*
   - `SESSION_SECRET` *(string acak minimal 32 karakter)*
3. Deploy — setiap *push* ke branch `main` akan otomatis membangun ulang deployment production.
