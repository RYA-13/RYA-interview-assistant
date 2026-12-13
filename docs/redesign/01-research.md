# Audit UX sebelum redesain: RYA Interview Assistant

Metode: evaluasi heuristik atas kode (commit `87f3149`) dan screenshot kiriman pemilik. Aplikasi **tidak dijalankan**, tidak ada uji pengguna baru, dan sebagian screenshot lebih tua dari kode. Satu pengguna: pemilik (berbahasa Indonesia, wawancara dalam bahasa Inggris).

Singkatan: `Main` = `src/app/MainApp.tsx`, `WS` = `src/app/SessionWorkspace.tsx`, `Dlg` = `src/app/AudioCheckDialog.tsx`, `Ov` = `src/overlay/OverlayApp.tsx`, `AP` = `src/overlay/AnswerPanel.tsx`, `id` = `src/i18n/locales/id.json`. Screenshot disebut dengan 8 huruf setelah prefiks `f81d5089-...-`.

## 1. Tugas utama dan alur sekarang

"Langkah" = klik, isian, atau shortcut yang disengaja, dihitung dari kode. Dialog macOS dihitung terpisah.

### 1.1 Menyiapkan (pertama kali), sekitar 22 langkah di 3 halaman

| Bagian | Alur | Langkah |
|---|---|---|
| Key transkripsi | Pengaturan/Sesi Wawancara, tempel, Simpan ke Keychain | 3 + dialog Keychain |
| Provider jawaban | Pengaturan, pilih provider, simpan key (atau Masuk), muat daftar model, pilih, Simpan pengaturan | sekitar 7, dengan dua tombol simpan berbeda |
| Izin macOS | Buka Pengaturan Sistem, aktifkan Perekaman Layar, mulai ulang RYA, izinkan mikrofon | sekitar 4 |
| Konteks | Perusahaan, posisi, Lanjut, CV (2), lowongan (2), aktifkan Jawaban otomatis | 8 |

Tidak ada satu tempat yang menunjukkan bagian mana yang sudah siap.

### 1.2 Memulai (pemakaian ulang), 3 langkah lewat dua pintu

- Pintu A: Persiapan sesi (tampil saat dibuka), **Lanjut**, **Cek audio & mulai**, **Mulai sesi**. Posisi langkah tidak diingat (`WS:40`), jadi selalu mulai dari langkah 1.
- Pintu B: Sesi Wawancara, **Mulai Sesi Live**, **Mulai sesi**. Punya judul dan bahasa transkrip sendiri, tetapi mode, jawaban otomatis, dan konteks tetap diambil diam-diam dari Persiapan (`Main:336-346`).

### 1.3 Saat wawancara

- Jawaban otomatis mati (bawaan): 1 shortcut (`⌘⇧1`) per pertanyaan, lalu baca. Menyala: 0 langkah.
- Sembunyi/tampilkan overlay 1 (`⌘\`). Batal dan Ulangi hanya bisa dengan mouse, tidak bisa saat tembus klik.
- Mengakhiri: pindah ke jendela utama, buka tab Sesi bila perlu, **Akhiri Sesi** (1-2 klik, tanpa konfirmasi).

### 1.4 Meninjau

- Sesi yang baru selesai: 0-1 klik. Sesi lama: 2 klik (tab Sesi, pilih baris).
- Transkrip dan jawaban ada di dua kotak terpisah yang masing-masing menggulir (`Main:742`, `AnswerHistory.tsx:112`).

## 2. Temuan, diurutkan menurut keparahan

P0 = bisa menggagalkan sesi. P1 = serius merusak pemakaian. P2 = poles.

### P0

**F1. Pengguna Apple Speech tanpa key ElevenLabs tidak bisa memulai (dari kode, perlu dikonfirmasi).**
Bukti: `Dlg:190` menonaktifkan Mulai bila `!keyConfigured`; `Main:1289` hanya mengisi status key ElevenLabs, tanpa melihat mesin. Teks `id:323` menjanjikan "Tanpa API key".
Arah: syarat kesiapan mengikuti mesin yang dipilih.

**F2. Cek pra-sesi tidak memeriksa hal yang paling sering gagal.**
Bukti: `Dlg:133-186` menguji mikrofon dan nada speaker. Audio sistem (suara pewawancara) tidak diuji, hanya izinnya lewat `PermissionGuide`. Provider jawaban, login, dan overlay tidak diperiksa. Overlay pernah tidak muncul (diamati; kini dipaksa tampil di `session/mod.rs:695`, gagalnya hanya ke log).
Arah: satu daftar "siap/belum" (suara pewawancara, mikrofon, transkripsi, provider, overlay, mode, otomatis), tiap baris punya tombol perbaikan.

**F3. Dua pintu mulai, dan jawaban otomatis tersembunyi (diamati).**
Bukti: pemilik memulai dari halaman transkrip, menunggu jawaban otomatis, tidak ada yang muncul. Perbaikan kode sudah ada (`Main:335-346`), tetapi dua pintu tetap ada (`Main:623`, `WS:224`). Toggle-nya di langkah 2 (`WS:197-200`), bawaan mati (`sessionDraft.ts:24`), dan tidak ditampilkan lagi di dialog, tab Sesi, atau overlay.
Arah: satu aksi mulai; keadaan "Otomatis: nyala/mati" terlihat dan bisa diubah di titik mulai dan di overlay.

**F4. Jawaban, isi terpenting, mendapat ruang kecil dan sulit dibaca sekilas.**
Bukti: overlay bawaan 440x300 (`windows/mod.rs:20-21`) memuat header, status, transkrip (`flex-[2]`, `Ov:433`), jawaban (`flex-[3]`, `AP:58`), chip shortcut (`Ov:488-501`), dan footer (`Ov:511-528`). Perkiraan dari kelas CSS: tersisa sekitar 2 baris jawaban di ukuran bawaan. Teks jawaban 12px (`AP:138`). Saat streaming, tampilan digulir ke akhir (`AP:50-52`) sehingga awal kalimat, yang perlu diucapkan dulu, bisa hilang.
Arah: jawaban dominan (14-16px, bisa diatur), transkrip diringkas jadi pertanyaan terakhir, buang chip dan sebagian besar footer, posisi baca tetap di awal.

**F5. Jawaban otomatis bisa menimpa jawaban yang sedang dibaca atau tertinggal dari percakapan (dari kode).**
Bukti: setiap ucapan final pewawancara masuk antrean; begitu satu jawaban selesai, yang berikutnya langsung menggantikan (`answer/mod.rs:532-569`). Hanya satu jawaban yang tampil, tanpa "sebelumnya". Dengan provider 6-10 detik, antrean bisa berisi ucapan basi seperti "okay".
Arah: tahan jawaban yang tampil, tandai "ada pertanyaan baru", sediakan kembali ke sebelumnya, lewati ucapan yang bukan pertanyaan.

**F6. Menunggu 6-10 detik terlihat seperti rusak (diamati).**
Bukti: hanya lencana "Menulis", bar statis yang berdenyut (`AP:123-132`), dan "Menunggu kata pertama…" (`AP:143-144`), padahal sebagian provider mengirim sekaligus. Penjelasannya hanya ada di Pengaturan (`ProviderCredentials.tsx:248-250`).
Arah: tampilkan detik berjalan, nama provider, "dikirim sekaligus, biasanya 6-10 dtk", dan pertanyaan yang sedang dijawab.

### P1

**F7. "Bahasa jawaban" dan "Panjang jawaban" di Pengaturan tidak berefek pada sesi.**
Bukti: `SettingsTab.tsx:282-312` menyimpan nilai yang ditimpa konteks sesi (`answer/mod.rs:403-405`). Satu-satunya tombol mulai memakai konfigurasi sesi, jadi selalu tertimpa. Pilihan "Ikuti pertanyaan" tidak tersedia di Persiapan.
Arah: satu sumber per setelan; hapus duplikatnya.

**F8. Keadaan sistem tidak terlihat (diamati: berulang kali ragu apakah jawaban/overlay bekerja).**
Bukti: saat live, jendela utama hanya menulis "tampil di overlay" (`Main:733-736`); tidak ada status overlay, otomatis, atau tombol "Tampilkan overlay" (ada di tab lain, `Main:782`). ✕ overlay menyembunyikan tanpa petunjuk cara memunculkan (`Ov:339-350`); hanya footer yang menyebut `⌘\`, dan footer ikut hilang.
Arah: panel status live di jendela utama (tanpa transkrip/jawaban, sesuai permintaan pemilik) berisi mendengar, menulis, otomatis, overlay tampil, Akhiri.

**F9. Pesan error mentah, berbahasa Inggris, dobel, tanpa tombol perbaikan.**
Bukti: `99ca2e3b` dua kotak merah berisi kalimat sama ("InvalidInput: No interviewer speech..."); prefiks jenis dari `src/utils/error.ts`; keduanya dirender di `AP:155-173`. `bdbf8f10` meminta menyalakan Dictation dalam bahasa Inggris tanpa tombol. "Belum ada ucapan pewawancara" adalah keadaan normal, tetapi tampil sebagai "Gagal".
Arah: petakan kode error ke kalimat Indonesia (apa, mengapa, aksi); keadaan normal jadi petunjuk netral.

**F10. Bahasa pembangun bocor ke antarmuka.**
Bukti: "(Fase 2)", "(Fase 1)", "(Fase 4)" (`id:69,106,140`; terlihat di `99ca2e3b`); tab "Diagnostik Spike" di navigasi utama (`Main:66`); "SQLite", "webview", "16 kHz mono", "NSWindowSharingNone", "CommandOrControl", "Token pertama", "token" (`id:62,70,87,113,122,225,388`); pesan akun berbahasa Inggris (`b1ffb2cb`).
Arah: hapus tab Spike dari rilis; tulis menurut tujuan pengguna.

**F11. Hierarki dan navigasi tidak mengikuti tugas.**
Bukti: enam tab setara (`Main:60-67`). Kartu key ElevenLabs berada di atas kontrol mulai pada tab Sesi dan juga di Pengaturan (`Main:515-573`, `bdbf8f10`). Tab Sesi mencampur mulai, meter audio, dan riwayat.
Arah: tiga tempat (Sesi, Riwayat, Pengaturan); profil menjadi bagian persiapan; kredensial hanya di Pengaturan.

**F12. Aksi merusak tanpa konfirmasi atau urungkan.**
Bukti: ikon sampah langsung menghapus sesi (`Main:711-722`); "Hapus Kunci" langsung menghapus (`Main:561-570`); Akhiri Sesi langsung berhenti (`Main:620-628`).
Arah: urungkan untuk hapus sesi, konfirmasi untuk key.

**F13. Janji "tersembunyi" lebih pasti daripada yang sudah diuji.**
Bukti: lencana "Stealth · Tersembunyi" (`id:36`) berasal dari flag aplikasi; `docs/PHASE_0_SPIKES.md:29` menyatakan perilaku di Zoom/Meet/QuickTime wajib diuji manual. Hanya overlay yang diproteksi (`windows/mod.rs:272`), sedangkan mengakhiri sesi harus lewat jendela utama.
Arah: sebut "proteksi aktif" sampai diuji; hindari keharusan membuka jendela utama saat live.

**F14. Satu setelan bahasa memikul tiga arti.**
Bukti: "Bahasa Anda dan keluaran AI" (`id:368`) dipakai untuk bahasa bicara, jawaban, dan terjemahan. Penutur Indonesia yang menjawab dalam bahasa Inggris tidak bisa meminta terjemahan pertanyaan ke Indonesia.
Arah: pisahkan "Bahasa wawancara" dan "Terjemahkan ke".

### P2

- **F15. Tinjauan lemah.** Tanpa tanggal/jam, pasangan tanya-jawab, salin, atau ekspor; judul bisa kembar (`Main:706-709`, `AnswerHistory.tsx:113-141`). Arah: satu linimasa per sesi.
- **F16. CV dan lowongan punya dua editor** (`ProfileTab.tsx:94-115`, `SessionContextForm.tsx:118-127`); setelah unggah dari Persiapan, Profil dimuat ulang (`Main:513`) sehingga suntingan belum disimpan bisa hilang.
- **F17. Dialog Keychain dan izin muncul tanpa konteks (diamati, `c8f21635`, `5a6b67e2`).** Status key dibaca saat aplikasi dibuka (`Main:186`). Arah: jelaskan sebelum meminta; baca secara malas. Penyebab pengulangan belum diketahui.
- **F18. Gema speaker (diamati).** Filter gema ada (`session/echo.rs`), tetapi dialog tidak menyarankan headphone, dan pilihan speaker hanya memengaruhi nada uji (`id:431`).
- **F19. "Latihan simulasi"** hanya tiga kotak teks dengan penilaian mandiri; isinya hilang saat keluar (`SessionPractice.tsx:13-15`). Turunkan dari footer utama atau ganti nama.
- **F20. Ubah shortcut dengan mengetik** `CommandOrControl+1` di input tanpa label (`Main:1008-1014`). Arah: rekam tombol.

### Aksesibilitas

| Temuan | Bukti | Arah |
|---|---|---|
| Teks `slate-500` sekitar 3,7-4,2:1 (di bawah 4,5:1) | `SettingsTab.tsx:212`, `SpeechEngineCard.tsx:160-161`, `Main:1020` | Pakai warna muted yang lolos |
| Batas input/tombol sekitar 1,5-2,0:1 (di bawah 3:1) | `workspace.css:6,136`; `slate-700` di `slate-950` | Naikkan kontras batas |
| Overlay dominan 10-12px; tembus klik menambah `opacity-80` | `Ov:268,376,511`, `AP:28,67` | Skala teks lebih besar, bisa diatur |
| Target overlay sekitar 20-22px (lolos 2.5.8 hanya lewat pengecualian jarak) | `Ov:319,347`, `AP:28` | Minimal 28px |
| Reduced motion hanya untuk `.rya-shell`, overlay tidak | `workspace.css:330-332`, `AP:104,130`, `Ov:380` | Terapkan global |
| Tab selain Persiapan tanpa `h1`; meter audio tanpa semantik | `Main:517-580,657-661` | `h1` per halaman, `role="meter"` |

Rasio kontras dihitung dari nilai hex (palet Tailwind dengan perkiraan), tidak diukur dari layar.

## 3. Mengapa terlihat generik (never-list design-taste)

| Butir | Kena? | Bukti |
|---|---|---|
| Gradien indigo-ungu, hero terpusat, emoji ikon | Tidak | Glyph `✕` dipakai sebagai ikon (`Main:508`, `Ov:349`) |
| Tiga kartu setara | Ya | Kontrol overlay (`Main:781-880`), kotak unggah (`workspace.css:231`), 7 kartu mode setara dengan sisa yatim (`workspace.css:101`) |
| Glassmorphism di mana-mana | Sedikit | Hanya overlay (`Ov:262`) |
| Inter + slate-900 otomatis | Sebagian | Slate/indigo bawaan Tailwind; font sudah SF |
| `rounded-2xl` di semua hal | Ya | Semua seksi utilitas dan overlay |
| Seksi identik ditumpuk | Ya | Pola `rounded-2xl border-slate-800 bg-slate-900/60 p-5` di hampir tiap halaman |
| Tombol ungu generik | Sebagian | `indigo-600` untuk semua simpan |
| Kartu bersarang 6+ | Tidak | Sampai 3-4 tingkat di Spike dan riwayat |
| Lebih dari sekitar 2 warna bermakna | Ya | Indigo, emerald, sky, amber, rose |

Penyebab terbesar di luar daftar: **dua sistem visual**. `workspace.css` punya token sendiri, halaman lain dan overlay memakai utilitas Tailwind. Akibatnya ada tiga gaya tombol utama (periwinkle, indigo, emerald/rose), beberapa gaya input, dan ukuran huruf 10 sampai 36px tanpa skala. Ikon dekoratif menempel di hampir setiap judul.

Jangan terapkan saran khusus landing page (serif display, grid asimetris, jarak 96px, animasi hero). Untuk utilitas macOS: font sistem, netral + satu aksen, warna lain hanya untuk status, garis tipis menggantikan kartu.

## 4. Prinsip redesain

1. **Satu pintu, satu sumber.** Satu cara memulai; tiap setelan hanya diubah di satu tempat (F3, F7, F16).
2. **Keadaan selalu terlihat.** Mendengar, menunggu, menulis, otomatis, overlay: terbaca tanpa menebak (F6, F8).
3. **Jawaban lebih dulu, terbaca dalam sekali lirik.** Konten live hanya di overlay; yang lain mengalah (F4, F5).
4. **Gagal saat persiapan, bukan saat wawancara.** Mulai hanya setelah seluruh rantai terbukti bekerja (F1, F2).
5. **Bahasa pengguna.** Indonesia yang wajar; error berisi apa, mengapa, dan aksi (F9, F10).
6. **Tenang dan native.** Satu sistem token, satu gaya tombol utama, warna hanya untuk makna.
7. **Jujur tentang batas.** Jangan menjanjikan tersembunyi, cepat, atau "simulasi" lebih dari yang terbukti (F6, F13, F19).

## 5. Diamati, dibaca dari kode, dan asumsi

**Diamati** (perilaku pemilik selama pengembangan, atau screenshot): F3; keraguan apakah jawaban/overlay bekerja dan overlay pernah tidak muncul; permintaan teks live hanya di overlay (**pertahankan**); permintaan daftar model (tombol dan daftar sudah ada, `SettingsTab.tsx:215-251`; `c8b3d0ea` masih versi lama); dialog izin/Keychain mengganggu; speaker tertangkap mikrofon; menunggu 6-10 detik terasa rusak; error dobel dan berbahasa Inggris.

**Dibaca dari kode, belum dijalankan:** F1, F5, F7, F12, F16, hitungan langkah, ukuran ruang jawaban, temuan aksesibilitas.

**Asumsi, perlu dicek dengan pemilik:**
- Mode utama hanya wawancara kerja; enam mode lain jarang dipakai.
- Jawaban otomatis lebih disukai daripada menekan shortcut.
- Pemilik berbagi layar saat wawancara, sehingga proteksi overlay penting.
- Pemilik hanya punya satu monitor, dengan overlay menutupi jendela rapat.
- Membaca jawaban sambil bicara membutuhkan kalimat pendek atau poin.
- Terjemahan ke Indonesia memang diinginkan (F14).

**Cek singkat yang disarankan** (dijalankan pemilik sendiri karena mengeluarkan suara): satu wawancara tiruan 10 menit dengan jawaban otomatis, di ukuran overlay bawaan, sambil berbagi layar. Catat: kapan ragu aplikasi bekerja, berapa jawaban tertimpa sebelum selesai dibaca, dan apakah overlay terlihat oleh penonton.
