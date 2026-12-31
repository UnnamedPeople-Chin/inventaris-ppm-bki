'use strict';

const dns = require('node:dns');
dns.setDefaultResultOrder('ipv4first');

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const {
  DEFAULT_SPREADSHEET_ID,
  DEFAULT_CREDENTIALS_PATH,
  nowStr,
  qrPathForKode,
  generateNextKodeBarang,
  mapInventarisRow,
  getSyncState,
  setSyncState,
  restoreFromJsonData
} = require('./db');

const INVENTARIS_HEADER = [
  'ID', 'Kode Barang', 'Nama Barang', 'Tahun', 'Bulan', 'Kategori',
  'Lokasi', 'Kondisi', 'Jumlah', 'QR Code', 'Created Date', 'Updated Date',
  'Foto Barang', 'Catatan'
];
const LOG_HEADER = ['Timestamp', 'User', 'Action', 'Details'];
const SCAN_LOG_HEADER = [
  'Waktu Scan', 'Kode Barang', 'Nama Barang', 'Kategori', 'Lokasi',
  'Kondisi', 'Jumlah', 'Di-scan Oleh', 'Metode', 'Catatan Scan'
];

const tokenCache = new Map();
const activeSyncQueue = new WeakMap();
const circuitState = new WeakMap();
const DEFAULT_FETCH_TIMEOUT_MS = 15000;
const CIRCUIT_FAIL_THRESHOLD = 3;
const CIRCUIT_COOLDOWN_MS = 5 * 60 * 1000;

function getCircuit(db) {
  let st = circuitState.get(db);
  if (!st) {
    st = { consecutiveFailures: 0, openUntil: 0 };
    circuitState.set(db, st);
  }
  return st;
}

async function fetchWithTimeout(fetchFn, url, init = {}, timeoutMs = DEFAULT_FETCH_TIMEOUT_MS) {
  const controller = new AbortController();
  let timer = null;
  try {
    const fetchPromise = fetchFn(url, Object.assign({}, init, { signal: controller.signal }));
    const timeoutPromise = new Promise((_, reject) => {
      timer = setTimeout(() => {
        try { controller.abort(); } catch (_) {}
        const err = new Error('Google Sheets terlalu lama merespons. Layanan inventaris tetap berjalan normal.');
        err.code = 'SHEETS_TIMEOUT';
        reject(err);
      }, timeoutMs);
      if (typeof timer.unref === 'function') timer.unref();
    });
    return await Promise.race([fetchPromise, timeoutPromise]);
  } catch (err) {
    if (err && (err.code === 'SHEETS_TIMEOUT' || err.name === 'AbortError')) {
      throw new Error('Google Sheets terlalu lama merespons. Layanan inventaris tetap berjalan normal.');
    }
    throw err;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function base64Url(input) {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function extractSpreadsheetId(input) {
  const str = String(input || '').trim();
  if (!str) return '';
  const m = str.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  if (m) return m[1];
  return str;
}

function parseServiceAccountRaw(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  const candidates = [s];
  if (!s.startsWith('{')) {
    try {
      candidates.push(Buffer.from(s, 'base64').toString('utf8').trim());
    } catch (_) {}
  }
  for (const cand of candidates) {
    if (!cand.startsWith('{')) continue;
    try {
      const obj = JSON.parse(cand);
      if (obj && obj.type === 'service_account' && obj.client_email && obj.private_key) {
        return obj;
      }
    } catch (_) {}
  }
  return null;
}

function loadServiceAccount(credPath = DEFAULT_CREDENTIALS_PATH) {
  if (credPath && fs.existsSync(credPath)) {
    try {
      const obj = parseServiceAccountRaw(fs.readFileSync(credPath, 'utf8'));
      if (obj) return obj;
    } catch (_) {}
  }
  if (credPath === DEFAULT_CREDENTIALS_PATH && process.env.GOOGLE_SERVICE_ACCOUNT_JSON) {
    return parseServiceAccountRaw(process.env.GOOGLE_SERVICE_ACCOUNT_JSON);
  }
  return null;
}

function clearTokenCacheForEmail(email) {
  if (!email) {
    tokenCache.clear();
    return;
  }
  for (const key of tokenCache.keys()) {
    if (key.startsWith(email + ':')) tokenCache.delete(key);
  }
}

function saveServiceAccount(credPath = DEFAULT_CREDENTIALS_PATH, rawInput) {
  let obj = rawInput;
  if (typeof rawInput === 'string') {
    const trimmed = rawInput.trim();
    if (!trimmed) throw new Error('File kredensial kosong.');
    obj = JSON.parse(trimmed);
  }
  if (!obj || typeof obj !== 'object') {
    throw new Error('Format JSON kredensial tidak valid.');
  }
  if (obj.type !== 'service_account') {
    throw new Error('JSON harus bertipe "service_account" dari Google Cloud Console.');
  }
  if (!obj.client_email || !obj.private_key) {
    throw new Error('JSON Service Account wajib memiliki "client_email" dan "private_key".');
  }
  try {
    crypto.createPrivateKey(String(obj.private_key));
  } catch (err) {
    throw new Error('Private key pada file Service Account tidak valid: ' + err.message);
  }

  fs.mkdirSync(path.dirname(credPath), { recursive: true });
  fs.writeFileSync(credPath, JSON.stringify(obj, null, 2), 'utf8');
  clearTokenCacheForEmail(obj.client_email);
  return obj;
}

function deleteServiceAccount(credPath = DEFAULT_CREDENTIALS_PATH) {
  const existing = loadServiceAccount(credPath);
  if (credPath && fs.existsSync(credPath)) {
    fs.unlinkSync(credPath);
  }
  clearTokenCacheForEmail(existing && existing.client_email);
}

function createServiceAccountJwt(sa) {
  const iat = Math.floor(Date.now() / 1000);
  const exp = iat + 3600;
  const header = base64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = base64Url(JSON.stringify({
    iss: sa.client_email,
    scope: 'https://www.googleapis.com/auth/spreadsheets',
    aud: 'https://oauth2.googleapis.com/token',
    iat,
    exp
  }));
  const signInput = `${header}.${claim}`;
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(signInput);
  signer.end();
  const signature = base64Url(signer.sign(String(sa.private_key)));
  return `${signInput}.${signature}`;
}

async function getAccessToken(sa, fetchFn = globalThis.fetch, timeoutMs = DEFAULT_FETCH_TIMEOUT_MS) {
  const keyHash = crypto.createHash('sha256').update(String(sa.private_key)).digest('hex').slice(0, 12);
  const cacheKey = `${sa.client_email}:${keyHash}`;
  const cached = tokenCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now() + 60_000) {
    return cached.accessToken;
  }

  const assertion = createServiceAccountJwt(sa);
  const body = `grant_type=${encodeURIComponent('urn:ietf:params:oauth:grant-type:jwt-bearer')}&assertion=${encodeURIComponent(assertion)}`;
  const res = await fetchWithTimeout(fetchFn, 'https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body
  }, timeoutMs);
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch (_) {}
  if (!res.ok || !data.access_token) {
    const errMsg = data.error_description || data.error || text || `HTTP ${res.status}`;
    throw new Error('Gagal autentikasi Google OAuth2: ' + errMsg);
  }

  const expiresIn = Number(data.expires_in) || 3600;
  tokenCache.set(cacheKey, {
    accessToken: data.access_token,
    expiresAt: Date.now() + expiresIn * 1000
  });
  return data.access_token;
}

async function sheetsFetch(token, url, opts = {}, fetchFn = globalThis.fetch) {
  const headers = Object.assign({ Authorization: `Bearer ${token}` }, opts.headers || {});
  let body = opts.body;
  if (body && typeof body === 'object') {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(body);
  }

  const timeoutMs = Number.isFinite(opts.timeoutMs) ? Number(opts.timeoutMs) : DEFAULT_FETCH_TIMEOUT_MS;
  const res = await fetchWithTimeout(fetchFn, url, {
    method: opts.method || 'GET',
    headers,
    body
  }, timeoutMs);
  const text = await res.text();
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch (_) {}

  if (!res.ok) {
    const apiMsg = (data && data.error && data.error.message) || text || `HTTP ${res.status}`;
    if (res.status === 403) {
      throw new Error(`Akses Google Sheets ditolak (403). Pastikan file Spreadsheet sudah di-Share ke email Service Account sebagai Editor. Detail: ${apiMsg}`);
    }
    if (res.status === 404) {
      throw new Error(`Google Sheets tidak ditemukan (404). Periksa kembali Spreadsheet ID. Detail: ${apiMsg}`);
    }
    throw new Error(`Google Sheets API error (${res.status}): ${apiMsg}`);
  }
  return data;
}

function a1Range(sheetTitle, cellRange) {
  const escaped = String(sheetTitle).replace(/'/g, "''");
  return `'${escaped}'!${cellRange}`;
}

async function getSpreadsheetMeta(token, spreadsheetId, fetchFn) {
  const url = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}?fields=properties.title,sheets.properties.title`;
  const meta = await sheetsFetch(token, url, {}, fetchFn);
  const title = (meta.properties && meta.properties.title) || 'Google Sheets';
  const titles = new Set((meta.sheets || []).map((s) => s.properties && s.properties.title).filter(Boolean));
  return { title, titles };
}

async function ensureSheetWithHeader(token, spreadsheetId, sheetTitle, headerRow, existingTitlesSet, fetchFn) {
  const baseUrl = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}`;
  if (!existingTitlesSet.has(sheetTitle)) {
    await sheetsFetch(token, `${baseUrl}:batchUpdate`, {
      method: 'POST',
      body: { requests: [{ addSheet: { properties: { title: sheetTitle } } }] }
    }, fetchFn);
    existingTitlesSet.add(sheetTitle);
    const putUrl = `${baseUrl}/values/${encodeURIComponent(a1Range(sheetTitle, 'A1'))}?valueInputOption=RAW`;
    await sheetsFetch(token, putUrl, { method: 'PUT', body: { values: [headerRow] } }, fetchFn);
    return;
  }

  const checkUrl = `${baseUrl}/values/${encodeURIComponent(a1Range(sheetTitle, 'A1:A1'))}`;
  const existing = await sheetsFetch(token, checkUrl, {}, fetchFn);
  const hasHeader = existing && Array.isArray(existing.values) && existing.values[0] && String(existing.values[0][0] || '').trim() !== '';
  if (!hasHeader) {
    const putUrl = `${baseUrl}/values/${encodeURIComponent(a1Range(sheetTitle, 'A1'))}?valueInputOption=RAW`;
    await sheetsFetch(token, putUrl, { method: 'PUT', body: { values: [headerRow] } }, fetchFn);
  }
}

async function testConnection(db, opts = {}) {
  const credPath = opts.credentialsPath || DEFAULT_CREDENTIALS_PATH;
  const fetchFn = opts.fetchFn || globalThis.fetch;
  const sa = loadServiceAccount(credPath);
  if (!sa) {
    return { success: false, message: 'File Service Account JSON belum diupload.' };
  }
  const spreadsheetId = getSyncState(db, 'spreadsheet_id', DEFAULT_SPREADSHEET_ID);
  if (!spreadsheetId) {
    return { success: false, message: 'Spreadsheet ID belum diisi.' };
  }

  try {
    const token = await getAccessToken(sa, fetchFn);
    const meta = await getSpreadsheetMeta(token, spreadsheetId, fetchFn);
    return {
      success: true,
      title: meta.title,
      sheets: [...meta.titles],
      clientEmail: sa.client_email,
      spreadsheetId
    };
  } catch (err) {
    return { success: false, message: err.message };
  }
}

async function runPushInternal(db, opts = {}) {
  const credPath = opts.credentialsPath || DEFAULT_CREDENTIALS_PATH;
  const fetchFn = opts.fetchFn || globalThis.fetch;
  const timeoutMs = Number.isFinite(opts.timeoutMs) ? Number(opts.timeoutMs) : DEFAULT_FETCH_TIMEOUT_MS;
  const cooldownMs = Number.isFinite(opts.circuitCooldownMs) ? Number(opts.circuitCooldownMs) : CIRCUIT_COOLDOWN_MS;
  const sa = loadServiceAccount(credPath);
  if (!sa) {
    return { success: false, skipped: true, message: 'File Service Account JSON belum diupload.' };
  }
  const spreadsheetId = getSyncState(db, 'spreadsheet_id', DEFAULT_SPREADSHEET_ID);
  if (!spreadsheetId) {
    return { success: false, skipped: true, message: 'Spreadsheet ID belum diisi.' };
  }
  const circuit = getCircuit(db);
  const nowMs = Date.now();
  if (!opts.manual && circuit.openUntil > nowMs) {
    const sisaMenit = Math.max(1, Math.ceil((circuit.openUntil - nowMs) / 60000));
    return {
      success: false,
      skipped: true,
      circuitOpen: true,
      message: `Sync otomatis dijeda sementara (${sisaMenit} menit) setelah gagal beruntun. Gunakan Sync Manual untuk mencoba ulang.`
    };
  }

  try {
    const token = await getAccessToken(sa, fetchFn, timeoutMs);
    const meta = await getSpreadsheetMeta(token, spreadsheetId, fetchFn);
    const existingTitles = meta.titles;
    const baseUrl = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}`;

    let pushedInventaris = 0;
    const inventarisDirty = getSyncState(db, 'inventaris_dirty', '0') === '1';
    if (opts.forceFull || inventarisDirty) {
      await ensureSheetWithHeader(token, spreadsheetId, 'Inventaris', INVENTARIS_HEADER, existingTitles, fetchFn);
      await sheetsFetch(token, `${baseUrl}/values/${encodeURIComponent(a1Range('Inventaris', 'A2:N'))}:clear`, {
        method: 'POST',
        body: {}
      }, fetchFn);

      const items = db.prepare('SELECT * FROM inventaris ORDER BY id ASC').all().map(mapInventarisRow);
      const values = [INVENTARIS_HEADER];
      for (const it of items) {
        values.push([
          it.id,
          it.kodeBarang,
          it.namaBarang,
          it.tahun,
          it.bulan,
          it.kategori,
          it.lokasi,
          it.kondisi,
          it.jumlah,
          it.qrCode || qrPathForKode(it.kodeBarang),
          it.createdDate,
          it.updatedDate,
          it.foto,
          it.catatan
        ]);
      }
      await sheetsFetch(token, `${baseUrl}/values/${encodeURIComponent(a1Range('Inventaris', 'A1'))}?valueInputOption=RAW`, {
        method: 'PUT',
        body: { values }
      }, fetchFn);
      setSyncState(db, 'inventaris_dirty', '0');
      pushedInventaris = items.length;
    }

    const pendingLogs = db.prepare('SELECT * FROM logs WHERE synced = 0 ORDER BY id ASC').all();
    if (pendingLogs.length > 0) {
      await ensureSheetWithHeader(token, spreadsheetId, 'Log', LOG_HEADER, existingTitles, fetchFn);
      const logRows = pendingLogs.map((r) => [
        String(r.timestamp || ''),
        String(r.user || ''),
        String(r.action || ''),
        String(r.details || '')
      ]);
      await sheetsFetch(
        token,
        `${baseUrl}/values/${encodeURIComponent(a1Range('Log', 'A:D'))}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`,
        { method: 'POST', body: { values: logRows } },
        fetchFn
      );
      const maxLogId = Number(pendingLogs[pendingLogs.length - 1].id);
      db.prepare('UPDATE logs SET synced = 1 WHERE synced = 0 AND id <= ?').run(maxLogId);
    }

    const pendingScans = db.prepare('SELECT * FROM scan_logs WHERE synced = 0 ORDER BY id ASC').all();
    if (pendingScans.length > 0 || opts.forceFull) {
      await ensureSheetWithHeader(token, spreadsheetId, 'Log Scan', SCAN_LOG_HEADER, existingTitles, fetchFn);
      if (pendingScans.length > 0) {
        const scanRows = pendingScans.map((r) => [
          String(r.timestamp || ''),
          String(r.kode_barang || ''),
          String(r.nama_barang || ''),
          String(r.kategori || ''),
          String(r.lokasi || ''),
          String(r.kondisi || ''),
          Number(r.jumlah) || 0,
          String(r.scanned_by || ''),
          String(r.metode || ''),
          String(r.catatan_scan || '')
        ]);
        await sheetsFetch(
          token,
          `${baseUrl}/values/${encodeURIComponent(a1Range('Log Scan', 'A:J'))}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`,
          { method: 'POST', body: { values: scanRows } },
          fetchFn
        );
        const maxScanId = Number(pendingScans[pendingScans.length - 1].id);
        db.prepare('UPDATE scan_logs SET synced = 1 WHERE synced = 0 AND id <= ?').run(maxScanId);
      }
    }

    circuit.consecutiveFailures = 0;
    circuit.openUntil = 0;
    setSyncState(db, 'last_sync_at', nowStr());
    setSyncState(db, 'last_sync_error', '');

    return {
      success: true,
      pushedInventaris,
      pushedLogs: pendingLogs.length,
      pushedScans: pendingScans.length
    };
  } catch (err) {
    circuit.consecutiveFailures += 1;
    if (circuit.consecutiveFailures >= CIRCUIT_FAIL_THRESHOLD) {
      circuit.openUntil = Date.now() + cooldownMs;
    }
    setSyncState(db, 'last_sync_error', err.message);
    return { success: false, circuitOpen: circuit.openUntil > Date.now(), message: err.message };
  }
}

function normalizeYearStr(val) {
  if (val === null || val === undefined || val === '') return '';
  return String(val).trim().replace(/\.0+$/, '');
}

function parseInventarisSheetRows(invRows = []) {
  const usedCodes = new Set();
  for (let i = 1; i < invRows.length; i++) {
    const r = invRows[i] || [];
    const k = String(r[1] || '').trim();
    if (k) usedCodes.add(k.toUpperCase());
  }

  const byKode = new Map();
  let autoCodedCount = 0;
  for (let i = 1; i < invRows.length; i++) {
    const r = invRows[i] || [];
    const nama = String(r[2] || '').trim();
    if (!nama) continue;

    const kategori = String(r[5] || '').trim() || 'Lainnya';
    const lokasi = String(r[6] || '').trim();
    let kode = String(r[1] || '').trim();
    if (!kode) {
      kode = generateNextKodeBarang(usedCodes, { lokasi, kategori });
      usedCodes.add(kode.toUpperCase());
      autoCodedCount++;
    }

    byKode.set(kode.toLowerCase(), {
      id: parseInt(r[0], 10) || 0,
      kodeBarang: kode,
      namaBarang: nama,
      tahun: normalizeYearStr(r[3]),
      bulan: String(r[4] || '').trim(),
      kategori,
      lokasi,
      kondisi: String(r[7] || 'Baik').trim() || 'Baik',
      jumlah: Math.max(0, parseInt(r[8], 10) || 0),
      qrCode: qrPathForKode(kode),
      createdDate: String(r[10] || '').trim() || nowStr(),
      updatedDate: String(r[11] || '').trim() || nowStr(),
      foto: String(r[12] || '').trim(),
      catatan: String(r[13] || '').trim()
    });
  }
  return { items: [...byKode.values()], autoCodedCount };
}

function hashInventarisList(items = []) {
  const normalized = items.map((it) => [
    String(it.kodeBarang || '').trim(),
    String(it.namaBarang || '').trim(),
    normalizeYearStr(it.tahun),
    String(it.bulan || '').trim(),
    String(it.kategori || '').trim() || 'Lainnya',
    String(it.lokasi || '').trim(),
    String(it.kondisi || 'Baik').trim() || 'Baik',
    Math.max(0, parseInt(it.jumlah, 10) || 0),
    String(it.foto || '').trim(),
    String(it.catatan || '').trim()
  ]);
  normalized.sort((a, b) => a[0].toLowerCase().localeCompare(b[0].toLowerCase()));
  return crypto.createHash('sha256').update(JSON.stringify(normalized)).digest('hex');
}

function enqueueSync(db, fn) {
  const prev = activeSyncQueue.get(db) || Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  activeSyncQueue.set(db, next);
  return next;
}

function pushToSheets(db, opts = {}) {
  return enqueueSync(db, () => runPushInternal(db, opts));
}

async function runPullInventarisInternal(db, opts = {}) {
  const credPath = opts.credentialsPath || DEFAULT_CREDENTIALS_PATH;
  const fetchFn = opts.fetchFn || globalThis.fetch;
  const timeoutMs = Number.isFinite(opts.timeoutMs) ? Number(opts.timeoutMs) : DEFAULT_FETCH_TIMEOUT_MS;
  const cooldownMs = Number.isFinite(opts.circuitCooldownMs) ? Number(opts.circuitCooldownMs) : CIRCUIT_COOLDOWN_MS;
  const sa = loadServiceAccount(credPath);
  if (!sa) {
    return { success: false, skipped: true, reason: 'not_configured' };
  }
  const spreadsheetId = getSyncState(db, 'spreadsheet_id', DEFAULT_SPREADSHEET_ID);
  if (!spreadsheetId) {
    return { success: false, skipped: true, reason: 'not_configured' };
  }
  if (getSyncState(db, 'inventaris_dirty', '0') === '1') {
    return { success: true, skipped: true, changed: false, reason: 'local_pending_push' };
  }
  const circuit = getCircuit(db);
  const nowMs = Date.now();
  if (!opts.manual && circuit.openUntil > nowMs) {
    const sisaMenit = Math.max(1, Math.ceil((circuit.openUntil - nowMs) / 60000));
    return {
      success: false,
      skipped: true,
      circuitOpen: true,
      message: `Sync otomatis dijeda sementara (${sisaMenit} menit) setelah gagal beruntun.`
    };
  }

  try {
    const token = await getAccessToken(sa, fetchFn, timeoutMs);
    const baseUrl = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}`;
    const data = await sheetsFetch(
      token,
      `${baseUrl}/values/${encodeURIComponent(a1Range('Inventaris', 'A:N'))}`,
      { timeoutMs },
      fetchFn
    );
    const { items: remoteItems, autoCodedCount } = parseInventarisSheetRows((data && data.values) || []);
    if (remoteItems.length === 0) {
      return { success: true, skipped: true, changed: false, reason: 'empty_sheet' };
    }

    const localItems = db.prepare('SELECT * FROM inventaris ORDER BY id ASC').all().map(mapInventarisRow);
    const checkTs = nowStr();
    setSyncState(db, 'last_pull_check_at', checkTs);

    if (autoCodedCount === 0 && hashInventarisList(remoteItems) === hashInventarisList(localItems)) {
      return { success: true, changed: false, count: remoteItems.length };
    }

    // Re-check dirty flag after network round-trip so pending web edits are never clobbered
    if (getSyncState(db, 'inventaris_dirty', '0') === '1') {
      return { success: true, skipped: true, changed: false, reason: 'local_pending_push' };
    }

    const existingIdByKode = new Map();
    let maxId = 0;
    for (const loc of localItems) {
      existingIdByKode.set(String(loc.kodeBarang || '').trim().toLowerCase(), Number(loc.id) || 0);
      if (Number(loc.id) > maxId) maxId = Number(loc.id);
    }
    for (const rem of remoteItems) {
      if (Number(rem.id) > maxId) maxId = Number(rem.id);
    }

    const usedIds = new Set();
    const resolved = remoteItems.map((rem) => {
      const kLower = rem.kodeBarang.toLowerCase();
      const prevId = existingIdByKode.get(kLower) || 0;
      let targetId = 0;
      if (prevId > 0 && !usedIds.has(prevId)) {
        targetId = prevId;
      } else if (rem.id > 0 && !usedIds.has(rem.id)) {
        targetId = rem.id;
      } else {
        maxId += 1;
        targetId = maxId;
      }
      usedIds.add(targetId);
      if (targetId > maxId) maxId = targetId;
      return { ...rem, id: targetId };
    });

    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec('DELETE FROM inventaris;');
      const insertStmt = db.prepare(`
        INSERT INTO inventaris (id, kode_barang, nama_barang, tahun, bulan, kategori, lokasi, kondisi, jumlah, qr_code, created_date, updated_date, foto, catatan)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const it of resolved) {
        insertStmt.run(
          it.id,
          it.kodeBarang,
          it.namaBarang,
          it.tahun,
          it.bulan,
          it.kategori,
          it.lokasi,
          it.kondisi,
          it.jumlah,
          it.qrCode,
          it.createdDate,
          it.updatedDate,
          it.foto,
          it.catatan
        );
      }
      db.prepare("DELETE FROM sqlite_sequence WHERE name = 'inventaris'").run();
      if (maxId > 0) {
        db.prepare("INSERT INTO sqlite_sequence (name, seq) VALUES ('inventaris', ?)").run(maxId);
      }
      db.exec('COMMIT');
    } catch (txErr) {
      try { db.exec('ROLLBACK'); } catch (_) {}
      throw txErr;
    }

    circuit.consecutiveFailures = 0;
    circuit.openUntil = 0;
    setSyncState(db, 'last_pull_at', checkTs);
    setSyncState(db, 'last_sync_at', checkTs);
    setSyncState(db, 'last_sync_error', '');

    if (autoCodedCount > 0) {
      setSyncState(db, 'inventaris_dirty', '1');
      await runPushInternal(db, opts);
    }

    return { success: true, changed: true, count: resolved.length, autoCodedCount };
  } catch (err) {
    circuit.consecutiveFailures += 1;
    if (circuit.consecutiveFailures >= CIRCUIT_FAIL_THRESHOLD) {
      circuit.openUntil = Date.now() + cooldownMs;
    }
    setSyncState(db, 'last_sync_error', err.message);
    return { success: false, circuitOpen: circuit.openUntil > Date.now(), message: err.message };
  }
}

function syncInventarisFromSheets(db, opts = {}) {
  return enqueueSync(db, () => runPullInventarisInternal(db, opts));
}

async function pullFromSheets(db, opts = {}) {
  const credPath = opts.credentialsPath || DEFAULT_CREDENTIALS_PATH;
  const fetchFn = opts.fetchFn || globalThis.fetch;
  const sa = loadServiceAccount(credPath);
  if (!sa) {
    return { success: false, message: 'File Service Account JSON belum diupload.' };
  }
  const spreadsheetId = getSyncState(db, 'spreadsheet_id', DEFAULT_SPREADSHEET_ID);
  if (!spreadsheetId) {
    return { success: false, message: 'Spreadsheet ID belum diisi.' };
  }

  try {
    const token = await getAccessToken(sa, fetchFn);
    const meta = await getSpreadsheetMeta(token, spreadsheetId, fetchFn);
    const baseUrl = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}`;

    const ranges = [];
    const rangeKeys = [];
    const tryAdd = (sheetName, range) => {
      if (meta.titles.has(sheetName)) {
        ranges.push(a1Range(sheetName, range));
        rangeKeys.push(sheetName);
      }
    };
    tryAdd('Inventaris', 'A:N');
    tryAdd('Users', 'A:H');
    tryAdd('Log', 'A:D');
    tryAdd('Config', 'A:B');
    tryAdd('Log Scan', 'A:J');

    if (ranges.length === 0) {
      throw new Error('Tidak ada sheet Inventaris / Users yang ditemukan di Google Sheets.');
    }

    const qs = ranges.map((r) => `ranges=${encodeURIComponent(r)}`).join('&');
    const batch = await sheetsFetch(token, `${baseUrl}/values:batchGet?${qs}`, {}, fetchFn);
    const bySheet = {};
    (batch.valueRanges || []).forEach((vr, idx) => {
      bySheet[rangeKeys[idx]] = vr.values || [];
    });

    const { items: inventaris } = parseInventarisSheetRows(bySheet.Inventaris || []);

    const userRows = bySheet.Users || [];
    const users = [];
    for (let i = 1; i < userRows.length; i++) {
      const r = userRows[i] || [];
      const username = String(r[1] || '').trim();
      if (!username) continue;
      users.push({
        id: parseInt(r[0], 10) || 0,
        username,
        password: String(r[2] || '').trim() || '123456',
        nama: String(r[3] || '').trim() || username,
        role: String(r[4] || 'Petugas').trim(),
        avatar: String(r[5] || '').trim(),
        lastLogin: String(r[6] || '').trim(),
        createdDate: String(r[7] || '').trim() || nowStr()
      });
    }

    const logRows = bySheet.Log || [];
    const logs = [];
    for (let i = 1; i < logRows.length; i++) {
      const r = logRows[i] || [];
      if (!r[0] && !r[1] && !r[2]) continue;
      logs.push({
        timestamp: String(r[0] || '').trim() || nowStr(),
        user: String(r[1] || '').trim() || 'System',
        action: String(r[2] || '').trim(),
        details: String(r[3] || '').trim()
      });
    }

    const cfgRows = bySheet.Config || [];
    const config = {};
    for (let i = 0; i < cfgRows.length; i++) {
      const r = cfgRows[i] || [];
      const k = String(r[0] || '').trim();
      if (!k) continue;
      if (i === 0 && k.toLowerCase() === 'key') continue;
      config[k] = String(r[1] || '').trim();
    }

    let scanLogs;
    if (bySheet['Log Scan']) {
      scanLogs = [];
      const sRows = bySheet['Log Scan'];
      for (let i = 1; i < sRows.length; i++) {
        const r = sRows[i] || [];
        const kode = String(r[1] || '').trim();
        if (!kode) continue;
        scanLogs.push({
          timestamp: String(r[0] || '').trim() || nowStr(),
          kodeBarang: kode,
          namaBarang: String(r[2] || '').trim(),
          kategori: String(r[3] || '').trim(),
          lokasi: String(r[4] || '').trim(),
          kondisi: String(r[5] || '').trim(),
          jumlah: Math.max(0, parseInt(r[6], 10) || 0),
          scannedBy: String(r[7] || '').trim() || 'System',
          metode: String(r[8] || 'Scan QR').trim(),
          catatanScan: String(r[9] || '').trim(),
          synced: true
        });
      }
    }

    const dataset = { inventaris, users, logs, config };
    if (scanLogs) dataset.scanLogs = scanLogs;

    const counts = restoreFromJsonData(db, dataset, { isInitialSeed: false, markLogsSynced: true });
    setSyncState(db, 'inventaris_dirty', '0');
    setSyncState(db, 'last_sync_at', nowStr());
    setSyncState(db, 'last_sync_error', '');

    return { success: true, counts, title: meta.title };
  } catch (err) {
    setSyncState(db, 'last_sync_error', err.message);
    return { success: false, message: err.message };
  }
}

function getSyncStatus(db, credPath = DEFAULT_CREDENTIALS_PATH) {
  const sa = loadServiceAccount(credPath);
  const pendingLogs = Number(db.prepare('SELECT COUNT(*) AS cnt FROM logs WHERE synced = 0').get().cnt) || 0;
  const pendingScans = Number(db.prepare('SELECT COUNT(*) AS cnt FROM scan_logs WHERE synced = 0').get().cnt) || 0;
  const inventarisDirty = getSyncState(db, 'inventaris_dirty', '0') === '1';
  const circuit = getCircuit(db);
  return {
    configured: Boolean(sa),
    clientEmail: sa ? String(sa.client_email) : '',
    spreadsheetId: getSyncState(db, 'spreadsheet_id', DEFAULT_SPREADSHEET_ID),
    autoSync: getSyncState(db, 'auto_sync', '1') === '1',
    inventarisDirty,
    pendingLogs,
    pendingScans,
    totalPending: pendingLogs + pendingScans + (inventarisDirty ? 1 : 0),
    lastSyncAt: getSyncState(db, 'last_sync_at', ''),
    lastPullAt: getSyncState(db, 'last_pull_at', ''),
    lastSyncError: getSyncState(db, 'last_sync_error', ''),
    circuitOpen: circuit.openUntil > Date.now()
  };
}

function createAutoSyncScheduler(db, opts = {}) {
  const credPath = opts.credentialsPath || DEFAULT_CREDENTIALS_PATH;
  const fetchFn = opts.fetchFn || globalThis.fetch;
  const debounceMs = opts.debounceMs !== undefined ? Number(opts.debounceMs) : 1200;
  const retryDelays = Array.isArray(opts.retryDelaysMs) ? opts.retryDelaysMs : [30000, 120000, 600000];
  let timer = null;
  let retryTimer = null;
  let retryAttempt = 0;

  const clearRetry = () => {
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
  };

  const runNow = () => {
    const sa = loadServiceAccount(credPath);
    if (!sa) return Promise.resolve({ skipped: true });
    if (getSyncState(db, 'auto_sync', '1') !== '1') return Promise.resolve({ skipped: true });
    return pushToSheets(db, { credentialsPath: credPath, fetchFn }).then((res) => {
      if (res && res.success) {
        retryAttempt = 0;
        clearRetry();
      } else if (res && !res.skipped && !res.circuitOpen && retryAttempt < retryDelays.length) {
        const delay = retryDelays[retryAttempt++];
        clearRetry();
        retryTimer = setTimeout(() => {
          retryTimer = null;
          void runNow();
        }, delay);
        if (typeof retryTimer.unref === 'function') retryTimer.unref();
      }
      return res;
    }).catch((err) => {
      setSyncState(db, 'last_sync_error', err.message);
    });
  };

  return {
    trigger() {
      const sa = loadServiceAccount(credPath);
      if (!sa || getSyncState(db, 'auto_sync', '1') !== '1') return;
      retryAttempt = 0;
      clearRetry();
      if (debounceMs <= 0) {
        void runNow();
        return;
      }
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        void runNow();
      }, debounceMs);
      if (typeof timer.unref === 'function') timer.unref();
    },
    flush() {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      clearRetry();
      return runNow();
    },
    cancel() {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      clearRetry();
    }
  };
}

module.exports = {
  extractSpreadsheetId,
  loadServiceAccount,
  saveServiceAccount,
  deleteServiceAccount,
  testConnection,
  pushToSheets,
  pullFromSheets,
  syncInventarisFromSheets,
  getSyncStatus,
  createAutoSyncScheduler
};
