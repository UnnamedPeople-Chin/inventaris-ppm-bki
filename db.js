'use strict';

const { DatabaseSync } = require('node:sqlite');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const XLSX = require('xlsx');

const ROOT_DIR = __dirname;
const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(ROOT_DIR, 'data');
const DEFAULT_DB_PATH = path.join(DATA_DIR, 'inventaris.db');
const DEFAULT_XLSX_PATH = path.join(DATA_DIR, 'databse.xlsx');
const DEFAULT_HTML_FALLBACK_PATH = path.join(ROOT_DIR, 'Inventaris_PPM_BKI_Lokal.html');
const UPLOADS_DIR = process.env.UPLOADS_DIR ? path.resolve(process.env.UPLOADS_DIR) : path.join(ROOT_DIR, 'uploads');
const DEFAULT_SPREADSHEET_ID = String(process.env.GOOGLE_SPREADSHEET_ID || '1lLvz-jO93kAssHG3xG4YCbxQhQ-IInbs3Ou0JGzxrSE').trim();
const DEFAULT_CREDENTIALS_PATH = path.join(DATA_DIR, 'google-service-account.json');

function pad2(n) {
  return String(n).padStart(2, '0');
}

function nowStr() {
  const d = new Date();
  return `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}/${d.getFullYear()} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function convertExcelDate(val) {
  if (val === null || val === undefined || val === '') return '';
  if (val instanceof Date) {
    if (isNaN(val.getTime())) return '';
    return `${pad2(val.getDate())}/${pad2(val.getMonth() + 1)}/${val.getFullYear()} ${pad2(val.getHours())}:${pad2(val.getMinutes())}`;
  }
  if (typeof val === 'number') {
    if (val > 20000 && val < 100000) {
      const ms = Math.round((val - 25569) * 86400 * 1000);
      const d = new Date(ms);
      return `${pad2(d.getUTCDate())}/${pad2(d.getUTCMonth() + 1)}/${d.getUTCFullYear()} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}`;
    }
    return String(val);
  }
  const s = String(val).trim();
  if (/^\d{5}(\.\d+)?$/.test(s)) {
    const num = parseFloat(s);
    if (num > 20000 && num < 100000) {
      const ms = Math.round((num - 25569) * 86400 * 1000);
      const d = new Date(ms);
      return `${pad2(d.getUTCDate())}/${pad2(d.getUTCMonth() + 1)}/${d.getUTCFullYear()} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}`;
    }
  }
  return s;
}

function cleanStr(val) {
  if (val === null || val === undefined) return '';
  return String(val).trim();
}

function cleanInt(val, fallback = 0) {
  const n = parseInt(val, 10);
  return Number.isFinite(n) ? n : fallback;
}

function cleanYearStr(val) {
  if (val === null || val === undefined || val === '') return '';
  if (typeof val === 'number' && Number.isFinite(val)) {
    return String(Math.round(val));
  }
  return String(val).trim().replace(/\.0+$/, '');
}

function hashPassword(plain) {
  const str = String(plain === null || plain === undefined ? '' : plain);
  if (str.startsWith('scrypt$')) return str;
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(str, salt, 64).toString('hex');
  return `scrypt$${salt}$${hash}`;
}

function verifyPassword(plain, stored) {
  if (!stored) return false;
  const storedStr = String(stored);
  const plainStr = String(plain === null || plain === undefined ? '' : plain);
  if (!storedStr.startsWith('scrypt$')) {
    const a = Buffer.from(plainStr);
    const b = Buffer.from(storedStr);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }
  const parts = storedStr.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, hashHex] = parts;
  const expected = Buffer.from(hashHex, 'hex');
  const derived = crypto.scryptSync(plainStr, salt, 64);
  if (expected.length !== derived.length) return false;
  return crypto.timingSafeEqual(expected, derived);
}

function qrPathForKode(kodeBarang) {
  return '/api/qr/' + encodeURIComponent(String(kodeBarang || '').trim());
}

const KATEGORI_CODE_MAP = {
  'Elektronik': 'E',
  'Furniture': 'F',
  'Perlengkapan Kamar': 'P',
  'Alat Tulis': 'A',
  'Olahraga': 'O',
  'Kebersihan': 'K',
  'Media & Dokumentasi': 'M',
  'Lainnya': 'L'
};

/**
 * Resolve short division/unit code from an explicit prefix or location string.
 */
function inferDivisiCode(divisi, lokasi) {
  const explicit = String(divisi || '').trim().toUpperCase();
  if (/^[A-Z0-9]{2,5}$/.test(explicit)) return explicit;
  const lok = String(lokasi || '').trim().toLowerCase();
  if (/divor|olahraga/.test(lok)) return 'DVR';
  if (/humed|media/.test(lok)) return 'HMD';
  if (/bnc|kebersihan/.test(lok)) return 'BNC';
  if (/khodijah/.test(lok)) return 'KHD';
  if (/astri/.test(lok)) return 'ASR';
  if (/astra/.test(lok)) return 'AST';
  if (/rooftop/.test(lok)) return 'RFT';
  if (/kantor|pendidikan|belajar/.test(lok)) return 'PND';
  if (/kemahasiswaan|kamha/.test(lok)) return 'KMH';
  if (/kemandirian|mandiri|\bkmd\b/.test(lok)) return 'KMD';
  if (/dapur|rumah tangga|\brt\b/.test(lok)) return 'RT';
  return 'PPM';
}

/**
 * Generate the next unique `<DIVISI>.<KATEGORI><001>` asset code.
 */
function generateNextKodeBarang(existingCodes, { divisi = '', lokasi = '', kategori = '' } = {}) {
  const upperExisting = new Set();
  for (const c of existingCodes || []) {
    const clean = String(c || '').trim().toUpperCase();
    if (clean) upperExisting.add(clean);
  }

  const divCode = inferDivisiCode(divisi, lokasi);
  const katLetter = KATEGORI_CODE_MAP[String(kategori || '').trim()] || 'L';
  const prefix = `${divCode}.${katLetter}`;
  const upperPrefix = prefix.toUpperCase();

  let maxNum = 0;
  for (const code of upperExisting) {
    if (!code.startsWith(upperPrefix)) continue;
    const tail = code.slice(upperPrefix.length);
    if (/^\d+$/.test(tail)) {
      const n = parseInt(tail, 10);
      if (n > maxNum) maxNum = n;
    }
  }

  let nextNum = maxNum + 1;
  let candidate = `${prefix}${String(nextNum).padStart(3, '0')}`;
  while (upperExisting.has(candidate.toUpperCase())) {
    nextNum++;
    candidate = `${prefix}${String(nextNum).padStart(3, '0')}`;
  }
  return candidate;
}

function mapInventarisRow(r) {
  if (!r) return null;
  const kode = String(r.kode_barang || '');
  return {
    id: Number(r.id),
    kodeBarang: kode,
    namaBarang: String(r.nama_barang || ''),
    tahun: String(r.tahun || ''),
    bulan: String(r.bulan || ''),
    kategori: String(r.kategori || ''),
    lokasi: String(r.lokasi || ''),
    kondisi: String(r.kondisi || 'Baik'),
    jumlah: Number(r.jumlah) || 0,
    qrCode: r.qr_code ? String(r.qr_code) : qrPathForKode(kode),
    createdDate: String(r.created_date || ''),
    updatedDate: String(r.updated_date || ''),
    foto: String(r.foto || ''),
    catatan: String(r.catatan || '')
  };
}

function mapUserRow(r) {
  if (!r) return null;
  return {
    id: Number(r.id),
    username: String(r.username || ''),
    nama: String(r.nama || ''),
    role: String(r.role || 'Petugas'),
    avatar: String(r.avatar || ''),
    lastLogin: String(r.last_login || ''),
    createdDate: String(r.created_date || '')
  };
}

function mapLogRow(r) {
  if (!r) return null;
  return {
    id: Number(r.id),
    timestamp: String(r.timestamp || ''),
    user: String(r.user || ''),
    action: String(r.action || ''),
    details: String(r.details || ''),
    synced: Number(r.synced) === 1
  };
}

function mapScanLogRow(r) {
  if (!r) return null;
  return {
    id: Number(r.id),
    timestamp: String(r.timestamp || ''),
    kodeBarang: String(r.kode_barang || ''),
    namaBarang: String(r.nama_barang || ''),
    kategori: String(r.kategori || ''),
    lokasi: String(r.lokasi || ''),
    kondisi: String(r.kondisi || ''),
    jumlah: Number(r.jumlah) || 0,
    scannedBy: String(r.scanned_by || ''),
    metode: String(r.metode || 'Scan QR'),
    catatanScan: String(r.catatan_scan || ''),
    synced: Number(r.synced) === 1
  };
}

function getSyncState(db, key, fallback = '') {
  const row = db.prepare('SELECT value FROM sync_state WHERE key = ?').get(String(key));
  return row && row.value !== undefined && row.value !== null ? String(row.value) : fallback;
}

function setSyncState(db, key, value) {
  db.prepare('INSERT OR REPLACE INTO sync_state (key, value) VALUES (?, ?)')
    .run(String(key), value === null || value === undefined ? '' : String(value));
}

function addScanLog(db, entry) {
  const ts = cleanStr(entry.timestamp) || nowStr();
  const kodeBarang = cleanStr(entry.kodeBarang);
  const namaBarang = cleanStr(entry.namaBarang);
  const kategori = cleanStr(entry.kategori);
  const lokasi = cleanStr(entry.lokasi);
  const kondisi = cleanStr(entry.kondisi);
  const jumlah = Math.max(0, cleanInt(entry.jumlah, 0));
  const scannedBy = cleanStr(entry.scannedBy) || 'System';
  const metode = cleanStr(entry.metode) || 'Scan QR';
  const catatanScan = cleanStr(entry.catatanScan);
  const synced = entry.synced ? 1 : 0;

  const info = db.prepare(`
    INSERT INTO scan_logs (timestamp, kode_barang, nama_barang, kategori, lokasi, kondisi, jumlah, scanned_by, metode, catatan_scan, synced)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(ts, kodeBarang, namaBarang, kategori, lokasi, kondisi, jumlah, scannedBy, metode, catatanScan, synced);
  const row = db.prepare('SELECT * FROM scan_logs WHERE id = ?').get(Number(info.lastInsertRowid));
  return mapScanLogRow(row);
}

function getStats(db) {
  const row = db.prepare(`
    SELECT
      COUNT(*) AS totalItem,
      COALESCE(SUM(jumlah), 0) AS totalBarang,
      COALESCE(SUM(CASE WHEN LOWER(TRIM(kondisi)) = 'baik' THEN jumlah ELSE 0 END), 0) AS barangBaik,
      COALESCE(SUM(CASE WHEN LOWER(TRIM(kondisi)) = 'rusak' THEN jumlah ELSE 0 END), 0) AS barangRusak,
      COALESCE(SUM(CASE WHEN LOWER(TRIM(kondisi)) = 'hilang' THEN jumlah ELSE 0 END), 0) AS barangHilang
    FROM inventaris
  `).get();
  return {
    totalBarang: Number(row.totalBarang) || 0,
    totalItem: Number(row.totalItem) || 0,
    barangBaik: Number(row.barangBaik) || 0,
    barangRusak: Number(row.barangRusak) || 0,
    barangHilang: Number(row.barangHilang) || 0
  };
}

function getAllConfig(db) {
  const rows = db.prepare('SELECT key, value FROM config').all();
  const cfg = {};
  for (const r of rows) {
    cfg[String(r.key)] = String(r.value ?? '');
  }
  return cfg;
}

function addLog(db, user, action, details = '') {
  db.prepare('INSERT INTO logs (timestamp, user, action, details, synced) VALUES (?, ?, ?, ?, 0)')
    .run(nowStr(), cleanStr(user) || 'System', cleanStr(action), cleanStr(details));
}

function applyLocalLogoDefaults(configObj) {
  const cfg = { ...configObj };
  if (fs.existsSync(path.join(UPLOADS_DIR, 'logo_ldii.png'))) {
    cfg.logo_kiri = '/uploads/logo_ldii.png';
  }
  if (fs.existsSync(path.join(UPLOADS_DIR, 'logo_ppm.png'))) {
    cfg.logo_kanan = '/uploads/logo_ppm.png';
  } else if (fs.existsSync(path.join(UPLOADS_DIR, 'logo_ppm.jpeg'))) {
    cfg.logo_kanan = '/uploads/logo_ppm.jpeg';
  }
  return cfg;
}

function applyTtdConfigDefaults(db) {
  const insCfg = db.prepare('INSERT OR IGNORE INTO config (key, value) VALUES (?, ?)');
  insCfg.run('jabatan_pimpinan', 'Koordinator PPM');
  insCfg.run('jabatan_petugas', 'Pengurus Barang');
  insCfg.run('ttd_pimpinan', '/uploads/ttd_pimpinan_default.png');
  insCfg.run('ttd_petugas', '');

  const curKep = db.prepare("SELECT value FROM config WHERE key = 'nama_kepsek'").get();
  const curKepVal = curKep ? String(curKep.value || '').trim() : '';
  if (!curKepVal || curKepVal === '(Nama Pimpinan)' || curKepVal === 'Nama Ketua PPM' || curKepVal === 'Egy Jaelani') {
    db.prepare('INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)').run('nama_kepsek', 'Egi Jaelani');
  }
}

function replaceDatabaseContents(db, dataset, opts = {}) {
  const inventaris = Array.isArray(dataset.inventaris) ? dataset.inventaris : [];
  const users = Array.isArray(dataset.users) ? dataset.users : [];
  const logs = Array.isArray(dataset.logs) ? dataset.logs : [];
  let config = dataset.config && typeof dataset.config === 'object' ? { ...dataset.config } : {};

  if (inventaris.length === 0 && users.length === 0) {
    throw new Error('Data restore kosong atau format tidak valid.');
  }

  if (opts.isInitialSeed) {
    config = applyLocalLogoDefaults(config);
  }

  const orderedLogs = opts.reverseLogs ? [...logs].reverse() : logs;
  const logSyncedVal = (opts.isInitialSeed || opts.markLogsSynced) ? 1 : 0;
  const hasScanLogs = Array.isArray(dataset.scanLogs);

  db.exec('BEGIN');
  try {
    db.exec('DELETE FROM inventaris; DELETE FROM users; DELETE FROM logs; DELETE FROM config;');
    if (hasScanLogs) {
      db.exec('DELETE FROM scan_logs;');
      db.exec("DELETE FROM sqlite_sequence WHERE name IN ('inventaris', 'users', 'logs', 'scan_logs');");
    } else {
      db.exec("DELETE FROM sqlite_sequence WHERE name IN ('inventaris', 'users', 'logs');");
    }

    const insertInvWithId = db.prepare(`
      INSERT INTO inventaris (id, kode_barang, nama_barang, tahun, bulan, kategori, lokasi, kondisi, jumlah, qr_code, created_date, updated_date, foto, catatan)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertInvAuto = db.prepare(`
      INSERT INTO inventaris (kode_barang, nama_barang, tahun, bulan, kategori, lokasi, kondisi, jumlah, qr_code, created_date, updated_date, foto, catatan)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    for (const item of inventaris) {
      const kode = cleanStr(item.kodeBarang);
      const nama = cleanStr(item.namaBarang);
      if (!kode || !nama) continue;
      const numId = parseInt(item.id, 10);
      const qr = qrPathForKode(kode);
      const args = [
        kode,
        nama,
        cleanYearStr(item.tahun),
        cleanStr(item.bulan),
        cleanStr(item.kategori) || 'Lainnya',
        cleanStr(item.lokasi),
        cleanStr(item.kondisi) || 'Baik',
        Math.max(0, cleanInt(item.jumlah, 0)),
        qr,
        cleanStr(item.createdDate) || nowStr(),
        cleanStr(item.updatedDate) || nowStr(),
        cleanStr(item.foto),
        cleanStr(item.catatan)
      ];
      if (Number.isInteger(numId) && numId > 0) {
        insertInvWithId.run(numId, ...args);
      } else {
        insertInvAuto.run(...args);
      }
    }

    const insertUserWithId = db.prepare(`
      INSERT INTO users (id, username, password_hash, nama, role, avatar, last_login, created_date)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertUserAuto = db.prepare(`
      INSERT INTO users (username, password_hash, nama, role, avatar, last_login, created_date)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);

    for (const u of users) {
      const username = cleanStr(u.username);
      if (!username) continue;
      const rawPw = u.passwordHash || u.password_hash || u.password || '123456';
      const pwHash = hashPassword(rawPw);
      const numId = parseInt(u.id, 10);
      const args = [
        username,
        pwHash,
        cleanStr(u.nama) || username,
        cleanStr(u.role) || 'Petugas',
        cleanStr(u.avatar),
        cleanStr(u.lastLogin),
        cleanStr(u.createdDate) || nowStr()
      ];
      if (Number.isInteger(numId) && numId > 0) {
        insertUserWithId.run(numId, ...args);
      } else {
        insertUserAuto.run(...args);
      }
    }

    const insertLog = db.prepare('INSERT INTO logs (timestamp, user, action, details, synced) VALUES (?, ?, ?, ?, ?)');
    for (const lg of orderedLogs) {
      const action = cleanStr(lg.action);
      const user = cleanStr(lg.user);
      if (!action && !user) continue;
      insertLog.run(cleanStr(lg.timestamp) || nowStr(), user || 'System', action || '-', cleanStr(lg.details), logSyncedVal);
    }

    if (hasScanLogs) {
      const insertScan = db.prepare(`
        INSERT INTO scan_logs (timestamp, kode_barang, nama_barang, kategori, lokasi, kondisi, jumlah, scanned_by, metode, catatan_scan, synced)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const sl of dataset.scanLogs) {
        const kode = cleanStr(sl.kodeBarang);
        if (!kode) continue;
        insertScan.run(
          cleanStr(sl.timestamp) || nowStr(),
          kode,
          cleanStr(sl.namaBarang),
          cleanStr(sl.kategori),
          cleanStr(sl.lokasi),
          cleanStr(sl.kondisi),
          Math.max(0, cleanInt(sl.jumlah, 0)),
          cleanStr(sl.scannedBy) || 'System',
          cleanStr(sl.metode) || 'Scan QR',
          cleanStr(sl.catatanScan),
          (opts.markLogsSynced || sl.synced) ? 1 : 0
        );
      }
    }

    const insertCfg = db.prepare('INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)');
    for (const [k, v] of Object.entries(config)) {
      const key = cleanStr(k);
      if (!key) continue;
      insertCfg.run(key, v === null || v === undefined ? '' : String(v));
    }
    applyTtdConfigDefaults(db);

    db.exec('COMMIT');
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch (_) {}
    throw err;
  }

  return {
    inventaris: db.prepare('SELECT COUNT(*) AS cnt FROM inventaris').get().cnt,
    users: db.prepare('SELECT COUNT(*) AS cnt FROM users').get().cnt,
    logs: db.prepare('SELECT COUNT(*) AS cnt FROM logs').get().cnt,
    config: db.prepare('SELECT COUNT(*) AS cnt FROM config').get().cnt
  };
}

function parseWorkbookToDataset(buffer) {
  const wb = XLSX.read(buffer, { type: 'buffer', cellDates: false });
  const sheetByName = (target) => {
    const found = wb.SheetNames.find((n) => n.trim().toLowerCase() === target.toLowerCase());
    return found ? wb.Sheets[found] : null;
  };

  const invSheet = sheetByName('Inventaris');
  const usersSheet = sheetByName('Users');
  const logSheet = sheetByName('Log');
  const cfgSheet = sheetByName('Config');

  if (!invSheet && !usersSheet) {
    throw new Error('File Excel harus memiliki sheet "Inventaris" atau "Users".');
  }

  const inventaris = [];
  if (invSheet) {
    const rows = XLSX.utils.sheet_to_json(invSheet, { header: 1, defval: '' });
    for (let i = 1; i < rows.length; i++) {
      const r = rows[i];
      if (!r || (!cleanStr(r[0]) && !cleanStr(r[1]))) continue;
      const kodeBarang = cleanStr(r[1]);
      const namaBarang = cleanStr(r[2]);
      if (!kodeBarang || !namaBarang) continue;
      inventaris.push({
        id: cleanInt(r[0], 0),
        kodeBarang,
        namaBarang,
        tahun: cleanYearStr(r[3]),
        bulan: cleanStr(r[4]),
        kategori: cleanStr(r[5]),
        lokasi: cleanStr(r[6]),
        kondisi: cleanStr(r[7]) || 'Baik',
        jumlah: Math.max(0, cleanInt(r[8], 0)),
        qrCode: qrPathForKode(kodeBarang),
        createdDate: convertExcelDate(r[10]) || nowStr(),
        updatedDate: convertExcelDate(r[11]) || nowStr(),
        foto: cleanStr(r[12]),
        catatan: cleanStr(r[13])
      });
    }
  }

  const users = [];
  if (usersSheet) {
    const rows = XLSX.utils.sheet_to_json(usersSheet, { header: 1, defval: '' });
    for (let i = 1; i < rows.length; i++) {
      const r = rows[i];
      if (!r || !cleanStr(r[1])) continue;
      users.push({
        id: cleanInt(r[0], 0),
        username: cleanStr(r[1]),
        password: cleanStr(r[2]),
        nama: cleanStr(r[3]) || cleanStr(r[1]),
        role: cleanStr(r[4]) || 'Petugas',
        avatar: cleanStr(r[5]),
        lastLogin: convertExcelDate(r[6]),
        createdDate: convertExcelDate(r[7]) || nowStr()
      });
    }
  }

  const logs = [];
  if (logSheet) {
    const rows = XLSX.utils.sheet_to_json(logSheet, { header: 1, defval: '' });
    for (let i = 1; i < rows.length; i++) {
      const r = rows[i];
      if (!r || (!cleanStr(r[0]) && !cleanStr(r[1]) && !cleanStr(r[2]))) continue;
      logs.push({
        timestamp: convertExcelDate(r[0]) || nowStr(),
        user: cleanStr(r[1]) || 'System',
        action: cleanStr(r[2]),
        details: cleanStr(r[3])
      });
    }
  }

  const config = {};
  if (cfgSheet) {
    const rows = XLSX.utils.sheet_to_json(cfgSheet, { header: 1, defval: '' });
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      if (!r) continue;
      const key = cleanStr(r[0]);
      if (!key) continue;
      if (i === 0 && key.toLowerCase() === 'key') continue;
      config[key] = cleanStr(r[1]);
    }
  }

  return { inventaris, users, logs, config };
}

function importFromXlsxBuffer(db, buffer, opts = {}) {
  const dataset = parseWorkbookToDataset(buffer);
  return replaceDatabaseContents(db, dataset, opts);
}

function restoreFromJsonData(db, payload, opts = {}) {
  const data = payload && payload.data && typeof payload.data === 'object' ? payload.data : payload;
  if (!data || typeof data !== 'object') {
    throw new Error('Payload JSON backup tidak valid.');
  }
  return replaceDatabaseContents(db, data, opts);
}

function seedIfEmpty(db) {
  const invCount = db.prepare('SELECT COUNT(*) AS cnt FROM inventaris').get().cnt;
  const userCount = db.prepare('SELECT COUNT(*) AS cnt FROM users').get().cnt;
  if (invCount > 0 || userCount > 0) {
    return { seeded: false };
  }

  if (fs.existsSync(DEFAULT_XLSX_PATH)) {
    const buf = fs.readFileSync(DEFAULT_XLSX_PATH);
    const counts = importFromXlsxBuffer(db, buf, { isInitialSeed: true });
    return { seeded: true, source: 'databse.xlsx', counts };
  }

  if (fs.existsSync(DEFAULT_HTML_FALLBACK_PATH)) {
    const html = fs.readFileSync(DEFAULT_HTML_FALLBACK_PATH, 'utf8');
    const match = html.match(/const DEFAULT_DB\s*=\s*(\{[\s\S]*?\});/);
    if (match) {
      const parsed = JSON.parse(match[1]);
      const counts = restoreFromJsonData(db, parsed, { isInitialSeed: true, reverseLogs: true });
      return { seeded: true, source: 'Inventaris_PPM_BKI_Lokal.html', counts };
    }
  }

  return { seeded: false };
}

function initDb(dbPath = DEFAULT_DB_PATH) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS inventaris (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      kode_barang TEXT NOT NULL UNIQUE COLLATE NOCASE,
      nama_barang TEXT NOT NULL,
      tahun TEXT DEFAULT '',
      bulan TEXT DEFAULT '',
      kategori TEXT DEFAULT '',
      lokasi TEXT DEFAULT '',
      kondisi TEXT DEFAULT 'Baik',
      jumlah INTEGER DEFAULT 0,
      qr_code TEXT DEFAULT '',
      created_date TEXT DEFAULT '',
      updated_date TEXT DEFAULT '',
      foto TEXT DEFAULT '',
      catatan TEXT DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      password_hash TEXT NOT NULL,
      nama TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'Petugas',
      avatar TEXT DEFAULT '',
      last_login TEXT DEFAULT '',
      created_date TEXT DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      timestamp TEXT NOT NULL,
      user TEXT NOT NULL,
      action TEXT NOT NULL,
      details TEXT DEFAULT '',
      synced INTEGER DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS scan_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      timestamp TEXT NOT NULL,
      kode_barang TEXT NOT NULL,
      nama_barang TEXT NOT NULL,
      kategori TEXT DEFAULT '',
      lokasi TEXT DEFAULT '',
      kondisi TEXT DEFAULT '',
      jumlah INTEGER DEFAULT 0,
      scanned_by TEXT NOT NULL,
      metode TEXT DEFAULT 'Scan QR',
      catatan_scan TEXT DEFAULT '',
      synced INTEGER DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS sync_state (
      key TEXT PRIMARY KEY,
      value TEXT DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS config (
      key TEXT PRIMARY KEY,
      value TEXT DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS sessions (
      session_id TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL,
      username TEXT NOT NULL,
      nama TEXT NOT NULL,
      role TEXT NOT NULL,
      avatar TEXT DEFAULT '',
      expires_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS masukan_pengguna (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      kategori TEXT NOT NULL DEFAULT 'Saran',
      pesan TEXT NOT NULL,
      anonim INTEGER NOT NULL DEFAULT 0,
      pengirim_id INTEGER DEFAULT 0,
      pengirim_role TEXT DEFAULT '',
      pengirim_nama TEXT DEFAULT '',
      pengirim_username TEXT DEFAULT '',
      bukti_foto TEXT DEFAULT '',
      meta_teknis TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'Baru',
      catatan_admin TEXT DEFAULT '',
      ditangani_oleh TEXT DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);
    CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
    CREATE INDEX IF NOT EXISTS idx_logs_synced ON logs(synced, id);
    CREATE INDEX IF NOT EXISTS idx_scan_logs_synced ON scan_logs(synced, id);
    CREATE INDEX IF NOT EXISTS idx_scan_logs_kode ON scan_logs(kode_barang);
    CREATE INDEX IF NOT EXISTS idx_inventaris_filter ON inventaris(kategori, lokasi, kondisi);
    CREATE INDEX IF NOT EXISTS idx_masukan_status ON masukan_pengguna(status, id);
  `);

  // Safe migration for existing SQLite databases without logs.synced
  const logCols = db.prepare('PRAGMA table_info(logs)').all().map((c) => String(c.name));
  if (!logCols.includes('synced')) {
    db.exec('ALTER TABLE logs ADD COLUMN synced INTEGER DEFAULT 1;');
  }

  const initState = db.prepare('INSERT OR IGNORE INTO sync_state (key, value) VALUES (?, ?)');
  initState.run('spreadsheet_id', DEFAULT_SPREADSHEET_ID);
  initState.run('auto_sync', '1');
  initState.run('inventaris_dirty', '0');
  initState.run('last_sync_at', '');
  initState.run('last_sync_error', '');

  seedIfEmpty(db);

  if (getSyncState(db, 'ttd_defaults_seeded_v1') !== '1') {
    applyTtdConfigDefaults(db);
    setSyncState(db, 'ttd_defaults_seeded_v1', '1');
  }

  return db;
}

module.exports = {
  DEFAULT_DB_PATH,
  DEFAULT_SPREADSHEET_ID,
  DEFAULT_CREDENTIALS_PATH,
  UPLOADS_DIR,
  initDb,
  hashPassword,
  verifyPassword,
  nowStr,
  qrPathForKode,
  KATEGORI_CODE_MAP,
  inferDivisiCode,
  generateNextKodeBarang,
  getStats,
  mapInventarisRow,
  mapUserRow,
  mapLogRow,
  mapScanLogRow,
  addLog,
  addScanLog,
  getSyncState,
  setSyncState,
  getAllConfig,
  importFromXlsxBuffer,
  restoreFromJsonData
};
