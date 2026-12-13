# Arah merek RYA (13 Des 2026)

Dasar: riset `00-riset-inspirasi.md`, tangkapan layar (data contoh), `docs/redesign/`, `src/styles/tokens.css`. Belum ada uji pengguna. Nama, logo, domain, dan merek dagang **belum dicek**.

## Posisi

> Untuk orang yang diwawancara atau rapat dalam bahasa kedua, RYA adalah pendamping di sudut layar Mac yang menyodorkan kalimat pertama dari bahan mereka sendiri, supaya mereka bisa mulai bicara dengan tenang.

## Kepribadian

| Sifat | Artinya | Bukan |
|---|---|---|
| Tenang | Satu hal per layar, tanpa tanda seru, tanpa gerak yang menarik mata | Waspada, serba berkedip |
| Ringkas | Kalimat yang terbaca dalam sekali lirik | Menjelaskan panjang saat sesi berjalan |
| Jujur | Menyebut yang belum teruji ("proteksi aktif", bukan "tidak terlihat") | Menjanjikan "tak terdeteksi" |
| Tahu tempat | Pengguna yang bicara, RYA di pinggir | Maskot, "copilot" yang mengambil alih |

Keadaan sekarang: identitas hanya tulisan "RYA". Ikon app (biru dongker bergradien, cincin hijau, tiga bar) tidak memakai satu pun warna antarmuka, jadi ikon harus diganti apa pun opsi yang dipilih.

## Opsi 1: "Naskah" (lanjutan arah sekarang)

- **Nama:** `RYA` kapital, serif semibold, jarak huruf +0,02em.
- **Bentuk khas:** garis pembuka, yaitu satu batang tebal panjang di atas satu batang tipis pendek (kalimat pertama, lalu sisanya). Ikon: dua batang krem di kotak cokelat. Menu bar: dua batang yang sama.
- **Risiko:** di 16 px mirip ikon menu atau dokumen.
- **Huruf:** New York (jawaban, judul) + SF Pro (kontrol). Wordmark: Source Serif 4 (OFL), dijadikan path.

| Token | Gelap | Terang |
|---|---|---|
| bg / surface | #181512 / #211d19 | #faf6ee / #fffdf8 |
| teks / redup | #f3ede3 / #c9bfb1 | #231e18 / #5c5347 |
| aksen | #9bbcf7 | #2f5aa8 |
| primer / di atas primer | #f0e6d4 / #1b1712 | #2b2520 / #fbf5e9 |
| batas kontrol | #827769 | #8a7f6f |

## Opsi 2: "Koma" (disarankan)

Koma adalah tempat mengambil napas sebelum melanjutkan. Itu momen yang diisi RYA.

- **Nama:** `rya,` huruf kecil, koma sebagai bagian wordmark dan berwarna aksen. Di teks biasa tetap ditulis "RYA".
- **Bentuk khas:** satu koma gemuk (titik bulat dengan ekor melengkung ke kiri bawah). Ikon app: koma putih di bidang ultramarine #3446c0, tanpa gradien. Menu bar: template monokrom 18 pt, koma setinggi 14 pt; saat sesi berjalan ditambah titik kecil di kanan.
- **Di antarmuka:** penanda di depan "Mulai dengan", keadaan menunggu, keadaan kosong Riwayat. Tidak dipakai sebagai hiasan lain.
- **Risiko:** tanda baca sebagai logo cukup umum; kemiripan dengan merek lain belum dicek.
- **Huruf:** SF Pro (kontrol, isi jawaban) + New York (hanya kalimat pembuka dan judul halaman). Wordmark: Bricolage Grotesque (OFL), dijadikan path.

| Token | Gelap | Terang |
|---|---|---|
| bg / surface | #141518 / #1d1f24 | #f5f5f2 / #ffffff |
| teks / redup | #f1f2f4 / #b4b8c1 | #18191d / #50535c |
| aksen = primer | #9aaaff | #3446c0 |
| di atas primer | #10132e | #ffffff |
| batas kontrol / garis | #70757f / #2e3138 | #7c808a / #e0e0db |
| ok / peringatan / bahaya | #8fd39a / #efc06a / #ff9d94 | #2c6a37 / #855400 / #b3261e |

## Opsi 3: "Sinyal"

- **Nama:** `RYA` dalam monospace, spasi lebar.
- **Bentuk khas:** titik, garis, titik (huruf R dalam kode Morse). Saat mendengarkan, garis tengahnya mengikuti level suara. Ikon: tanda limau di bidang hijau gelap.
- **Risiko:** di ukuran kecil bisa terbaca sebagai menu "lainnya" (tiga titik); limau dekat dengan hijau "ok", jadi "ok" digeser ke teal (#7fd8b0 / #146c52). Karakternya lebih mirip alat teknis daripada pendamping bicara.
- **Huruf:** Avenir Next (isi) + SF Mono (waktu, status). Wordmark: IBM Plex Mono (OFL).

| Token | Gelap | Terang |
|---|---|---|
| bg / surface | #101715 / #18211e | #f2f5f1 / #ffffff |
| teks / redup | #e9f2ed / #a9bcb3 | #13201a / #47584e |
| aksen = primer | #cbe86b | #46660f |
| di atas primer | #161d05 | #ffffff |
| batas kontrol | #65776f | #728279 |

Catatan huruf: SF dan New York dipakai lewat font sistem di dalam app saja. Sepengetahuan saya lisensi Apple tidak mengizinkannya untuk logo (teks lisensi belum saya periksa), karena itu wordmark memakai font OFL.

## Kontras (dihitung dengan rumus WCAG dari hex, belum diukur di layar)

| Pasangan | 1 gelap / terang | 2 gelap / terang | 3 gelap / terang |
|---|---|---|---|
| teks di bg | 15,6 / 15,3 | 16,3 / 16,1 | 15,9 / 15,3 |
| redup di bg | 10,0 / 7,0 | 9,2 / 7,0 | 9,1 / 6,9 |
| aksen di bg | 9,5 / 6,2 | 8,3 / 6,9 | 13,2 / 6,0 |
| teks di tombol primer | 14,4 / 13,9 | 8,3 / 7,5 | 12,6 / 6,6 |
| teks redup di overlay 96%, latar terburuk | 9,1 / 6,4 | 8,4 / 6,4 | 8,3 / 6,3 |
| batas kontrol di bg (minimal 3) | 4,1 / 3,6 | 3,9 / 3,6 | 3,8 / 3,7 |

Latar terburuk: putih di bawah overlay gelap, hitam di bawah overlay terang. Semua pasangan lolos AA.

## Suara (4-5 contoh per opsi, ID lalu EN)

| Situasi | 1 Naskah (hangat) | 2 Koma (tenang, langsung) | 3 Sinyal (laporan status) |
|---|---|---|---|
| Siap | Siap. Mulai kapan saja. / Ready when you are. | Siap, tinggal mulai. / All set, start when ready. | Semua siap. / All systems ready. |
| Menunggu jawaban | Sebentar, sedang disusun. / One moment, drafting. | Tarik napas, kalimatnya menyusul. / Take a breath, your line is coming. | Menyusun jawaban, 3 dtk. / Drafting, 3 s. |
| Belum ada pertanyaan | Belum ada yang ditanyakan. / Nothing asked yet. | Saya mendengarkan. Belum ada pertanyaan. / Listening. No question yet. | Mendengarkan. Pertanyaan: 0. / Listening. Questions: 0. |
| Izin kurang | Satu izin lagi sebelum mulai. / One more permission to go. | RYA belum bisa mendengar pewawancara. Buka izinnya. / RYA can't hear the interviewer yet. Allow access. | Audio sistem: tidak diizinkan. / System audio: not allowed. |
| Sesi selesai | Selesai. Catatannya ada di Riwayat. / Done. Your notes are in History. | Selesai. Lihat lagi kapan saja di Riwayat. / Done. Review it in History anytime. | Sesi tersimpan, 24 menit. / Session saved, 24 min. |

## Rekomendasi: opsi 2 "Koma"

1. Mengisi kekurangan yang dicatat riset: satu warna berani dan satu bentuk khas yang diulang.
2. Koma adalah bentuk pejal tunggal, sehingga paling mungkin tetap terbaca di 16 px (belum dirender).
3. Maknanya cocok untuk wawancara maupun rapat, dan tidak bernada "curang" atau "mata-mata".
4. Abu grafit netral mengikuti temuan riset dan memisahkan status dari suasana; serif pembuka dari "Naskah" tetap dipertahankan.
5. Biaya sedang: nilai di `tokens.css`, mode terang (belum ada), ikon, dan teks. Struktur layar tidak berubah.

Yang dikorbankan: kehangatan cokelat-krem. Jika itu lebih penting bagi Anda, pilih opsi 1 dan cukup ganti ikonnya.

## Aturan penjaga merek

- **Klaim:** jangan tulis "tak terlihat", "tak terdeteksi", atau "stealth". Uji aplikasi rapat di `docs/PHASE_0_SPIKES.md` masih harus manual. Kalimat di README ("tersembunyi dari screen share") perlu dilunakkan.
- **Menu bar dan Dock:** proteksi konten hanya berlaku pada jendela RYA. Ikon yang khas di menu bar atau Dock bisa terlihat saat seluruh layar dibagikan, jadi ikon menu bar sebaiknya opsional dan hal ini diberitahukan di app. App saat ini belum punya ikon menu bar (fitur baru).
- **Etika:** jawaban bersandar pada CV dan bahan pengguna; app mengingatkan bahwa sebagian wawancara melarang bantuan AI dan merekam orang lain bisa memerlukan persetujuan.
- **Konsistensi:** warna hanya dari token; satu aksen; status selalu disertai teks atau ikon; semua teks baru ada di `id.json` dan `en.json`, memakai "Anda".
- **Pemantauan:** tiap rilis, cari hex di luar `tokens.css`, tinjau teks baru terhadap tabel sifat, dan cek ikon di 16, 32, dan 1024 px.
- **Perlindungan (sebelum rilis publik):** cek "RYA" dan tanda koma di PDKI (DJKI), USPTO, App Store, domain, dan GitHub. "Interview Assistant" bersifat deskriptif, jadi yang layak dilindungi hanya "RYA" dan logonya.

## Perlu diputuskan

1. Opsi 1, 2, atau 3.
2. Nama tampil: tetap "RYA Interview Assistant" atau cukup "RYA" (app juga dipakai untuk rapat).
3. Apakah ikon menu bar memang diinginkan.
