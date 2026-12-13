# Spesifikasi visual: arah A "Naskah"

Mockup: `03-mockup.html`. Struktur layar, ukuran, dan perilaku mengikuti `02-architecture.md`, kecuali yang tercantum di bagian "Beda dari arsitektur".

Arah: kartu catatan untuk orang yang sedang bicara. Hangat dan tenang, kalimat pertama paling menonjol, sisanya mengalir seperti naskah.

## Token

| Token | A Naskah | B Instrumen |
|---|---|---|
| `--color-bg` | #181512 | #101214 |
| `--color-surface` | #211d19 | #171a1d |
| `--color-surface-raised` | #2b2621 | #202428 |
| `--color-hover` | #342e28 | #282d32 |
| `--color-text` | #f3ede3 | #eceef0 |
| `--color-text-muted` | #c9bfb1 | #b8bfc6 |
| `--color-text-subtle` | #aaa091 | #959da6 |
| `--color-accent` | #9bbcf7 (biru pensil) | #7cc7e8 |
| `--color-success` | #9fd39a | #6fd39b |
| `--color-warning` | #efc06a | #f0bd5c |
| `--color-danger` | #ff9f90 | #ff9d94 |
| `--color-line` | #3b342c | #2e343a |
| `--color-line-strong` | #827769 | #69737e |
| `--color-primary` / `-hover` | #f0e6d4 / #fff8ea (krem) | = aksen / #9bd6f0 |
| `--color-on-primary` | #1b1712 | #08202b |
| `--color-overlay-bg` | bg 96% | bg 96% |
| Radius kontrol / panel / overlay | 8 / 12 / 14 | 6 / 10 / 10 |

Kontras (dihitung dari hex, luminans WCAG; kasus overlay di atas latar putih):

| Pasangan (A) | Terendah |
|---|---|
| text / muted / subtle di bg, surface, raised, overlay | 12,9 / 8,3 / 5,8 |
| accent, success, warning, danger di permukaan yang sama | 7,6 |
| on-primary di primary | 14,4 |
| line-strong (batas kontrol, minimal 3) | 3,4 |
| teks di latar status 12% | 11,0 (teks), 7,0 (muted) |

B: terendah 5,7 untuk teks, 3,2 untuk batas kontrol.

## Tipografi

- Serif: `ui-serif, "New York", "Iowan Old Style", Charter, Georgia, serif`. Dipakai untuk jawaban, judul halaman, judul seksi, nama sumber suara. Di WKWebView jatuh ke New York; pratinjau berbasis Chromium memakai cadangan, jadi bentuk hurufnya sedikit berbeda.
- Sans: `-apple-system, system-ui` untuk semua kontrol dan status. Mono hanya untuk waktu, kbd, detail error.
- Skala UI: 12/16, 13/18, 14/20, 18/30 (lede), h1 28/36, h1 Beranda 40/48. Bobot 400, 500, 600.
- Jawaban overlay: 17/26; kalimat pembuka 21/29 bobot 600 (18/25 di ukuran minimum). Pilihan pengguna 15 / 17 / 19, pembuka selalu +4px.
- B: semuanya sans, jawaban 16/24, pilihan 14 / 16 / 18.

## Spasi, elevasi, gerak

- Basis 4px: 4, 8, 12, 16, 24, 32, 64.
- Datar. Bayangan hanya dialog. Tanpa gradien dan tanpa backdrop-blur.
- Hover 120ms `cubic-bezier(.2,0,0,1)`, hanya warna. Satu titik "live" berdenyut 2,4 dtk; kursor mengetik saat streaming.
- `prefers-reduced-motion`: semua animasi dan transisi mati, termasuk overlay.

## Aturan komponen

- **Tombol:** satu primer per layar (isi krem). Sekunder bergaris `line-strong`. Tenang = tanpa garis. Destruktif = teks danger + konfirmasi inline. Tinggi 30, footer 36, overlay 28.
- **Fokus:** outline 2px aksen, offset 2px, di semua kontrol.
- **Tab atas (A):** 3 tujuan di bilah judul 52px; aktif = garis bawah aksen + teks penuh.
- **Kolom baca (A):** 660px di tengah. Seksi = grid 150px (judul) + isi, dipisah garis 1px, tanpa kartu.
- **Beranda:** judul berubah menurut keadaan ("Tinggal satu hal sebelum mulai." / "Siap. Mulai kapan saja."). Hanya pemblokir yang mendapat panel dan tombol primer; peringatan = satu baris; yang siap = daftar tanpa aksi. Lebih dari satu pemblokir: panel ditumpuk, hanya yang pertama primer.
- **Switch, chip, segmented:** pakai `role="switch"` / `radio`; select asli `<select>` berlabel (di mockup hanya digambar).
- **Header overlay:** 36px; pegangan, status (titik + kata), switch Otomatis, proteksi, tembus klik, sembunyikan. Target 28px. Di ukuran minimum jarak antar elemen jadi 4px.
- **Pertanyaan:** maks 2 baris (1 di minimum), 13px muted, diawali "Ditanya".
- **Jawaban:** kalimat pertama = blok "Mulai dengan" dengan garis pemisah; sisanya dipecah per 2 kalimat (aturan frontend, tanpa perubahan prompt). Posisi gulir tetap di awal; "↓ lanjut" bila terpotong.
- **Menunggu:** pertanyaan diperbesar (19/27), kalimat pengisi, lalu detik berjalan + nama provider + rentang biasa. Tanpa bar progres palsu.
- **Bar aksi:** 44px; "Sebelumnya" kiri; kanan Batal saat menulis, atau Ulangi + Jawab. Di minimum "Sebelumnya" tinggal ikon.
- **Pertanyaan baru:** satu baris di atas bar aksi, latar aksen 12%, tombol "Lihat". Jawaban lama tidak bergerak.
- **Error:** satu slot; ikon + judul serif + sebab dan tempat memperbaiki + detail mono 12px + aksi. Warna tidak pernah jadi satu-satunya penanda.

## Beda dari arsitektur

1. A memakai tab di bilah judul, bukan sidebar 168px, dan kolom 660px, bukan 720px.
2. Beranda A menonjolkan pemblokir, bukan tabel lima baris setara (tabel itu dipakai B).
3. Kalimat pengisi saat menunggu ("That's a good question...") adalah fitur baru, teks tetap di frontend. Perlu persetujuan pemilik.
4. Jawaban 17px (arsitektur 16px) dengan kalimat pembuka 21px; pilihan 15/17/19.
5. Token warna A berbeda; primer krem, bukan aksen.
6. Contoh menunggu memakai Codex, karena menurut teks aplikasi Codex yang mengirim sekaligus; Claude Code bertahap.

## Pre-flight checklist

| Butir | Hasil |
|---|---|
| Tanpa gradien indigo-ungu, hero terpusat, emoji, glassmorphism, tiga kartu setara | Lulus. Satu `linear-gradient` bergaris keras hanya menggambar latar rapat tiruan di mockup |
| Bukan Inter + slate otomatis; radius tidak seragam besar | Lulus |
| Kontras teks 4,5:1, kontrol 3:1 | Lulus, dihitung; belum diukur di layar |
| Kontras huruf display vs UI | Lulus di A (serif + sans). B satu sans + mono: lemah, diterima untuk alat |
| Maks sekitar 2 warna bermakna | Pengecualian: aksen + tiga warna status, status selalu disertai teks atau ikon |
| Maks 3 bobot, teks minimal 12px | Lulus |
| Satu aksen, dipakai hemat | Lulus: fokus, tab aktif, label pembuka, status menulis |
| Fokus dan hover terlihat, target minimal 24px | Lulus menurut CSS |
| Reduced motion; hanya satu jenis loop | Lulus (titik live dan kursor, keduanya indikator status) |
| Satu h1, urutan judul, label input | Lulus di mockup; select belum asli |
| Error tidak lewat warna saja | Lulus |
| Mandiri, tanpa permintaan jaringan, di bawah 200 KB | Lulus (sekitar 55 KB) |
| Uji visual, keyboard, pembaca layar, zoom 200% | **Belum dilakukan.** Mockup tidak dirender; tinggi dan bungkus baris hanya diperkirakan |

Sebelum implementasi: cek di WKWebView apakah New York terbaca nyaman di 17px saat overlay berada di atas jendela rapat, dan apakah 280px tinggi minimum masih cukup.
