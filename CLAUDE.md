@AI_RULES.md

## Kerja di repo ini
- `npm run lint`, lalu `npm test` (Playwright; Firestore selalu diblokir atau ditiru, jangan pernah menulis ke database asli dari tes).
- Push ke `main` langsung deploy ke GitHub Pages dan dipakai operator. Kerjakan di branch.
- Naikkan versi bersamaan di `public/app.js`, `public/sw.js`, `public/manifest.json`, `public/version.json`, `package.json`, `index.html` (2 tempat), `README.md`, dan tambah entri `CHANGELOG.md`.
- Dokumen `diloc_admin_mode` dibaca repo `diloc-automator` (`firestore-sync.js`). Perubahan format harus dicek di kedua repo, termasuk batas 60 menit angka lama.
