# Walkthrough persona (13 Des 2026)

**Ini hipotesis hasil simulasi, bukan data riset pengguna.** Sumbernya tangkapan layar (data contoh, IPC tiruan) dan pembacaan kode. App tidak dijalankan. Tanda **[kode]** berarti perilakunya terlihat di kode; perasaan dan pikiran persona tetap rekaan.

## Persona

| | Dinda, 24 | Bagas, 31 | Maya, 38 |
|---|---|---|---|
| Situasi | Fresh grad, wawancara berbahasa Inggris pertama, besok | Backend engineer, wawancara remote sambil masih bekerja | Account lead, rapat dengan klien asing |
| Teknis | Rendah, tidak tahu apa itu API key | Tinggi | Sedang |
| Sifat | Cemas, butuh dipastikan | Mau cepat, benci basa-basi | Praktis, jarang membuka app |
| Takut | Blank; app tidak mendengar | Ketahuan saat share layar; jawaban lambat | Klien tahu direkam; salah terjemah |
| Berhasil bila | Ada kalimat pembuka yang bisa dibaca | Jalan tanpa disentuh | Paham isi rapat dan bisa menanggapi |

## 1. Buka pertama

Tes lima detik: "apa ini" lemah (hanya tulisan "RYA"), "untuk saya" cukup, "harus apa" jelas bila blocker-nya satu.

- **Dinda** melihat judul "Ada N hal sebelum mulai", panel izin, peringatan CV, dan overlay yang ikut muncul. "Ini dua jendela, yang mana yang saya pakai?" Tidak ada penjelasan bahwa RYA mendengar dua suara dan menulis saran jawaban.
- **Bagas** langsung membaca daftar blocker. "Oke, checklist." Terganggu oleh ruang kosong dan kalimat ringkasan serif yang harus dibaca utuh untuk tahu settingnya.
- **Maya** melihat "Wawancara kerja, dalam bahasa Inggris". "Saya mau rapat klien. Salah app?" Jalan ke mode lain tersembunyi di tautan kecil "Ubah persiapan".

**Ubah:** layar sambutan sekali saja (satu kalimat janji, pilih jenis sesi, lalu daftar setup). Mode dan bahasa jadi kontrol yang bisa diklik langsung di Home. Overlay tidak muncul sebelum setup selesai.

## 2. Setup dan izin

- **Semua persona, risiko tertinggi [kode]:** Perekaman Layar yang belum diberikan dibaca "Belum diizinkan", sehingga "Mulai sesi" mati. Permintaan izin ke macOS (`request_screen_recording`) hanya dipanggil saat sesi dimulai. Di Mac bersih, RYA kemungkinan belum muncul di daftar Pengaturan Sistem. Dinda membuka panel, tidak menemukan RYA, menyerah. **Wajib diuji di Mac bersih.**
- **Dinda [kode]:** bila mikrofon belum pernah ditanya, Home tetap bisa menulis "Perekaman layar dan mikrofon tidak bermasalah". Lalu prompt muncul belakangan dan ia merasa dibohongi.
- **Dinda:** "Perekaman layar? Saya cuma mau suaranya. Nanti layar saya direkam?" Penjelasannya hanya satu baris.
- **Dinda:** "Masuk ke ChatGPT / Codex" ternyata bergantung pada alat baris perintah; "Tambah key" melempar ke Pengaturan yang panjang tanpa menunjuk bagiannya. Ia tidak tahu harus beli atau daftar apa.
- **Bagas:** setelah mengaktifkan izin harus restart. Bisa diterima kalau tombolnya pasti muncul; status "perlu restart" hilang bila ia pindah tab **[kode]**.

**Ubah:** tombol "Izinkan" yang benar-benar memanggil prompt macOS, baru cadangan "Buka Pengaturan Sistem". Setup bertahap, satu izin per langkah, dengan alasan dan "yang tidak kami rekam". Pilihan penulis jawaban diberi label "termudah" berikut biaya, dan key diisi di tempat.

## 3. Menyiapkan sesi

- **Dinda:** tujuh chip mode, lalu CV, lowongan, bank jawaban, riset, instruksi khusus. "Harus diisi semua?" Tidak ada pembeda wajib, disarankan, opsional. "Info lowongan: Belum ada" berwarna kuning terasa seperti error.
- **Dinda:** lowongannya ada di halaman web. "Impor" hanya menerima .txt; ia baru menemukan "Tempel" setelah gagal **[kode]**.
- **Dinda:** ingin berlatih, tetapi tautan latihan ada di paling bawah. Latihan tidak memberi umpan balik dan jawabannya hilang saat keluar **[kode]**. "Lalu saya salah di mana?"
- **Bagas:** hanya mengubah perusahaan dan posisi. "Jawaban otomatis" dan bahasa ada di bawah lipatan.
- **Maya:** memilih "Hanya terjemahan", bingung beda "Bahasa wawancara" dan "Terjemahkan ke". Label "wawancara" tidak cocok untuk rapat.

**Ubah:** urutan Sesi, Bahasa, Bahan. Bahan lain dilipat di "Tambahan". Drop zone untuk CV dan tempel langsung untuk lowongan. Label bahasa netral ("Lawan bicara", "Saya"). Latihan jadi tombol di Home.

## Cek audio (gerbang sebelum live)

- **Dinda:** suara pewawancara "Belum terdengar", tetapi tombol "Mulai" tetap aktif **[kode]**. "Berarti aman?" Ini kegagalan paling mahal karena baru ketahuan di tengah wawancara.
- **Maya:** "Putar video atau rapat untuk menguji" berarti ia harus mencari video lima menit sebelum rapat.
- **Bagas:** tidak ada cara menguji proteksi share layar; petunjuk "uji dulu" hanya ada di Pengaturan.

**Ubah:** dua status besar. Bila pewawancara belum terdengar, tombol menjadi "Mulai tanpa tes suara lawan bicara" dengan akibatnya. Tambahkan contoh rekaman uji yang diputar hanya atas klik (perlu dicek: audio RYA sendiri dikecualikan dari tangkapan), dan langkah "Cek di share layar".

## 4. Saat live dengan overlay

- **Yang sudah baik:** "Mulai dengan" besar, kalimat pengisi saat menunggu, jawaban baru ditahan selagi pengguna bicara.
- **Dinda:** mata turun ke pojok kanan atas, menjauh dari kamera. "Kelihatan sekali saya membaca." Posisi bawaan seharusnya tengah atas **[kode]**.
- **Dinda:** jawaban berupa paragraf utuh. Saat panik ia membaca kata per kata dan kehilangan tempat.
- **Dinda:** "Siaga", "Menyusun", "Siap", "Selesai" muncul di dua tempat. "Jadi dia masih mendengar atau tidak?" Titik status kecil, tanpa indikator bahwa suara masuk.
- **Bagas:** menunggu beberapa detik (contoh 6,2 dtk untuk Codex). "Pertanyaan berikutnya sudah datang." Ingin ganti ke jawaban pendek atau poin tanpa membuka jendela utama.
- **Bagas:** tembus klik mematikan semua tombol; hanya shortcut yang tersisa dan yang tertulis hanya shortcut keluar **[kode]**.
- **Bagas:** ikon perisai selalu tampak aman. Proteksi belum tentu berlaku di semua perekam layar, terutama macOS baru (belum diverifikasi di sini).
- **Maya:** dalam mode terjemahan tetap melihat tombol "Jawab". Selesai rapat mencari tombol akhiri di overlay, tidak ada **[kode]**; sesi terus merekam.
- **Jendela utama saat live:** mirip tabel diagnostik. Meter yang diam membuat Dinda mengira app rusak.

**Ubah:** overlay default tengah atas; satu status dengan meter dua suara mini; tombol "Akhiri" (tahan atau konfirmasi) dan timer di overlay; tombol "Lebih pendek" dan "Poin"; lembar shortcut kecil saat tembus klik.

## 5. Meninjau riwayat

- **Dinda:** melihat saran jawaban, bukan yang ia ucapkan. Transkrip terlipat. "Tadi saya jawab apa?" Tidak ada jalan ke latihan dari pertanyaan yang sulit.
- **Bagas:** "codex, Token pertama 6.2 dtk" berguna baginya, bising bagi yang lain. Judul terpotong di sidebar; tidak ada cari.
- **Maya:** butuh ringkasan dan tindak lanjut untuk dikirim ke tim; hanya bisa "Salin" per jawaban. Ragu soal penyimpanan ucapan klien.

**Ubah:** linimasa per pertanyaan (ditanya, disarankan, yang Anda ucapkan) dengan "Latih lagi"; ekspor satu sesi; detail teknis dilipat; satu kalimat persetujuan rekam dan lokasi penyimpanan.

## Ringkasan emosi

| Persona | Paling mungkin pergi | Paling terbantu | Akan dipakai lagi? |
|---|---|---|---|
| Dinda | Izin Perekaman Layar | Kalimat pembuka dan pengisi | Ya, kalau lolos setup |
| Bagas | Jawaban lambat atau proteksi meragukan | Overlay ringkas dan shortcut | Mungkin |
| Maya | Home yang terasa khusus wawancara | Transkrip dua pihak | Mungkin, butuh ekspor |

## Prioritas perubahan (maksimal 10)

| # | Perubahan | Dampak | Usaha |
|---|---|---|---|
| 1 | Uji izin di Mac bersih; tombol "Izinkan" memanggil prompt; jangan tulis "tidak bermasalah" untuk izin yang belum ditanya | Kritis | Kecil-sedang |
| 2 | Cek audio jujur: status lawan bicara tegas, sampel uji, label tombol berubah bila belum terdengar | Tinggi | Sedang |
| 3 | Overlay: default tengah atas, satu status, meter mini | Tinggi | Sedang |
| 4 | Overlay: akhiri sesi dan timer | Tinggi | Kecil |
| 5 | Setup pertama bertahap, termasuk memilih penulis jawaban dengan bahasa awam dan key di tempat | Tinggi | Besar |
| 6 | Proteksi share layar: langkah uji dan klaim yang tidak berlebihan | Tinggi (kepercayaan) | Kecil-sedang |
| 7 | Jawaban bisa dipindai: poin, kata kunci tebal, "Lebih pendek" | Tinggi | Sedang |
| 8 | Persiapan: wajib vs opsional, tempel lowongan, label bahasa netral | Sedang | Sedang |
| 9 | Home: mode dan bahasa diklik langsung; latihan terlihat | Sedang | Kecil-sedang |
| 10 | Riwayat: linimasa tanya, saran, ucapan; ekspor | Sedang | Sedang-besar |

**Yang perlu dibuktikan lebih dulu:** nomor 1 di Mac bersih, lalu uji 3 sampai 5 orang untuk nomor 2, 3, dan 7 (waktu dari pertanyaan sampai mulai bicara, arah mata).
