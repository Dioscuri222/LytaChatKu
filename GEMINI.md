# LytaMyChat — Project Context & Preferences

## Workflow Otomatis (`commit` / `push` / `deploy`)
- Untuk project **LytaMyChat**, **setiap perubahan kode yang sudah selesai** (tidak perlu menunggu diminta) **maupun** jika user meminta **"commit"**, **"deploy"**, **"push"**, atau **"update ke terbaru"**:
  1. Jalankan verifikasi (`npm test`) terlebih dahulu.
  2. Jika tidak ada error, langsung jalankan semuanya berurutan:
     - `git add` & `git commit` perubahan yang relevan
     - `git push` ke remote
     - `npm run cf:deploy` ke Cloudflare Workers (pastikan cron trigger `0 13 * * SUN` ikut tersinkron)
  3. **Berhenti dan laporkan** jika ada error di salah satu tahap (test gagal, conflict, auth/network error, atau deploy gagal). Jangan push/deploy hasil yang masih error.

## Ringkasan Arsitektur
- **App:** MyChat — Personal Expense Tracker Telegram Bot (**Lyta**)
- **Runtime:** Cloudflare Workers (`wrangler.toml`, Worker `mychat`, URL `https://mychat.mychat-lyta.workers.dev`) + Cron mingguan `0 13 * * SUN` (Minggu 20:00 WIB)
- **Database:** Cloudflare D1 (`mychat-db`, id `ef1cbd8c-e80e-4136-bc5b-e213fe5f8aee`) di production via `src/d1.ts`; SQLite lokal (`node:sqlite`) via `src/db.ts` untuk `npm start`
- **AI:** Utama Gemini API (`@google/genai`, default `gemini-3.5-flash-lite` di `src/ai.ts`) + fallback OpenRouter `:free`
- **Fitur Utama:** Expense & income tracking (fast path + AI), OCR struk, Google Keep `.txt` running balance export, `/budget`, `/find`, `/edit`, `/del`, `/today`, `/report`, `/export`, `/undo`, serta saran nabung tetap **Rp120.000** (`savingSuggestion` di `src/handlers.ts`) tanpa command baru.
