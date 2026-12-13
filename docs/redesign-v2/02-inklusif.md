# Tinjauan inklusi bahasa visual RYA (13 Des 2026)

Label: **[V]** = terverifikasi dari kode, token, hitungan, atau tangkapan layar (data contoh, IPC tiruan). **[I]** = inferensi.
Metode: kontras WCAG 2.x dari hex `tokens.css`; buta warna disimulasikan (Machado 2009, tingkat penuh), jarak warna ΔE2000.
Belum diuji dengan pengguna, VoiceOver, atau perangkat asli.

## Temuan, urut keparahan

### Tinggi

1. **Status bisa hanya warna.** [V] Saat `sessionStatus.error` ada, titik overlay menjadi merah tetapi labelnya tetap "Mendengarkan" atau "Menulis" (`OverlayApp.tsx` 250-299). Simulasi deuteranopia: ok vs bad ΔE 46 turun ke **2,9** (praktis sama); ok vs warn 11; warn vs bad 9. Ketiganya juga hampir sama terang (1,0-1,2:1). Teks galat tampil di bawahnya, tetapi 12px, tanpa ikon, hanya berlatar tipis.
2. **Teks sulit diperbesar (low vision).** [V] Hanya teks jawaban yang bisa diatur, dan mentok di 19px. Pertanyaan 13px, label status dan galat 12px, transkrip 14px, kalimat pengisi 17px: semua tetap.
3. **Bahasa dokumen selalu `id`.** [V] `index.html` memakai `lang="id"`, tidak ada kode yang mengubahnya, dan teks jawaban tidak diberi `lang`. [I] VoiceOver akan membaca jawaban dan UI Inggris dengan lafal Indonesia.
4. **Galat mentah berbahasa Inggris saat tertekan.** [V] Galat sesi tampil apa adanya di overlay (mis. "The interviewer audio stopped transcribing..."); banner jendela utama hanya menambah "Terjadi kesalahan:". Pemetaan sebab di `errorCopy.ts` baru dipakai untuk galat jawaban.

### Sedang

5. **Tidak ada aturan bahasa sederhana untuk jawaban.** [V] `prompt.rs` meminta bahasa lisan alami, tanpa batas panjang kalimat atau larangan idiom. [I] Penutur non-asli bisa tersandung saat mengucapkannya.
6. **Meter nyaris tak terlihat saat sunyi.** [V] Batang mati `raised` di atas `bg` = 1,21:1. Pengguna bisa mengira meter tidak ada.
7. **Preferensi sistem diabaikan.** [V] Hanya `prefers-reduced-motion` yang dihormati; tidak ada `prefers-contrast` atau pengurangan transparansi. Tombol "lanjut" tetap menggulir halus lewat JS.
8. **Semantik kurang.** [V] Tombol proteksi tanpa `aria-pressed`; keadaan "terlindungi" hanya tampak sebagai ikon perisai (teksnya `sr-only`); `errorMessage` di overlay tanpa `role="alert"`.
9. **Keterbacaan saat jendela dilebarkan.** [V] Teks jawaban tanpa lebar maksimum. Transkrip sementara memakai miring, yang lebih berat untuk sebagian pembaca disleksia.

### Rendah

10. **Label pendek Indonesia jauh lebih panjang.** [V] Total hanya 1,03x Inggris, tetapi Hide/Sembunyikan 2,75x, Show/Tampilkan 2,25x, Auto/Otomatis 2x. Label status dan "Pertanyaan baru" memakai `truncate`. [I] Pada lebar minimum 360px, header overlay rawan terpotong.
11. **Istilah campur.** [V] "share layar", "shortcut", "provider", "overlay", "Token pertama"; keadaan "On" ditulis "Nyala" dan "Aktif".
12. **Tooltip sebagai satu-satunya penjelas ikon** di header overlay. [I] Jendela yang tidak fokus mungkin tidak menampilkannya, dan ikon tembus klik tidak dikenal umum.

## Yang sudah baik, pertahankan

- [V] Semua pasangan teks lolos AA: terendah 4,9:1 (subtle di latar bertinta), ink 11-16:1. Overlay di atas layar putih pun subtle 6,4:1. Batas kontrol `strong` 3,4-4,2:1.
- [V] Kalimat pembuka besar dan tebal, paragraf 2 kalimat, rata kiri, gulir mulai dari atas, pertanyaan ikut tampil.
- [V] Pertanyaan baru tidak langsung mengganti jawaban yang sedang dibaca (ada tombol "Lihat"). [I] Sangat membantu di bawah tekanan.
- [V] Mode "TERLIHAT" memakai empat isyarat: teks, huruf besar, ikon berbeda, bingkai.
- [V] Status di Izin, Koneksi, dan Proteksi selalu berteks; pilihan memakai radio asli; tombol ikon berlabel aksesibel.

## Aturan untuk redesain

### Warna dan status
- Setiap status = **teks + bentuk/ikon + warna**. Bentuk: lingkaran penuh (mendengarkan), tiga titik atau kursor (menulis), cincin kosong (siaga), segitiga (masalah), centang (siap).
- Masalah apa pun mengganti label status menjadi "Bermasalah", bukan hanya warnanya.
- Jangan bedakan dua keadaan hanya dengan ok/warn/bad atau dengan denyut (denyut hilang pada reduced motion).
- Banner galat dan peringatan selalu punya ikon dan kalimat pertama yang menyebut jenisnya.
- Ambang: teks jawaban >= 7:1, teks lain >= 4,5:1, ikon/batas/meter >= 3:1. Uji ulang tiap token baru, termasuk overlay di atas putih.
- Aksen identitas baru tidak boleh menyerupai warna status, dan harus lolos simulasi deutan, protan, tritan ([V] pada tritanopia ok vs accent kini hanya ΔE 8,5).

### Membaca di bawah tekanan
- Ukuran jawaban 15/17/19/22/26; pertanyaan, pengisi, status, dan transkrip ikut berskala. Minimum 13px untuk teks yang memengaruhi keputusan.
- Lebar baca maksimum sekitar 65 karakter; tinggi baris >= 1,5; tanpa rata kanan-kiri, tanpa miring untuk kalimat panjang, tanpa huruf kapital penuh selain satu kata peringatan.
- Sediakan pilihan huruf sans untuk jawaban (serif tetap bawaan). Jangan menjanjikan "font disleksia".
- Teks tidak bergeser sendiri saat dibaca; tidak ada animasi per kata; penghitung detik tidak boleh lebih menonjol dari kalimat pengisi.
- Setel `lang` pada `<html>` mengikuti UI, dan `lang` pada jawaban, pengisi, pertanyaan, transkrip mengikuti bahasa isi. Mode Otomatis tidak boleh diasumsikan Inggris.

### Bahasa
- Opsi "Bahasa sederhana" (disarankan menyala untuk jawaban Inggris): kalimat <= 15 kata, kata umum, tanpa idiom, satu gagasan per kalimat. Jangan mengoreksi atau menilai aksen pengguna.
- Galat: apa yang terjadi, apa yang dilakukan, lalu detail teknis terpisah. Terjemahkan di UI, bukan di ingatan pengguna.
- Buat glosarium id/en; satu istilah per konsep ("bagikan layar", "pintasan", "Aktif/Mati"). Nama produk dan "API key" boleh tetap.
- Rancang dengan string Indonesia dulu. Uji di 360px, ukuran teks terbesar, dan kedua bahasa. Informasi penting membungkus baris, tidak dipotong; tombol tidak berlebar tetap.

### Ikonografi
- Satu set garis (lucide sudah dipakai; ganti set hanya jika ada alasan). Ikon tidak berdiri sendiri untuk aksi berisiko: proteksi dan tembus klik diberi teks atau keadaan terlihat.
- Target klik >= 28px, minimum 24px. `aria-pressed` untuk semua tombol dua keadaan.
- Hindari ikon gestur tangan, simbol agama, bendera sebagai penanda bahasa, topi/masker/mata-mata, piala dan roket.

### Metafora dan nada
- Hindari: menyamar, "stealth", ninja, hack, "contekan", senjata, perang, berburu, idiom olahraga ("nail it", "home run"), dan "kalahkan pewawancara".
- Pakai bahasa kerja yang netral: siap, mendengarkan, menyusun, naskah, catatan.
- Jangan menjanjikan "tak terdeteksi"; pertahankan ajakan menguji proteksi.

## Ilustrasi, onboarding, dan pemasaran

- Bawaan: **tanpa orang**. Pakai UI asli dengan data contoh fiktif. Orang hanya jika menjelaskan sesuatu yang UI tidak bisa.
- Pelamar adalah pelaku yang cakap: ia berbicara dan memutuskan, bukan panik lalu "diselamatkan" AI.
- Jangan memetakan peran ke identitas (mis. pewawancara selalu pria kulit putih, pelamar Indonesia selalu junior). Variasikan usia, gender, warna kulit, bentuk tubuh, dan disabilitas **antar peran** di seluruh rangkaian, bukan satu "gambar beragam".
- Latar nyata dan beragam: kamar kos, ruang keluarga bersama, meja makan, warnet atau coworking di berbagai kota. Bukan hanya kantor kaca atau loft Barat.
- Indonesia tidak satu rupa. Hijab, batik, atau ciri daerah adalah bagian orangnya, bukan penanda hiasan; jangan taruh candi, wayang, atau Monas untuk berkata "Indonesia".
- Alat bantu (kursi roda, alat dengar, pembaca layar) digambar akurat, dipakai wajar, dan bukan pokok cerita.
- Gambar generatif: wajah dan tubuh dalam satu kelompok harus berbeda; pencahayaan menjaga detail semua warna kulit; layar, papan, dan poster kosong lalu diisi UI asli (tanpa teks atau logo karangan).
- Tanpa testimoni, wajah, atau nama karangan yang tampil seperti asli; tanpa logo perusahaan nyata; orang nyata hanya dengan izin tertulis.

Daftar periksa sebelum terbit: (1) anggota komunitas yang digambarkan sudah melihat dan setuju terasa wajar; (2) tidak ada wajah kembar; (3) tangan, mata, dan alat bantu benar secara fisik; (4) tidak ada teks atau simbol ngawur; (5) peran dan kuasa tidak mengikuti stereotip; (6) latar masuk akal secara geografis; (7) ada teks alternatif id dan en.

## Uji yang masih perlu dilakukan

VoiceOver dua bahasa; filter buta warna macOS; layar 360x280 dengan teks terbesar; 5 orang penutur non-asli (termasuk low vision atau disleksia) membaca jawaban sambil berbicara.
