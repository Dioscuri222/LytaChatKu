# MyChat — Personal Expense Tracker App (Telegram + Lyta)

Aplikasi pencatat pengeluaran pribadi berbasis **Telegram Bot** dengan kepribadian **Lyta**, berjalan 24/7 secara *serverless* di **Cloudflare Workers + D1** (atau lokal menggunakan **Node.js + SQLite**).

## Fitur Utama
- **Natural Chat Expense Parser:** Catat pengeluaran lewat kalimat santai (contoh: *"beli kopi 25rb dan parkir 5rb"* atau daftar multi-tanggal) dengan dukungan nominal `rb`, `k`, `jt`, `Rp`.
- **OCR Foto Struk / Catatan:** Kirim foto struk belanja ke bot; Gemini memproses gambar langsung menjadi catatan pengeluaran terstruktur.
- **Tanya Jawab Konteks & Memori Singkat:** Menjawab pertanyaan pengeluaran hari ini, waktu WIB saat ini, maupun permintaan rentang laporan khusus.
- **Slash Command Cepat (Tanpa Token AI):**
  - `/start` — Panduan singkat & daftar perintah
  - `/today` — Daftar & total pengeluaran hari ini
  - `/report [hari]` — Ringkasan pengeluaran (default 7 hari terakhir, maks 90 hari)
  - `/export [hari]` — Kirim ringkasan teks + file `.csv` + laporan visual `.html`
  - `/undo` — Hapus seluruh item dari pesan catatan terakhir
- **Weekly Report Otomatis:** Terkirim otomatis setiap **Minggu pukul 20:00 WIB** (`0 13 * * SUN` UTC) dalam format teks, `.csv` (UTF-8 BOM + proteksi formula Excel), dan `.html` minimalis.
- **AI Fallback Dinamis:** Utama menggunakan **Gemini API** (`@google/genai`), otomatis fallback ke daftar model **OpenRouter `:free`** secara acak jika kuota utama gagal/limit.
- **Keamanan:** Whitelist `ALLOWED_TELEGRAM_USER_ID`, validasi `X-Telegram-Bot-Api-Secret-Token` pada webhook, serta deduplikasi *retry* Telegram (`seen_msg_*`).

## Struktur Proyek
```text
src/
  ai.ts         # Integrasi Gemini (teks + OCR gambar) & fallback OpenRouter :free
  bot.ts        # Entry point lokal (long polling + SQLite bawaan Node)
  d1.ts         # Adaptor database Cloudflare D1
  db.ts         # Adaptor database SQLite lokal (node:sqlite)
  handlers.ts   # Logika command, chat, OCR, & deduplikasi pesan
  parse.ts      # Parser nominal Indonesia, normalisasi JSON, & pemilih model :free
  report.ts     # Generator ringkasan teks, CSV, & laporan HTML
  time.ts       # Helper tanggal & jam WIB (UTC+7)
  worker.ts     # Entry point Cloudflare Workers (Webhook + Cron)
test/           # Unit test & E2E bot simulator (node --test)
schema.sql      # Skema tabel D1 (expenses, meta)
wrangler.toml   # Konfigurasi Cloudflare Workers, D1, & Cron Trigger
```

## Menjalankan Secara Lokal
Prasyarat: **Node.js >= 23.6** (diuji di v25.5.0).

1. Install dependensi:
   ```powershell
   npm install
   ```
2. Siapkan `.env`:
   - `TELEGRAM_BOT_TOKEN`
   - `ALLOWED_TELEGRAM_USER_ID`
   - `GEMINI_API_KEY`
   - `OPENROUTER_API_KEY` (opsional, untuk fallback `:free`)
   - `LYTA_PERSONA_PROMPT` (atau sediakan file `PERSONA.md` lokal)
3. Jalankan test & bot:
   ```powershell
   npm test
   npm start
   ```

## Deploy 24/7 ke Cloudflare Workers + D1
1. Login & buat database D1:
   ```powershell
   npx wrangler login
   npx wrangler d1 create mychat-db
   npx wrangler d1 execute mychat-db --remote --file=schema.sql
   ```
2. Isi `database_id` di `wrangler.toml`, lalu upload secrets (`TELEGRAM_BOT_TOKEN`, `ALLOWED_TELEGRAM_USER_ID`, `TELEGRAM_WEBHOOK_SECRET`, `GEMINI_API_KEY`, `OPENROUTER_API_KEY`, `LYTA_PERSONA_PROMPT`):
   ```powershell
   npx wrangler secret put TELEGRAM_BOT_TOKEN
   ```
3. Deploy Worker & daftarkan webhook Telegram:
   ```powershell
   npm run cf:deploy
   ```
