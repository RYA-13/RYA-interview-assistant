# RYA Interview Assistant — Plan

Asisten wawancara pribadi untuk desktop: mendengar pertanyaan pewawancara, menyusun jawaban berdasarkan resume dan job description, lalu menampilkannya di overlay kecil yang selalu di atas.

Stack: **Tauri 2 (backend Rust) + React/TypeScript (UI)**.

Status: **rencana, belum ada kode.** Keputusan awal sudah dikonfirmasi (lihat bagian 8). Berikutnya: Fase 0.

---

## 1. Tujuan dan batasan

**Tujuan**
- Satu alur yang andal: dengar pertanyaan, jawab dalam beberapa detik, tampilkan di overlay.
- Ringan: memakai webview bawaan OS (bukan Chromium yang dibundel), dan pekerjaan berat (audio, jaringan, database) di Rust.
- Resume dan JD jadi bagian inti sejak awal (bukan modul tambahan), supaya jawaban tidak keluar konteks.
- Pakai API key sendiri atau login akun AI yang sudah Anda punya (ChatGPT/Codex, Google Antigravity). Tidak ada plan, billing, trial, atau server milik sendiri.
- Kode sederhana yang bisa dipahami satu orang.

**Bukan tujuan (untuk versi pertama)**
- Multi-user, akun, sinkronisasi cloud.
- Telemetri, auto-update, installer bertanda tangan.
- Puluhan provider. Cukup 1–2 per jenis, di balik trait yang mudah ditambah.

**Pelajaran dari Natively**
- Fitur inti (resume, modes) dikunci di submodule privat, sehingga build tanpa submodule kehilangan fitur. RYA menaruh semuanya di satu repo.
- Lapisan billing dan gerbang Pro menyebar di seluruh kode. RYA tidak punya gerbang sama sekali.
- Ratusan tes yang membaca teks sumber (regex atas file) membuat refaktor mahal. RYA menguji perilaku, bukan teks kode.
- Natively (Electron, mode dev) memakai sekitar 1,9 GB RAM di 11 proses saat diukur. Itu yang ingin dihindari.

**Soal lisensi.** Natively memakai *Natively Personal Use Source License v1.0*. Kode yang disalin atau diturunkan darinya menjadi *Derivative Work* dan wajib memakai lisensi yang sama (hanya non-komersial). RYA **ditulis dari nol**: Natively hanya dipakai sebagai referensi konsep. Pindah ke Rust/Tauri juga membuat ini lebih alami, karena tidak ada kode TypeScript main process yang bisa disalin begitu saja.

---

## 2. Kenapa Tauri (dan bukan Rust murni atau Electron)

| Pilihan | Kelebihan | Kekurangan |
|---|---|---|
| **Tauri 2 + React** (dipilih) | Ukuran app dan RAM jauh lebih kecil dari Electron; backend Rust untuk audio dan jaringan; UI tetap cepat dibuat dengan React | Webview beda per OS (WKWebView di macOS, WebView2 di Windows), jadi CSS/fitur web perlu dites di keduanya |
| Electron | Paling mudah, ekosistem besar, sama dengan Natively | Membundel Chromium, berat (yang mau dihindari) |
| Rust murni (egui, iced, gpui) | Paling ringan | UI kaya (markdown, animasi, form pengaturan) jauh lebih lambat dibuat; overlay transparan dan content protection harus diurus sendiri |

**Catatan jujur soal "lebih cepat".** Waktu sampai jawaban muncul hampir seluruhnya ditentukan oleh jaringan: STT dan LLM di cloud. Rust tidak mempercepat bagian itu. Yang dipercepat Rust: start-up, pemakaian RAM/CPU, dan pipeline audio (resample, buffering) yang lebih stabil.

**Sudah dicek di dokumentasi Tauri 2** (lewat Context7): `WebviewWindowBuilder` punya `transparent`, `always_on_top`, `content_protected`, dan `WebviewWindow` punya `set_content_protected` serta `set_ignore_cursor_events` (click-through). Semua yang dibutuhkan overlay tersedia.

**Belum dicek, masuk spike Fase 0**: jendela transparan di macOS kemungkinan butuh opsi `macOSPrivateApi` di Tauri; perilaku content protection di Windows; penangkapan audio sistem.

---

## 3. Fitur

### MVP (wajib)
1. **Overlay**: jendela kecil transparan, selalu di atas, bisa digeser, bisa ditembus klik (click-through), bisa disembunyikan dari screen share (*content protection*).
2. **Audio**: tangkap mikrofon (suara Anda) dan audio sistem (suara pewawancara) sebagai dua aliran terpisah.
3. **Transkripsi live (STT)**: streaming, dengan label pembicara "Anda" dan "Pewawancara".
4. **Jawab**: shortcut global (misalnya ⌘1) mengambil pertanyaan terakhir pewawancara dan men-*stream* jawaban ke overlay.
5. **Profil**: unggah resume (PDF/DOCX/teks) dan tempel JD. Teksnya disimpan dan **disertakan utuh ke prompt** (resume dan JD biasanya hanya beberapa ribu token, jadi tidak perlu RAG di MVP, dan tidak ada batas 600 karakter seperti "About you" di Natively).
6. **Pengaturan**: provider dan API key (disimpan di Keychain), bahasa jawaban, panjang jawaban, shortcut.
8. **Dua bahasa UI**: Indonesia dan Inggris, bisa diganti di pengaturan.
7. **Riwayat sesi**: transkrip dan jawaban tiap sesi disimpan lokal.

### Setelah MVP
- Screenshot + jawab (soal coding atau soal di layar), dengan model vision.
- Ringkasan sesi otomatis setelah wawancara selesai.
- "Cue cards": jawaban siap pakai untuk pertanyaan klasik (kelebihan/kekurangan, gaji, alasan pindah).
- Mode (wawancara teknis, HR, sales) dengan prompt berbeda.
- Dokumen tambahan besar (portofolio, catatan) lewat RAG lokal.
- STT lokal tanpa key (Whisper lewat `whisper-rs`, atau Apple Speech).
- Dukungan Windows penuh.

### Provider LLM
Semua provider memakai trait `LlmProvider` yang sama, jadi bisa diganti dari pengaturan.

| Provider | Cara masuk | Status |
|---|---|---|
| OpenAI-compatible (OpenAI, Groq, OpenRouter, dll.) | API key | MVP (Fase 4) |
| Anthropic | API key | MVP (Fase 4) |
| Google Gemini | API key | MVP (Fase 4) |
| ChatGPT / Codex | Login akun ChatGPT (OAuth), memakai token dari login Codex | Fase 4b |
| Google Antigravity | Login akun Google (OAuth) | Fase 4b |

**Peringatan untuk ChatGPT/Codex dan Antigravity.** Keduanya bukan API resmi untuk aplikasi pihak ketiga. Natively memakai backend ChatGPT yang tidak terdokumentasi dan kredensial OAuth publik milik aplikasi lain. Akibatnya:
- Bisa berhenti bekerja kapan saja kalau OpenAI atau Google mengubah backend-nya.
- Bisa melanggar ketentuan layanan, dengan risiko akun dibatasi atau diblokir.
- RYA akan menandainya sebagai "eksperimental" di pengaturan, dan selalu menyediakan jalur API key sebagai cadangan.

---

## 4. Arsitektur

```
┌──────────────────────── Rust core (Tauri backend) ─────────────────────┐
│  windows     overlay + main window, content protection, shortcuts     │
│  audio       mic + system audio ─► resample 16 kHz ─► SttProvider      │
│  session     transkrip, giliran bicara, deteksi pertanyaan            │
│  answer      susun prompt (profil + transkrip) ─► LlmProvider (stream)│
│  profile     parse resume/JD, simpan teks                             │
│  storage     SQLite (sesi, transkrip, profil) + Keychain (API key)    │
└───────────────────────────────┬───────────────────────────────────────┘
                                │ Tauri commands + events (bertipe)
┌───────────────────────────────▼───────────────────────────────────────┐
│  Webview (React + TS)  Overlay UI · Main window: Sesi, Profil, Setting│
└───────────────────────────────────────────────────────────────────────┘
```

**Prinsip**
- Semua akses ke OS, jaringan, file, dan key ada di Rust. Webview hanya UI.
- Komunikasi lewat Tauri **commands** (UI → Rust) dan **events** (Rust → UI, untuk streaming transkrip dan jawaban). Tipe TypeScript dibuat otomatis dari tipe Rust (misalnya dengan `specta`/`tauri-specta`, dicek di Fase 0) supaya kontraknya tidak melenceng.
- Izin Tauri (capabilities) seminimal mungkin: webview hanya boleh memanggil command milik RYA.
- Provider STT dan LLM di balik trait kecil:
  ```rust
  #[async_trait]
  trait SttProvider { async fn start(&self, audio: AudioStream) -> Result<TranscriptStream>; }
  #[async_trait]
  trait LlmProvider { async fn stream(&self, req: ChatRequest, cancel: CancellationToken) -> Result<TokenStream>; }
  ```
- Kode khusus OS dipisah dengan `#[cfg(target_os = "macos")]` / `#[cfg(target_os = "windows")]` di modul tersendiri (`audio/macos.rs`, `audio/windows.rs`). Platform yang belum didukung mengembalikan error yang jelas, tidak diam-diam memakai jalur OS lain.

**Struktur folder awal**
```
RYA-interview-assistant/
  src-tauri/            # Rust
    src/
      main.rs  lib.rs
      windows/  audio/  stt/  llm/  session/  profile/  storage/
    capabilities/
    Cargo.toml  tauri.conf.json
  src/                  # React + TS
    overlay/  app/  components/  bindings.ts (hasil generate)
  PLAN.md
```

---

## 5. Teknologi (usulan, versi dikunci di Fase 0)

| Bagian | Pilihan | Catatan |
|---|---|---|
| Shell desktop | Tauri 2 | Window transparan, always-on-top, content protection, click-through |
| UI | React + Vite + TypeScript + Tailwind | |
| Async / jaringan | `tokio`, `reqwest` (streaming SSE), `tokio-tungstenite` (WebSocket STT) | |
| Mikrofon | `cpal` | macOS dan Windows |
| Audio sistem macOS | ScreenCaptureKit lewat crate Rust (mis. `screencapturekit`) atau helper Swift kecil | Spike Fase 0 |
| Audio sistem Windows | WASAPI loopback (lewat `cpal` atau `wasapi`) | Setelah MVP |
| Resample | `rubato` | Ke 16 kHz mono |
| Database | SQLite lewat `rusqlite` | |
| API key | `keyring` | Keychain (macOS) / Credential Manager (Windows) |
| Parse resume | `pdf-extract` / `lopdf` (PDF), parser DOCX ringan | Cadangan: parse PDF di webview dengan `pdfjs-dist` |
| Shortcut global | plugin `tauri-plugin-global-shortcut` | |
| OAuth | `oauth2` + server loopback lokal (`127.0.0.1`) untuk callback | ChatGPT/Codex, Antigravity |
| i18n | `i18next` + `react-i18next` | File `id.json` dan `en.json` |
| STT | ElevenLabs atau Deepgram (streaming WebSocket) | Key ElevenLabs sudah ada |
| LLM | OpenAI-compatible + Anthropic | API key resmi |
| Tes | `cargo test` (Rust), Vitest (UI) | |

Prasyarat di Mac Anda sudah ada: Rust (`cargo 1.98.1`), Node 25, Xcode 27.2.

---

## 6. Tahapan

Setiap fase selesai kalau kriteria "Selesai bila" terpenuhi dan diuji di macOS.

**Fase 0 — Fondasi dan spike risiko (2–3 hari)**
- `create-tauri-app` dengan template React + TS, lint (`clippy`, ESLint), tes, skrip `dev`.
- Spike 1: overlay transparan + always-on-top + content protection, dicek di Zoom/Meet/QuickTime.
- Spike 2: tangkap audio sistem di macOS (ScreenCaptureKit) dari Rust.
- Spike 3: generate tipe TS dari command Rust.
- Selesai bila: app kosong jalan, dan ketiga spike punya hasil tertulis (bisa atau tidak, dan jalur cadangannya).

**Fase 1 — Overlay dan shortcut (1–2 hari)**
- Overlay: drag, click-through toggle, show/hide, mode tersembunyi dari screen share.
- Shortcut global dengan `CommandOrControl`.
- Selesai bila: overlay bisa dikendalikan sepenuhnya lewat keyboard dan tidak terlihat di screen share saat mode tersembunyi aktif.

**Fase 2 — Audio dan transkripsi live (3–5 hari)**
- Mic (`cpal`) + audio sistem (ScreenCaptureKit) sebagai dua aliran, resample ke 16 kHz mono.
- Adapter STT pertama (WebSocket streaming), label pembicara per aliran.
- Transkrip live dikirim ke UI lewat event dan disimpan per sesi.
- Selesai bila: percakapan 5 menit (video wawancara diputar + Anda bicara) tertranskripsi dengan label yang benar, tanpa putus.

**Fase 3 — Profil: resume dan JD (1–2 hari)**
- Unggah resume (PDF/DOCX/TXT), tempel JD, pratinjau teks hasil parse, bisa diedit.
- Selesai bila: resume Anda (`~/Work/final-resume.pdf`) terbaca bersih dan tersimpan.

**Fase 4 — Jawaban (2–3 hari)**
- Deteksi pertanyaan terakhir pewawancara dari transkrip.
- Prompt: instruksi sistem + resume + JD + potongan transkrip terakhir + pertanyaan.
- Streaming jawaban ke overlay, bisa dibatalkan, bisa diulang.
- Adapter LLM dengan API key: OpenAI-compatible, Anthropic, Gemini.
- Selesai bila: 10 pertanyaan wawancara umum dijawab dengan merujuk resume, token pertama muncul di bawah 3 detik.

**Fase 4b — Login akun: ChatGPT/Codex dan Antigravity (3–5 hari, eksperimental)**
- ChatGPT/Codex: masuk lewat OAuth (atau pakai login Codex CLI yang sudah ada di `~/.codex/auth.json`), refresh token otomatis, streaming ke backend ChatGPT.
- Antigravity: OAuth Google lewat server loopback lokal, token disimpan di Keychain.
- Status login dan tombol keluar di pengaturan; pesan jelas kalau token kedaluwarsa atau ditolak.
- Selesai bila: kedua login bisa menjawab pertanyaan yang sama seperti provider API key, dan app tetap jalan normal kalau login gagal.

**Fase 5 — Pengaturan dan riwayat (1–2 hari)**
- Halaman pengaturan (provider, key, login akun, bahasa jawaban, panjang jawaban, shortcut).
- Ganti bahasa UI Indonesia/Inggris; semua teks UI lewat i18n sejak awal (bukan diterjemahkan belakangan).
- Daftar sesi dengan transkrip dan jawaban.
- Selesai bila: semua pengaturan bertahan setelah app ditutup, dan key hanya ada di Keychain.

**Fase 6 — Pemolesan dan build (1–2 hari)**
- Penanganan error yang jelas (key salah, jaringan putus, izin mic/Screen Recording ditolak).
- `tauri build` menghasilkan `.app` untuk macOS.
- Ukur RAM dan ukuran app, bandingkan dengan Natively.
- Selesai bila: app hasil build berjalan dari Dock (bukan hanya mode dev).

Perkiraan total MVP: **sekitar 4–5 minggu** (termasuk Fase 4b) kerja bertahap (sedikit lebih lama dari Electron karena bagian Rust dan audio native). Ini perkiraan kasar, bukan janji.

---

## 7. Risiko utama

| Risiko | Dampak | Mitigasi |
|---|---|---|
| Tangkap audio sistem di macOS dari Rust | Tanpa ini, suara pewawancara tidak terdengar | Spike di Fase 0; cadangan: helper Swift kecil dengan ScreenCaptureKit yang mengirim PCM ke Rust |
| Jendela transparan macOS butuh private API | Tidak bisa masuk Mac App Store | Tidak masalah untuk pemakaian pribadi; catat sebagai batasan |
| Content protection tidak menyembunyikan dari semua aplikasi | Overlay terlihat di share | Uji di Zoom, Meet, Teams; tampilkan status yang jujur di UI |
| Webview berbeda per OS | Tampilan/perilaku UI beda di Windows | Hindari fitur web yang baru; tes di WebView2 saat masuk Windows |
| Kurva belajar Rust (async, lifetimes, FFI) | Pengembangan lebih lambat | Mulai dari crate yang matang; logika rumit (prompt, UI state) boleh tetap di TS |
| Latensi STT + LLM | Jawaban terlambat | Streaming di kedua sisi, model cepat untuk jawaban live |
| Biaya API | Tagihan tak terduga | Perkiraan token per sesi, batas panjang jawaban |
| Login ChatGPT/Codex dan Antigravity tidak resmi | Berhenti bekerja atau akun dibatasi | Tandai eksperimental, jalur API key selalu tersedia |

Catatan etika: memakai asisten seperti ini saat wawancara sungguhan bisa melanggar aturan perusahaan atau platform yang mewawancarai. Tanggung jawab pemakaian ada pada Anda.

---

## 8. Keputusan (dikonfirmasi 2026-12-09)

1. **Platform MVP**: macOS dulu. Kode khusus OS tetap dipisah supaya Windows bisa ditambah nanti.
2. **Provider LLM**: API key resmi (OpenAI-compatible, Anthropic, Gemini) **dan** login akun ChatGPT/Codex serta Google Antigravity (eksperimental, Fase 4b).
3. **STT pertama**: ElevenLabs (streaming).
4. **Bahasa UI**: Indonesia dan Inggris.
5. **Git**: repo dibuat sekarang, dengan repo GitHub privat.
