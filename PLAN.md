# RYA Interview Assistant — Plan

Asisten wawancara pribadi untuk desktop: mendengar pertanyaan pewawancara, menyusun jawaban berdasarkan resume dan job description, lalu menampilkannya di overlay kecil yang selalu di atas.

Stack: **Tauri 2 (backend Rust) + React/TypeScript (UI)**.

**Status proyek.** Fase 0–3 sudah diimplementasikan, dan Fase 4 sudah diimplementasikan dengan tiga adapter API key. Fase 4b: ChatGPT/Codex lewat Codex CLI dan Claude Code lewat `claude` CLI sudah berjalan, Antigravity ditunda (lihat di bawah). Uji GUI macOS untuk proteksi overlay saat screen share dan transkripsi dua pembicara selama lima menit masih tertunda. Kriteria Fase 4 (10 pertanyaan, token pertama di bawah 3 detik) belum bisa diukur karena belum ada API key LLM di Keychain. Lihat [laporan spike](docs/PHASE_0_SPIKES.md).

Pilihan provider, model, dan peran untuk melanjutkan proyek ada di [bagian 9](#9-pembagian-kerja-ai).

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
- STT lokal tanpa key lewat Whisper (`whisper-rs`). Apple Speech sudah tersedia sebagai mesin STT pilihan di Pengaturan (`stt/apple.rs`): berjalan di Mac bila bahasanya didukung, tanpa API key, tetapi butuh izin Speech Recognition dan Dictation aktif di macOS. Uji langsung belum lulus karena Dictation di Mac pengembang masih mati.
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
- Atas keputusan pemilik proyek, label "eksperimental" di pengaturan sudah dihapus untuk jalur CLI resmi (Codex dan Claude Code). Jalur API key tetap tersedia sebagai cadangan. Antigravity tidak ditampilkan.
- Login claude.ai lewat Claude Code hanya untuk pemakaian pribadi: Anthropic tidak mengizinkan produk pihak ketiga menawarkan login atau kuota claude.ai tanpa persetujuan. Kalau app ini dibagikan ke orang lain, hapus provider itu atau minta persetujuan dulu.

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
- Kriteria penerimaan terpenuhi. Parser membaca `~/Work/final-resume.pdf` sebanyak 2 halaman dan 520 kata tanpa peringatan. Uji menyimpan profil ke database SQLite sementara dan memverifikasi isinya setelah database dibuka kembali.

**Fase 4 — Jawaban (2–3 hari)**
- Deteksi pertanyaan terakhir pewawancara dari transkrip.
- Prompt: instruksi sistem + resume + JD + potongan transkrip terakhir + pertanyaan.
- Streaming jawaban ke overlay, bisa dibatalkan, bisa diulang.
- Adapter LLM dengan API key: OpenAI-compatible, Anthropic, Gemini.
- Selesai bila: 10 pertanyaan wawancara umum dijawab dengan merujuk resume, token pertama muncul di bawah 3 detik.
- Status: diimplementasikan dan lulus uji otomatis (modul `answer`, adapter di `llm/http.rs`, tabel `answers` dan `app_settings`, shortcut memicu jawaban dari Rust, UI overlay, pengaturan, dan riwayat). Pengukuran 10 pertanyaan menunggu API key OpenAI, Anthropic, atau Gemini di Pengaturan. Waktu token pertama tiap jawaban tersimpan di riwayat sesi.

**Fase 4b — Login akun: ChatGPT/Codex dan Antigravity (3–5 hari, eksperimental)**
- ChatGPT/Codex: masuk lewat OAuth (atau pakai login Codex CLI yang sudah ada di `~/.codex/auth.json`), refresh token otomatis, streaming ke backend ChatGPT.
- Antigravity: OAuth Google lewat server loopback lokal, token disimpan di Keychain.
- Status login dan tombol keluar di pengaturan; pesan jelas kalau token kedaluwarsa atau ditolak.
- Selesai bila: kedua login bisa menjawab pertanyaan yang sama seperti provider API key, dan app tetap jalan normal kalau login gagal.
- Status: **ChatGPT/Codex berjalan lewat Codex CLI resmi** (`codex exec --json`, sandbox read-only, tanpa tool). Login dikelola `codex login`; RYA tidak membaca atau menyimpan token, dan tombol Masuk/Keluar di pengaturan memanggil CLI itu. Terverifikasi live: satu jawaban kembali dalam ±7 detik. Batasan: CLI tidak men-stream token (jawaban muncul sekaligus) dan lebih lambat dari provider API key. Antigravity tetap ditunda karena tidak ada jalur resmi; jalur API key tetap berfungsi penuh.
- Status: **Claude Code berjalan lewat CLI resmi** (`claude -p --output-format stream-json`, tanpa tool, plugin, atau hook). Jawaban di-stream; daftar model diambil dari CLI untuk akun yang sedang masuk. Daftar model Codex diambil dari `codex debug models`. Terverifikasi live dengan Haiku: teks pertama ±1,7 detik.

**Fase 5 — Pengaturan dan riwayat (1–2 hari)**
- Halaman pengaturan (provider, key, login akun, bahasa jawaban, panjang jawaban, shortcut).
- Ganti bahasa UI Indonesia/Inggris; semua teks UI lewat i18n sejak awal (bukan diterjemahkan belakangan).
- Daftar sesi dengan transkrip dan jawaban.
- Selesai bila: semua pengaturan bertahan setelah app ditutup, dan key hanya ada di Keychain.
- Status: diimplementasikan. Pengaturan jawaban (provider, model, base URL, bahasa, panjang) disimpan di SQLite dan terbukti bertahan setelah database dibuka kembali; shortcut juga bertahan. API key hanya di Keychain. Riwayat sesi menampilkan transkrip dan jawaban. Pengujian manual alur penuh di GUI masih tertunda.

**Fase 6 — Pemolesan dan build (1–2 hari)**
- Penanganan error yang jelas (key salah, jaringan putus, izin mic/Screen Recording ditolak).
- `tauri build` menghasilkan `.app` untuk macOS.
- Ukur RAM dan ukuran app, bandingkan dengan Natively.
- Selesai bila: app hasil build berjalan dari Dock (bukan hanya mode dev).
- Status: `pnpm tauri build --bundles app` menghasilkan `RYA Interview Assistant.app` sebesar 20 MB (ad-hoc signed; jalankan `scripts/sign-local.sh` setelah build; izin Keychain baru bertahan antar build jika ada sertifikat Apple Development). Dibuka dengan `open`, app berjalan dengan dua jendela. Memori idle sekitar 260 MB (proses utama 116 MB ditambah proses WebKit). Natively tidak terpasang di Mac ini, jadi perbandingannya belum diukur. Penanganan izin ditolak dan pesan error di build ini belum diuji manual.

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

---

## 9. Pembagian kerja AI

Gunakan tabel ini untuk memilih agen pengembangan di T3 Code. Pilihan provider dan model LLM yang dipanggil aplikasi RYA ada di bagian 3. Nama model dan level reasoning di bawah mengikuti katalog lokal T3 Code saat rencana ini disusun. Pembagiannya berdasarkan jenis pekerjaan dan risiko tiap tugas.

### Peran engineering

| Peran | Pilihan utama | Tanggung jawab |
|---|---|---|
| Desktop App Engineer | Codex · GPT-6.2-Sol · High | Implementasi Rust/Tauri, audio macOS, IPC, Keychain, shortcut, dan build. Naik ke GPT-6.2-Astra · High jika masalah melibatkan callback native, konkruensi, atau lifecycle lintas modul. |
| Frontend Developer | Claude · Claude Sonnet 5.5 · Medium | Implementasi UI React untuk transkrip, profil, overlay, pengaturan, dan riwayat. Gunakan High jika alur UI melibatkan streaming, pembatalan, dan pergantian sesi. |
| Software Architect | Claude · Claude Opus 5.5 · High | Tetapkan kontrak sebelum pekerjaan Rust dan UI bercabang, terutama format event, siklus hidup stream, serta batas penyimpanan dan autentikasi. |
| Code Reviewer | Claude · Claude Opus 5.5 · High untuk diff native, atau Codex · GPT-6.2-Astra · High untuk diff yang dikerjakan Claude | Periksa regresi, error, pembatalan, dan hasil pengujian. Untuk tinjauan UX berbasis screenshot dan skenario, gunakan Antigravity · Gemini 4 Neon · High. |

### Penugasan per fase

| Fase dan tugas | Provider · model · reasoning | Peran | Hasil untuk diteruskan |
|---|---|---|---|
| **0–1 · Verifikasi yang tersisa** | Codex · GPT-6.2-Sol · High | Desktop App Engineer | Jalankan checklist macOS di [laporan spike](docs/PHASE_0_SPIKES.md) untuk QuickTime, Zoom/Meet, shortcut, dan audio sistem. Catat hasil per aplikasi dan izin, lalu perbaiki jika ada regresi. |
| **2A · Kontrak audio, sesi, dan IPC** | Claude · Claude Opus 5.5 · High | Software Architect | Sepakati dua sumber audio, format PCM, identitas sesi dan pembicara, event parsial/final, serta perilaku start, stop, dan putus koneksi. |
| **2B · Capture, STT, dan simpan transkrip** | Codex · GPT-6.2-Sol · High | Desktop App Engineer | Pakai spike ScreenCaptureKit sebagai titik awal. Hubungkan mic dan audio sistem ke adapter ElevenLabs, bersihkan sumber daya saat berhenti, simpan transkrip per sesi, dan regenerasi binding IPC. |
| **2C · UI transkrip live** | Claude · Claude Sonnet 5.5 · High | Frontend Developer | Tampilkan transkrip parsial dan final, label pembicara, serta status sesi memakai binding dari 2B. Verifikasi alur lima menit sesuai kriteria Fase 2. |
| **3A · Parser dan penyimpanan profil** | Codex · GPT-6.2-Sol · Medium | Desktop App Engineer | Parser PDF/DOCX/TXT dan penyimpanan resume/JD yang dapat diuji dengan dokumen contoh lokal. |
| **3B · Unggah dan pratinjau profil** | Claude · Claude Sonnet 5.5 · Medium | Frontend Developer | Alur unggah, edit hasil parsing, simpan JD, dan tampilkan error parsing. Verifikasi hasil akhir dengan resume pemilik proyek secara lokal. |
| **4.1 · Kontrak jawaban** | Claude · Claude Opus 5.5 · High | Software Architect | Sepakati aturan pemilihan pertanyaan, penyusunan konteks, serta perilaku stream, cancel, dan retry di ketiga adapter. |
| **4.2 · Prompt dan adapter LLM resmi** | Codex · GPT-6.2-Sol · High | Desktop App Engineer | Deteksi pertanyaan, rangkai konteks resume/JD, implementasikan tiga adapter API key, dan uji stream serta cancel. Eskalasi ke GPT-6.2-Astra · High jika kegagalan melibatkan beberapa adapter atau callback sesi. |
| **4.3 · Jawaban di overlay** | Claude · Claude Sonnet 5.5 · High | Frontend Developer | Sambungkan shortcut, token yang masuk, batal, ulang, dan error. Uji 10 pertanyaan dan catat waktu sampai token pertama sesuai kriteria Fase 4. |
| **4b · Kelayakan login akun eksperimental** | Claude · Claude Opus 5.5 · High → Codex · GPT-6.2-Astra · High | Software Architect → Desktop App Engineer | Mulai setelah jalur API key Fase 4 berfungsi. Verifikasi integrasi yang didukung dan batas penyimpanan token sebelum implementasi. Jika belum layak, catat status tertunda dan teruskan pengaturan API key serta riwayat di Fase 5. |
| **5A · Pengaturan dan riwayat di Rust** | Codex · GPT-6.2-Sol · High | Desktop App Engineer | Simpan preferensi dan riwayat lintas restart, pakai Keychain untuk key, dan sediakan kontrak IPC bagi halaman pengaturan dan sesi. |
| **5B · Pengaturan, riwayat, dan i18n** | Claude · Claude Sonnet 5.5 · Medium | Frontend Developer | Halaman pengaturan dan riwayat dengan UI Indonesia/Inggris. Tampilkan status akun sesuai hasil Fase 4b. |
| **6A · QA alur pengguna dan dua bahasa** | Antigravity · Gemini 4 Neon · High | Code Reviewer | Tinjau screenshot dan hasil uji overlay di macOS, teks ID/EN, navigasi keyboard, dan pesan error. Pakai tinjauan yang sama saat UI Fase 2–5 siap diperiksa. Serahkan temuan dengan langkah reproduksi dan hasil yang diharapkan. |
| **6B · Build macOS dan pengukuran** | Codex · GPT-6.2-Sol · High | Desktop App Engineer | Uji `.app` dari Dock, catat perilaku saat izin ditolak, dan bandingkan RAM serta ukuran app dengan Natively sesuai Fase 6. |

### Mulai dari sini

1. **Codex · GPT-6.2-Sol · High + Desktop App Engineer** untuk verifikasi Fase 0–1 yang masih tersisa. Rekam hasil screen share dan audio sistem secara terpisah agar masalah overlay bisa ditangani sesuai dampaknya terhadap Fase 2.
2. **Claude · Claude Opus 5.5 · High + Software Architect** untuk menetapkan kontrak 2A. Lanjutkan 2B di Codex dengan kontrak itu dan hasil uji audio dari langkah pertama.
3. **Claude · Claude Sonnet 5.5 · High + Frontend Developer** untuk 2C setelah kontrak event siap. Gabungkan dengan capture dan STT, lalu catat hasil uji lima menit sebelum melanjutkan ke Fase 3.

Untuk tugas kecil dengan hasil yang jelas, gunakan **Claude Haiku 5.5 · Low** untuk copy atau terjemahan awal, atau **Gemini 4 Carbon · Medium** di Antigravity untuk merapikan checklist dan merangkum hasil QA. Jika model utama tidak tersedia, pakai **Codex · GPT-6.2-Sol · High** untuk implementasi UI dan **Antigravity · Gemini 4 Neon · High** untuk tinjauan UI. Untuk masalah native atau autentikasi yang perlu analisis kedua, gunakan **Claude · Claude Opus 5.5 · High** atau **Codex · GPT-6.2-Astra · High** sesuai siapa yang mengerjakan diff.

Saat pindah agen, serahkan ID tugas, branch atau commit, kontrak yang sudah disepakati, file yang berubah, hasil verifikasi, dan satu langkah berikutnya. Pakai data contoh untuk resume, JD, audio, dan transkrip yang dibagikan ke agen. Beri satu agen pemilik tiap perubahan, lalu gunakan provider lain untuk review pada perubahan berisiko seperti capture audio, pembatalan stream, Keychain, atau login akun. Tandai fase selesai berdasarkan kriteria di bagian 6 dan catat uji manual macOS yang masih tertunda.
