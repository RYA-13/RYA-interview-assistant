# Riset inspirasi (13 Des 2026)

Sumber dibuka lewat ego-browser. Ini pengamatan visual dari halaman depan dan beberapa halaman dalam, bukan audit menyeluruh.

## Per situs

| Situs | Yang terlihat | Relevansi untuk RYA |
|---|---|---|
| curated.design (filter Desktop Apps, 104 situs) | Kartu besar, latar gelap netral, filter berbentuk pil, satu kolom cari dengan pintasan ⌘K. Banyak aplikasi Mac memakai serif untuk judul. | Pola pil filter dan ⌘K cocok untuk pemilih jenis sesi dan aksi cepat. |
| landing.love | Judul besar, rekaman video halaman penuh, sedikit teks. | Gerak dipakai untuk menjelaskan alur, bukan hiasan. Relevansinya kecil untuk UI aplikasi. |
| saaspo.com (termasuk Dark Mode) | Gelap abu netral (bukan cokelat), border 1px tipis, permukaan bertingkat, satu CTA putih solid. | Hierarki lewat lapisan permukaan dan satu tombol utama. |
| navbar.gallery (Side Bar, 52 contoh) | Sidebar ringkas berteks kecil di aplikasi alat kerja. | Alternatif untuk tab atas: sidebar ala Mac (Sesi, Persiapan, Riwayat, Pengaturan). |
| cta.gallery | Satu aksi dominan per blok, teks tombol berupa kata kerja spesifik. | "Mulai sesi" tetap satu-satunya tombol solid. |
| appmotion.design | Situs mati ("Site Not Found"). Tidak ada bahan. | — |
| mobbin.com (iOS terbaru) | Kategori sebagai daftar teks; layar aplikasi banyak ruang kosong, kontrol bawah. | Alur "setup → siap → live" sebagai pola flow. |
| rebrand.gallery (Shots) | Identitas kuat lewat satu warna berani dan satu bentuk khas yang diulang. | RYA belum punya warna atau bentuk khas; hanya tulisan "RYA". |
| hugeicons.com | Ikon rounded stroke, set gratis tersedia. | Kandidat set ikon konsisten (sekarang lucide-react atau setara; cek package.json). |
| component.gallery | Segmented control (28 contoh), empty state (16), alert/banner (108). Empty state yang baik punya satu kalimat dan satu aksi. | Acuan untuk status kosong Riwayat, banner blocker, pemilih segmented. |

## Aplikasi Mac pembanding

- **Raycast**: panel melayang gelap, baris daftar padat, keycap untuk pintasan, menu tarik kecil. Acuan terdekat untuk overlay.
- **Granola**: catatan rapat tanpa bot. Latar krem, serif besar, aksen hijau zaitun; jendela produk tampak seperti kertas catatan. Nada tenang, "bukan alat rekam".
- **Superwhisper**: gradien biru-ungu malam, satu kalimat janji ("Just speak. Write faster."), sangat sedikit UI.

## Keadaan RYA sekarang (arah A "Naskah")

Gelap hangat cokelat, serif untuk naskah jawaban, tab atas, satu tombol utama krem, overlay 480x460. Dipotret dengan data contoh dan IPC tiruan (tangkapan layarnya tidak disimpan di repo).

Token warna: `src/styles/tokens.css`. Rancangan sebelumnya: `docs/redesign/`.

Kelemahan yang terlihat: jendela utama banyak ruang kosong di bawah; identitas tipis; tampilan sesi berjalan mirip tabel diagnostik; pengaturan panjang satu kolom tanpa navigasi bagian.
