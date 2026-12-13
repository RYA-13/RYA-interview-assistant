# Spesifikasi visual, putaran 2 (13 Des 2026)

Gambar: [`04-mockup.html`](04-mockup.html) (data contoh; kotak "Tandai fungsi baru" menandai yang belum ada). Diperiksa dengan render WebKit di luar layar pada lebar 1100px; **app tidak dijalankan, belum diuji dengan pengguna.** Usaha: S = sampai 2 hari, M = 3 sampai 6 hari, L = lebih dari seminggu (perkiraan kasar).

## Berlaku untuk ketiga arah

| Perubahan | File | Catatan |
|---|---|---|
| Status = teks + bentuk + warna (bulat, tiga titik, cincin, segitiga, centang); galat mengganti label menjadi "Bermasalah" | `overlay/OverlayApp.tsx`, komponen baru `ui/Status.tsx` | Titik berdenyut tidak lagi jadi pembeda |
| Galat sesi berbahasa Indonesia, detail terpisah | `utils/errorCopy.ts`, `OverlayApp.tsx`, `i18n/locales/*` | Sekarang hanya galat jawaban yang dipetakan |
| Timer dan meter dua suara di overlay | `OverlayApp.tsx`, pindahkan `useElapsed`/`useLevels` dari `app/LivePanel.tsx` | Data dan event sudah sampai ke overlay |
| **Akhiri sesi dari overlay** (dengan konfirmasi) | `OverlayApp.tsx`, `src-tauri/capabilities/overlay.json`, tes di `src-tauri/src/lib.rs` | Tes `the_overlay_only_gets_read_and_answer_commands` sengaja melarangnya. **Perlu keputusan Anda** |
| Lebih pendek / Poin di tengah sesi | `src-tauri/src/answer/`, `bindings.ts`, overlay | `start_answer` hanya menerima `retry`; perlu parameter baru |
| Overlay bawaan tengah atas | `src-tauri/src/windows/mod.rs` dan tesnya | Sekarang kanan atas |
| Mode terang | `styles/tokens.css` (`prefers-color-scheme`), `color-scheme` | Belum ada sama sekali |
| Ukuran teks 15/17/19/22/26 yang ikut mengatur pertanyaan dan status; `lang` pada jawaban | `overlay/useAnswerContext.ts`, `AnswerView.tsx`, `SettingsView.tsx` | Dari tinjauan inklusi; di mockup digambar ukuran 17 |
| Satu istilah: "Aktif/Mati", "berbagi layar", "pintasan"; "Akhiri sesi…" | `i18n/locales/id.json`, `en.json` | "Mereka" menggantikan "Pewawancara" pada meter sempit |

**Tetap dipertahankan di overlay** (tidak semuanya digambar): tombol Transkrip, Sebelumnya/Terbaru, pemberitahuan pertanyaan baru, Batal saat menulis, keadaan tembus klik (header diganti pintasan keluar), "TERLIHAT di share layar" dengan bingkai peringatan, izin belum aktif.

**Ukuran minimum overlay 360x280:** label meter hilang, sakelar berlabel pindah ke menu "Lainnya", status dan Akhiri tetap tampak. Belum digambar.

**Temuan yang membatasi desain:** hanya overlay yang diproteksi dari tangkapan layar; jendela utama tidak. Karena itu tampilan live di B dan C tidak memuat teks percakapan, dan A menyembunyikannya secara bawaan.

## A. "Naskah": setiap sesi adalah satu naskah

**Ide.** Tanpa tab. Sesi berikutnya dan riwayat berada di satu daftar; halaman kanan adalah isinya.

**Token (terang / gelap).** bg `#faf6ee`/`#181512`; surface `#fffdf8`/`#211d19`; teks `#231e18`/`#f3ede3`; redup `#5c5347`/`#c9bfb1`; aksen `#2f5aa8`/`#9bbcf7`; primer `#2b2520`/`#f0e6d4`; batas `#8a7f6f`/`#827769`. New York (judul, jawaban), SF Pro (kontrol). Tanda: garis pembuka.

**Tata letak.** Daftar 232px + halaman (kolom isi 460px + catatan tepi). Pengaturan jadi lembar (⌘,). Overlay: status dan Akhiri di atas, baris sakelar berlabel, naskah, baris aksi.

**Per file.**
- `app/MainApp.tsx`: tab diganti daftar; `HistoryView.tsx` dipecah menjadi daftar + halaman sesi.
- `app/Home.tsx` + `Preparation.tsx`: digabung; kata di kalimat membuka popover.
- `app/LivePanel.tsx`: linimasa dari `answerStateEvent`, sakelar tampilkan teks.
- `app/SettingsView.tsx`: lembar/dialog. `styles/tokens.css`: mode terang.
- `overlay/OverlayApp.tsx`, `AnswerView.tsx`: susunan baru.

**Usaha: L.** **Risiko:** popover di dalam kalimat perlu kerja aksesibilitas; pengguna baru bisa tidak sadar kata bergaris bisa diklik; riwayat panjang menenggelamkan sesi berikutnya; linimasa hilang bila jendela dimuat ulang (belum disimpan); kehangatan sekarang dipertahankan, jadi perubahan merek paling kecil.

## B. "Koma": aplikasi Mac dengan sidebar (disarankan)

**Ide.** Navigasi Mac yang sudah dikenal, Home yang bisa diubah di tempat, overlay sebagai satu kartu kalimat.

**Token (gelap / terang).** bg `#141518`/`#f5f5f2`; surface `#1d1f24`/`#ffffff`; teks `#f1f2f4`/`#18191d`; redup `#b4b8c1`/`#50535c`; aksen dan primer `#9aaaff`/`#3446c0`; di atas primer `#10132e`/`#ffffff`; batas `#70757f`/`#7c808a`; ok `#8fd39a`/`#2c6a37`; peringatan `#efc06a`/`#855400`; bahaya `#ff9d94`/`#b3261e`. SF Pro; New York hanya judul dan kalimat pembuka. Tanda: koma.

**Tata letak.** Sidebar 208px (Sesi, Persiapan, Latihan, Riwayat, Pengaturan; ⌘1-4 dan ⌘,) + kolom 600px. Overlay: header status, jawaban, dua baris perintah (panjang dan Jawab; proteksi, otomatis, transkrip, tembus klik, sembunyikan).

**Per file.**
- `styles/tokens.css`: nilai baru + mode terang.
- `app/MainApp.tsx`: header tab menjadi komponen baru `app/Sidebar.tsx`; `prep` dan `practice` jadi tujuan; pintasan.
- `app/Home.tsx`: formulir dari `sessionDraft`, kisi kesiapan. `ui/View.tsx`: lebar 600.
- `app/LivePanel.tsx`: status besar, dua meter, sakelar tembus klik; `ui/Meter.tsx`: varian besar.
- `app/SettingsView.tsx`, `HistoryView.tsx`: hanya gaya.
- `overlay/OverlayApp.tsx`, `AnswerView.tsx`: susunan baru.
- `src-tauri/tauri.conf.json` (`titleBarStyle: Overlay`), `capabilities/main.json` (`core:window:allow-start-dragging`).
- Ikon app dan wordmark baru (path dari Bricolage Grotesque; di mockup masih pengganti).

**Usaha: M** (tanpa Lebih pendek/Poin dan ikon). **Risiko:** formulir di Home menduplikasi Persiapan, jadi harus memakai komponen yang sama; dua baris perintah mengurangi ruang jawaban pada jendela kecil; koma sebagai merek belum dicek kemiripannya.

## C. "Sinyal": satu konsol

**Ide.** Satu layar. Jalur dari mikrofon sampai overlay menunjukkan bagian yang putus. Riwayat dan Pengaturan berupa laci, perintah lewat ⌘K.

**Token (gelap / terang).** bg `#101715`/`#f2f5f1`; surface `#18211e`/`#ffffff`; teks `#e9f2ed`/`#13201a`; redup `#a9bcb3`/`#47584e`; aksen `#cbe86b`/`#46660f`; ok `#7fd8b0`/`#146c52`; batas `#65776f`/`#728279`. Avenir Next; SF Mono untuk waktu. Tanda: titik-garis-titik. Batas di atas `raised` gelap hanya 2,9:1; naikkan sedikit sebelum dipakai.

**Tata letak.** Toolbar 52px, kanvas + inspektur 296px. Overlay: status di atas, rel tombol 66px di kiri, jawaban berpoin, sakelar di bawah.

**Per file.**
- `app/MainApp.tsx`: toolbar, laci, palet perintah (komponen baru).
- `app/Home.tsx`: jalur sinyal + inspektur; `useReadiness.ts` perlu status per simpul (mikrofon terpisah dari layar).
- `app/LivePanel.tsx`: grafik level 30 detik dan catatan waktu (baru).
- `app/HistoryView.tsx`, `SettingsView.tsx`: harus muat di laci.
- `overlay/OverlayApp.tsx`, `AnswerView.tsx`: rel dan poin; kata kunci tebal butuh aturan di `src-tauri/src/answer/prompt.rs`.

**Usaha: L.** **Risiko:** terasa seperti alat teknis (persona Dinda); Pengaturan yang panjang sempit di laci; rel memakan lebar jawaban; poin lebih sulit diucapkan sebagai kalimat; limau dekat dengan warna "ok".

## Rekomendasi: B, "Koma"

1. Menjawab keluhan riset (identitas tipis, ruang kosong, Pengaturan tanpa navigasi) dengan pola Mac yang umum.
2. Usaha paling kecil dari tiga arah, dan logika yang ada (`sessionDraft`, `useReadiness`, hook overlay) dipakai ulang.
3. Overlay-nya paling ringkas untuk dilirik: satu status, satu kalimat besar, satu tombol utama.

Cadangan dari arah C: jalur sinyal bisa dipakai saat ada penghalang, bila uji pengguna menunjukkan daftar kesiapan membingungkan.

**Urutan kerja:** (1) token, mode terang, status dan galat; (2) overlay: timer, meter, posisi, lalu Akhiri setelah diputuskan; (3) sidebar dan Home; (4) Lebih pendek/Poin.

**Belum tercakup:** onboarding pertama, tombol "Izinkan" yang memanggil prompt macOS, cek audio yang lebih tegas, linimasa dan ekspor Riwayat (persona nomor 1, 2, 5, 10). Nomor 1 tetap harus diuji di Mac bersih.

## Perlu diputuskan

1. Arah A, B, atau C.
2. Bolehkah overlay mengakhiri sesi (melonggarkan batas izin yang sekarang diuji)?
3. Lebih pendek/Poin masuk putaran ini atau berikutnya?
