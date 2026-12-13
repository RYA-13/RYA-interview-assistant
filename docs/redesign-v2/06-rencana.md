# Rencana redesign putaran 2 (13 Des 2026)

Status: arah **C "Sinyal"** dipilih dan sudah diimplementasikan di branch `redesign/sinyal`. Overlay boleh mengakhiri sesi (dengan konfirmasi), dan "Pendek" serta "Poin" masuk lingkup. Ikon menu bar belum dibuat.

Bahan: [riset](00-riset-inspirasi.md), [merek](01-brand.md), [inklusif](02-inklusif.md), [persona](03-persona.md), [mockup](04-mockup.html), [spesifikasi](05-spesifikasi-visual.md). Persona adalah simulasi, belum diuji dengan pengguna.

## Tahap 0: perbaikan yang tidak bergantung pada arah

1. **Izin Perekaman Layar.** `permissions::current_status` hanya preflight; permintaan izin baru dilakukan saat sesi dimulai, sedangkan "Mulai sesi" terkunci selama izin belum ada. Di Mac bersih, RYA bisa tidak muncul di daftar Pengaturan Sistem. Tambahkan tombol yang memanggil permintaan izin dari kartu izin. (Terbaca dari kode, belum direproduksi.)
2. Titik status overlay menjadi merah saat galat, tetapi labelnya tetap "Mendengarkan". Ganti label menjadi "Bermasalah".
3. Galat sesi di overlay masih bahasa Inggris mentah.

## Tahap 1: fondasi arah terpilih
Token (termasuk mode terang), komponen status, navigasi.

## Tahap 2: overlay
Susunan baru, timer, meter dua suara, ukuran teks.

## Tahap 3: jendela utama
Home, sesi berjalan, riwayat, pengaturan.

## Tahap 4: merek
Ikon app dan menu bar, wordmark, teks antarmuka. Nama dan bentuk belum dicek terhadap merek lain.

## Keputusan yang diperlukan
- Arah: A "Naskah", B "Koma" (disarankan), atau C "Sinyal".
- Bolehkah overlay mengakhiri sesi? Sekarang sengaja dilarang oleh izin dan diuji di `src-tauri/src/lib.rs`.
- Apakah "Lebih pendek" dan "Poin" di tengah sesi masuk lingkup (perlu perubahan Rust).
