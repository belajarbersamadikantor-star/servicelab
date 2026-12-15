# Servis Alat Lab — RuangLab

Aplikasi pencatatan servis alat laboratorium (PT. Rumah Mulya Nusantara).
Teknisi membuat Tanda Terima → alat masuk dashboard → update progres + foto → Service Report → Tanda Terima Keluar.
Customer memantau progres lewat QR / kode tiket di `tracking.html`.

Aplikasi ini TERPISAH dari FormOnline lama (spreadsheet, Apps Script, dan repo baru), jadi web lama tetap aman.

## Isi
- `index.html` — aplikasi staf (login PIN)
- `tracking.html` — halaman customer (tanpa login, pakai kode tiket)
- `apps-script/Code.gs` — backend Google Apps Script
- `assets/` — logo + library (jsPDF, qrcode). Wajib ikut diunggah.
- `manifest.json`, `service-worker.js`, ikon — PWA
- `tests/` — uji otomatis (opsional, tidak perlu diunggah)

## Langkah pasang
1. **Spreadsheet baru**: buat Google Sheet kosong → Extensions → Apps Script.
2. Tempel isi `apps-script/Code.gs`, simpan.
3. Jalankan fungsi `setup` sekali (beri izin). Sheet dibuat otomatis, termasuk sheet **Pengguna** berisi PIN Admin dan Teknisi 1 (acak 6 digit). Ganti/tambah PIN langsung di sheet itu; PIN tidak boleh kembar. Nonaktifkan pengguna = hapus barisnya.
4. **Deploy** → New deployment → Web app → Execute as: *Me*, Who has access: *Anyone* → salin URL `/exec`.
5. Buka `index.html` dan `tracking.html`, ganti `PASTE_URL_WEB_APP_DI_SINI` dengan URL tadi (satu baris di tiap file).
   Di `tracking.html` isi juga `ADMIN_WA` dengan nomor WhatsApp admin (format `628xxxxxxxxxx`) agar tombol "Hubungi admin" muncul di halaman customer. Kosongkan bila tidak dipakai.
6. **Repo baru** `servis-lab` di GitHub → upload semua file (kecuali `tests/` jika mau) → Settings → Pages → branch `main`, folder root.
7. Buka `https://<akun>.github.io/servis-lab/` dan login dengan PIN.
   Setelah mengubah Code.gs di kemudian hari: tempel kode baru, jalankan `setup` sekali lagi (aman, tidak menghapus data; hanya menambah kolom baru), lalu Deploy → Manage deployments → Edit → New version.

## Cara pakai singkat
- **Service Report** = alat sudah diservis. **Inspeksi** = alat hanya diperiksa, tidak diservis, lalu dikembalikan seperti semula. Keduanya dari halaman tiket; status otomatis menjadi "Selesai Servis".
- **Edit progres**: teknisi bisa mengedit catatan, label, dan foto miliknya sendiri sampai tiket berstatus Dikembalikan. Setelah itu hanya Admin. Setiap edit tercatat sebagai log internal (tidak terlihat customer).
- Nama petugas/penerima di dokumen terisi otomatis dari akun, dan boleh diubah.

## Catatan
- Sebulan sekali salin spreadsheet (File → Make a copy) sebagai cadangan. Foto disimpan di sheet sehingga ukurannya terus bertambah; arsipkan tiket tahun lalu bila mulai berat.
- Sesi login 12 jam; 8x PIN salah mengunci 10 menit.
- Hanya Admin: edit/hapus dokumen, tandai sudah dihubungi, atur label tahap, status "Dikembalikan" manual.
- Foto disimpan base64 satu per sel (batas sel Sheets 50.000 karakter; aplikasi mengompres otomatis).
- Catatan internal tidak tampil ke customer. No. HP tidak pernah dikirim ke halaman customer.
- Endpoint terbuka di Apps Script LAMA masih ada; amankan terpisah bila perlu.
- Naikkan `CACHE_NAME` di `service-worker.js` tiap kali file aplikasi diubah.
