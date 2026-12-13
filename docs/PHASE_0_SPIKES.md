# Laporan Spike Risiko Fase 0 — RYA Interview Assistant

Dokumen ini mencatat hasil verifikasi tiga spike risiko teknis pada Fase 0 ([PLAN.md](../PLAN.md)) di macOS (`arm64-apple-darwin`, Rust `1.98.1`, Xcode SDK `27.2`, Swift `6.4.2`, Tauri `2.13.0`), termasuk pembaruan pasca-audit kode Fase 0 & Fase 1.

---

## Ringkasan Hasil

| Spike | Tujuan | Status | Jalur Utama | Jalur Cadangan |
|---|---|---|---|---|
| **Spike 1** | Overlay transparan, always-on-top, click-through, dan content protection | **Terverifikasi di level AppKit + build** (uji Zoom/Meet/QuickTime tetap perlu uji GUI manual di mesin target) | `WebviewWindowBuilder` Tauri 2 + `macOSPrivateApi` + `set_content_protected` + `set_ignore_cursor_events` + inspeksi `NSWindow` langsung | `NSPanel` via `objc2-app-kit` (`nonactivatingPanel`) jika perlu menumpang di atas app fullscreen eksklusif atau mencegah fokus berpindah saat diklik |
| **Spike 2** | Menangkap audio sistem macOS langsung dari Rust | **Terverifikasi kompilasi, link, & preflight/ASBD** (capture live memerlukan izin TCC di GUI macOS) | Crate `screencapturekit 12.0.1` + inspeksi `CMFormatDescription` ASBD + `rubato 5.1` ke `16 kHz` mono PCM | Helper Swift CLI kecil dengan `ScreenCaptureKit` yang mengalirkan PCM 16 kHz ke Rust lewat stdout/Unix socket |
| **Spike 3** | Generate tipe TypeScript otomatis dari command & event Rust | **Berhasil penuh** (terverifikasi lewat `cargo test`, `tsc --noEmit`, dan `vitest`) | `tauri-specta =2.0.0-rc.29` + `specta =2.0.0-rc.28` + `.mocks()` ke `src/bindings.ts` | Skrip generator tipe manual atau `ts-rs` bila ada regresi upstream `tauri-specta` |

---

## Spike 1 — Overlay Transparan, Always-on-Top, Click-Through, & Content Protection

### Temuan Teknis
- **API Tauri `2.13.0` yang terverifikasi:**
  - `WebviewWindowBuilder` menyediakan `.transparent(true)`, `.decorations(false)`, `.shadow(false)`, `.always_on_top(true)`, `.visible_on_all_workspaces(true)`, `.content_protected(true)`, `.skip_taskbar(true)`, dan `.focused(false)`.
  - `WebviewWindow` menyediakan `.set_ignore_cursor_events(bool)` dan `.set_content_protected(bool)` yang diterapkan sebelum `.show()`.
  - Di `tauri.conf.json`, `app.macOSPrivateApi: true` diaktifkan (di Tauri `2.12.1+`, opsi tersebut otomatis aktif oleh framework).
- **Inspeksi OS Nyata (`NSWindow`) di `probe_overlay_capabilities`:**
  - Selain state internal Rust, `src-tauri/src/windows/macos.rs` kini membaca properti AppKit langsung di main thread lewat `objc2-app-kit`: `NSWindow.sharingType() == NSWindowSharingType::None`, `NSWindow.ignoresMouseEvents()`, dan `!NSWindow.isOpaque()`.
- **Batasan & perilaku jujur di UI:**
  - `OverlayApp.tsx` menampilkan `Stealth · Belum Terverifikasi` bila IPC awal gagal, dan baru menampilkan `Stealth · Tersembunyi` / `Terlihat di Screen Share!` setelah status terkonfirmasi.
  - Banner click-through memeriksa apakah shortcut `ToggleClickThrough` berstatus `registered === true`; bila gagal terpasang karena bentrok dengan aplikasi lain, banner mengarahkan pengguna menonaktifkan click-through lewat jendela utama.
  - Perilaku aktual di aplikasi perekam pihak ketiga (`QuickTime`, `Zoom`, `Google Meet`) bergantung pada bagaimana aplikasi tersebut mematuhi `NSWindowSharingNone` di versi macOS target, sehingga wajib diuji manual di GUI.

### Verifikasi Manual di Aplikasi Meeting
1. Jalankan `pnpm tauri:dev`.
2. Buka tab **Diagnostik Spike**, klik **Uji Status Overlay**, dan pastikan field OS (`NSWindow SharingNone (OS): Ya`, `NSWindow Transparan (OS): Ya`) bernilai `Ya`.
3. Buka **QuickTime Player → File → New Screen Recording** dan rekam area layar yang memuat RYA Overlay; pastikan overlay tidak muncul di rekaman.
4. Uji berbagi layar (*Entire Screen* dan *Window*) di **Zoom** dan **Google Meet**, lalu toggle **Sembunyikan dari Screen Share** (`⌘⇧H`).

### Jalur Cadangan
Jika dibutuhkan overlay muncul di atas *macOS native fullscreen* atau tidak mencuri fokus aplikasi meeting saat diklik, gunakan `NSPanel` dengan `NSWindowStyleMaskNonactivatingPanel` via `objc2-app-kit`.

---

## Spike 2 — Tangkap Audio Sistem macOS lewat ScreenCaptureKit

### Temuan Teknis
- **Crate `screencapturekit 12.0.1`** terkompilasi dan ter-link terhadap `ScreenCaptureKit.framework` dan `CoreMedia.framework` pada Swift `6.4.2` dan SDK `27.2`, dengan `bundle.macOS.minimumSystemVersion` dikunci ke `"13.0"` di `tauri.conf.json`.
- **Konfigurasi stream & pengamanan di `src-tauri/src/audio/macos.rs`:**
  - **Cek izin tanpa dialog:** `probe_system_audio_permission` memakai `CGPreflightScreenCaptureAccess()` sehingga tidak memunculkan dialog TCC diam-diam; `request_system_audio_permission` memicu permintaan eksplisit.
  - **Validasi format runtime (ASBD):** setiap sample buffer membaca `CMFormatDescription` (`audio_sample_rate`, `audio_channel_count`, `audio_bits_per_channel`, `audio_is_float`, `audio_is_big_endian`), mendukung dekode planar maupun interleaved, lalu melakukan downmix & resampling lewat `rubato 5.1` ke `16.000 Hz` mono.
  - **Pencegahan kebocoran stream:** `MacOsSystemAudioCapture` mengimplementasikan `Drop` yang memanggil `stop_capture()`, memakai `SCStream::new_with_delegate` (`did_stop_with_error`), menyerialisasi transisi `start`/`stop` dengan `tokio::sync::Mutex`, dan menghentikan stream pada `RunEvent::Exit` (`⌘Q` maupun penutupan jendela utama).
  - **Throttle lock-free:** pembatasan frekuensi event level audio (~60 ms) memakai `AtomicU64` (`compare_exchange`) tanpa mutex di dalam callback audio.

### Verifikasi Manual Audio Sistem
1. Buka tab **Diagnostik Spike**, klik **Cek Izin (Tanpa Dialog)** atau **Minta Izin Screen Recording**.
2. Putar video wawancara (YouTube / Zoom / Meet) di latar belakang.
3. Klik **Mulai Tangkap Audio Sistem** dan pastikan penghitung `Buffer Diterima`, `Sampel PCM`, format aktual (`Hz` · `ch`), serta meter dB bergerak mengikuti audio pemutar media.

### Jalur Cadangan
Modul macOS terisolasi di `src-tauri/src/audio/macos.rs` di balik `#[cfg(target_os = "macos")]`, sehingga bila diperlukan dapat diganti dengan helper biner Swift kecil tanpa mengubah kontrak `SessionManager` atau IPC.

---

## Spike 3 — Generate Tipe TypeScript dari Command & Event Rust

### Temuan Teknis
- **Versi terverifikasi:** `tauri 2.13`, `specta =2.0.0-rc.28`, `specta-typescript 0.0.15`, `tauri-specta =2.0.0-rc.29`, dan `@tauri-apps/api ^2.13.0`.
- **Validasi ketat tanpa `@ts-nocheck`:** `src/bindings.ts` diekspor dengan header `/* eslint-disable */` saja (tanpa `// @ts-nocheck`) dan lolos penuh `tsc --noEmit` (`strict: true`, `noUnusedLocals: true`, `noUnusedParameters: true`).
- **Tipe JSON-safe & drift check:**
  - Tipe integer memakai `u32`/`i32` (`u64`/`i64`/`usize` ditolak oleh aturan `BigIntForbidden`).
  - Field floating-point (`f32`/`f64`, seperti `rms`, `db`, dan timestamp `ms`) diekspor menjadi `number | null` oleh Specta karena JSON tidak merepresentasikan `NaN`/`Infinity`; seluruh komponen UI menanganinya dengan fallback `??`.
  - `export_bindings` hanya menulis ulang `src/bindings.ts` jika isinya berubah, mencegah HMR loop atau perubahan working tree palsu saat `pnpm tauri:dev`.
  - `mockCommands` dan `events.*.emit` digunakan langsung dalam tes Vitest (`MainApp.test.tsx` dan `OverlayApp.test.tsx`).

### Jalur Cadangan
Versi RC `specta` dan `tauri-specta` di-pin ketat dengan `=` di `src-tauri/Cargo.toml`; bila kelak perlu diganti, cadangannya adalah `ts-rs` + wrapper `invoke` tipis.
