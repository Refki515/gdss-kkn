# GDSS KKN (Node.js + Express + Firebase)

Versi **Node.js + Express + EJS** tanpa PHP dan tanpa Laragon, menggunakan project Firebase (`gdss-kkn`) dan siap deploy ke **GitHub -> Vercel**.

## Menjalankan Secara Lokal
```cmd
npm install
npm start
```
Buka: `http://localhost:3000`

## Menguji Unit TOPSIS & Borda
```cmd
npm test
```

## Deploy ke Vercel (via GitHub)
1. Push folder ini ke repository GitHub (`config.local.json` dan `node_modules/` otomatis diabaikan oleh `.gitignore`).
2. Buka [vercel.com](https://vercel.com) -> **Add New Project** -> pilih repository GitHub Anda.
3. Di menu **Environment Variables**, tambahkan 4 variabel berikut:
   - `FIREBASE_PROJECT_ID` = `gdss-kkn`
   - `FIREBASE_API_KEY` = `(API Key Firebase Anda)`
   - `FIREBASE_SERVICE_ACCOUNT_JSON` = `(seluruh isi teks JSON dari file firebase-admin.json)`
   - `SESSION_SECRET` = `(teks acak rahasia minimal 32 karakter)`
4. Klik **Deploy**. Aplikasi langsung online 24 jam dengan HTTPS dan sesi login aman berbasis `cookie-session`.
