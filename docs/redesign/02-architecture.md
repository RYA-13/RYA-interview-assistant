# Rencana struktur redesain: RYA Interview Assistant
Dasar: `01-research.md` (kode F1-F20 dirujuk di bawah), diperiksa ulang ke kode pada commit `87f3149`. Aplikasi tidak dijalankan.

**Hasil verifikasi yang dipakai rencana ini**
- F1 benar: `AudioCheckDialog.tsx:190` mensyaratkan key ElevenLabs, padahal `session/mod.rs:431-446` hanya memintanya untuk mesin ElevenLabs.
- F2 bisa diselesaikan tanpa backend: `start/stopSystemAudioSpike` dan event levelnya sudah ada di jendela utama. Capture mengecualikan audio RYA sendiri (`audio/macos.rs:353`), jadi nada uji tidak bisa dipakai; suara harus dari aplikasi lain.
- F5 benar: tiap ucapan final pewawancara masuk antrean (`session/mod.rs:283`, `answer/mod.rs:535-567`).
- `lib.rs:352-371` sengaja melarang overlay memanggil akhiri sesi dan buka Pengaturan Sistem. Rencana ini menghormatinya.

## 1. Arsitektur informasi
```
Jendela utama                         Overlay (satu-satunya tempat teks live)
├─ Sesi            (bawaan)           ├─ Siaga / Izin kurang
│  ├─ Beranda: kesiapan + Mulai       ├─ Mendengarkan
│  ├─ Persiapan (sub-layar)           ├─ Menunggu jawaban
│  ├─ Lembar "Cek audio"              ├─ Menulis / Selesai
│  └─ Panel live (saat sesi jalan)    └─ Gagal
├─ Riwayat         daftar + satu linimasa per sesi
└─ Pengaturan      Jawaban AI · Transkripsi · Overlay · Shortcut · Izin · Umum
```
| Sekarang | Menjadi |
|---|---|
| Tab Persiapan (2 langkah) | Sub-layar "Persiapan", satu halaman gulir |
| Tab Sesi Wawancara | Dipecah: mulai dan live ke **Sesi**, daftar ke **Riwayat**. Input judul, bahasa transkrip, tombol "Mulai Sesi Live" dihapus |
| Tab Profil | Lebur ke Persiapan (satu editor CV dan lowongan, F16) |
| Tab Overlay & Shortcut | Lebur ke Pengaturan. Tombol geser dan angka posisi/ukuran dihapus (seret atau shortcut sudah cukup) |
| Tab Diagnostik Spike | Hanya di build dev (`import.meta.env.DEV`), tidak di rilis |
| Kartu key ElevenLabs di 2 tab | Hanya di Pengaturan > Transkripsi |
| Latihan simulasi (footer utama) | Tautan kecil di bawah Persiapan |

**Satu cara memulai.** Tombol **Mulai sesi** di footer tetap tujuan Sesi (sama di Beranda dan Persiapan), lalu lembar Cek audio, lalu **Mulai**. Judul otomatis: `posisi · perusahaan`, atau nama mode. Tidak ada jalur mulai lain.

**Satu sumber per setelan**

| Setelan | Diubah di | Disimpan di |
|---|---|---|
| Mode, perusahaan, posisi, riset, catatan, bank jawaban | Persiapan | draft (localStorage) |
| CV, deskripsi lowongan | Persiapan | SQLite (profil) |
| Bahasa wawancara (STT dua sisi + bahasa jawaban) | Persiapan | draft |
| Terjemahkan ke: Mati / Indonesia / English (F14) | Persiapan | draft (butuh B3) |
| Panjang, format jawaban | Persiapan | draft |
| Jawaban otomatis | Persiapan; saat live di overlay (B1), nilainya sama | draft / state sesi |
| Provider, model, base URL, key/akun | Pengaturan > Jawaban AI | SQLite, Keychain |
| Mesin transkripsi, key ElevenLabs | Pengaturan > Transkripsi | SQLite, Keychain |
| Proteksi, tembus klik, tampil, ukuran teks jawaban | Pengaturan > Overlay (tiga pertama juga tombol di overlay) | state overlay, localStorage |
| Shortcut | Pengaturan > Shortcut | backend |
| Bahasa UI | Pengaturan > Umum (keluar dari sidebar) | localStorage |
| Mikrofon, speaker | Lembar Cek audio | per sesi |

"Bahasa jawaban" dan "Panjang jawaban" di Pengaturan dihapus dari UI (F7); field backend diteruskan apa adanya.

## 2. Wireframe
Ukuran: jendela utama **980x820** (min 760x560, tetap). Sidebar 168px, kolom konten maks 720px. Overlay **480x460**, min **360x280** (sekarang 440x300 / 340x200), padding luar 10px.

### 2.1 Beranda (Sesi, siaga)
```
┌──────────┬──────────────────────────────────────────────┐
│ RYA      │ Siap wawancara?                       h1     │
│          │ Backend Engineer · Gojek     [Ubah persiapan]│
│ ● Sesi   │ Wawancara kerja · English · Otomatis nyala   │
│   Riwayat│──────────────────────────────────────────────│
│   Setelan│ ✓ Izin macOS      rekam layar, mikrofon      │
│          │ ✓ Transkripsi     Apple Speech               │
│          │ ✗ Penulis jawaban Claude Code, belum masuk [Perbaiki]
│          │ ✓ Overlay         tampil, proteksi aktif     │
│          │ ! CV              belum ada        [Tambah]  │
│          │──────────────────────────────────────────────│
│          │ 1 hal wajib belum siap          [Mulai sesi] │ footer tetap
└──────────┴──────────────────────────────────────────────┘
```
(Glyph ✓ ✗ ! di sini hanya penanda wireframe; implementasi pakai ikon lucide + teks.)
Wajib: izin, transkripsi (syarat mengikuti mesin, F1), penulis jawaban. Peringatan saja: CV, overlay tersembunyi, proteksi mati. Penulis jawaban: provider API = key ada; CLI = `getAccountStatus`. Key ElevenLabs hanya dibaca jika mesinnya ElevenLabs (F17).

### 2.2 Persiapan
```
│ ‹ Siapkan sesi                                          │
│ Mode   (●Kerja)(Klien)(Jual)(CS)(Presentasi)(Obrolan)(Terjemah)
│ Perusahaan [__________]     Posisi [__________]         │
│ ── Bahan ───────────────────────────────────────────    │
│ CV            cv.pdf · 3.200 karakter   [Impor] [Sunting▾]
│ Lowongan      kosong                    [Impor] [Tempel▾]
│ Bank jawaban  kosong                    [Impor]         │
│ Instruksi     [textarea 3 baris]                        │
│ ▸ Riset perusahaan                                      │
│ ── Cara menjawab ───────────────────────────────────    │
│ Bahasa wawancara [English ▾]  Terjemahkan ke [Mati ▾]   │
│ Panjang [Singkat|Standar|Rinci]  Format [Kalimat|Poin]  │
│ Jawaban otomatis                                [ ●]    │
│ Latihan tanya-jawab ›                                   │
│ Tersimpan otomatis                       [Mulai sesi]   │ footer
```
Mode tetap radio (chip), bukan 7 kartu. CV/lowongan disimpan saat editor ditutup atau Simpan ditekan, dengan status "belum disimpan". Saat sesi berjalan, halaman ini hanya-baca.

### 2.3 Lembar Cek audio (dialog yang ada, dirapikan)
```
│ Cek audio                                          [×]  │
│ Mikrofon Anda   [Default ▾]  ▂▅▇▃   Suara terdeteksi    │
│ Pewawancara     ▁▁▁▁  Putar video/rapat untuk menguji   │
│ ▸ Tes speaker (membunyikan nada)                        │
│ Pakai headphone agar suara pewawancara tidak tertangkap mikrofon
│                                    [Batal]  [Mulai]     │
```
Meter pewawancara memakai capture spike (dihentikan saat ditutup; backend juga menghentikannya saat mulai). Diam tidak memblokir Mulai (F2, F18).

### 2.4 Panel live (Sesi, saat berjalan): tanpa transkrip dan jawaban
```
│ ● Sesi berjalan  12:04        Backend Engineer · Gojek  │
│ Anda         ▂▅▃  Terhubung                             │
│ Pewawancara  ▇▅▂  Terhubung                             │
│ Jawaban      Menulis · 4 dtk                            │
│ Otomatis     [ ●]                                       │
│ Overlay      Tersembunyi (⌘\)            [Tampilkan]    │
│ Proteksi     Aktif                                      │
│                                        [Akhiri sesi]    │ konfirmasi inline
```
Status jawaban hanya membaca `phase`, bukan teks.

### 2.5 Pengaturan (ringkas)
```
│ Jawaban AI   Provider ▾ · Model ▾ [Muat] · key/akun · [Simpan pengaturan]
│ Transkripsi  (•) Apple Speech ( ) ElevenLabs · key      │
│ Overlay      Tampilkan · Proteksi · Tembus klik · Teks jawaban 14/16/18
│ Shortcut     aksi ........ ⌘⇧1  [Rekam]                 │
│ Izin         status tiap izin  [Buka Pengaturan Sistem] │
│ Umum         Bahasa UI ID|EN                            │
```
Seksi dipisah garis tipis, bukan kartu. Hapus key memakai konfirmasi (F12).

### 2.6 Overlay
Anatomi tetap di semua keadaan: header 36px, pertanyaan (maks 2 baris), isi, bar aksi 40px. Chip "shortcut terakhir" dan footer contekan dihapus; shortcut tampil di tombol terkait. Semua target minimal 28px.

**Mendengarkan**
```
┌────────────────────────────────────────────────┐
│ ⠿ ● Mendengarkan   [Otomatis ●] [🛡][⊘][–]     │
│ Pewawancara: So tell me about your last role   │
│ Anda: …                          [Transkrip ▾] │
│                                                │
│   Menunggu pertanyaan.                         │
│   ⌘⇧1 untuk menjawab sekarang.                 │
│                                  [Jawab ⌘⇧1]   │
└────────────────────────────────────────────────┘
```
(Ikon di header: proteksi, tembus klik, sembunyikan.)

**Menunggu jawaban lambat (F6)**
```
│ Q: Why do you want to join our team?           │
│   Claude Code sedang menyusun · 6 dtk          │
│   Biasanya 6-10 dtk, dikirim sekaligus.        │  kalimat per provider
│                                       [Batal]  │
```
**Menulis / Selesai (F4)**
```
│ Q: Why do you want to join our team?           │
│ I want to join because your team ships the     │  16px/24px, ±12 baris
│ kind of low-latency tools I enjoy building.    │  posisi baca tetap di AWAL
│ In my last role I cut p95 latency by …         │
│                                    ↓ lanjut    │  bila terpotong
│ [‹ sebelumnya] Selesai   [Ulangi] [Jawab ⌘⇧1]  │
```
**Jawaban baru saat Anda masih bicara (F5)**
```
│ (jawaban lama tetap di tempat)                 │
│ Pertanyaan baru: "Can you give an…"   [Lihat]  │
```
Aturan (frontend): jawaban otomatis baru ditahan selama ada ucapan "Anda" dalam 4 dtk terakhir, lalu tampil sendiri; jadi tetap jalan saat tembus klik. Jawaban manual (⌘⇧1) langsung tampil. Simpan 10 jawaban terakhir di memori; "Ulangi" hanya pada yang terbaru.

**Gagal (F9)**
```
│ Jawaban tidak bisa dibuat                      │
│ Key OpenAI ditolak. Periksa key di Pengaturan. │
│ detail: API key rejected (401)        12px     │
│                                     [Ulangi]   │
```
Satu slot error saja. "Belum ada ucapan pewawancara" bukan error: teks netral "Belum ada pertanyaan terdengar".

**Tanpa izin**
```
│ ⠿ ! Izin belum aktif                           │
│ Perekaman layar belum diizinkan, jadi suara    │
│ pewawancara tidak terdengar.                   │
│ Perbaiki di jendela RYA > Sesi.                │
```
Dipakai saat siaga, dan saat stream mati di tengah sesi (banner merah di atas isi, jawaban tetap terbaca). Tembus klik: tombol header diganti teks "Tembus klik · ⌘⇧I"; tanpa `opacity-80`. Proteksi mati: garis tepi warning + "TERLIHAT di share layar". Teks proteksi: "Proteksi aktif", bukan "Tersembunyi" (F13).

## 3. Design token
**Hanya dark.** Light di luar cakupan (alat di samping jendela rapat); nama token semantik, jadi bisa dipetakan ulang nanti. Netral + satu aksen; hijau/kuning/merah hanya status. Didefinisikan di `@theme` Tailwind v4 (`src/styles/tokens.css`).

| Variabel | Nilai | bg | surface | raised | overlay* |
|---|---|---|---|---|---|
| `--color-bg` | #101214 | | | | |
| `--color-surface` | #171a1d | | | | |
| `--color-surface-raised` | #202428 | | | | |
| `--color-text` | #eceef0 | 16.1 | 15.0 | 13.4 | 14.8 |
| `--color-text-muted` | #b8bfc6 | 10.1 | 9.4 | 8.4 | 9.3 |
| `--color-text-subtle` | #959da6 | 6.8 | 6.4 | 5.7 | 6.3 |
| `--color-accent` | #7cc7e8 | 10.0 | 9.3 | 8.3 | 9.2 |
| `--color-success` | #6fd39b | 10.3 | 9.5 | 8.5 | 9.4 |
| `--color-warning` | #f0bd5c | 10.9 | 10.1 | 9.0 | 10.0 |
| `--color-danger` | #ff9d94 | 9.4 | 8.7 | 7.8 | 8.6 |
| `--color-line` (hiasan) | #2e343a | 1.5 | 1.4 | 1.2 | 1.4 |
| `--color-line-strong` (batas kontrol) | #69737e | 3.9 | 3.6 | 3.2 | 3.6 |

`--color-on-accent` #08202b di atas aksen: 8.9. `--color-overlay-bg` = bg 96%; *kolom overlay dihitung pada kasus terburuk (di atas putih, #1a1b1d). Tanpa backdrop-blur. Latar status = warna status 12% di atas surface; teks utama di atasnya 11.7-12.0. Rasio dihitung dari hex (luminans WCAG), bukan diukur di layar.

| Kelompok | Token |
|---|---|
| Font | `--font-sans`: -apple-system, system-ui. `--font-mono`: ui-monospace (kbd, hitungan detik) |
| Tipe (ukuran/tinggi) | `--text-xs` 12/16 · `--text-sm` 13/20 · `--text-base` 14/20 · `--text-lg` 16/24 · `--text-xl` 20/28 (h1). Jawaban overlay `--text-answer` 14/20, **16/24**, 18/28. Bobot 400, 500, 650 |
| Spasi (basis 4px) | 4, 8, 12, 16, 24, 32 (utilitas bawaan Tailwind) |
| Radius | `--radius-sm` 6px (kontrol) · `--radius-md` 10px (panel, overlay) · penuh (switch, chip) |
| Elevasi | datar; bayangan hanya dialog |
| Motion | `--duration-fast` 120ms, `--duration-base` 180ms, `--ease-standard` cubic-bezier(.2,0,0,1). Hanya warna dan opacity; satu titik "live" berdenyut. `prefers-reduced-motion` berlaku global, termasuk overlay |

Aturan: satu tombol primer per layar (isi aksen); tombol lain bergaris; destruktif = teks danger + konfirmasi. Fokus 2px aksen. Tanpa emoji, tanpa ikon hiasan di judul.

## 4. Inventaris komponen
| Komponen baru | Menggantikan |
|---|---|
| `styles/tokens.css` | variabel `.rya-shell` di `workspace.css`; utilitas slate/indigo |
| `ui/`: Button, Field (input/select/textarea), Switch, Segmented, ChipRadio, StatusRow, Meter (`role="meter"`), Banner, Kbd, Dialog | `fieldClass`/`buttonClass` berulang, `.rya-button`, `.rya-toggle-row`, `SessionToggle` |
| `app/Shell.tsx` (3 tujuan) | sidebar di `MainApp.tsx` |
| `app/session/`: Home, Preparation, AudioCheckDialog, LivePanel, `useReadiness` | `SessionWorkspace.tsx`, bagian live `MainApp.tsx`, dialog lama |
| `app/session/MaterialField` | `SessionContextForm` (unggah), `ProfileTab.tsx` |
| `app/history/`: List, Timeline | daftar di `MainApp.tsx`, `AnswerHistory.tsx` |
| `app/settings/`: AnswerAI, Transcription, Overlay, Shortcuts, Permissions, General | `SettingsTab`, `ProviderCredentials`, `SpeechEngineCard` (dipakai ulang), tab overlay, `PermissionGuide` (dipakai ulang) |
| `app/dev/Diagnostics` | tab Spike |
| `overlay/`: Header, TranscriptStrip, AnswerView, ActionBar, StateMessage, `useHeldAnswer` | `OverlayApp.tsx`, `AnswerPanel.tsx` |
| `utils/errorCopy.ts` | tampilan mentah `formatIpcError` (peta kode/pesan, fallback kalimat umum + detail) |

Linimasa Riwayat: tanggal dan jam, pasangan tanya-jawab + Salin, transkrip penuh bisa dibuka (F15). `SavedAnswer` tidak punya waktu, jadi tidak diselang-seling dengan transkrip. Hapus sesi: tunda 6 dtk dengan "Urungkan" (F12).

### Perubahan backend (kecil, sisanya frontend)
| # | Perubahan | Kenapa tidak bisa di frontend |
|---|---|---|
| B1 | `auto_answer` di `SessionStatus` + command `set_auto_answer`; worker otomatis selalu dibuat, flag dicek saat jalan | F3: konteks sesi tidak bisa diubah |
| B2 | `run_automatic`: ambil hanya ucapan terbaru dari antrean; lewati ucapan yang isinya hanya pengisi ("okay", "right", "mm-hm", "oke") | F5: antrean basi ada di backend |
| B3 | `SessionSetup.translate_language`; prompt menaruh saran jawaban **sebelum** terjemahan | F14 |
| B4 | Konstanta ukuran overlay di `windows/mod.rs` (dan nilai awal di TS) | F4 |
| B5 | `overlay.json` + `get_answer_settings`, `get_permission_status` (hanya baca), `set_auto_answer` | nama provider dan keadaan izin di overlay |

Command baru harus masuk `lib.rs`, `build.rs`, dan `capabilities/` (dijaga test ACL), lalu `pnpm bindings`.

## 5. Rencana implementasi
Tiap fase bisa dirilis sendiri. Verifikasi dasar tiap fase: `pnpm test:ui`, `pnpm build`, `pnpm lint:ui`; bila Rust berubah tambah `pnpm test:rust` dan `pnpm lint:rust`. Uji manual yang berbunyi dijalankan pemilik (atau tanya dulu). String baru selalu ke `id.json` dan `en.json`.

| Fase | Isi dan berkas | Verifikasi khusus | Test yang kemungkinan rusak |
|---|---|---|---|
| 0. P0 cepat | Syarat Mulai mengikuti mesin STT (`AudioCheckDialog`, `MainApp`) | Test baru: Apple Speech tanpa key bisa mulai | Tidak ada; mock `getSttSettings` mungkin perlu ditambah |
| 1. Token + primitif | `tokens.css`, `index.css`, `ui/`, reduced-motion global. Tata letak belum berubah | Tampilan sama strukturnya | Tidak ada |
| 2. Overlay | `overlay/*`, `errorCopy.ts`, locale, B4, B5 (dua command baca) | Test baru: tahan jawaban, posisi gulir di awal, pemetaan error. Manual: 360x280 dan 480x460, tembus klik, share layar | `OverlayApp.test`: teks pill stealth, `overlay-last-shortcut` (dihapus), "Menunggu kata pertama…", label fase. Pertahankan testid `overlay-transcript-feed`, `overlay-answer-*` |
| 3. Shell + Pengaturan | `Shell`, `settings/*`, `dev/Diagnostics`; pindahkan key ElevenLabs, shortcut (dengan perekam, F20), kontrol overlay; hapus bahasa/panjang jawaban | Setiap setelan di tabel bagian 1 hanya muncul sekali | `MainApp.test` skenario overlay/shortcut/spike dan key; `SettingsTab.test` ("Answer language/length", "Bahasa jawaban") |
| 4. Sesi: Beranda, Persiapan, mulai | `session/*`, `sessionDraft.ts` (bahasa tunggal + migrasi draft lama), hapus `ProfileTab`, `SessionWorkspace`, pintu kedua | Test baru: kesiapan per mesin/provider, satu tombol mulai, migrasi draft. Manual: cek audio pewawancara | `MainApp.test` hampir semua skenario mulai/unggah/profil/latihan; `ProfileTab.test` dipindah ke `MaterialField` |
| 5. Live + Riwayat | `LivePanel`, `history/*`, pecah sisa `MainApp.tsx` | Teks live tetap tidak muncul di jendela utama; urungkan hapus | `MainApp.test` (`live-in-overlay`, `main-transcript-feed`), `AnswerHistory.test` |
| 6. Backend perilaku | B1, B2, B3, `set_auto_answer` di B5, toggle di overlay dan panel live, `bindings.ts` | Test Rust: coalesce, filler, flag, urutan prompt. Manual: sesi tiruan 10 menit | Test prompt di `prompt.rs`; mock `SessionStatus`/`SessionSetup` di test UI (field baru) |
| 7. Bersih-bersih | Hapus `workspace.css`, kunci locale tak terpakai, istilah "Fase/Spike/SQLite" (F10) | `grep` kelas `rya-`, `slate-`, `indigo-` kosong; kunci id = en | Selector teks lama |

Sampai fase 4, "Terjemahkan ke" mengikuti toggle lama; pilihan bahasa target baru muncul setelah B3 (fase 6).

## Pertanyaan untuk pemilik
1. Pernahkah menjawab dalam bahasa yang berbeda dari pewawancara? Rencana mengasumsikan tidak.
2. Jawaban otomatis jadi bawaan nyala?
3. Enam mode selain wawancara kerja dan "Latihan tanya-jawab": pertahankan atau hapus?
4. Perlu "Akhiri sesi" dari overlay (agar tidak membuka jendela utama saat share layar)? Sekarang sengaja dilarang.
5. Panjang bawaan "Singkat" (±60 kata, muat tanpa gulir) atau "Standar" (100-150 kata, perlu gulir sedikit)?
