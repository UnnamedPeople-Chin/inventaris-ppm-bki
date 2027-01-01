'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { createApp } = require('./server');
const { syncInventarisFromSheets } = require('./sheets-sync');

const TEST_DB_PATH = path.join(__dirname, 'data', 'test_verify.db');
const TEST_SA_PATH = path.join(__dirname, 'data', 'test_sa.json');

function cleanupTestDb() {
  for (const suffix of ['', '-wal', '-shm']) {
    const p = TEST_DB_PATH + suffix;
    if (fs.existsSync(p)) fs.unlinkSync(p);
  }
  if (fs.existsSync(TEST_SA_PATH)) fs.unlinkSync(TEST_SA_PATH);
}

function createMockGoogleSheetsFetch() {
  let simulateOffline = false;
  let lastJwtAssertion = '';
  const sheets = {
    Inventaris: [],
    Users: [
      ['ID', 'Username', 'Password', 'Nama', 'Role', 'Avatar', 'Last Login', 'Created Date'],
      ['1', 'ADMIN', 'ADMIN', 'Administrator', 'Admin', '', '-', '20/11/2026 09:00']
    ],
    Log: [['Timestamp', 'User', 'Action', 'Details']],
    Config: [
      ['Key', 'Value'],
      ['instansi_baris1', 'YAYASAN BINA KHOIRUL INSAN'],
      ['kota_surat', 'Semarang']
    ]
  };

  function parseRange(rangeStr) {
    const clean = decodeURIComponent(rangeStr);
    const bang = clean.indexOf('!');
    const rawName = bang === -1 ? clean : clean.slice(0, bang);
    const name = rawName.replace(/^'+|'+$/g, '').replace(/''/g, "'");
    const cells = bang === -1 ? '' : clean.slice(bang + 1);
    return { name, cells };
  }

  const fetchFn = async (url, opts = {}) => {
    if (simulateOffline) {
      throw new Error('Network offline (simulated)');
    }
    const u = String(url);
    if (u === 'https://oauth2.googleapis.com/token') {
      const m = String(opts.body || '').match(/assertion=([^&]+)/);
      if (m) lastJwtAssertion = decodeURIComponent(m[1]);
      return new Response(JSON.stringify({ access_token: 'mock-access-token', expires_in: 3600 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    }

    const matchBase = u.match(/^https:\/\/sheets\.googleapis\.com\/v4\/spreadsheets\/([^/?:]+)(.*)$/);
    if (!matchBase) {
      return new Response(JSON.stringify({ error: { message: 'Unknown URL: ' + u } }), { status: 404 });
    }

    const tail = matchBase[2];
    if (tail.startsWith('?fields=')) {
      return new Response(JSON.stringify({
        properties: { title: 'databse (Mock Sheet)' },
        sheets: Object.keys(sheets).map((t) => ({ properties: { title: t } }))
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }

    if (tail === ':batchUpdate') {
      const body = JSON.parse(opts.body || '{}');
      for (const req of body.requests || []) {
        if (req.addSheet && req.addSheet.properties && req.addSheet.properties.title) {
          const title = req.addSheet.properties.title;
          if (!sheets[title]) sheets[title] = [];
        }
      }
      return new Response(JSON.stringify({ replies: [] }), { status: 200 });
    }

    if (tail.startsWith('/values:batchGet')) {
      const qStr = tail.split('?')[1] || '';
      const params = new URLSearchParams(qStr);
      const valueRanges = params.getAll('ranges').map((r) => {
        const { name } = parseRange(r);
        return { range: r, values: sheets[name] || [] };
      });
      return new Response(JSON.stringify({ valueRanges }), { status: 200 });
    }

    const clearMatch = tail.match(/^\/values\/([^:]+):clear$/);
    if (clearMatch) {
      const { name } = parseRange(clearMatch[1]);
      if (sheets[name] && sheets[name].length > 1) {
        sheets[name] = [sheets[name][0]];
      }
      return new Response(JSON.stringify({}), { status: 200 });
    }

    const appendMatch = tail.match(/^\/values\/([^:]+):append/);
    if (appendMatch) {
      const { name } = parseRange(appendMatch[1]);
      const body = JSON.parse(opts.body || '{}');
      if (!sheets[name]) sheets[name] = [];
      for (const row of body.values || []) {
        sheets[name].push(row);
      }
      return new Response(JSON.stringify({ updates: { updatedRows: (body.values || []).length } }), { status: 200 });
    }

    const valMatch = tail.match(/^\/values\/([^?]+)/);
    if (valMatch) {
      const { name, cells } = parseRange(valMatch[1]);
      if ((opts.method || 'GET').toUpperCase() === 'PUT') {
        const body = JSON.parse(opts.body || '{}');
        if (!sheets[name]) sheets[name] = [];
        if (cells === 'A1') {
          if ((body.values || []).length === 1 && sheets[name].length > 0) {
            sheets[name][0] = body.values[0];
          } else {
            sheets[name] = (body.values || []).slice();
          }
        }
        return new Response(JSON.stringify({ updatedRows: (body.values || []).length }), { status: 200 });
      }
      const rows = sheets[name] || [];
      if (cells === 'A1:A1') {
        const v = rows[0] && rows[0][0] ? [[rows[0][0]]] : [];
        return new Response(JSON.stringify({ values: v }), { status: 200 });
      }
      return new Response(JSON.stringify({ values: rows }), { status: 200 });
    }

    return new Response(JSON.stringify({ error: { message: 'Unhandled endpoint ' + tail } }), { status: 400 });
  };

  return {
    fetchFn,
    sheets,
    setOffline: (v) => { simulateOffline = Boolean(v); },
    getLastJwtAssertion: () => lastJwtAssertion
  };
}

async function runTests() {
  cleanupTestDb();

  const mockGoogle = createMockGoogleSheetsFetch();
  const app = createApp({
    dbPath: TEST_DB_PATH,
    credentialsPath: TEST_SA_PATH,
    fetchFn: mockGoogle.fetchFn,
    syncDebounceMs: 60000,
    port: 0
  });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const uploadedFilesToClean = [];

  async function api(route, opts = {}) {
    const headers = Object.assign({}, opts.headers || {});
    if (opts.sessionId) headers['X-Session-Id'] = opts.sessionId;
    if (opts.body && typeof opts.body === 'object') {
      headers['Content-Type'] = 'application/json';
    }
    const res = await fetch(`${baseUrl}${route}`, {
      method: opts.method || 'GET',
      headers,
      body: opts.body && typeof opts.body === 'object' ? JSON.stringify(opts.body) : opts.body
    });
    return res;
  }

  try {
    console.log('1. Verifying auto-seed from data/databse.xlsx...');
    // Check unauthenticated API returns 401
    const unauthRes = await api('/api/system');
    assert.equal(unauthRes.status, 401);

    // Failed login
    const badLogin = await api('/api/auth/login', {
      method: 'POST',
      body: { username: 'ADMIN', password: 'wrongpassword' }
    });
    assert.equal(badLogin.status, 401);
    const badLoginJson = await badLogin.json();
    assert.equal(badLoginJson.success, false);

    // Login as Admin
    const adminLogin = await api('/api/auth/login', {
      method: 'POST',
      body: { username: 'ADMIN', password: 'ADMIN' }
    });
    assert.equal(adminLogin.status, 200);
    const adminData = await adminLogin.json();
    assert.equal(adminData.success, true);
    assert.equal(adminData.user.role, 'Admin');
    const adminSid = adminData.user.sessionId;

    // Session check + security headers + query param session rejection + cookie auth
    const sessCheck = await api('/api/auth/session', { sessionId: adminSid });
    assert.equal(sessCheck.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(sessCheck.headers.get('x-frame-options'), 'DENY');
    assert.ok(sessCheck.headers.get('content-security-policy'), 'CSP header must be set');
    const sessJson = await sessCheck.json();
    assert.equal(sessJson.success, true);
    assert.equal(sessJson.user.username, 'ADMIN');

    assert.equal((await api(`/api/system?sessionId=${encodeURIComponent(adminSid)}`)).status, 401);
    assert.equal((await api('/api/system', { headers: { Cookie: `ppm_session=${encodeURIComponent(adminSid)}` } })).status, 200);

    // System data verification (exact counts from databse.xlsx)
    const sysRes = await api('/api/system', { sessionId: adminSid });
    assert.equal(sysRes.status, 200);
    const sysJson = await sysRes.json();
    assert.equal(sysJson.success, true);
    assert.equal(sysJson.data.inventaris.length, 163, 'Expected 163 assets');
    assert.equal(sysJson.data.stats.totalItem, 163, 'Expected 163 totalItem');
    assert.equal(sysJson.data.stats.totalBarang, 488, 'Expected 488 totalBarang');
    assert.equal(sysJson.data.stats.barangBaik, 480, 'Expected 480 barangBaik');
    assert.equal(sysJson.data.stats.barangRusak, 1, 'Expected 1 barangRusak');
    assert.equal(sysJson.data.stats.barangHilang, 7, 'Expected 7 barangHilang');
    assert.equal(sysJson.data.users.length, 5, 'Expected 5 users');
    assert.ok(sysJson.data.logs.length >= 23, 'Expected >= 23 logs');
    assert.equal(Object.keys(sysJson.data.config).length, 16, 'Expected 16 config keys (12 kop + 4 TTD/jabatan)');
    assert.equal(sysJson.data.config.logo_kanan, '/uploads/logo_ppm.png');
    assert.equal(sysJson.data.config.logo_kiri, '/uploads/logo_ldii.png');
    for (const u of sysJson.data.users) {
      assert.equal(u.password_hash, undefined, 'Users payload must never expose password_hash');
      assert.equal(u.passwordHash, undefined, 'Users payload must never expose passwordHash');
      assert.equal(u.password, undefined, 'Users payload must never expose password');
    }
    console.log('   OK: 163 assets, 488 units (480 Baik, 1 Rusak, 7 Hilang), 5 users, 16 config.');

    console.log('2. Verifying RBAC roles (dewan guru, pengurus, Admin)...');
    const db = app.locals.db;
    // Update test-only known password on koor & kamha or read their password from xlsx? Better: set known test passwords only on test_verify.db or use Admin API to verify/create or check databse.xlsx passwords!
    // Wait: let's check via Admin updating test user or creating test users of role 'dewan guru' and 'pengurus'
    const dgCreate = await api('/api/users', {
      method: 'POST',
      sessionId: adminSid,
      body: { username: 'test_degur', password: 'pw123', nama: 'Test Dewan Guru', role: 'dewan guru' }
    });
    assert.equal(dgCreate.status, 200);
    const pgCreate = await api('/api/users', {
      method: 'POST',
      sessionId: adminSid,
      body: { username: 'test_pengurus', password: 'pw123', nama: 'Test Pengurus', role: 'pengurus' }
    });
    assert.equal(pgCreate.status, 200);

    const dgLogin = await (await api('/api/auth/login', {
      method: 'POST',
      body: { username: 'test_degur', password: 'pw123' }
    })).json();
    const dgSid = dgLogin.user.sessionId;
    assert.equal(dgLogin.user.role, 'dewan guru');

    // dewan guru can view logs & scan-logs
    assert.equal((await api('/api/logs', { sessionId: dgSid })).status, 200);
    assert.equal((await api('/api/scan-logs', { sessionId: dgSid })).status, 200);
    // dewan guru CANNOT delete inventaris
    assert.equal((await api('/api/inventaris/1', { method: 'DELETE', sessionId: dgSid })).status, 403);
    // dewan guru CANNOT access users or update config
    assert.equal((await api('/api/users', { sessionId: dgSid })).status, 403);
    assert.equal((await api('/api/config', { method: 'PUT', sessionId: dgSid, body: { kota_surat: 'X' } })).status, 403);

    const pgLogin = await (await api('/api/auth/login', {
      method: 'POST',
      body: { username: 'test_pengurus', password: 'pw123' }
    })).json();
    const pgSid = pgLogin.user.sessionId;
    // pengurus CANNOT view logs or scan-logs
    assert.equal((await api('/api/logs', { sessionId: pgSid })).status, 403);
    assert.equal((await api('/api/scan-logs', { sessionId: pgSid })).status, 403);
    // pengurus CANNOT modify or upload sticker template, but CAN read it for printing
    assert.equal((await api('/api/sticker-template', { sessionId: pgSid })).status, 200);
    assert.equal((await api('/api/sticker-template', { method: 'PUT', sessionId: pgSid, body: {} })).status, 403);
    assert.equal((await api('/api/upload', {
      method: 'POST',
      sessionId: pgSid,
      body: {
        base64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
        type: 'image/png',
        category: 'template'
      }
    })).status, 403);
    // dewan guru CANNOT modify sticker template
    assert.equal((await api('/api/sticker-template', { method: 'PUT', sessionId: dgSid, body: {} })).status, 403);

    // PIC CAN update sticker template
    const picCreate = await api('/api/users', {
      method: 'POST',
      sessionId: adminSid,
      body: { username: 'test_pic', password: 'pw123', nama: 'Test PIC', role: 'PIC' }
    });
    assert.equal(picCreate.status, 200);
    const picLogin = await (await api('/api/auth/login', {
      method: 'POST',
      body: { username: 'test_pic', password: 'pw123' }
    })).json();
    const picSid = picLogin.user.sessionId;
    assert.equal((await api('/api/sticker-template', { method: 'PUT', sessionId: picSid, body: {} })).status, 200);
    assert.equal((await api('/api/sync/now', { method: 'POST', sessionId: dgSid })).status, 403);
    assert.notEqual((await api('/api/sync/now', { method: 'POST', sessionId: picSid })).status, 403);
    console.log('   OK: RBAC enforced cleanly.');

    console.log('3. Verifying CRUD Inventaris + duplicate code rejection + CRUD User...');
    const addInv = await api('/api/inventaris', {
      method: 'POST',
      sessionId: adminSid,
      body: {
        kodeBarang: 'TST-999',
        namaBarang: 'Proyektor Test',
        tahun: '2026',
        bulan: 'November',
        kategori: 'Elektronik',
        lokasi: 'Aula',
        kondisi: 'Baik',
        jumlah: 2,
        catatan: 'Catatan awal'
      }
    });
    assert.equal(addInv.status, 200);
    const addInvJson = await addInv.json();
    assert.equal(addInvJson.success, true);
    const createdInvId = addInvJson.id;

    // Duplicate code rejected (case-insensitive)
    const dupInv = await api('/api/inventaris', {
      method: 'POST',
      sessionId: adminSid,
      body: { kodeBarang: 'tst-999', namaBarang: 'Duplikat' }
    });
    assert.equal(dupInv.status, 409);

    // Update inventaris including catatan
    const updInv = await api(`/api/inventaris/${createdInvId}`, {
      method: 'PUT',
      sessionId: adminSid,
      body: {
        kodeBarang: 'TST-999',
        namaBarang: 'Proyektor Test Updated',
        tahun: '2026',
        bulan: 'November',
        kategori: 'Elektronik',
        lokasi: 'GSG',
        kondisi: 'Rusak',
        jumlah: 2,
        catatan: 'Lampu redup'
      }
    });
    assert.equal(updInv.status, 200);
    const fetchedInv = await (await api(`/api/inventaris/${createdInvId}`, { sessionId: adminSid })).json();
    assert.equal(fetchedInv.data.namaBarang, 'Proyektor Test Updated');
    assert.equal(fetchedInv.data.catatan, 'Lampu redup');

    // Unsafe foto URL rejected (XSS protection)
    const xssPostInv = await api('/api/inventaris', {
      method: 'POST',
      sessionId: adminSid,
      body: { kodeBarang: 'TST-XSS', namaBarang: 'XSS Probe', foto: 'javascript:alert(1)' }
    });
    assert.equal(xssPostInv.status, 400);

    const xssPutInv = await api(`/api/inventaris/${createdInvId}`, {
      method: 'PUT',
      sessionId: adminSid,
      body: { kodeBarang: 'TST-999', namaBarang: 'Proyektor Test Updated', foto: 'javascript:alert(1)' }
    });
    assert.equal(xssPutInv.status, 400);

    // Login rate limiter blocks on 11th failed attempt
    for (let attempt = 0; attempt < 10; attempt++) {
      const failLogin = await api('/api/auth/login', {
        method: 'POST',
        body: { username: 'ratelimit_probe_user', password: 'bad' }
      });
      assert.equal(failLogin.status, 401);
    }
    const lockedLogin = await api('/api/auth/login', {
      method: 'POST',
      body: { username: 'ratelimit_probe_user', password: 'bad' }
    });
    assert.equal(lockedLogin.status, 429);

    // Delete inventaris
    const delInv = await api(`/api/inventaris/${createdInvId}`, { method: 'DELETE', sessionId: adminSid });
    assert.equal(delInv.status, 200);

    // Auto-generate kodeBarang when omitted in POST /api/inventaris
    const autoAddInv = await api('/api/inventaris', {
      method: 'POST',
      sessionId: adminSid,
      body: {
        namaBarang: 'Mic Auto Test',
        tahun: '2026',
        bulan: 'November',
        kategori: 'Elektronik',
        lokasi: 'Divisi DIVOR',
        kondisi: 'Baik',
        jumlah: 1
      }
    });
    assert.equal(autoAddInv.status, 200);
    const autoAddJson = await autoAddInv.json();
    assert.equal(autoAddJson.success, true);
    assert.equal(autoAddJson.kodeBarang, 'DVR.E002', 'Expected auto-generated code DVR.E002');
    assert.equal((await api(`/api/inventaris/${autoAddJson.id}`, { method: 'DELETE', sessionId: adminSid })).status, 200);

    const kmdAddInv = await api('/api/inventaris', {
      method: 'POST',
      sessionId: adminSid,
      body: {
        namaBarang: 'Etalase Auto Test',
        tahun: '2026',
        bulan: 'November',
        kategori: 'Elektronik',
        lokasi: 'Divisi Kemandirian',
        kondisi: 'Baik',
        jumlah: 1
      }
    });
    assert.equal(kmdAddInv.status, 200);
    const kmdAddJson = await kmdAddInv.json();
    assert.equal(kmdAddJson.success, true);
    assert.equal(kmdAddJson.kodeBarang, 'KMD.E001', 'Expected auto-generated code KMD.E001');
    const repKmdRes = await api('/api/report/print?divisi=KMD', { sessionId: adminSid });
    assert.equal(repKmdRes.status, 200);
    const repKmdHtml = await repKmdRes.text();
    assert.ok(repKmdHtml.includes('Divisi: KMD'), 'Filtered KMD report should show Divisi badge');
    assert.ok(repKmdHtml.includes('KMD.E001'), 'Filtered KMD report should include KMD.E001');
    assert.equal((await api(`/api/inventaris/${kmdAddJson.id}`, { method: 'DELETE', sessionId: adminSid })).status, 200);

    // Self-delete user rejected
    const selfDel = await api(`/api/users/${adminData.user.id}`, { method: 'DELETE', sessionId: adminSid });
    assert.equal(selfDel.status, 400);

    // Cleanup test users
    const allUsers = await (await api('/api/users', { sessionId: adminSid })).json();
    for (const u of allUsers.data) {
      if (u.username === 'test_degur' || u.username === 'test_pengurus' || u.username === 'test_pic') {
        assert.equal((await api(`/api/users/${u.id}`, { method: 'DELETE', sessionId: adminSid })).status, 200);
      }
    }

    // Config update test
    const cfgPut = await api('/api/config', {
      method: 'PUT',
      sessionId: adminSid,
      body: { kota_surat: 'Semarang Kota' }
    });
    assert.equal(cfgPut.status, 200);
    const cfgGet = await (await api('/api/config', { sessionId: adminSid })).json();
    assert.equal(cfgGet.data.kota_surat, 'Semarang Kota');
    // Restore original value
    await api('/api/config', { method: 'PUT', sessionId: adminSid, body: { kota_surat: 'Semarang' } });
    console.log('   OK: CRUD Inventaris, Users, Config passed.');

    console.log('4. Verifying Public Detail (?kode=PND.F001) & Offline QR PNG...');
    const pubRes = await api('/?kode=PND.F001');
    assert.equal(pubRes.status, 200);
    const pubHtml = await pubRes.text();
    assert.ok(pubHtml.includes('box mini'), 'Public page should show item name');
    assert.ok(pubHtml.includes('salah satu tutup boxnya hilang'), 'Public page should show Catatan');
    assert.ok(pubHtml.includes('rel="icon"'), 'Public page should include favicon');
    assert.ok(pubHtml.includes('property="og:image"'), 'Public page should include Open Graph image');

    const qrRes = await api('/api/qr/PND.F001');
    assert.equal(qrRes.status, 200);
    assert.equal(qrRes.headers.get('content-type'), 'image/png');
    const qrBuf = Buffer.from(await qrRes.arrayBuffer());
    assert.deepEqual(qrBuf.subarray(0, 4), Buffer.from([0x89, 0x50, 0x4e, 0x47]), 'QR must be valid PNG');
    assert.ok(qrBuf.readUInt32BE(16) >= 300, 'QR PNG width should be >= 300px for crisp label printing');

    const dotQrRes = await api('/api/qr/DVR.E001');
    assert.equal(dotQrRes.status, 200);
    assert.equal(dotQrRes.headers.get('content-type'), 'image/png');
    const dotQrBuf = Buffer.from(await dotQrRes.arrayBuffer());
    assert.deepEqual(dotQrBuf.subarray(0, 4), Buffer.from([0x89, 0x50, 0x4e, 0x47]), 'Dotted code QR must be valid PNG');
    console.log('   OK: Public detail page & QR PNG passed.');

    console.log('5. Verifying Upload valid & invalid MIME...');
    // Valid 1x1 PNG
    const validPngB64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
    const upOk = await api('/api/upload', {
      method: 'POST',
      sessionId: adminSid,
      body: { base64: validPngB64, filename: 'test.png', type: 'image/png', category: 'inventory' }
    });
    assert.equal(upOk.status, 200);
    const upOkJson = await upOk.json();
    assert.ok(upOkJson.url.startsWith('/uploads/'));
    uploadedFilesToClean.push(path.join(__dirname, 'uploads', path.basename(upOkJson.url)));
    const fetchUploaded = await api(upOkJson.url);
    assert.equal(fetchUploaded.status, 200);

    // Invalid MIME rejected
    const upBad = await api('/api/upload', {
      method: 'POST',
      sessionId: adminSid,
      body: { base64: Buffer.from('console.log(1)').toString('base64'), filename: 'evil.js', type: 'application/javascript', category: 'inventory' }
    });
    assert.equal(upBad.status, 400);

    // Spoofed PNG MIME with plain text payload rejected by magic-bytes check
    const upSpoofPng = await api('/api/upload', {
      method: 'POST',
      sessionId: adminSid,
      body: { base64: Buffer.from('not-actually-a-png-payload').toString('base64'), filename: 'spoof.png', type: 'image/png', category: 'inventory' }
    });
    assert.equal(upSpoofPng.status, 400);
    console.log('   OK: Upload validation passed.');

    console.log('6. Verifying Print Report, XLSX Export, Backup & Restore...');
    const repRes = await api('/api/report/print?kondisi=Rusak', { sessionId: adminSid });
    assert.equal(repRes.status, 200);
    const repHtml = await repRes.text();
    assert.ok(repHtml.includes('YAYASAN BINA KHOIRUL INSAN'));
    assert.ok(repHtml.includes('Card Reader'), 'Filtered Rusak report should include Card Reader');
    assert.ok(!repHtml.includes('box mini'), 'Filtered Rusak report should exclude Baik items');

    const repDivRes = await api('/api/report/print?divisi=HMD', { sessionId: adminSid });
    assert.equal(repDivRes.status, 200);
    const repDivHtml = await repDivRes.text();
    assert.ok(repDivHtml.includes('Divisi: HMD'), 'Filtered HMD report should show Divisi badge');
    assert.ok(repDivHtml.includes('HMD.'), 'Filtered HMD report should include HMD items');
    assert.ok(!repDivHtml.includes('DVR.E001') && !repDivHtml.includes('PND.F001'), 'Filtered HMD report must exclude other divisions');

    const xlsxRes = await api('/api/export/xlsx', { sessionId: adminSid });
    assert.equal(xlsxRes.status, 200);
    const xlsxBuf = Buffer.from(await xlsxRes.arrayBuffer());
    assert.equal(xlsxBuf.subarray(0, 2).toString('utf8'), 'PK', 'Export XLSX must start with PK zip magic');

    const xlsxDivRes = await api('/api/export/xlsx?divisi=HMD', { sessionId: adminSid });
    assert.equal(xlsxDivRes.status, 200);
    const xlsxDivBuf = Buffer.from(await xlsxDivRes.arrayBuffer());
    assert.equal(xlsxDivBuf.subarray(0, 2).toString('utf8'), 'PK', 'Filtered divisi XLSX export must start with PK zip magic');
    assert.ok(xlsxDivBuf.length < xlsxBuf.length, 'Filtered HMD XLSX should be smaller than full export');

    const backupRes = await api('/api/backup', { sessionId: adminSid });
    assert.equal(backupRes.status, 200);
    const backupJson = await backupRes.json();
    assert.equal(backupJson.inventaris.length, 163);
    assert.equal(backupJson.users.length, 5);

    const backupSqliteRes = await api('/api/backup?format=sqlite', { sessionId: adminSid });
    assert.equal(backupSqliteRes.status, 200);
    const sqliteBuf = Buffer.from(await backupSqliteRes.arrayBuffer());
    assert.equal(sqliteBuf.subarray(0, 15).toString('utf8'), 'SQLite format 3');

    // Restore JSON
    const restoreJsonRes = await api('/api/restore', {
      method: 'POST',
      sessionId: adminSid,
      body: backupJson
    });
    assert.equal(restoreJsonRes.status, 200);
    const restoreJsonOut = await restoreJsonRes.json();
    assert.equal(restoreJsonOut.counts.inventaris, 163);

    // Restore XLSX from data/databse.xlsx
    const xlsxMasterB64 = fs.readFileSync(path.join(__dirname, 'data', 'databse.xlsx')).toString('base64');
    const restoreXlsxRes = await api('/api/restore', {
      method: 'POST',
      sessionId: adminSid,
      body: { format: 'xlsx', base64: xlsxMasterB64 }
    });
    assert.equal(restoreXlsxRes.status, 200);
    const restoreXlsxOut = await restoreXlsxRes.json();
    assert.equal(restoreXlsxOut.counts.inventaris, 163);
    assert.equal(restoreXlsxOut.counts.users, 5);
    console.log('   OK: Print Report, Export XLSX, Backup (JSON + SQLite), Restore (JSON + XLSX) passed.');

    console.log('7. Verifying all local vendor & upload assets return HTTP 200...');
    const localAssets = [
      '/',
      '/vendor/chart.umd.min.js',
      '/vendor/sweetalert2.all.min.js',
      '/vendor/html5-qrcode.min.js',
      '/vendor/ink-bleed/datar.webp',
      '/vendor/ink-bleed/tegak.webp',
      '/icons/logo-pembuka.webp',
      '/vendor/fontawesome/css/all.min.css',
      '/vendor/fontawesome/webfonts/fa-solid-900.woff2',
      '/vendor/fontawesome/webfonts/fa-solid-900.ttf',
      '/vendor/fontawesome/webfonts/fa-regular-400.woff2',
      '/vendor/fontawesome/webfonts/fa-regular-400.ttf',
      '/vendor/fontawesome/webfonts/fa-brands-400.woff2',
      '/vendor/fontawesome/webfonts/fa-brands-400.ttf',
      '/uploads/logo_ppm.png',
      '/uploads/logo_ppm.jpeg',
      '/uploads/logo_ldii.png',
      '/uploads/depan_ppm.jpeg',
      '/uploads/depan_ppm_landscape.jpg'
    ];
    for (const asset of localAssets) {
      const r = await api(asset);
      assert.equal(r.status, 200, `Asset ${asset} should return 200`);
    }
    const indexHtml = await (await api('/')).text();
    assert.ok(!indexHtml.includes('google.script'), 'Frontend must not contain google.script');
    assert.ok(indexHtml.includes('id="userRoleInput"'), 'Frontend must use id="userRoleInput"');
    console.log('   OK: All 14 local assets & index.html verified.');

    console.log('8. Verifying Google Sheets API v4 Sync + Log Scan...');
    // Reject invalid Service Account JSON
    const badSaRes = await api('/api/sync/credentials', {
      method: 'POST',
      sessionId: adminSid,
      body: { credentialsJson: '{"type":"web"}' }
    });
    assert.equal(badSaRes.status, 400);

    // Generate valid RSA Service Account JSON for test
    const { privateKey } = crypto.generateKeyPairSync('rsa', {
      modulusLength: 2048,
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      publicKeyEncoding: { type: 'spki', format: 'pem' }
    });
    const fakeSa = {
      type: 'service_account',
      project_id: 'ppm-bki-test',
      private_key_id: 'key-1',
      private_key: privateKey,
      client_email: 'sync-test@ppm-bki-test.iam.gserviceaccount.com',
      token_uri: 'https://oauth2.googleapis.com/token'
    };
    const okSaRes = await api('/api/sync/credentials', {
      method: 'POST',
      sessionId: adminSid,
      body: { credentialsJson: JSON.stringify(fakeSa) }
    });
    assert.equal(okSaRes.status, 200);
    const saStatusJson = await okSaRes.json();
    assert.equal(saStatusJson.data.configured, true);
    assert.equal(saStatusJson.data.clientEmail, fakeSa.client_email);
    assert.equal(JSON.stringify(saStatusJson).includes('PRIVATE KEY'), false, 'Status must never leak private_key');

    // Update Spreadsheet ID via full URL
    const cfgSyncRes = await api('/api/sync/config', {
      method: 'PUT',
      sessionId: adminSid,
      body: {
        spreadsheetId: 'https://docs.google.com/spreadsheets/d/TEST_SHEET_ID_123456789012345/edit#gid=0',
        autoSync: true
      }
    });
    assert.equal(cfgSyncRes.status, 200);
    const cfgSyncJson = await cfgSyncRes.json();
    assert.equal(cfgSyncJson.data.spreadsheetId, 'TEST_SHEET_ID_123456789012345');

    // Test connection (RS256 JWT -> OAuth2 -> Sheets metadata)
    const testConnRes = await api('/api/sync/test', { method: 'POST', sessionId: adminSid, body: {} });
    assert.equal(testConnRes.status, 200);
    const testConnJson = await testConnRes.json();
    assert.equal(testConnJson.success, true);
    assert.equal(testConnJson.title, 'databse (Mock Sheet)');
    assert.equal(mockGoogle.getLastJwtAssertion().split('.').length, 3, 'Expected signed JWT assertion');

    // Record Scan QR -> scan_logs
    const scanRes = await api('/api/scan-log', {
      method: 'POST',
      sessionId: adminSid,
      body: { kodeBarang: 'PND.F001', metode: 'Kamera', catatanScan: 'Dicek lengkap' }
    });
    assert.equal(scanRes.status, 200);
    const scanJson = await scanRes.json();
    assert.equal(scanJson.data.kodeBarang, 'PND.F001');
    assert.equal(scanJson.data.synced, false);

    const scanListRes = await (await api('/api/scan-logs', { sessionId: adminSid })).json();
    assert.ok(scanListRes.data.some((s) => s.kodeBarang === 'PND.F001' && s.catatanScan === 'Dicek lengkap'));

    // Force full push -> Inventaris + Log + Log Scan created & synced
    const pushRes = await api('/api/sync/push', {
      method: 'POST',
      sessionId: adminSid,
      body: { forceFull: true }
    });
    assert.equal(pushRes.status, 200);
    const pushJson = await pushRes.json();
    assert.equal(pushJson.result.pushedInventaris, 163);
    assert.ok(pushJson.result.pushedScans >= 1);
    assert.equal(pushJson.syncStatus.totalPending, 0);
    assert.equal(mockGoogle.sheets.Inventaris.length, 164, 'Mock Inventaris sheet should have header + 163 rows');
    assert.ok(Array.isArray(mockGoogle.sheets['Log Scan']), 'Log Scan sheet must be auto-created');
    assert.ok(mockGoogle.sheets['Log Scan'].length >= 2, 'Log Scan sheet should have header + scan row');

    // Simulate offline: local CRUD & Scan succeed, pending increments, error saved, then recover
    mockGoogle.setOffline(true);
    const offAdd = await api('/api/inventaris', {
      method: 'POST',
      sessionId: adminSid,
      body: {
        kodeBarang: 'SYNC-OFF-1',
        namaBarang: 'Barang Offline Test',
        tahun: '2026',
        bulan: 'November',
        kategori: 'Elektronik',
        lokasi: 'Aula',
        kondisi: 'Baik',
        jumlah: 1
      }
    });
    assert.equal(offAdd.status, 200);
    const offScan = await api('/api/scan-log', {
      method: 'POST',
      sessionId: adminSid,
      body: { kodeBarang: 'SYNC-OFF-1', metode: 'Manual', catatanScan: 'Scan saat offline' }
    });
    assert.equal(offScan.status, 200);

    await app.locals.scheduler.flush();
    const offlineStatus = await (await api('/api/sync/status', { sessionId: adminSid })).json();
    assert.ok(offlineStatus.data.totalPending >= 3, 'Offline changes must stay queued as pending');
    assert.ok(offlineStatus.data.lastSyncError.includes('offline'), 'Offline sync error should be recorded');

    // Network recovers -> Push succeeds and clears queue
    mockGoogle.setOffline(false);
    const recoverPush = await api('/api/sync/push', { method: 'POST', sessionId: adminSid, body: {} });
    assert.equal(recoverPush.status, 200);
    const recoverJson = await recoverPush.json();
    assert.equal(recoverJson.syncStatus.totalPending, 0);
    assert.equal(mockGoogle.sheets.Inventaris.length, 165, 'Mock Inventaris should now have header + 164 rows');

    // Pull from Sheets (remove SYNC-OFF-1 from mock sheet first, verify SQLite syncs back to 163)
    mockGoogle.sheets.Inventaris = mockGoogle.sheets.Inventaris.filter((r, i) => i === 0 || r[1] !== 'SYNC-OFF-1');
    const pullRes = await api('/api/sync/pull', { method: 'POST', sessionId: adminSid, body: {} });
    assert.equal(pullRes.status, 200);
    const pullJson = await pullRes.json();
    assert.equal(pullJson.counts.inventaris, 163);

    // Two-way auto-pull check (syncInventarisFromSheets)
    const dvrIdx = mockGoogle.sheets.Inventaris.findIndex((r, i) => i > 0 && r[1] === 'DVR.O002');
    assert.ok(dvrIdx > 0, 'Expected DVR.O002 in mock Inventaris sheet');
    const origDvrLokasi = mockGoogle.sheets.Inventaris[dvrIdx][6];
    mockGoogle.sheets.Inventaris[dvrIdx][6] = 'Gudang Olahraga';

    const autoPullChanged = await syncInventarisFromSheets(db, { credentialsPath: TEST_SA_PATH, fetchFn: mockGoogle.fetchFn });
    assert.equal(autoPullChanged.success, true);
    assert.equal(autoPullChanged.changed, true);

    const invAfterAutoPull = await (await api('/api/inventaris', { sessionId: adminSid })).json();
    const dvrLocal = invAfterAutoPull.data.find((it) => it.kodeBarang === 'DVR.O002');
    assert.equal(dvrLocal.lokasi, 'Gudang Olahraga');

    // Calling again when unchanged must be a no-op
    const autoPullNoop = await syncInventarisFromSheets(db, { credentialsPath: TEST_SA_PATH, fetchFn: mockGoogle.fetchFn });
    assert.equal(autoPullNoop.success, true);
    assert.equal(autoPullNoop.changed, false);

    // Local pending edit must NOT be overwritten by auto-pull
    const updDirtyRes = await api(`/api/inventaris/${dvrLocal.id}`, {
      method: 'PUT',
      sessionId: adminSid,
      body: { ...dvrLocal, lokasi: 'Aula Utama Lokal' }
    });
    assert.equal(updDirtyRes.status, 200);
    mockGoogle.sheets.Inventaris[dvrIdx][6] = 'Sheet Attempt Overwrite';
    const autoPullSkipped = await syncInventarisFromSheets(db, { credentialsPath: TEST_SA_PATH, fetchFn: mockGoogle.fetchFn });
    assert.equal(autoPullSkipped.success, true);
    assert.equal(autoPullSkipped.skipped, true);
    assert.equal(autoPullSkipped.reason, 'local_pending_push');

    const invPreserved = await (await api('/api/inventaris', { sessionId: adminSid })).json();
    assert.equal(invPreserved.data.find((it) => it.id === dvrLocal.id).lokasi, 'Aula Utama Lokal');

    // Restore DVR.O002 lokasi & clear dirty queue via push so state stays clean
    await api(`/api/inventaris/${dvrLocal.id}`, {
      method: 'PUT',
      sessionId: adminSid,
      body: { ...dvrLocal, lokasi: origDvrLokasi }
    });
    await api('/api/sync/push', { method: 'POST', sessionId: adminSid, body: {} });

    // Sheet row added with blank Kode Barang -> auto-coded in pull and pushed back to sheet
    mockGoogle.sheets.Inventaris.push(['', '', 'Speaker Sheet Auto', '2026', 'November', 'Elektronik', 'Divisi DIVOR', 'Baik', 1]);
    const autoCodeSheetRes = await syncInventarisFromSheets(db, { credentialsPath: TEST_SA_PATH, fetchFn: mockGoogle.fetchFn });
    assert.equal(autoCodeSheetRes.success, true);
    assert.equal(autoCodeSheetRes.changed, true);
    assert.equal(autoCodeSheetRes.autoCodedCount, 1);

    const invWithSheetAuto = await (await api('/api/inventaris', { sessionId: adminSid })).json();
    const sheetAutoItem = invWithSheetAuto.data.find((it) => it.namaBarang === 'Speaker Sheet Auto');
    assert.ok(sheetAutoItem, 'Expected Speaker Sheet Auto in SQLite');
    assert.equal(sheetAutoItem.kodeBarang, 'DVR.E002');
    assert.ok(
      mockGoogle.sheets.Inventaris.some((r, i) => i > 0 && r[1] === 'DVR.E002' && r[2] === 'Speaker Sheet Auto'),
      'Generated code DVR.E002 must be pushed back to Google Sheets'
    );

    // Cleanup Speaker Sheet Auto cleanly
    mockGoogle.sheets.Inventaris = mockGoogle.sheets.Inventaris.filter((r, i) => i === 0 || r[1] !== 'DVR.E002');
    const cleanupPull = await api('/api/sync/pull', { method: 'POST', sessionId: adminSid, body: {} });
    assert.equal(cleanupPull.status, 200);
    console.log('   OK: Google Sheets API v4 2-Way Sync, Auto-Code Sheet Row, Log Scan & Offline Queue passed.');

    console.log('9. Verifying Custom Sticker Template API & Upload...');
    const tplGetRes = await api('/api/sticker-template', { sessionId: adminSid });
    assert.equal(tplGetRes.status, 200);
    const tplDefault = await tplGetRes.json();
    assert.equal(tplDefault.success, true);
    assert.equal(tplDefault.data.qr.x, 50);
    assert.equal(tplDefault.data.grid.cols, 4);

    // Upload template image with category=template
    const tplUpRes = await api('/api/upload', {
      method: 'POST',
      sessionId: adminSid,
      body: { base64: validPngB64, filename: 'stiker-template.png', type: 'image/png', category: 'template' }
    });
    assert.equal(tplUpRes.status, 200);
    const tplUpJson = await tplUpRes.json();
    assert.ok(tplUpJson.url.startsWith('/uploads/tpl_'), 'Template upload should use tpl_ prefix');
    uploadedFilesToClean.push(path.join(__dirname, 'uploads', path.basename(tplUpJson.url)));
    assert.equal((await api(tplUpJson.url)).status, 401, 'Template upload harus terkunci auth');
    assert.equal((await api(tplUpJson.url, { sessionId: adminSid })).status, 200, 'Template upload harus bisa dibuka saat login');

    // Save custom sticker template preset (including typography, weights, halo, maxWidth & rounded QR)
    const customPreset = {
      imageUrl: tplUpJson.url,
      aspectRatio: 1.33,
      fontFamily: 'Poppins',
      textHalo: true,
      qr: { x: 48, y: 38, size: 58, bgWhite: false, rounded: true },
      kode: { show: true, x: 50, y: 78, fontSize: 16, fontWeight: 800, color: '#112233', maxWidth: 60, fontFamily: 'JetBrains Mono' },
      nama: { show: true, x: 50, y: 86, fontSize: 13, fontWeight: 600, color: '#000000', maxWidth: 65, fontFamily: 'inherit' },
      lokasi: { show: false, x: 50, y: 94, fontSize: 10, fontWeight: 500, color: '#555555', maxWidth: 70, fontFamily: 'inherit' },
      grid: { cols: 3, orientation: 'landscape', gapMm: 6, cutBorder: false }
    };
    const tplPutRes = await api('/api/sticker-template', {
      method: 'PUT',
      sessionId: adminSid,
      body: customPreset
    });
    assert.equal(tplPutRes.status, 200);
    const tplPutJson = await tplPutRes.json();
    assert.deepEqual(tplPutJson.data, customPreset);

    const tplVerifyRes = await (await api('/api/sticker-template', { sessionId: adminSid })).json();
    assert.deepEqual(tplVerifyRes.data, customPreset);

    const sysAfterTpl = await (await api('/api/system', { sessionId: adminSid })).json();
    assert.deepEqual(sysAfterTpl.data.stickerTemplate, customPreset);

    // Verify bundled offline sticker fonts return HTTP 200
    assert.equal((await api('/vendor/fonts/sticker-fonts.css')).status, 200);
    assert.equal((await api('/vendor/fonts/plus-jakarta-sans-400-800.woff2')).status, 200);
    assert.equal((await api('/vendor/fonts/jetbrains-mono-400-800.woff2')).status, 200);

    // Verify frontend HTML, split app.css, and split app.js preserve all markers & invariants
    const freshHtml = await (await api('/')).text();
    const appCssRes = await api('/app.css');
    assert.equal(appCssRes.status, 200);
    const appCss = await appCssRes.text();
    const appJsRes = await api('/app.js');
    assert.equal(appJsRes.status, 200);
    const appJs = await appJsRes.text();

    for (const marker of ['href="/app.css"', 'src="/app.js"', 'templatePage', 'menuTemplate', 'stickerPreviewStage', 'id="userRoleInput"', '<option value="PIC">', 'role="dialog"', 'role="status"', 'aria-current="page"', 'rel="icon"', 'property="og:image"', '/uploads/logo_ppm.png', '/uploads/logo_ppm.jpeg', 'property="og:description"', 'login-bg-img', '/uploads/depan_ppm_landscape.jpg', 'kodeDivisi', 'DVR.E001', 'mobileBottomNav', 'sidebarBackdrop', 'kodeModeBadge', 'manifest.webmanifest', 'topbarSyncTools', 'command="--sort"', 'bulkActionBar', 'laporanOpnameSection', 'tabBtnOpname', 'id="filterDivisi"', 'id="tplFilterDivisi"', 'id="btnPrintMassQR"', 'onTplFilterChange()', 'value="KMD"', 'Divisi Kemandirian']) {
      assert.ok(freshHtml.includes(marker), `index.html missing marker: ${marker}`);
    }
    for (const cssMarker of ['scroll-padding-block-start', 'progress.opname-progress', '.bulk-action-bar', '.topbar-sync-pill', '#filterDivisi']) {
      assert.ok(appCss.includes(cssMarker), `app.css missing marker: ${cssMarker}`);
    }
    for (const jsMarker of ['canUserManageTemplate', 'printTemplatedStickers', 'downloadCompositeStickerPng', 'toggleKodeManualMode', 'triggerQuickSyncNow', 'openInventarisWithKondisi', 'openSplitConditionDialog', 'triggerQuickPhotoUpload', 'renderOpnameProgress', 'openInventarisWithLokasi', 'getItemDivisiCode', 'onTplFilterChange', 'DIVISI_LABELS', 'btnPrintMassQR', 'DEFAULT_LOKASI_OPTIONS', 'getMergedLokasiOptions', 'Astra 1', 'Astra 2', 'Astra 3', 'Astri 1', 'Astri 2', 'Astri 3', 'Rooftop Astra', 'Rooftop Astri', 'KMD', 'Divisi Kemandirian']) {
      assert.ok(appJs.includes(jsMarker), `app.js missing marker: ${jsMarker}`);
    }
    assert.ok(!freshHtml.includes('id="btnTemplateStiker"'), 'Duplicate Template Stiker shortcut button should be removed');
    assert.ok(!appJs.includes("localStorage.getItem('sessionId')"), 'Frontend must not read sessionId from localStorage');
    assert.ok(!appJs.includes("localStorage.setItem('sessionId'"), 'Frontend must not store sessionId in localStorage');
    assert.ok(!freshHtml.includes('fa-magic') && !appJs.includes('fa-magic'), 'Frontend must not use generic fa-magic icon');
    assert.ok(!freshHtml.includes('<!--OG_META-->'), 'OG_META placeholder must be replaced');
    assert.ok(!freshHtml.includes('google.script') && !appJs.includes('google.script'), 'Frontend must not contain google.script');
    assert.ok(appJs.includes('repeat(var(--cols), minmax(0, 1fr))'), 'Mass QR grid must prevent column overflow via minmax(0, 1fr)');
    assert.ok(appJs.includes('repeat(${cols}, minmax(0, 1fr))'), 'Templated sticker grid must prevent column overflow via minmax(0, 1fr)');
    assert.ok(appJs.includes('qrLayoutSelect'), 'Mass QR print toolbar must provide layout selector');
    assert.ok(appJs.includes('image-rendering: pixelated'), 'QR print styles must keep modules sharp with pixelated rendering');
    assert.ok(!appJs.includes('repeat(4, 1fr)') && !appJs.includes('repeat(${cols}, 1fr)'), 'Print grids must not use unbounded repeat(..., 1fr)');

    // 10. Verify PWA assets, Quick Photo PATCH, Split-Condition, Bulk Update & PIC Sync Now
    console.log('10. Verifying PWA manifest/SW, Split-Condition, Bulk Update, Quick Photo & PIC Sync...');
    const manifestRes = await api('/manifest.webmanifest');
    assert.equal(manifestRes.status, 200);
    const manifestJson = await manifestRes.json();
    assert.equal(manifestJson.short_name, 'ASET PPM BKI');
    const swRes = await api('/sw.js');
    assert.equal(swRes.status, 200);
    assert.ok((await swRes.text()).includes('CACHE_NAME'));

    // Create an item with qty 4 and split 1 unit to Rusak
    const splitSeedRes = await api('/api/inventaris', {
      method: 'POST',
      sessionId: adminSid,
      body: {
        namaBarang: 'Kipas Uji Split',
        tahun: '2026',
        bulan: 'November',
        kategori: 'Elektronik',
        lokasi: 'Aula',
        kondisi: 'Baik',
        jumlah: 4,
        catatan: '1 unit rusak'
      }
    });
    assert.equal(splitSeedRes.status, 200);
    const splitSeed = await splitSeedRes.json();

    const quickFotoRes = await api(`/api/inventaris/${splitSeed.id}/foto`, {
      method: 'PATCH',
      sessionId: adminSid,
      body: { foto: '/uploads/logo_ppm.png' }
    });
    assert.equal(quickFotoRes.status, 200);
    assert.equal((await quickFotoRes.json()).foto, '/uploads/logo_ppm.png');

    const splitRes = await api(`/api/inventaris/${splitSeed.id}/split`, {
      method: 'POST',
      sessionId: adminSid,
      body: { jumlahPecah: 1, kondisiBaru: 'Rusak', catatanBaru: 'Mati total', catatanSisa: '' }
    });
    assert.equal(splitRes.status, 200);
    const splitJson = await splitRes.json();
    assert.equal(splitJson.data.remainQty, 3);
    assert.equal(splitJson.data.splitQty, 1);
    assert.equal(splitJson.data.kondisiBaru, 'Rusak');
    assert.ok(splitJson.data.newKode && splitJson.data.newKode !== splitSeed.kodeBarang);

    const bulkRes = await api('/api/inventaris/bulk-update', {
      method: 'POST',
      sessionId: adminSid,
      body: { ids: [splitSeed.id, splitJson.data.newId], lokasi: 'Aula Lantai 1' }
    });
    assert.equal(bulkRes.status, 200);
    assert.equal((await bulkRes.json()).updated, 2);

    // Admin /api/sync/now works against mock Google Sheets
    const adminSyncNow = await api('/api/sync/now', { method: 'POST', sessionId: adminSid });
    assert.equal(adminSyncNow.status, 200);
    assert.equal((await adminSyncNow.json()).success, true);
    console.log('   OK: PWA, Quick Photo, Split-Condition, Bulk Update & Sync Now passed.');

    // Verify dynamic Open Graph origin injection behind HTTPS reverse proxy
    const proxyHtml = await new Promise((resolve, reject) => {
      const req = http.request({
        hostname: '127.0.0.1',
        port,
        path: '/',
        method: 'GET',
        headers: {
          Host: 'demo.trycloudflare.com',
          'X-Forwarded-Proto': 'https'
        }
      }, (res) => {
        let data = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => { data += chunk; });
        res.on('end', () => resolve(data));
      });
      req.on('error', reject);
      req.end();
    });
    assert.ok(
      proxyHtml.includes('content="https://demo.trycloudflare.com/uploads/logo_ppm.jpeg"'),
      'Proxy request must inject absolute https://demo.trycloudflare.com og:image URL'
    );
    console.log('   OK: Custom Sticker Template API, Upload, Login Framing & OG Meta passed.');

    // 11. Verify Editable Jabatan, Digital Signature Upload & Print Report HTML
    console.log('11. Verifying Editable Jabatan, Digital TTD Upload & Report Print...');
    const cfgBefore = await (await api('/api/config', { sessionId: adminSid })).json();
    assert.equal(cfgBefore.data.jabatan_pimpinan, 'Koordinator PPM');
    assert.equal(cfgBefore.data.nama_kepsek, 'Egi Jaelani');
    assert.equal(cfgBefore.data.ttd_pimpinan, '/uploads/ttd_pimpinan_default.png');
    assert.equal(cfgBefore.data.ttd_petugas, '');

    const printDefHtml = await (await api('/api/report/print', { sessionId: adminSid })).text();
    assert.ok(printDefHtml.includes('Koordinator PPM') && printDefHtml.includes('Egi Jaelani'));
    assert.ok(printDefHtml.includes('alt="Tanda tangan pimpinan"') && printDefHtml.includes('data:image/png;base64,'));
    assert.ok(!printDefHtml.includes('alt="Tanda tangan pengurus"'), 'Default TTD kanan harus kosong');

    const onePxPng = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    const sigUp = await api('/api/upload', {
      method: 'POST',
      sessionId: adminSid,
      body: { base64: onePxPng, type: 'image/png', filename: 'sig_pengurus.png', category: 'signature' }
    });
    assert.equal(sigUp.status, 200);
    const sigUpJson = await sigUp.json();
    assert.ok(sigUpJson.url.startsWith('/uploads/ttd_custom_'));
    uploadedFilesToClean.push(path.join(__dirname, 'uploads', path.basename(sigUpJson.url)));

    const putCfg = await api('/api/config', {
      method: 'PUT',
      sessionId: adminSid,
      body: {
        jabatan_pimpinan: 'Koordinator PPM BKI',
        jabatan_petugas: 'Koor Sarpras',
        ttd_petugas: sigUpJson.url
      }
    });
    assert.equal(putCfg.status, 200);

    const printUpdHtml = await (await api('/api/report/print', { sessionId: adminSid })).text();
    assert.ok(printUpdHtml.includes('Koordinator PPM BKI') && printUpdHtml.includes('Koor Sarpras'));
    assert.ok(printUpdHtml.includes('alt="Tanda tangan pengurus"'));
    console.log('   OK: Editable Jabatan, Digital TTD & Report Print passed.');

    // 12. Verify READY List Hardening, Uploads Privacy, Sharp WebP, Change Password & Masukan
    console.log('12. Verifying READY List, Uploads Privacy, WebP, Change Password & Masukan...');
    // Healthz
    const hzRes = await fetch(`${baseUrl}/healthz`);
    assert.equal(hzRes.status, 200);
    const hzJson = await hzRes.json();
    assert.equal(hzJson.ok, true);
    assert.ok(hzJson.inventaris > 0 && hzJson.users > 0);

    // Uploads privacy: TTD & template require login, while logo & inv_* remain public
    const unauthTtd = await fetch(`${baseUrl}${sigUpJson.url}`);
    assert.equal(unauthTtd.status, 401, 'TTD digital harus terkunci auth');
    const authTtd = await fetch(`${baseUrl}${sigUpJson.url}`, { headers: { 'x-session-id': adminSid } });
    assert.equal(authTtd.status, 200, 'TTD digital harus bisa dibuka saat login');

    // Sharp WebP thumbnail resize on inv_*
    const invUpRes = await api('/api/upload', {
      method: 'POST',
      sessionId: adminSid,
      body: { base64: onePxPng, type: 'image/png', filename: 'thumb_test.png', category: 'inventory' }
    });
    const invUpJson = await invUpRes.json();
    assert.ok(invUpJson.url.startsWith('/uploads/inv_'));
    uploadedFilesToClean.push(path.join(__dirname, 'uploads', path.basename(invUpJson.url)));
    const webpRes = await fetch(`${baseUrl}${invUpJson.url}?w=160`);
    assert.equal(webpRes.status, 200);
    assert.ok(String(webpRes.headers.get('content-type') || '').includes('webp'), 'Foto inv_*?w=160 harus disajikan sebagai WebP');

    // Global Express error handler: malformed JSON -> 400 plain Bahasa Indonesia (tanpa SyntaxError)
    const badJsonRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"username":'
    });
    assert.equal(badJsonRes.status, 400);
    const badJson = await badJsonRes.json();
    assert.equal(badJson.success, false);
    assert.ok(!String(badJson.message || '').includes('SyntaxError'), 'Error malformed JSON tidak boleh bocor SyntaxError');

    // Change password + rate limit 5 wrong tries -> 429 + Retry-After
    const tmpU = await api('/api/users', {
      method: 'POST',
      sessionId: adminSid,
      body: { username: 'pwtest_ready', password: 'Password123', nama: 'PW Tester', role: 'Petugas' }
    });
    assert.equal(tmpU.status, 200);
    const tmpLogin = await (await api('/api/auth/login', {
      method: 'POST',
      body: { username: 'pwtest_ready', password: 'Password123' }
    })).json();
    const tmpSid = tmpLogin.user.sessionId;
    for (let i = 0; i < 5; i++) {
      const wRes = await api('/api/auth/change-password', {
        method: 'POST',
        sessionId: tmpSid,
        body: { oldPassword: 'salah', newPassword: 'PasswordBaru99' }
      });
      assert.equal(wRes.status, 400);
    }
    const rlPwRes = await api('/api/auth/change-password', {
      method: 'POST',
      sessionId: tmpSid,
      body: { oldPassword: 'salah', newPassword: 'PasswordBaru99' }
    });
    assert.equal(rlPwRes.status, 429);
    assert.ok(Number(rlPwRes.headers.get('retry-after')) > 0, '429 change-password harus kirim Retry-After');

    // Masukan CRUD + lampiran admin-only + WA Alfaro
    const mPost = await api('/api/masukan', {
      method: 'POST',
      sessionId: tmpSid,
      body: { kategori: 'Bug', pesan: 'Tes laporan bug inventaris ready list', anonim: true, buktiBase64: onePxPng, buktiMime: 'image/png', metaTeknis: 'page=inventaris' }
    });
    assert.equal(mPost.status, 200);
    const mPostJson = await mPost.json();
    assert.equal(mPostJson.success, true);
    assert.equal(mPostJson.waContacts.length, 1);
    assert.equal(mPostJson.waContacts[0].phone, '6285691127685');

    const mListNonAdmin = await api('/api/masukan', { sessionId: tmpSid });
    assert.equal(mListNonAdmin.status, 403);
    const mList = await (await api('/api/masukan', { sessionId: adminSid })).json();
    assert.equal(mList.counts.baru, 1);
    const mItem = mList.items[0];
    assert.equal(mItem.pengirimNama, 'Anonim');
    assert.ok(mItem.buktiFoto.startsWith('/uploads/masukan_'));

    const mPhotoNonAdmin = await fetch(`${baseUrl}${mItem.buktiFoto}`, { headers: { 'x-session-id': tmpSid } });
    assert.equal(mPhotoNonAdmin.status, 403, 'Foto masukan_* hanya boleh diakses Admin');
    const mPhotoAdmin = await fetch(`${baseUrl}${mItem.buktiFoto}?w=160`, { headers: { 'x-session-id': adminSid } });
    assert.equal(mPhotoAdmin.status, 200);
    assert.ok(String(mPhotoAdmin.headers.get('content-type') || '').includes('webp'));

    const mPatch = await api(`/api/masukan/${mItem.id}`, {
      method: 'PATCH',
      sessionId: adminSid,
      body: { status: 'Selesai', catatanAdmin: 'Sudah diperbaiki' }
    });
    assert.equal(mPatch.status, 200);
    const mDel = await api(`/api/masukan/${mItem.id}`, { method: 'DELETE', sessionId: adminSid });
    assert.equal(mDel.status, 200);

    // Sheets sync timeout + circuit breaker (3x fail -> cooldown -> bypass manual: true)
    const os = require('node:os');
    const { pushToSheets } = require('./sheets-sync');
    const { initDb: initTmpDb } = require('./db');
    const cbDbPath = path.join(os.tmpdir(), `inv_cb_${Date.now()}.db`);
    const cbCredPath = path.join(os.tmpdir(), `inv_cb_${Date.now()}.json`);
    const { privateKey: cbPrivateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    fs.writeFileSync(cbCredPath, JSON.stringify({
      type: 'service_account',
      client_email: 'cb@test.iam.gserviceaccount.com',
      private_key: cbPrivateKey.export({ type: 'pkcs8', format: 'pem' })
    }));
    const cbDb = initTmpDb(cbDbPath);
    try {
      const hangFetch = () => new Promise(() => {});
      const tRes = await pushToSheets(cbDb, { credentialsPath: cbCredPath, fetchFn: hangFetch, timeoutMs: 80, circuitCooldownMs: 60000 });
      assert.equal(tRes.success, false);
      assert.ok(String(tRes.message || '').includes('terlalu lama'));
      const failFetch = async () => ({ ok: false, status: 503, text: async () => 'unavailable' });
      await pushToSheets(cbDb, { credentialsPath: cbCredPath, fetchFn: failFetch, circuitCooldownMs: 60000 });
      await pushToSheets(cbDb, { credentialsPath: cbCredPath, fetchFn: failFetch, circuitCooldownMs: 60000 });
      let calledDuringCooldown = 0;
      const openRes = await pushToSheets(cbDb, {
        credentialsPath: cbCredPath,
        fetchFn: async () => { calledDuringCooldown++; return { ok: true, text: async () => '{}' }; },
        circuitCooldownMs: 60000
      });
      assert.equal(openRes.circuitOpen, true);
      assert.equal(calledDuringCooldown, 0, 'Auto sync harus di-skip saat circuit breaker terbuka');
      let manualCalled = 0;
      await pushToSheets(cbDb, {
        credentialsPath: cbCredPath,
        fetchFn: async () => { manualCalled++; return { ok: false, status: 500, text: async () => 'err' }; },
        manual: true,
        circuitCooldownMs: 60000
      });
      assert.equal(manualCalled, 1, 'Manual sync harus bypass circuit breaker');
    } finally {
      try { cbDb.close(); } catch (_) {}
      for (const f of [cbDbPath, `${cbDbPath}-wal`, `${cbDbPath}-shm`, cbCredPath]) {
        try { if (fs.existsSync(f)) fs.unlinkSync(f); } catch (_) {}
      }
    }
    console.log('   OK: READY List, Uploads Privacy, WebP, Change Password, Masukan & Sync Circuit Breaker passed.');

    // Keep unused warning quiet
    assert.ok(db);
    console.log('\nALL TESTS PASSED!');
  } finally {
    server.close();
    app.closeDb();
    cleanupTestDb();
    for (const f of uploadedFilesToClean) {
      try { if (fs.existsSync(f)) fs.unlinkSync(f); } catch (_) {}
    }
  }
}

runTests().catch((err) => {
  console.error('TEST FAILED:', err);
  cleanupTestDb();
  process.exit(1);
});
