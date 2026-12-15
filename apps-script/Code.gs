/**
 * SERVIS ALAT LAB — RuangLab (PT. Rumah Mulya Nusantara)
 * Backend Google Apps Script: tiket servis + tanda terima + service report.
 * ---------------------------------------------------------------------
 * CARA PASANG (spreadsheet BARU, terpisah dari sistem lama):
 *  1. Buat Google Spreadsheet baru (kosong), beri nama mis. "Servis Alat Lab".
 *  2. Extensions > Apps Script. Hapus isi Code.gs bawaan, tempel seluruh file ini.
 *  3. Pilih fungsi `setup` di dropdown, klik Run, beri izin. Semua sheet dibuat
 *     otomatis. Buka sheet "Pengguna": di sana ada PIN awal Admin dan Teknisi.
 *     GANTI PIN-nya, dan tambah baris untuk tiap teknisi (satu PIN per orang,
 *     tidak boleh kembar).
 *  4. Deploy > New deployment > tipe "Web app".
 *       Execute as : Me
 *       Who has access : Anyone
 *     Salin URL Web App, tempel ke SCRIPT_URL di index.html dan tracking.html.
 *  5. Setiap kode ini diubah, buat deployment baru (Manage deployments > Edit >
 *     New version) supaya perubahan berlaku.
 *
 * SHEET (dibuat otomatis, jangan ubah urutan kolom):
 *   Tiket          1 baris per tiket servis (status, kode tiket, nomor dokumen)
 *   Log            riwayat progres per tiket (1 baris per update)
 *   Foto           foto progres (1 foto per baris, aman dari batas 50.000 karakter/sel)
 *   Tanda Terima   dokumen tanda terima (masuk/keluar)
 *   Inspeksi       dokumen Inspeksi dan Service Report
 *   Pengguna       PIN Admin/Teknisi  <- PENGATURAN
 *   Label Tahap    daftar pilihan label tahap  <- PENGATURAN
 *
 * KEAMANAN:
 *  - Satu-satunya akses publik (tanpa PIN): action=track dan action=fotoLog,
 *    keduanya hanya dengan KODE TIKET acak (mis. RMN-7K3QX9), bukan nomor surat.
 *  - Semua aksi lain wajib token sesi yang didapat dari login PIN (berlaku 12 jam).
 *  - Edit/hapus dokumen, hapus tiket, tandai "sudah dihubungi": khusus Admin.
 */

const CFG = {
  TZ: 'Asia/Jakarta',
  SESSION_HOURS: 12,
  KODE_PREFIX: 'RMN-',
  KODE_LEN: 6,
  KODE_ALPHABET: 'ABCDEFGHJKMNPQRSTUVWXYZ23456789', // tanpa I, L, O, 0, 1
  MAX_CELL: 49000,        // batas aman < 50.000 karakter per sel Google Sheets
  MAX_FOTO_PER_UPDATE: 6,
  LOCK_MS: 25000,
  FAIL_LIMIT: 8,          // gagal login berturut-turut sebelum dikunci
  FAIL_WINDOW_SEC: 600,   // dikunci 10 menit
  LIST_DONE_LIMIT: 150,   // tiket "Dikembalikan" yang ikut dimuat di dashboard
  LIST_DOCS_LIMIT: 150
};

const PHASES = ['Diterima', 'Dalam Proses', 'Selesai Servis', 'Dikembalikan'];
const DEFAULT_LABELS = [
  'Diagnosa', 'Menunggu Persetujuan Customer', 'Menunggu Sparepart',
  'Proses Perbaikan', 'Kalibrasi', 'Pengujian', 'Siap Diambil'
];

const HEADERS = {
  'Tiket': ['id', 'kode', 'createdAt', 'updatedAt', 'namaAlat', 'merkType', 'noSeri', 'customer', 'kontak',
            'fase', 'label', 'noSuratMasuk', 'noSuratService', 'noSuratKeluar',
            'dihubungi', 'dihubungiOleh', 'dihubungiAt', 'dibuatOleh', 'dihapus'],
  'Log': ['id', 'ticketId', 'waktu', 'tipe', 'fase', 'label', 'catatan', 'petugas', 'publik', 'fotoIds', 'clientKey', 'diedit'],
  'Foto': ['id', 'ticketId', 'logId', 'waktu', 'data'],
  'Tanda Terima': ['id', 'createdAt', 'noSurat', 'jenis', 'dari', 'kepada', 'barang',
                   'keterangan', 'tanggal', 'pemberiNama', 'penerimaNama',
                   'sigPemberi', 'sigPenerima', 'foto1', 'foto2', 'foto3', 'foto4', 'foto5', 'foto6',
                   'ticketId', 'kontak', 'dibuatOleh', 'clientKey'],
  'Inspeksi': ['id', 'createdAt', 'noDokumen', 'jenis', 'namaAlat', 'merkType', 'lokasi', 'noSeri', 'noInventaris', 'tanggal',
               'namaRuang', 'temperature', 'kelembaban', 'powerPhase', 'tegangan', 'kendala',
               'pemeriksaan', 'maintenanceItems', 'media',
               'qrStatus', 'qrBerlaku', 'qrKet', 'sopStatus', 'sopBerlaku', 'sopKet',
               'catatan', 'petugasNama', 'penggunaNama', 'sigPetugas', 'sigPengguna',
               'garansi', 'foto1', 'foto2', 'foto3', 'foto4', 'foto5', 'foto6',
               'ticketId', 'dibuatOleh', 'clientKey'],
  'Pengguna': ['nama', 'role', 'pin', 'aktif'],
  'Label Tahap': ['label']
};

// kolom ringan untuk daftar dokumen (tanpa foto/tanda tangan yang besar)
const DOC_LIGHT = {
  'Tanda Terima': ['id', 'createdAt', 'noSurat', 'jenis', 'dari', 'kepada', 'barang', 'tanggal', 'ticketId', 'dibuatOleh'],
  'Inspeksi': ['id', 'createdAt', 'noDokumen', 'jenis', 'namaAlat', 'lokasi', 'tanggal', 'petugasNama', 'ticketId', 'dibuatOleh']
};

/* =====================================================================
   ENTRY POINTS
   ===================================================================== */

function doGet(e) {
  const p = (e && e.parameter) || {};
  try {
    if (p.action === 'track') return json_(trackPublic_(p.t));
    if (p.action === 'fotoLog') return json_(fotoLogPublic_(p.t, p.logId));
    if (p.action === 'ping') return json_({ ok: true, app: 'servis-lab' });
    return json_({ ok: false, error: 'Aksi tidak dikenal.' });
  } catch (err) {
    return json_({ ok: false, error: 'Terjadi kesalahan: ' + err.message });
  }
}

function doPost(e) {
  let body;
  try {
    body = JSON.parse(e.postData.contents);
  } catch (err) {
    return json_({ ok: false, error: 'Format permintaan tidak valid.' });
  }
  try {
    ensureSetup_();
    if (body.action === 'login') return json_(login_(body.pin));

    const user = readToken_(body.token);
    if (!user) return json_({ ok: false, code: 'AUTH', error: 'Sesi berakhir, silakan login lagi.' });

    switch (body.action) {
      case 'session':       return json_(sessionInfo_(user));
      case 'listTickets':   return json_(listTickets_(body));
      case 'getTicket':     return json_(getTicket_(body.id));
      case 'listDocs':      return json_(listDocs_(body));
      case 'getDoc':        return json_(getDoc_(body.sheet, body.id));
      case 'nextNumber':    return json_({ ok: true, noSurat: nextNumber_(docSheet_(body.sheet), body.jenis, body.tanggal) });
      case 'saveDoc':       return json_(saveDoc_(body, user));
      case 'addProgress':   return json_(addProgress_(body, user));
      case 'editProgress':  return json_(editProgress_(body, user));
      case 'deleteProgress': return json_(deleteProgress_(body, user));
      case 'updateTicket':  return json_(updateTicket_(body, user));
      case 'markContacted': return json_(markContacted_(body, user));
      case 'deleteTicket':  return json_(deleteTicket_(body, user));
      case 'deleteDoc':     return json_(deleteDoc_(body, user));
      case 'fotoLog':       return json_(fotoLogStaff_(body.ticketId, body.logId));
      case 'saveLabels':    return json_(saveLabels_(body, user));
      default:              return json_({ ok: false, error: 'Aksi tidak dikenal: ' + body.action });
    }
  } catch (err) {
    return json_({ ok: false, error: err.message || String(err) });
  }
}

/* =====================================================================
   SETUP
   ===================================================================== */

function setup() {
  Object.keys(HEADERS).forEach(name => getSheet_(name));
  upgradeHeaders_();

  const users = getSheet_('Pengguna');
  if (users.getLastRow() < 2) {
    appendObj_('Pengguna', { nama: 'Admin', role: 'Admin', pin: randomPin_(), aktif: 'TRUE' });
    appendObj_('Pengguna', { nama: 'Teknisi 1', role: 'Teknisi', pin: randomPin_(), aktif: 'TRUE' });
  }
  const labels = getSheet_('Label Tahap');
  if (labels.getLastRow() < 2) {
    DEFAULT_LABELS.forEach(l => appendObj_('Label Tahap', { label: l }));
  }
  const props = PropertiesService.getScriptProperties();
  if (!props.getProperty('SECRET')) props.setProperty('SECRET', Utilities.getUuid() + Utilities.getUuid());
  props.setProperty('SETUP_DONE', '1');

  // rapikan: Sheet1 kosong bawaan dihapus kalau masih ada
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const s1 = ss.getSheetByName('Sheet1') || ss.getSheetByName('Sheet 1') || ss.getSheetByName('Lembar1');
  if (s1 && s1.getLastRow() === 0 && ss.getSheets().length > 1) ss.deleteSheet(s1);
  return 'Setup selesai. Buka sheet "Pengguna" untuk melihat/mengganti PIN.';
}

/** Tambah judul kolom baru di sheet lama (aman dijalankan berulang). */
function upgradeHeaders_() {
  Object.keys(HEADERS).forEach(name => {
    const sh = getSheet_(name);
    const want = HEADERS[name];
    const have = sh.getRange(1, 1, 1, want.length).getValues()[0].map(String);
    if (have.join('|') !== want.join('|')) {
      sh.getRange(1, 1, 1, want.length).setValues([want]).setFontWeight('bold');
      sh.getRange(1, 1, sh.getMaxRows(), want.length).setNumberFormat('@');
    }
  });
}

function ensureSetup_() {
  if (PropertiesService.getScriptProperties().getProperty('SETUP_DONE') !== '1') setup();
}

function randomPin_() {
  let s = '';
  for (let i = 0; i < 6; i++) s += Math.floor(Math.random() * 10);
  return s;
}

/* =====================================================================
   AUTH — PIN per pengguna, token sesi bertanda tangan (HMAC), lockout
   ===================================================================== */

function secret_() {
  const props = PropertiesService.getScriptProperties();
  let s = props.getProperty('SECRET');
  if (!s) { s = Utilities.getUuid() + Utilities.getUuid(); props.setProperty('SECRET', s); }
  return s;
}

function sign_(text) {
  return Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(text, secret_()));
}

function login_(pinRaw) {
  const cache = CacheService.getScriptCache();
  const fails = Number(cache.get('loginFails') || 0);
  if (fails >= CFG.FAIL_LIMIT) {
    return { ok: false, error: 'Terlalu banyak percobaan gagal. Coba lagi dalam beberapa menit.' };
  }
  const pin = String(pinRaw || '').trim();
  const matches = pin ? readUsers_().filter(u => u.aktif && u.pin === pin) : [];
  if (matches.length !== 1) {
    cache.put('loginFails', String(fails + 1), CFG.FAIL_WINDOW_SEC);
    return { ok: false, error: matches.length > 1 ? 'PIN ini dipakai lebih dari satu pengguna. Hubungi Admin.' : 'PIN tidak valid.' };
  }
  cache.remove('loginFails');
  const u = matches[0];
  const exp = Date.now() + CFG.SESSION_HOURS * 3600 * 1000;
  const payload = Utilities.base64EncodeWebSafe(JSON.stringify({ n: u.nama, r: u.role, e: exp }));
  return Object.assign({ ok: true, token: payload + '.' + sign_(payload), expiresAt: exp }, sessionInfo_(u));
}

function readToken_(token) {
  if (!token || String(token).indexOf('.') < 0) return null;
  const parts = String(token).split('.');
  if (parts.length !== 2) return null;
  if (sign_(parts[0]) !== parts[1]) return null;
  let data;
  try {
    data = JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(parts[0])).getDataAsString());
  } catch (e) { return null; }
  if (!data || !data.e || data.e < Date.now()) return null;
  // pastikan pengguna masih aktif (PIN dicabut = sesi ikut mati)
  const u = readUsers_().find(x => x.aktif && x.nama === data.n && x.role === data.r);
  return u ? { nama: u.nama, role: u.role } : null;
}

function readUsers_() {
  return readAll_('Pengguna').map(r => ({
    nama: String(r.nama || '').trim(),
    role: String(r.role || '').trim() === 'Admin' ? 'Admin' : 'Teknisi',
    pin: String(r.pin || '').trim(),
    aktif: String(r.aktif || '').trim().toUpperCase() !== 'FALSE'
  })).filter(u => u.nama && u.pin);
}

function requireAdmin_(user) {
  if (user.role !== 'Admin') throw new Error('Aksi ini khusus Admin.');
}

function sessionInfo_(user) {
  return {
    ok: true,
    user: { nama: user.nama, role: user.role },
    phases: PHASES,
    labels: readAll_('Label Tahap').map(r => String(r.label || '').trim()).filter(Boolean)
  };
}

function saveLabels_(body, user) {
  requireAdmin_(user);
  const list = (body.labels || []).map(x => String(x || '').trim()).filter(Boolean).slice(0, 40);
  return withLock_(() => {
    const sh = getSheet_('Label Tahap');
    if (sh.getLastRow() > 1) sh.getRange(2, 1, sh.getLastRow() - 1, 1).clearContent();
    list.forEach(l => appendObj_('Label Tahap', { label: l }));
    return { ok: true, labels: list };
  });
}

/* =====================================================================
   PUBLIK — halaman customer (hanya lewat kode tiket)
   ===================================================================== */

function normKode_(v) {
  let k = String(v || '').trim().toUpperCase().replace(/\s+/g, '');
  if (k && k.indexOf('-') < 0 && k.length === CFG.KODE_LEN) k = CFG.KODE_PREFIX + k;
  return k;
}

function trackPublic_(kodeRaw) {
  const kode = normKode_(kodeRaw);
  if (!kode) return { ok: false, error: 'Masukkan kode tiket.' };
  const t = findRows_('Tiket', 'kode', kode).find(x => x.dihapus !== 'TRUE');
  if (!t) return { ok: false, error: 'Kode tiket tidak ditemukan. Periksa kembali kode pada tanda terima Anda.' };

  const logs = findRows_('Log', 'ticketId', t.id)
    .filter(l => l.publik !== 'FALSE')
    .sort((a, b) => String(a.waktu).localeCompare(String(b.waktu)))
    .map(l => ({
      id: l.id, waktu: l.waktu, fase: l.fase, label: l.label, catatan: l.catatan,
      petugas: l.petugas, fotoIds: parseArr_(l.fotoIds)
    }));

  return {
    ok: true,
    now: nowIso_(),
    phases: PHASES,
    ticket: {
      kode: t.kode, namaAlat: t.namaAlat, merkType: t.merkType, noSeri: t.noSeri, customer: t.customer,
      fase: t.fase, label: t.label, createdAt: t.createdAt, updatedAt: t.updatedAt,
      noSuratMasuk: t.noSuratMasuk, noSuratService: t.noSuratService, noSuratKeluar: t.noSuratKeluar
    },
    logs: logs
  };
}

function fotoLogPublic_(kodeRaw, logId) {
  const kode = normKode_(kodeRaw);
  const t = findRows_('Tiket', 'kode', kode).find(x => x.dihapus !== 'TRUE');
  if (!t || !logId) return { ok: false, error: 'Tidak ditemukan.' };
  const log = findRows_('Log', 'id', logId).find(l => l.ticketId === t.id);
  if (!log || log.publik === 'FALSE') return { ok: false, error: 'Tidak ditemukan.' };
  return { ok: true, fotos: fotosOfLog_(t.id, logId) };
}

function fotosOfLog_(ticketId, logId) {
  return findRows_('Foto', 'logId', logId)
    .filter(f => f.ticketId === ticketId)
    .map(f => ({ id: f.id, data: f.data }));
}

function fotoLogStaff_(ticketId, logId) {
  if (!ticketId || !logId) return { ok: false, error: 'Parameter kurang.' };
  return { ok: true, fotos: fotosOfLog_(ticketId, logId) };
}

/* =====================================================================
   TIKET — daftar, detail
   ===================================================================== */

function ticketLight_(t) {
  return {
    id: t.id, kode: t.kode, createdAt: t.createdAt, updatedAt: t.updatedAt,
    namaAlat: t.namaAlat, merkType: t.merkType, noSeri: t.noSeri, customer: t.customer, kontak: t.kontak,
    fase: t.fase, label: t.label,
    noSuratMasuk: t.noSuratMasuk, noSuratService: t.noSuratService, noSuratKeluar: t.noSuratKeluar,
    dihubungi: t.dihubungi === 'TRUE', dihubungiOleh: t.dihubungiOleh, dihubungiAt: t.dihubungiAt,
    dibuatOleh: t.dibuatOleh
  };
}

function listTickets_(body) {
  const all = readAll_('Tiket').filter(t => t.dihapus !== 'TRUE');
  all.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  const active = all.filter(t => t.fase !== 'Dikembalikan');
  let done = all.filter(t => t.fase === 'Dikembalikan');
  const totalDone = done.length;
  if (!body.semua) done = done.slice(0, CFG.LIST_DONE_LIMIT);
  return { ok: true, now: nowIso_(), tickets: active.concat(done).map(ticketLight_), totalDone: totalDone };
}

function getTicket_(id) {
  const t = getTicketById_(id);
  if (!t || t.dihapus === 'TRUE') return { ok: false, error: 'Tiket tidak ditemukan.' };
  const logs = findRows_('Log', 'ticketId', t.id)
    .sort((a, b) => String(a.waktu).localeCompare(String(b.waktu)))
    .map(l => ({
      id: l.id, waktu: l.waktu, tipe: l.tipe, fase: l.fase, label: l.label, catatan: l.catatan,
      petugas: l.petugas, publik: l.publik !== 'FALSE', fotoIds: parseArr_(l.fotoIds), diedit: !!l.diedit
    }));
  const docs = [];
  findRows_('Tanda Terima', 'ticketId', t.id).forEach(r =>
    docs.push({ sheet: 'Tanda Terima', id: r.id, no: r.noSurat, jenis: r.jenis, tanggal: r.tanggal, createdAt: r.createdAt }));
  findRows_('Inspeksi', 'ticketId', t.id).forEach(r =>
    docs.push({ sheet: 'Inspeksi', id: r.id, no: r.noDokumen, jenis: r.jenis || 'Inspeksi', tanggal: r.tanggal, createdAt: r.createdAt }));
  docs.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  return { ok: true, ticket: ticketLight_(t), logs: logs, docs: docs };
}

function getTicketById_(id) {
  if (!id) return null;
  return findRows_('Tiket', 'id', id)[0] || null;
}

function newKode_() {
  for (let attempt = 0; attempt < 30; attempt++) {
    let s = '';
    for (let i = 0; i < CFG.KODE_LEN; i++) s += CFG.KODE_ALPHABET.charAt(Math.floor(Math.random() * CFG.KODE_ALPHABET.length));
    const kode = CFG.KODE_PREFIX + s;
    if (findRows_('Tiket', 'kode', kode).length === 0) return kode;
  }
  throw new Error('Gagal membuat kode tiket unik, coba lagi.');
}

function saveTicket_(t) {
  updateRow_('Tiket', t._row, t);
}

/* =====================================================================
   LOG & FOTO
   ===================================================================== */

function checkFotos_(fotos) {
  const list = (fotos || []).filter(Boolean);
  if (list.length > CFG.MAX_FOTO_PER_UPDATE) throw new Error('Maksimal ' + CFG.MAX_FOTO_PER_UPDATE + ' foto per update.');
  list.forEach((f, i) => {
    if (typeof f !== 'string' || f.indexOf('data:image/') !== 0) throw new Error('Foto ke-' + (i + 1) + ' tidak valid.');
    if (f.length > CFG.MAX_CELL) throw new Error('Foto ke-' + (i + 1) + ' terlalu besar. Coba ambil ulang.');
  });
  return list;
}

/** Tulis 1 baris Log (+ baris Foto). Dipanggil di dalam lock. */
function addLog_(ticketId, o) {
  const logId = uid_('log');
  const now = nowIso_();
  const fotoIds = [];
  (o.fotos || []).forEach(data => {
    const fid = uid_('fto');
    appendObj_('Foto', { id: fid, ticketId: ticketId, logId: logId, waktu: now, data: data });
    fotoIds.push(fid);
  });
  appendObj_('Log', {
    id: logId, ticketId: ticketId, waktu: now, tipe: o.tipe || 'progres',
    fase: o.fase || '', label: o.label || '', catatan: o.catatan || '', petugas: o.petugas || '',
    publik: o.publik === false ? 'FALSE' : 'TRUE', fotoIds: JSON.stringify(fotoIds), clientKey: o.clientKey || ''
  });
  return logId;
}

function addProgress_(body, user) {
  const fotos = checkFotos_(body.fotos);
  const catatan = String(body.catatan || '').trim();
  const ck = String(body.clientKey || '').trim().slice(0, 60);
  return withLock_(() => {
    const t = getTicketById_(body.ticketId);
    if (!t || t.dihapus === 'TRUE') return { ok: false, error: 'Tiket tidak ditemukan.' };
    // kirim ulang (sinyal putus saat balasan): jangan dobel
    if (ck && findRows_('Log', 'clientKey', ck).some(l => l.ticketId === t.id)) return { ok: true, duplicate: true, ticket: ticketLight_(t) };

    let fase = body.fase ? String(body.fase) : t.fase;
    if (PHASES.indexOf(fase) < 0) return { ok: false, error: 'Fase tidak valid.' };
    if (fase === 'Dikembalikan' && t.fase !== 'Dikembalikan' && user.role !== 'Admin') {
      return { ok: false, error: 'Status "Dikembalikan" diisi otomatis lewat Tanda Terima Keluar.' };
    }
    // label tahap milik fase sebelumnya tidak ikut terbawa saat fase berganti
    const label = body.label !== undefined ? String(body.label || '').trim().slice(0, 80) : (fase !== t.fase ? '' : t.label);
    if (!catatan && !fotos.length && fase === t.fase && label === t.label) {
      return { ok: false, error: 'Isi catatan, foto, atau ubah status.' };
    }
    t.fase = fase;
    t.label = label;
    t.updatedAt = nowIso_();
    saveTicket_(t);
    addLog_(t.id, {
      tipe: 'progres', fase: fase, label: label,
      catatan: catatan || (label ? ('Tahap: ' + label) : ('Status: ' + fase)),
      petugas: user.nama, publik: body.publik !== false, fotos: fotos, clientKey: ck
    });
    return { ok: true, ticket: ticketLight_(t) };
  });
}

function canEditLog_(log, t, user) {
  if (log.tipe !== 'progres') return 'Hanya catatan progres yang bisa diubah.';
  if (user.role === 'Admin') return '';
  if (log.petugas !== user.nama) return 'Progres ini dibuat teknisi lain. Hubungi Admin.';
  if (t.fase === 'Dikembalikan') return 'Tiket sudah selesai (Dikembalikan). Hubungi Admin untuk mengubah.';
  return '';
}

function editProgress_(body, user) {
  const baru = checkFotos_(body.fotosBaru);
  return withLock_(() => {
    const t = getTicketById_(body.ticketId);
    if (!t || t.dihapus === 'TRUE') return { ok: false, error: 'Tiket tidak ditemukan.' };
    const log = findRows_('Log', 'id', body.logId).find(l => l.ticketId === t.id);
    if (!log) return { ok: false, error: 'Catatan progres tidak ditemukan.' };
    const deny = canEditLog_(log, t, user);
    if (deny) return { ok: false, error: deny };

    const catatan = body.catatan !== undefined ? String(body.catatan || '').trim() : log.catatan;
    const hapus = (body.hapusFotoIds || []).map(String);
    const ids = parseArr_(log.fotoIds);
    const sisa = ids.filter(id => hapus.indexOf(id) < 0);
    if (sisa.length + baru.length > CFG.MAX_FOTO_PER_UPDATE) return { ok: false, error: 'Maksimal ' + CFG.MAX_FOTO_PER_UPDATE + ' foto per catatan.' };
    if (!catatan && !sisa.length && !baru.length) return { ok: false, error: 'Catatan atau foto tidak boleh kosong.' };

    hapus.forEach(fid => {
      if (ids.indexOf(fid) < 0) return;
      const f = findRows_('Foto', 'id', fid).find(x => x.logId === log.id);
      if (f) getSheet_('Foto').deleteRow(f._row);
    });
    const now = nowIso_();
    baru.forEach(data => {
      const fid = uid_('fto');
      appendObj_('Foto', { id: fid, ticketId: t.id, logId: log.id, waktu: now, data: data });
      sisa.push(fid);
    });

    const sebelum = log.catatan;
    log.catatan = catatan;
    if (body.label !== undefined) {
      log.label = String(body.label || '').trim().slice(0, 80);
      const semua = findRows_('Log', 'ticketId', t.id).filter(l => !(l.tipe === 'sistem' && l.publik === 'FALSE')).sort((a, b) => String(a.waktu).localeCompare(String(b.waktu)));
      if (semua.length && semua[semua.length - 1].id === log.id && t.fase === log.fase) { t.label = log.label; saveTicket_(t); }
    }
    if (body.publik !== undefined) log.publik = body.publik === false ? 'FALSE' : 'TRUE';
    log.fotoIds = JSON.stringify(sisa);
    log.diedit = now + '|' + user.nama;
    updateRow_('Log', log._row, log);
    addLog_(t.id, { tipe: 'sistem', fase: t.fase, label: t.label, publik: false, petugas: user.nama,
      catatan: 'Progres ' + String(log.waktu).slice(0, 16).replace('T', ' ') + ' diedit oleh ' + user.nama + '. Sebelumnya: "' + String(sebelum).slice(0, 300) + '"' });
    return { ok: true };
  });
}

function deleteProgress_(body, user) {
  requireAdmin_(user);
  return withLock_(() => {
    const t = getTicketById_(body.ticketId);
    if (!t || t.dihapus === 'TRUE') return { ok: false, error: 'Tiket tidak ditemukan.' };
    const log = findRows_('Log', 'id', body.logId).find(l => l.ticketId === t.id);
    if (!log) return { ok: false, error: 'Catatan progres tidak ditemukan.' };
    if (log.tipe !== 'progres') return { ok: false, error: 'Hanya catatan progres yang bisa dihapus.' };
    fotosOfLog_(t.id, log.id).forEach(f => {
      const r = findRows_('Foto', 'id', f.id)[0];
      if (r) getSheet_('Foto').deleteRow(r._row);
    });
    const again = findRows_('Log', 'id', log.id)[0];
    getSheet_('Log').deleteRow(again._row);
    addLog_(t.id, { tipe: 'sistem', fase: t.fase, label: t.label, publik: false, petugas: user.nama,
      catatan: 'Catatan progres dihapus Admin. Isinya: "' + String(log.catatan).slice(0, 300) + '"' });
    return { ok: true };
  });
}

function updateTicket_(body, user) {
  return withLock_(() => {
    const t = getTicketById_(body.id);
    if (!t || t.dihapus === 'TRUE') return { ok: false, error: 'Tiket tidak ditemukan.' };
    const f = body.fields || {};
    ['namaAlat', 'merkType', 'noSeri', 'customer', 'kontak'].forEach(k => {
      if (f[k] !== undefined) t[k] = String(f[k] || '').trim().slice(0, 200);
    });
    if (f.fase !== undefined && f.fase !== t.fase) {
      requireAdmin_(user);
      if (PHASES.indexOf(f.fase) < 0) return { ok: false, error: 'Fase tidak valid.' };
      addLog_(t.id, { tipe: 'sistem', fase: f.fase, label: t.label, catatan: 'Status diubah Admin: ' + t.fase + ' → ' + f.fase, petugas: user.nama, publik: true });
      t.fase = f.fase;
    }
    if (!t.namaAlat) return { ok: false, error: 'Nama alat wajib diisi.' };
    t.updatedAt = nowIso_();
    saveTicket_(t);
    return { ok: true, ticket: ticketLight_(t) };
  });
}

function markContacted_(body, user) {
  requireAdmin_(user);
  return withLock_(() => {
    const t = getTicketById_(body.id);
    if (!t || t.dihapus === 'TRUE') return { ok: false, error: 'Tiket tidak ditemukan.' };
    const val = body.value !== false;
    t.dihubungi = val ? 'TRUE' : 'FALSE';
    t.dihubungiOleh = val ? user.nama : '';
    t.dihubungiAt = val ? nowIso_() : '';
    saveTicket_(t);
    return { ok: true, ticket: ticketLight_(t) };
  });
}

function deleteTicket_(body, user) {
  requireAdmin_(user);
  return withLock_(() => {
    const t = getTicketById_(body.id);
    if (!t) return { ok: false, error: 'Tiket tidak ditemukan.' };
    t.dihapus = 'TRUE';
    t.updatedAt = nowIso_();
    saveTicket_(t);
    return { ok: true };
  });
}

/* =====================================================================
   DOKUMEN — Tanda Terima, Inspeksi/Service Report
   ===================================================================== */

function docSheet_(name) {
  return name === 'Inspeksi' ? 'Inspeksi' : 'Tanda Terima';
}

function listDocs_(body) {
  const limit = Number(body.limit) || CFG.LIST_DOCS_LIMIT;
  let out = [];
  ['Tanda Terima', 'Inspeksi'].forEach(name => {
    readAll_(name).forEach(r => {
      const o = { sheet: name };
      DOC_LIGHT[name].forEach(k => { o[k] = r[k]; });
      o.no = name === 'Inspeksi' ? r.noDokumen : r.noSurat;
      if (name === 'Inspeksi' && !o.jenis) o.jenis = 'Inspeksi';
      out.push(o);
    });
  });
  out.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  return { ok: true, total: out.length, docs: out.slice(0, limit) };
}

function getDoc_(sheetParam, id) {
  const name = docSheet_(sheetParam);
  const r = findRows_(name, 'id', id)[0];
  if (!r) return { ok: false, error: 'Dokumen tidak ditemukan.' };
  const rec = {};
  HEADERS[name].forEach(k => { rec[k] = r[k]; });
  let kode = '';
  if (rec.ticketId) {
    const t = getTicketById_(rec.ticketId);
    if (t) kode = t.kode;
  }
  return { ok: true, record: rec, kode: kode };
}

const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII'];

function nextNumber_(name, jenis, tanggal) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(tanggal || ''));
  const now = new Date();
  const year = m ? Number(m[1]) : Number(Utilities.formatDate(now, CFG.TZ, 'yyyy'));
  const month = m ? Number(m[2]) : Number(Utilities.formatDate(now, CFG.TZ, 'M'));
  const prefix = name === 'Inspeksi' ? (jenis === 'Service Report' ? 'SRV' : 'INS') : 'TTA';
  const col = name === 'Inspeksi' ? 'noDokumen' : 'noSurat';
  const re = new RegExp('^(\\d+)/RMN/' + prefix + '/[IVX]+/' + year + '$');
  let max = 0;
  readColumn_(name, col).forEach(v => {
    const mm = re.exec(String(v).trim());
    if (mm) max = Math.max(max, Number(mm[1]));
  });
  return String(max + 1).padStart(3, '0') + '/RMN/' + prefix + '/' + ROMAN[month - 1] + '/' + year;
}

function numberExists_(name, col, no, exceptId) {
  return findRows_(name, col, no).some(r => r.id !== exceptId);
}

function pickDoc_(name, rec) {
  const o = {};
  HEADERS[name].forEach(k => {
    if (k === 'id' || k === 'createdAt' || k === 'ticketId' || k === 'dibuatOleh') return;
    if (rec[k] !== undefined) o[k] = rec[k];
  });
  return o;
}

function docFotos_(rec) {
  const list = [];
  for (let i = 1; i <= 6; i++) if (rec['foto' + i]) list.push(rec['foto' + i]);
  return list;
}

function saveDoc_(body, user) {
  const name = docSheet_(body.sheet);
  const isTT = name === 'Tanda Terima';
  const numCol = isTT ? 'noSurat' : 'noDokumen';
  const rec = pickDoc_(name, body.record || {});
  const isEdit = !!body.id;
  if (isEdit) requireAdmin_(user);
  if (isTT && rec.jenis !== 'masuk' && rec.jenis !== 'keluar') return { ok: false, error: 'Jenis transaksi tidak valid.' };

  // validasi ukuran SEBELUM menulis apa pun, supaya tidak ada tiket setengah jadi
  const tooBig = Object.keys(rec).find(k => String(rec[k] == null ? '' : rec[k]).length > CFG.MAX_CELL);
  if (tooBig) return { ok: false, error: 'Isi "' + tooBig + '" terlalu besar. Kecilkan foto/tanda tangan lalu coba lagi.' };

  return withLock_(() => {
    // ---------- EDIT ----------
    if (isEdit) {
      const found = findRows_(name, 'id', body.id)[0];
      if (!found) return { ok: false, error: 'Dokumen tidak ditemukan (mungkin sudah dihapus).' };
      const merged = Object.assign({}, found, rec);
      const no = String(merged[numCol] || '').trim();
      if (no && numberExists_(name, numCol, no, found.id)) return { ok: false, error: 'Nomor ' + no + ' sudah dipakai dokumen lain.' };
      updateRow_(name, found._row, merged);
      let kode = '';
      if (found.ticketId) {
        const t = getTicketById_(found.ticketId);
        if (t) {
          kode = t.kode;
          if (isTT && merged.jenis === 'masuk') {
            t.noSuratMasuk = no;
            const tk = body.ticket || {};
            ['namaAlat', 'customer', 'kontak'].forEach(k => { if (tk[k]) t[k] = String(tk[k]).trim(); });
          }
          if (!isTT && merged.jenis === 'Service Report') t.noSuratService = no;
          if (isTT && merged.jenis === 'keluar') t.noSuratKeluar = no;
          t.updatedAt = nowIso_();
          saveTicket_(t);
        }
      }
      return { ok: true, id: found.id, noSurat: no, no: no, kode: kode };
    }

    // ---------- BUAT BARU ----------
    const ck = String(body.clientKey || '').trim().slice(0, 60);
    if (ck) {
      const dup = findRows_(name, 'clientKey', ck)[0];
      if (dup) { // permintaan yang sama terkirim ulang: kembalikan hasil sebelumnya, jangan buat dobel
        const dt = dup.ticketId ? getTicketById_(dup.ticketId) : null;
        return { ok: true, duplicate: true, id: dup.id, noSurat: dup[numCol], no: dup[numCol], ticketId: dup.ticketId, kode: dt ? dt.kode : '', fase: dt ? dt.fase : '' };
      }
    }
    let ticket = null;
    const ticketId = String(body.ticketId || '').trim();
    if (ticketId) {
      ticket = getTicketById_(ticketId);
      if (!ticket || ticket.dihapus === 'TRUE') return { ok: false, error: 'Tiket tidak ditemukan.' };
    }

    let no = String(rec[numCol] || '').trim();
    if (!no || numberExists_(name, numCol, no, '')) no = nextNumber_(name, rec.jenis, rec.tanggal);
    rec[numCol] = no;

    const id = uid_('doc');
    const fotos = docFotos_(rec);
    checkFotos_(fotos);
    const now = nowIso_();
    const tk = body.ticket || {};

    if (isTT && rec.jenis === 'masuk' && !ticket) {
      const namaAlat = String(tk.namaAlat || '').trim();
      if (!namaAlat) return { ok: false, error: 'Nama alat untuk tiket wajib diisi.' };
      ticket = {
        id: uid_('trk'), kode: newKode_(), createdAt: now, updatedAt: now,
        namaAlat: namaAlat.slice(0, 200), merkType: String(tk.merkType || '').trim(), noSeri: String(tk.noSeri || '').trim(),
        customer: String(tk.customer || rec.dari || '').trim(), kontak: String(tk.kontak || rec.kontak || '').trim(),
        fase: 'Diterima', label: '', noSuratMasuk: no, noSuratService: '', noSuratKeluar: '',
        dihubungi: 'FALSE', dihubungiOleh: '', dihubungiAt: '', dibuatOleh: user.nama, dihapus: 'FALSE'
      };
      appendObj_('Tiket', ticket);
      addLog_(ticket.id, {
        tipe: 'sistem', fase: 'Diterima', label: '',
        catatan: 'Alat diterima dari ' + (rec.dari || 'customer') + ' (Tanda Terima ' + no + ').' + (rec.keterangan ? ' ' + rec.keterangan : ''),
        petugas: user.nama, publik: true, fotos: fotos
      });
    } else if (ticket) {
      if (isTT && rec.jenis === 'masuk') {
        if (!ticket.noSuratMasuk) ticket.noSuratMasuk = no;
        addLog_(ticket.id, { tipe: 'sistem', fase: ticket.fase, label: ticket.label, catatan: 'Tanda Terima Masuk ' + no + ' dicatat.', petugas: user.nama, publik: true, fotos: fotos });
      } else if (isTT && rec.jenis === 'keluar') {
        ticket.fase = 'Dikembalikan';
        ticket.label = '';
        ticket.noSuratKeluar = no;
        addLog_(ticket.id, {
          tipe: 'sistem', fase: 'Dikembalikan', label: '',
          catatan: 'Alat dikembalikan kepada ' + (rec.kepada || 'customer') + ' (Tanda Terima ' + no + ').' + (rec.keterangan ? ' ' + rec.keterangan : ''),
          petugas: user.nama, publik: true, fotos: fotos
        });
      } else if (!isTT && rec.jenis === 'Service Report') {
        ticket.noSuratService = no;
        if (ticket.fase !== 'Dikembalikan') { ticket.fase = 'Selesai Servis'; ticket.label = ''; }
        if (rec.merkType && !ticket.merkType) ticket.merkType = String(rec.merkType);
        if (rec.noSeri && !ticket.noSeri) ticket.noSeri = String(rec.noSeri);
        addLog_(ticket.id, { tipe: 'sistem', fase: ticket.fase, label: '', catatan: 'Service Report ' + no + ' diterbitkan. Servis selesai.', petugas: user.nama, publik: true, fotos: fotos });
      } else if (!isTT) {
        // Inspeksi = alat TIDAK diservis, hanya diperiksa lalu dikembalikan seperti semula.
        ticket.noSuratService = no;
        if (ticket.fase !== 'Dikembalikan') { ticket.fase = 'Selesai Servis'; ticket.label = 'Inspeksi selesai, tidak diservis'; }
        if (rec.merkType && !ticket.merkType) ticket.merkType = String(rec.merkType);
        if (rec.noSeri && !ticket.noSeri) ticket.noSeri = String(rec.noSeri);
        addLog_(ticket.id, { tipe: 'sistem', fase: ticket.fase, label: ticket.label, catatan: 'Laporan Inspeksi ' + no + ' diterbitkan. Alat tidak diservis, siap dikembalikan.', petugas: user.nama, publik: true, fotos: fotos });
      }
      ticket.updatedAt = now;
      saveTicket_(ticket);
    }

    const row = Object.assign({}, rec, {
      id: id, createdAt: now, ticketId: ticket ? ticket.id : '', dibuatOleh: user.nama, clientKey: ck
    });
    if (isTT && tk.kontak) row.kontak = String(tk.kontak).trim();
    appendObj_(name, row);

    return { ok: true, id: id, noSurat: no, no: no, ticketId: ticket ? ticket.id : '', kode: ticket ? ticket.kode : '', fase: ticket ? ticket.fase : '' };
  });
}

function deleteDoc_(body, user) {
  requireAdmin_(user);
  const name = docSheet_(body.sheet);
  const numCol = name === 'Inspeksi' ? 'noDokumen' : 'noSurat';
  return withLock_(() => {
    const found = findRows_(name, 'id', body.id)[0];
    if (!found) return { ok: false, error: 'Dokumen tidak ditemukan.' };
    const no = String(found[numCol] || '').trim();
    if (found.ticketId) {
      const t = getTicketById_(found.ticketId);
      if (t) {
        let note = '';
        if (name === 'Tanda Terima' && found.jenis === 'keluar' && t.noSuratKeluar === no) {
          t.noSuratKeluar = '';
          if (t.fase === 'Dikembalikan') t.fase = t.noSuratService ? 'Selesai Servis' : 'Dalam Proses';
          note = 'Tanda Terima Keluar ' + no + ' dihapus Admin.';
        } else if (name === 'Tanda Terima' && found.jenis === 'masuk' && t.noSuratMasuk === no) {
          t.noSuratMasuk = '';
          note = 'Tanda Terima Masuk ' + no + ' dihapus Admin.';
        } else if (name === 'Inspeksi' && t.noSuratService === no) {
          t.noSuratService = '';
          if (t.fase === 'Selesai Servis') { t.fase = 'Dalam Proses'; t.label = ''; }
          note = (found.jenis === 'Service Report' ? 'Service Report ' : 'Laporan Inspeksi ') + no + ' dihapus Admin.';
        }
        if (note) {
          addLog_(t.id, { tipe: 'sistem', fase: t.fase, label: t.label, catatan: note, petugas: user.nama, publik: false });
          t.updatedAt = nowIso_();
          saveTicket_(t);
        }
      }
    }
    getSheet_(name).deleteRow(found._row);
    return { ok: true };
  });
}

/* =====================================================================
   HELPER SHEET
   ===================================================================== */

function sheetOrNull_(name) {
  return SpreadsheetApp.getActiveSpreadsheet().getSheetByName(name);
}

function getSheet_(name) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const headers = HEADERS[name];
  let sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    sh.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold');
    sh.getRange(1, 1, sh.getMaxRows(), headers.length).setNumberFormat('@'); // semua teks: no. HP/PIN/nomor seri tidak berubah jadi angka
    sh.setFrozenRows(1);
  }
  return sh;
}

function toCell_(v, header) {
  if (v === null || v === undefined) return '';
  const s = (typeof v === 'object') ? JSON.stringify(v) : String(v);
  if (s.length > CFG.MAX_CELL) throw new Error('Isi kolom "' + header + '" terlalu besar (' + s.length + ' karakter).');
  return s;
}

function rowObj_(headers, values, rowNum) {
  const o = { _row: rowNum };
  headers.forEach((h, i) => {
    const v = values[i];
    if (v instanceof Date) o[h] = Utilities.formatDate(v, CFG.TZ, "yyyy-MM-dd'T'HH:mm:ssXXX");
    else o[h] = (v === null || v === undefined) ? '' : String(v);
  });
  return o;
}

function readAll_(name) {
  const sh = sheetOrNull_(name);
  if (!sh || sh.getLastRow() < 2) return [];
  const headers = HEADERS[name];
  const vals = sh.getRange(2, 1, sh.getLastRow() - 1, headers.length).getValues();
  return vals.map((v, i) => rowObj_(headers, v, i + 2));
}

function readColumn_(name, col) {
  const sh = sheetOrNull_(name);
  if (!sh || sh.getLastRow() < 2) return [];
  const c = HEADERS[name].indexOf(col) + 1;
  return sh.getRange(2, c, sh.getLastRow() - 1, 1).getValues().map(r => String(r[0]));
}

/** Cari baris berdasarkan nilai persis di satu kolom (TextFinder: cepat, tanpa membaca seluruh sheet). */
function findRows_(name, col, value) {
  const sh = sheetOrNull_(name);
  if (!sh || sh.getLastRow() < 2 || value === '' || value === undefined || value === null) return [];
  const headers = HEADERS[name];
  const c = headers.indexOf(col) + 1;
  const cells = sh.getRange(2, c, sh.getLastRow() - 1, 1)
    .createTextFinder(String(value)).matchEntireCell(true).matchCase(true).findAll();
  return cells.map(cell => {
    const r = cell.getRow();
    return rowObj_(headers, sh.getRange(r, 1, 1, headers.length).getValues()[0], r);
  });
}

function appendObj_(name, obj) {
  const sh = getSheet_(name);
  const headers = HEADERS[name];
  const row = sh.getLastRow() + 1;
  const rng = sh.getRange(row, 1, 1, headers.length);
  rng.setNumberFormat('@');
  rng.setValues([headers.map(h => toCell_(obj[h], h))]);
  return row;
}

function updateRow_(name, rowNum, obj) {
  const sh = getSheet_(name);
  const headers = HEADERS[name];
  const rng = sh.getRange(rowNum, 1, 1, headers.length);
  rng.setNumberFormat('@');
  rng.setValues([headers.map(h => toCell_(obj[h], h))]);
}

/* =====================================================================
   UTIL
   ===================================================================== */

function withLock_(fn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(CFG.LOCK_MS);
  try { return fn(); } finally { lock.releaseLock(); }
}

function nowIso_() {
  return Utilities.formatDate(new Date(), CFG.TZ, "yyyy-MM-dd'T'HH:mm:ssXXX");
}

function uid_(prefix) {
  return prefix + '_' + Date.now().toString(36) + Utilities.getUuid().replace(/-/g, '').slice(0, 6);
}

function parseArr_(s) {
  try { const a = JSON.parse(s || '[]'); return Array.isArray(a) ? a : []; } catch (e) { return []; }
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
