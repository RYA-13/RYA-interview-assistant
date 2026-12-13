# RYA Interview Assistant

Asisten wawancara pribadi untuk macOS: menangkap audio mikrofon dan audio sistem secara terpisah, transkripsi live dua pembicara (*Anda* & *Pewawancara*) lewat ElevenLabs Realtime STT, dan menampilkannya di overlay transparan yang selalu di atas serta tersembunyi dari screen share.

- **Stack:** Tauri 2 (Rust) + React 19 + TypeScript + Tailwind CSS v4.
- **Status:** Fase 0 (fondasi & 3 spike risiko), Fase 1 (overlay transparan, click-through, content protection, shortcut global), Fase 2 (audio ganda `cpal` + `ScreenCaptureKit`, resampling `rubato` ke `16 kHz` mono, ElevenLabs WebSocket STT, Keychain `keyring`, dan riwayat sesi SQLite `rusqlite`), serta Fase 3 (profil resume dan deskripsi pekerjaan) selesai diimplementasikan.
- **Dokumen terkait:** [PLAN.md](PLAN.md) · [Laporan Spike Fase 0](docs/PHASE_0_SPIKES.md)

## Prasyarat

- macOS 13.0+ (MVP) dengan Xcode Command Line Tools / Xcode
- Rust (`rustc` / `cargo` >= 1.92)
- Node.js + `pnpm`
- API key ElevenLabs (disimpan di macOS Keychain lewat UI atau env `ELEVENLABS_API_KEY`)

## Perintah Pengembangan

```sh
pnpm install        # Pasang dependensi frontend & Tauri CLI
pnpm tauri:dev      # Jalankan app desktop (main window + overlay) dalam mode dev
pnpm bindings       # Regenerasi src/bindings.ts dari Rust via tauri-specta
pnpm lint           # Jalankan ESLint (UI) dan cargo clippy -D warnings (Rust)
pnpm test           # Jalankan cargo test (Rust) dan Vitest (UI)
pnpm build          # Type-check TypeScript dan build frontend ke dist/
```

## Build app dan tanda tangan lokal

```sh
pnpm tauri build                 # hasil: src-tauri/target/release/bundle/macos/RYA Interview Assistant.app
scripts/sign-local.sh            # WAJIB setelah setiap build; bisa dijalankan dari folder mana pun
```

Build bawaan hanya memakai tanda tangan *ad-hoc* yang berubah di setiap build, sehingga macOS menganggap setiap build sebagai app baru. `scripts/sign-local.sh` menandatangani ulang app dengan identitas tetap:

- **Disarankan: sertifikat "Apple Development"** (Apple ID gratis: Xcode > Settings > Accounts > Manage Certificates > + Apple Development). Izin Perekaman Layar/Mikrofon dan "Always Allow" di Keychain bertahan antar build.
- **Cadangan: sertifikat lokal `RYA Local Code Signing`**. Izin macOS bertahan, tetapi Keychain tetap bertanya lagi setelah setiap build, karena app tanpa Team ID diikat ke hash build.

- Skrip memeriksa bahwa app, keychain, dan sertifikat ada, lalu memverifikasi hasilnya. Baris `designated => ... certificate leaf = H"..."` harus sama di setiap build. Kalau yang tampil `cdhash`, app masih ad-hoc.
- Hardened runtime hanya diperlukan untuk notarization. Untuk mencobanya: `RYA_HARDENED_RUNTIME=1 scripts/sign-local.sh`. Entitlement mikrofon ada di `src-tauri/Entitlements.plist`; tanpa itu mikrofon diam-diam bisu di bawah hardened runtime.
- Jangan menjalankan build ad-hoc baru (`tauri dev` atau `cargo run`) lalu memakai app yang sama untuk wawancara: setiap binary baru memicu dialog Keychain lagi.

### Izin macOS

RYA memeriksa izin sebelum sesi dimulai dan menjelaskannya di layar utama, di **Pengaturan → Izin macOS**, dan di dialog **Cek audio**. Gunakan **Minta izin** untuk menampilkan permintaan dari macOS. Kalau RYA belum terdaftar di panel **Perekaman Layar & Audio Sistem**, klik **+** di panel itu dan pilih **RYA Interview Assistant.app**. Untuk **Pengenalan Ucapan**, macOS menambahkan RYA setelah aplikasi meminta izin.

Untuk menguji izin macOS, buka **RYA Interview Assistant.app** dari Finder. Saat menjalankan `pnpm tauri:dev` dari terminal, macOS bisa mencatat permintaan izin atas nama aplikasi terminal.

| Izin | Dipakai untuk | Catatan |
|---|---|---|
| Perekaman Layar & Audio Sistem | Suara pewawancara (ScreenCaptureKit) | Setelah diaktifkan, **mulai ulang RYA** (tombol tersedia). macOS hanya menerapkannya pada app yang baru dibuka. |
| Mikrofon | Suara Anda | Klik **Minta izin** di Sesi atau Pengaturan. Setelah diizinkan, Anda bisa membuka Cek audio. |
| Speech Recognition | Hanya untuk mesin Apple Speech | Apple Speech juga butuh Dictation aktif di Pengaturan Sistem > Keyboard. |

Kalau Keychain menolak akses (dialog ditolak, keychain terkunci, atau tanda tangan app berubah), RYA tetap memakai API key dari environment bila ada, dan kalau tidak, pesan error menjelaskan cara memperbaikinya.

## Alur pakai

Jendela utama adalah satu layar. **Riwayat** dan **Pengaturan** terbuka sebagai panel di atasnya, dan **⌘K** membuka daftar perintah. Transkrip dan jawaban live hanya tampil di overlay.

1. **Layar utama** menggambar jalur dari suara sampai layar: mikrofon, audio pewawancara, transkripsi, penulis jawaban, overlay. Yang belum siap punya tombol perbaikannya. Di sisi kanan ada hal yang sering diganti: jenis sesi, posisi, perusahaan, bahasa, jawaban otomatis, dan bahan.
2. **Persiapan lengkap**: mode, CV (PDF, DOCX, atau TXT), deskripsi lowongan dan bank jawaban (TXT), riset, instruksi khusus, terjemahan, panjang, dan format. CV dan lowongan disimpan di SQLite lokal, sisanya di perangkat.
3. **Mulai sesi** (⌘↩) membuka **Cek audio** (mikrofon dan suara pewawancara), lalu **Mulai**. API key ElevenLabs hanya diperlukan kalau mesin transkripsinya ElevenLabs.
4. **Selama sesi**, overlay punya tombol **Jawab**, **Ulangi**, **Pendek** (jawab ulang lebih singkat), **Poin** (jawab ulang berbentuk poin), dan **Akhiri** (dengan konfirmasi). Jendela utama hanya menampilkan status, level kedua suara, dan catatan waktu.

- **Latihan simulasi** berisi tiga skenario per mode untuk dijawab dan ditinjau sendiri. Latihan berjalan tanpa API key.
- **Riset perusahaan** merangkum sumber web dengan API key OpenAI. Hasil riset dipakai sebagai konteks sesi selama riset aktif dan perusahaan serta posisi masih cocok.

## Profil kandidat

Uji penerimaan berikut membaca PDF lokal dan memeriksa hasilnya setelah database uji dibuka kembali.

```sh
RYA_SAMPLE_RESUME="$HOME/Work/final-resume.pdf" cargo test --manifest-path src-tauri/Cargo.toml parses_sample_resume -- --ignored --nocapture
```

## Shortcut Global Default (`CommandOrControl`)

| Shortcut | Aksi |
|---|---|
| `⌘\` (`CommandOrControl+Backslash`) | Tampilkan / sembunyikan overlay |
| `⌘⇧I` (`CommandOrControl+Shift+I`) | Toggle mode tembus klik (*click-through*) |
| `⌘⇧H` (`CommandOrControl+Shift+H`) | Toggle mode sembunyi dari screen share (*content protection*) |
| `⌘⇧1` (`CommandOrControl+Shift+1`) | Minta jawaban AI untuk pertanyaan terakhir |
| `⌘⇧0` (`CommandOrControl+Shift+0`) | Reset posisi overlay ke tengah atas |
| `⌘⌥↑ / ↓ / ← / →` | Geser posisi overlay (*nudge*) |

Di jendela utama saja: `⌘K` daftar perintah, `⌘↩` mulai sesi, `⌘,` Pengaturan, `Esc` menutup panel.
