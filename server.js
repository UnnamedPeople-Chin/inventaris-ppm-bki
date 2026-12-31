'use strict';

const express = require('express');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const crypto = require('node:crypto');
const QRCode = require('qrcode');
const XLSX = require('xlsx');
const sharp = require('sharp');

// VM dipakai berdua dengan Web Absensi: batasi 1 thread dan nonaktifkan cache RAM
sharp.concurrency(1);
sharp.cache(false);
const LEBAR_FOTO = ['160', '1280'];

const ALLOWED_CONFIG_KEYS = new Set([
  'instansi_baris1',
  'instansi_baris2',
  'nama_sekolah',
  'alamat',
  'kontak',
  'logo_kiri',
  'logo_kanan',
  'kota_surat',
  'jabatan_pimpinan',
  'jabatan_petugas',
  'nama_kepsek',
  'nip_kepsek',
  'nama_petugas',
  'nip_petugas',
  'ttd_pimpinan',
  'ttd_petugas',
  'qr_base_url'
]);

const MASUKAN_KATEGORI = new Set(['Bug', 'Saran', 'Kritik']);
const MASUKAN_STATUS = new Set(['Baru', 'Diproses', 'Selesai']);
const WA_MASUKAN_CONTACTS = [
  { role: 'Pengurus Inventaris', nama: 'Alfaro', phone: '6285691127685', display: '+62 856-9112-7685' }
];

function isSecureRequest(req) {
  if (req.secure) return true;
  const proto = String(req.get('x-forwarded-proto') || '').split(',')[0].trim().toLowerCase();
  return proto === 'https';
}

function kirimFotoKecil(uploadsDir, cacheDir) {
  return async (req, res, next) => {
    const m = /^\/((?:inv|masukan)_[\w-]+\.\w+)$/.exec(req.path);
    const lebar = String(req.query.w || '');
    if (!m || !LEBAR_FOTO.includes(lebar)) return next();
    const tujuan = path.join(cacheDir, `${lebar}_${m[1]}.webp`);
    try {
      if (!fs.existsSync(tujuan)) {
        const srcPath = path.join(uploadsDir, m[1]);
        if (!fs.existsSync(srcPath)) return next();
        const isi = await sharp(srcPath, { limitInputPixels: 70e6 })
          .rotate()
          .resize({ width: Number(lebar), withoutEnlargement: true })
          .webp({ quality: 75 })
          .toBuffer();
        const sementara = `${tujuan}.${crypto.randomBytes(4).toString('hex')}`;
        fs.mkdirSync(cacheDir, { recursive: true });
        fs.writeFileSync(sementara, isi);
        fs.renameSync(sementara, tujuan);
      }
      const cacheHdr = m[1].startsWith('inv_') ? 'public, max-age=86400' : 'private, max-age=86400';
      res.set('Cache-Control', cacheHdr);
      return res.type('webp').send(fs.readFileSync(tujuan));
    } catch (_) {
      res.removeHeader('Cache-Control');
      return next();
    }
  };
}

const {
  DEFAULT_DB_PATH,
  DEFAULT_CREDENTIALS_PATH,
  UPLOADS_DIR,
  initDb,
  hashPassword,
  verifyPassword,
  nowStr,
  qrPathForKode,
  generateNextKodeBarang,
  inferDivisiCode,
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
} = require('./db');

const {
  extractSpreadsheetId,
  saveServiceAccount,
  deleteServiceAccount,
  testConnection,
  pushToSheets,
  pullFromSheets,
  syncInventarisFromSheets,
  getSyncStatus,
  createAutoSyncScheduler
} = require('./sheets-sync');

const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
const ALLOWED_MIME_EXT = {
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif'
};

const ALLOWED_STICKER_FONTS = [
  'Plus Jakarta Sans',
  'Poppins',
  'Nunito',
  'Montserrat',
  'JetBrains Mono',
  'Arial'
];
const ALLOWED_STICKER_WEIGHTS = [400, 500, 600, 700, 800];

const DEFAULT_STICKER_TEMPLATE = {
  imageUrl: '',
  aspectRatio: 0.75,
  fontFamily: 'Plus Jakarta Sans',
  textHalo: true,
  qr: { x: 50, y: 42, size: 52, bgWhite: true, rounded: true },
  kode: { show: true, x: 50, y: 74, fontSize: 16, fontWeight: 800, color: '#1e3a8a', maxWidth: 88, fontFamily: 'inherit' },
  nama: { show: true, x: 50, y: 84, fontSize: 12, fontWeight: 600, color: '#0f172a', maxWidth: 88, fontFamily: 'inherit' },
  lokasi: { show: true, x: 50, y: 92, fontSize: 10, fontWeight: 500, color: '#475569', maxWidth: 88, fontFamily: 'inherit' },
  grid: { cols: 4, orientation: 'portrait', gapMm: 4, cutBorder: true }
};

function cleanStickerFont(val, fallback, allowInherit = false) {
  const s = String(val || '').trim();
  if (allowInherit && s === 'inherit') return 'inherit';
  return ALLOWED_STICKER_FONTS.includes(s) ? s : fallback;
}

function cleanStickerWeight(val, fallback) {
  const n = Math.round(Number(val));
  return ALLOWED_STICKER_WEIGHTS.includes(n) ? n : fallback;
}

function clampNum(val, min, max, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n * 100) / 100));
}

function cleanHexColor(val, fallback) {
  const s = String(val || '').trim();
  return /^#[0-9a-fA-F]{6}$/.test(s) ? s.toLowerCase() : fallback;
}

function sanitizeSafeAssetUrl(raw) {
  const s = String(raw === null || raw === undefined ? '' : raw).trim();
  if (!s) return '';
  if (/[\u0000-\u001f\u007f]/.test(s)) return null;
  if (s.startsWith('/uploads/')) {
    if (s.includes('..') || s.includes('\\') || /\s/.test(s)) return null;
    return /^\/uploads\/[a-zA-Z0-9._-]+$/.test(s) ? s : null;
  }
  try {
    const parsed = new URL(s);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
  } catch (_) {}
  return null;
}

function detectImageMagic(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  if (
    buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 &&
    buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a
  ) {
    return { mime: 'image/png', ext: '.png' };
  }
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { mime: 'image/jpeg', ext: '.jpg' };
  }
  const head6 = buf.subarray(0, 6).toString('ascii');
  if (head6 === 'GIF87a' || head6 === 'GIF89a') {
    return { mime: 'image/gif', ext: '.gif' };
  }
  if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') {
    return { mime: 'image/webp', ext: '.webp' };
  }
  return null;
}

function sanitizeTextOverlay(input, defaults) {
  const src = input && typeof input === 'object' ? input : {};
  return {
    show: src.show !== undefined ? Boolean(src.show) : defaults.show,
    x: clampNum(src.x, 0, 100, defaults.x),
    y: clampNum(src.y, 0, 100, defaults.y),
    fontSize: clampNum(src.fontSize, 6, 48, defaults.fontSize),
    fontWeight: cleanStickerWeight(src.fontWeight, defaults.fontWeight),
    color: cleanHexColor(src.color, defaults.color),
    maxWidth: clampNum(src.maxWidth, 20, 96, defaults.maxWidth),
    fontFamily: cleanStickerFont(src.fontFamily, defaults.fontFamily || 'inherit', true)
  };
}

function sanitizeStickerTemplate(input) {
  const src = input && typeof input === 'object' ? input : {};
  const qrSrc = src.qr && typeof src.qr === 'object' ? src.qr : {};
  const gridSrc = src.grid && typeof src.grid === 'object' ? src.grid : {};
  const safeUrl = sanitizeSafeAssetUrl(src.imageUrl) || '';

  return {
    imageUrl: safeUrl,
    aspectRatio: clampNum(src.aspectRatio, 0.2, 5, DEFAULT_STICKER_TEMPLATE.aspectRatio),
    fontFamily: cleanStickerFont(src.fontFamily, DEFAULT_STICKER_TEMPLATE.fontFamily, false),
    textHalo: src.textHalo !== undefined ? Boolean(src.textHalo) : DEFAULT_STICKER_TEMPLATE.textHalo,
    qr: {
      x: clampNum(qrSrc.x, 0, 100, DEFAULT_STICKER_TEMPLATE.qr.x),
      y: clampNum(qrSrc.y, 0, 100, DEFAULT_STICKER_TEMPLATE.qr.y),
      size: clampNum(qrSrc.size, 10, 95, DEFAULT_STICKER_TEMPLATE.qr.size),
      bgWhite: qrSrc.bgWhite !== undefined ? Boolean(qrSrc.bgWhite) : DEFAULT_STICKER_TEMPLATE.qr.bgWhite,
      rounded: qrSrc.rounded !== undefined ? Boolean(qrSrc.rounded) : DEFAULT_STICKER_TEMPLATE.qr.rounded
    },
    kode: sanitizeTextOverlay(src.kode, DEFAULT_STICKER_TEMPLATE.kode),
    nama: sanitizeTextOverlay(src.nama, DEFAULT_STICKER_TEMPLATE.nama),
    lokasi: sanitizeTextOverlay(src.lokasi, DEFAULT_STICKER_TEMPLATE.lokasi),
    grid: {
      cols: Math.round(clampNum(gridSrc.cols, 1, 6, DEFAULT_STICKER_TEMPLATE.grid.cols)),
      orientation: gridSrc.orientation === 'landscape' ? 'landscape' : 'portrait',
      gapMm: clampNum(gridSrc.gapMm, 0, 20, DEFAULT_STICKER_TEMPLATE.grid.gapMm),
      cutBorder: gridSrc.cutBorder !== undefined ? Boolean(gridSrc.cutBorder) : DEFAULT_STICKER_TEMPLATE.grid.cutBorder
    }
  };
}

function getStickerTemplate(db) {
  const raw = getSyncState(db, 'sticker_template', '');
  if (!raw) return sanitizeStickerTemplate(DEFAULT_STICKER_TEMPLATE);
  try {
    return sanitizeStickerTemplate(JSON.parse(raw));
  } catch (_) {
    return sanitizeStickerTemplate(DEFAULT_STICKER_TEMPLATE);
  }
}

function getLanIp() {
  const nets = os.networkInterfaces();
  const candidates = [];
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      const fam = typeof net.family === 'string' ? net.family : String(net.family);
      if ((fam === 'IPv4' || fam === '4') && !net.internal) {
        candidates.push({ name, address: net.address });
      }
    }
  }
  const preferred = candidates.find((c) => !/vethernet|virtual|vmware|vbox|loopback|wsl/i.test(c.name) && /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(c.address));
  if (preferred) return preferred.address;
  const privateAny = candidates.find((c) => /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(c.address));
  return privateAny ? privateAny.address : (candidates[0] ? candidates[0].address : null);
}

function escapeHtml(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function toPreviewImageUrl(url, size) {
  if (!url) return '';
  const str = String(url).trim();
  if (str.startsWith('/uploads/') || str.startsWith('data:')) return str;
  const match = str.match(/(?:\/d\/|[?&]id=)([-\w]{25,})/);
  if (match && /drive\.google\.com|googleusercontent\.com/i.test(str)) {
    return `https://lh3.googleusercontent.com/d/${match[1]}${size ? '=' + size : ''}`;
  }
  return str;
}

function imageToDataUri(url, uploadsDir) {
  if (!url) return '';
  const str = String(url).trim();
  if (str.startsWith('data:')) return str;
  if (str.startsWith('/uploads/')) {
    const fileName = path.basename(str);
    const primaryPath = path.resolve(uploadsDir, fileName);
    const fallbackPath = path.resolve(UPLOADS_DIR, fileName);
    const fullPath = (primaryPath.startsWith(path.resolve(uploadsDir)) && fs.existsSync(primaryPath))
      ? primaryPath
      : ((fallbackPath.startsWith(path.resolve(UPLOADS_DIR)) && fs.existsSync(fallbackPath)) ? fallbackPath : '');
    if (fullPath) {
      const ext = path.extname(fileName).toLowerCase();
      const mimeMap = {
        '.jpg': 'image/jpeg',
        '.jpeg': 'image/jpeg',
        '.png': 'image/png',
        '.webp': 'image/webp',
        '.gif': 'image/gif'
      };
      const mime = mimeMap[ext] || 'image/png';
      const b64 = fs.readFileSync(fullPath).toString('base64');
      return `data:${mime};base64,${b64}`;
    }
    return '';
  }
  return toPreviewImageUrl(str);
}

function parseCookies(req) {
  const header = req.headers.cookie;
  const out = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    try {
      out[k] = decodeURIComponent(v);
    } catch (_) {
      out[k] = v;
    }
  }
  return out;
}

function normalizeRole(role) {
  return String(role || '').trim().toLowerCase();
}

function isAdmin(role) {
  return normalizeRole(role) === 'admin';
}

function canViewLaporan(role) {
  return ['admin', 'pic', 'dewan guru', 'koor div', 'koordinator', 'petugas'].includes(normalizeRole(role));
}

function canDeleteInventaris(role) {
  const r = normalizeRole(role);
  return r !== 'dewan guru' && r !== 'viewer';
}

function canManageTemplate(user) {
  const r = normalizeRole(user && user.role);
  const u = normalizeRole(user && user.username);
  return r === 'admin' || r === 'pic' || u === 'pic';
}

function getItemDivisiCode(item) {
  const kode = String((item && item.kodeBarang) || '').trim().toUpperCase();
  const dotIdx = kode.indexOf('.');
  if (dotIdx > 0) return kode.slice(0, dotIdx);
  return inferDivisiCode('', item && item.lokasi);
}

function filterInventaris(items, query = {}) {
  const fDiv = String(query.divisi || '').trim().toUpperCase();
  const fKat = String(query.kategori || '').trim().toLowerCase();
  const fLok = String(query.lokasi || '').trim().toLowerCase();
  const fKon = String(query.kondisi || '').trim().toLowerCase();
  const fSearch = String(query.search || '').trim().toLowerCase();

  return items.filter((item) => {
    const kat = String(item.kategori || '').trim().toLowerCase();
    const lok = String(item.lokasi || '').trim().toLowerCase();
    const kon = String(item.kondisi || '').trim().toLowerCase();
    if (fDiv && fDiv !== 'ALL' && getItemDivisiCode(item) !== fDiv) return false;
    if (fKat && fKat !== 'all' && kat !== fKat) return false;
    if (fLok && fLok !== 'all' && lok !== fLok) return false;
    if (fKon && fKon !== 'all' && kon !== fKon) return false;
    if (fSearch) {
      const haystack = [
        item.kodeBarang, item.namaBarang, item.tahun, item.bulan,
        item.kategori, item.lokasi, item.kondisi, item.catatan
      ].join(' ').toLowerCase();
      if (!haystack.includes(fSearch)) return false;
    }
    return true;
  });
}

function getRequestOrigin(req) {
  const proto = req.protocol === 'https' ? 'https' : 'http';
  const host = String(req.get('host') || '').replace(/[^a-zA-Z0-9.:_-]/g, '');
  return host ? `${proto}://${host}` : '';
}

function buildSocialMetaTags({ title, description, url, imageUrl, imageWidth, imageHeight }) {
  const tags = [
    `<meta name="description" content="${escapeHtml(description)}">`,
    `<meta property="og:type" content="website">`,
    `<meta property="og:site_name" content="Sistem Inventaris QR Code - PPM BKI">`,
    `<meta property="og:title" content="${escapeHtml(title)}">`,
    `<meta property="og:description" content="${escapeHtml(description)}">`,
    `<meta property="og:image" content="${escapeHtml(imageUrl)}">`,
    `<meta name="twitter:card" content="summary">`,
    `<meta name="twitter:title" content="${escapeHtml(title)}">`,
    `<meta name="twitter:description" content="${escapeHtml(description)}">`,
    `<meta name="twitter:image" content="${escapeHtml(imageUrl)}">`
  ];
  if (url) tags.splice(2, 0, `<meta property="og:url" content="${escapeHtml(url)}">`);
  if (/\.jpe?g(?:$|[?#])/i.test(imageUrl)) {
    tags.splice(tags.findIndex((t) => t.includes('twitter:card')), 0, `<meta property="og:image:type" content="image/jpeg">`);
  }
  if (imageWidth && imageHeight) {
    tags.splice(tags.findIndex((t) => t.includes('twitter:card')), 0,
      `<meta property="og:image:width" content="${Number(imageWidth)}">`,
      `<meta property="og:image:height" content="${Number(imageHeight)}">`
    );
  }
  return tags.join('\n    ');
}

function getQrBaseUrl(req, port, db) {
  const cfgRow = db.prepare("SELECT value FROM config WHERE key = 'app_base_url'").get();
  if (cfgRow && cfgRow.value && String(cfgRow.value).trim()) {
    return String(cfgRow.value).trim().replace(/\/+$/, '');
  }
  const hostHeader = String(req.get('host') || '').trim();
  const hostname = hostHeader.split(':')[0].toLowerCase();
  if (hostHeader && hostname !== 'localhost' && hostname !== '127.0.0.1' && hostname !== '::1') {
    return `${req.protocol}://${hostHeader}`;
  }
  const lanIp = getLanIp();
  const activePort = hostHeader.includes(':') ? hostHeader.split(':')[1] : String(port);
  if (lanIp) {
    return `http://${lanIp}:${activePort}`;
  }
  return `http://${hostHeader || ('localhost:' + port)}`;
}

function renderPublicAssetPage(db, kodeParam, origin = '') {
  const conf = getAllConfig(db);
  const instansi = escapeHtml(conf.nama_sekolah || 'Sistem Inventaris QR Code - PPM BKI');
  const target = String(kodeParam || '').trim().toLowerCase();

  const rows = db.prepare('SELECT * FROM inventaris ORDER BY id ASC').all();
  let found = null;
  for (const r of rows) {
    const item = mapInventarisRow(r);
    const idStr = String(item.id);
    const kodeLower = item.kodeBarang.toLowerCase();
    const qrLegacy = `inv-${idStr}-${kodeLower}`;
    if (kodeLower === target || qrLegacy === target || idStr === target) {
      found = item;
      break;
    }
  }

  let bodyHtml = '';
  if (found) {
    const kLower = found.kondisi.toLowerCase();
    const badgeCls = kLower === 'baik' ? 'badge-success' : (kLower === 'rusak' ? 'badge-warning' : 'badge-danger');
    const safeHref = sanitizeSafeAssetUrl(found.foto);
    const fotoPreview = safeHref ? toPreviewImageUrl(safeHref, 's600') : '';
    const fotoSection = (safeHref && fotoPreview)
      ? `<div class="photo-box"><a href="${escapeHtml(safeHref)}" target="_blank" rel="noopener noreferrer"><img src="${escapeHtml(fotoPreview)}" alt="Foto ${escapeHtml(found.namaBarang)}"></a></div>`
      : `<div class="photo-placeholder">Tidak ada foto barang</div>`;
    const catatanRow = found.catatan
      ? `<div class="row"><span>Catatan / NB</span><strong>${escapeHtml(found.catatan)}</strong></div>`
      : '';

    bodyHtml = `
      ${fotoSection}
      <div class="code-pill">${escapeHtml(found.kodeBarang)}</div>
      <h1>${escapeHtml(found.namaBarang)}</h1>
      <div class="badges">
        <span class="badge ${badgeCls}">${escapeHtml(found.kondisi)}</span>
        <span class="badge badge-loc">${escapeHtml(found.lokasi || '-')}</span>
      </div>
      <div class="details">
        <div class="row"><span>Kategori</span><strong>${escapeHtml(found.kategori || '-')}</strong></div>
        <div class="row"><span>Jumlah</span><strong>${escapeHtml(found.jumlah)} unit</strong></div>
        <div class="row"><span>Pengadaan</span><strong>${escapeHtml([found.tahun, found.bulan].filter(Boolean).join(' ') || '-')}</strong></div>
        ${catatanRow}
        <div class="row"><span>Update Terakhir</span><strong>${escapeHtml(found.updatedDate || '-')}</strong></div>
      </div>
    `;
  } else {
    bodyHtml = `
      <div class="not-found">
        <h2>Barang Tidak Ditemukan</h2>
        <p>Kode <strong>${escapeHtml(kodeParam)}</strong> tidak terdaftar di database inventaris.</p>
      </div>
    `;
  }

  const rawPageTitle = found ? `Detail ${found.kodeBarang} - ${found.namaBarang}` : 'Detail Aset';
  const pageTitle = escapeHtml(rawPageTitle);
  const ogDesc = found
    ? `${found.namaBarang} (${found.kodeBarang}) - Kondisi: ${found.kondisi}, Lokasi: ${found.lokasi || '-'}, Jumlah: ${found.jumlah} unit`
    : 'Detail Aset Inventaris - PPM Bina Khoirul Insan Semarang';
  const rawFoto = found && found.foto ? String(found.foto).trim() : '';
  let ogImage = `${origin}/uploads/logo_ppm.jpeg`;
  if (rawFoto.startsWith('/uploads/')) {
    ogImage = `${origin}${rawFoto}`;
  } else if (/^https?:\/\//i.test(rawFoto)) {
    ogImage = toPreviewImageUrl(rawFoto, 's600');
  }
  const ogUrl = origin ? `${origin}/?kode=${encodeURIComponent(kodeParam || '')}` : '';
  const socialMeta = buildSocialMetaTags({
    title: rawPageTitle,
    description: ogDesc,
    url: ogUrl,
    imageUrl: ogImage
  });

  return `<!DOCTYPE html>
<html lang="id">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">
  <meta name="color-scheme" content="light">
  <script>
    (function () {
      var theme = 'light';
      try { if (localStorage.getItem('color-scheme') === 'dark') theme = 'dark'; } catch (e) {}
      document.documentElement.dataset.theme = theme;
      document.querySelector('meta[name="color-scheme"]').content = theme;
    })();
  </script>
  <title>${pageTitle}</title>
  <link rel="icon" type="image/png" href="/uploads/logo_ppm.png">
  <link rel="apple-touch-icon" href="/uploads/logo_ppm.png">
  <link rel="stylesheet" href="/vendor/fonts/sticker-fonts.css">
  ${socialMeta}
  <style>
    :root {
      color-scheme: light;
      --bg: #f8fafc; --surface: #ffffff; --subtle: #f1f5f9; --border: #e2e8f0;
      --text: #0f172a; --muted: #475569;
      --accent-soft: rgba(37, 99, 235, 0.10); --accent-border: rgba(37, 99, 235, 0.22); --accent-text: #1d4ed8;
      --ok-bg: rgba(5, 150, 105, 0.12); --ok-bd: rgba(5, 150, 105, 0.24); --ok-tx: #047857;
      --warn-bg: rgba(217, 119, 6, 0.13); --warn-bd: rgba(217, 119, 6, 0.26); --warn-tx: #b45309;
      --bad-bg: rgba(225, 29, 72, 0.11); --bad-bd: rgba(225, 29, 72, 0.24); --bad-tx: #be123c;
    }
    :root[data-theme="dark"] {
      color-scheme: dark;
      --bg: #0b0f17; --surface: #131b26; --subtle: #1b2535; --border: #243247;
      --text: #f1f5f9; --muted: #94a3b8;
      --accent-soft: rgba(59, 130, 246, 0.16); --accent-border: rgba(96, 165, 250, 0.28); --accent-text: #60a5fa;
      --ok-bg: rgba(34, 197, 94, 0.15); --ok-bd: rgba(74, 222, 128, 0.26); --ok-tx: #4ade80;
      --warn-bg: rgba(245, 158, 11, 0.16); --warn-bd: rgba(251, 191, 36, 0.28); --warn-tx: #fbbf24;
      --bad-bg: rgba(244, 63, 94, 0.16); --bad-bd: rgba(251, 113, 133, 0.28); --bad-tx: #fb7185;
    }
    :root[data-theme="light"] { color-scheme: light; }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: 'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: var(--bg); color: var(--text); min-height: 100dvh; display: flex; align-items: center; justify-content: center; padding: 16px; -webkit-font-smoothing: antialiased; }
    .card { width: 100%; max-width: 440px; background: var(--surface); border: 1px solid var(--border); border-radius: 16px; box-shadow: 0 12px 28px rgba(0, 0, 0, 0.14); overflow: hidden; }
    .header { background: linear-gradient(135deg, #1e3a8a, #172554); color: #fff; padding: 18px 20px; text-align: center; display: flex; flex-direction: column; align-items: center; gap: 6px; }
    .header-logo { width: 42px; height: 42px; object-fit: contain; display: block; background: transparent; filter: drop-shadow(0 2px 8px rgba(0,0,0,0.3)); }
    .header small { opacity: 0.86; font-size: 11px; letter-spacing: 0.05em; text-transform: uppercase; }
    .header div { font-weight: 700; font-size: 15px; line-height: 1.3; }
    .content { padding: 20px; text-align: center; }
    .photo-box { width: 100%; height: 220px; background: var(--subtle); border: 1px solid var(--border); border-radius: 12px; overflow: hidden; margin-bottom: 16px; display: flex; align-items: center; justify-content: center; }
    .photo-box img { width: 100%; height: 100%; object-fit: contain; }
    .photo-placeholder { width: 100%; padding: 28px; background: var(--subtle); border: 1px dashed var(--border); border-radius: 12px; color: var(--muted); font-size: 13px; margin-bottom: 16px; }
    .code-pill { display: inline-block; font-family: 'JetBrains Mono', ui-monospace, monospace; background: var(--accent-soft); border: 1px solid var(--accent-border); color: var(--accent-text); font-weight: 700; font-size: 13px; padding: 4px 12px; border-radius: 6px; margin-bottom: 10px; }
    h1 { font-size: 21px; color: var(--text); margin-bottom: 12px; line-height: 1.3; }
    .badges { display: flex; gap: 8px; justify-content: center; flex-wrap: wrap; margin-bottom: 18px; }
    .badge { font-size: 12px; font-weight: 600; padding: 4px 10px; border-radius: 6px; border: 1px solid transparent; }
    .badge-success { background: var(--ok-bg); color: var(--ok-tx); border-color: var(--ok-bd); }
    .badge-warning { background: var(--warn-bg); color: var(--warn-tx); border-color: var(--warn-bd); }
    .badge-danger { background: var(--bad-bg); color: var(--bad-tx); border-color: var(--bad-bd); }
    .badge-loc { background: var(--subtle); color: var(--text); border-color: var(--border); }
    .details { text-align: left; border-top: 1px solid var(--border); padding-top: 14px; }
    .row { display: flex; justify-content: space-between; padding: 9px 0; border-bottom: 1px solid var(--border); font-size: 14px; gap: 12px; }
    .row:last-child { border-bottom: none; }
    .row span { color: var(--muted); }
    .row strong { color: var(--text); text-align: right; font-variant-numeric: tabular-nums; }
    .not-found { padding: 24px 8px; color: var(--muted); }
    .not-found h2 { color: var(--bad-tx); margin-bottom: 8px; font-size: 20px; }
    .footer { padding: 14px 20px 20px; text-align: center; }
    .btn { display: inline-block; width: 100%; text-decoration: none; background: #2563eb; color: #fff; font-weight: 600; font-size: 14px; padding: 12px 16px; border-radius: 10px; }
    .btn:focus-visible { outline: 2px solid #60a5fa; outline-offset: 2px; }
  </style>
</head>
<body>
  <main class="card">
    <div class="header">
      <img src="/uploads/logo_ppm.png" alt="Logo PPM Bina Khoirul Insan" width="42" height="42" class="header-logo">
      <small>Detail Aset &amp; Inventaris</small>
      <div>${instansi}</div>
    </div>
    <div class="content">${bodyHtml}</div>
    <div class="footer">
      <a class="btn" href="/">Buka Dashboard Inventaris</a>
    </div>
  </main>
</body>
</html>`;
}

function createApp(options = {}) {
  const dbPath = options.dbPath || DEFAULT_DB_PATH;
  const uploadsDir = options.uploadsDir || UPLOADS_DIR;
  const credentialsPath = options.credentialsPath || DEFAULT_CREDENTIALS_PATH;
  const fetchFn = options.fetchFn || globalThis.fetch;
  const port = Number(options.port || process.env.PORT || 3000);

  fs.mkdirSync(uploadsDir, { recursive: true });
  const db = initDb(dbPath);
  const scheduler = createAutoSyncScheduler(db, {
    credentialsPath,
    fetchFn,
    debounceMs: options.syncDebounceMs
  });
  const app = express();
  app.set('trust proxy', 1);

  app.use((req, res, next) => {
    const mulai = Date.now();
    const alamat = req.path;
    res.on('finish', () => {
      const lama = Date.now() - mulai;
      if (res.statusCode >= 500 || lama >= 1500) {
        console.warn(`${req.method} ${alamat} ${res.statusCode} ${lama} ms`);
      }
    });
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(self), microphone=(), geolocation=()');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://lh3.googleusercontent.com https://drive.google.com; font-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
    );
    next();
  });

  app.locals.db = db;
  app.locals.scheduler = scheduler;
  app.closeDb = () => {
    scheduler.cancel();
    try { db.close(); } catch (_) {}
  };

  app.use(express.json({ limit: '15mb' }));
  // Foto barang (inv_*), logo, dan foto depan tetap publik untuk halaman scan QR & login;
  // TTD digital (ttd_*), template (tpl_*), dan lampiran masukan (masukan_*) dikunci auth.
  const thumbCacheDir = path.join(os.tmpdir(), 'inventaris-thumb', crypto.createHash('sha1').update(path.resolve(uploadsDir)).digest('hex').slice(0, 10));
  app.use('/uploads', (req, res, next) => {
    if (/^\/(logo|depan|inv)_[\w.-]+$/i.test(req.path)) return next();
    return requireAuth(req, res, () => {
      if (/^\/masukan_[\w.-]+$/i.test(req.path)) return requireAdmin(req, res, next);
      return next();
    });
  }, kirimFotoKecil(uploadsDir, thumbCacheDir), express.static(uploadsDir));
  app.use('/vendor', express.static(path.join(__dirname, 'public', 'vendor')));
  app.use(express.static(path.join(__dirname, 'public'), { index: false }));

  function extractSessionId(req) {
    const headerSid = req.get('x-session-id');
    if (headerSid) return String(headerSid).trim();
    const auth = req.get('authorization');
    if (auth && auth.toLowerCase().startsWith('bearer ')) {
      return auth.slice(7).trim();
    }
    const cookies = parseCookies(req);
    if (cookies.ppm_session) return String(cookies.ppm_session).trim();
    return '';
  }

  function loadValidSession(sessionId) {
    if (!sessionId) return null;
    const now = Date.now();
    const row = db.prepare('SELECT * FROM sessions WHERE session_id = ? AND expires_at > ?').get(sessionId, now);
    if (!row) return null;
    db.prepare('UPDATE sessions SET expires_at = ? WHERE session_id = ?').run(now + SESSION_TTL_MS, sessionId);
    return {
      id: Number(row.user_id),
      username: String(row.username),
      nama: String(row.nama),
      role: String(row.role),
      avatar: String(row.avatar || ''),
      sessionId: String(row.session_id)
    };
  }

  function requireAuth(req, res, next) {
    const sid = extractSessionId(req);
    const user = loadValidSession(sid);
    if (!user) {
      return res.status(401).json({ success: false, message: 'Sesi tidak valid atau telah berakhir. Silakan login kembali.' });
    }
    req.user = user;
    next();
  }

  function requireAdmin(req, res, next) {
    if (!isAdmin(req.user.role)) {
      return res.status(403).json({ success: false, message: 'Akses ditolak: Hanya Admin yang dapat mengakses fitur ini.' });
    }
    next();
  }

  function requireCanViewLaporan(req, res, next) {
    if (!canViewLaporan(req.user.role)) {
      return res.status(403).json({ success: false, message: 'Akses ditolak: Role Anda tidak memiliki izin melihat laporan log.' });
    }
    next();
  }

  function requireCanDeleteInventaris(req, res, next) {
    if (!canDeleteInventaris(req.user.role)) {
      return res.status(403).json({ success: false, message: 'Akses ditolak: Role Dewan Guru tidak memiliki izin menghapus data inventaris.' });
    }
    next();
  }

  function requireCanManageTemplate(req, res, next) {
    if (!canManageTemplate(req.user)) {
      return res.status(403).json({ success: false, message: 'Akses ditolak: Hanya Admin dan PIC yang dapat mengubah template stiker QR.' });
    }
    next();
  }

  function requireCanManageSync(req, res, next) {
    if (!canManageTemplate(req.user)) {
      return res.status(403).json({ success: false, message: 'Akses ditolak: Hanya Admin dan PIC yang dapat melakukan sinkronisasi Google Sheets.' });
    }
    next();
  }

  // ==================== PUBLIC ROUTES ====================

  app.get('/healthz', (req, res) => {
    const usersCount = Number(db.prepare('SELECT COUNT(*) AS cnt FROM users').get().cnt) || 0;
    const invCount = Number(db.prepare('SELECT COUNT(*) AS cnt FROM inventaris').get().cnt) || 0;
    return res.json({ ok: true, users: usersCount, inventaris: invCount });
  });

  app.get('/manifest.webmanifest', (req, res) => {
    res.set('Content-Type', 'application/manifest+json; charset=utf-8');
    res.set('Cache-Control', 'no-cache');
    return res.sendFile(path.join(__dirname, 'public', 'manifest.webmanifest'));
  });

  app.get('/sw.js', (req, res) => {
    res.set('Content-Type', 'application/javascript; charset=utf-8');
    res.set('Cache-Control', 'no-cache');
    res.set('Service-Worker-Allowed', '/');
    return res.sendFile(path.join(__dirname, 'public', 'sw.js'));
  });

  app.get('/', (req, res) => {
    const origin = getRequestOrigin(req);
    if (req.query && req.query.kode) {
      res.set('Content-Type', 'text/html; charset=utf-8');
      return res.send(renderPublicAssetPage(db, req.query.kode, origin));
    }
    const indexPath = path.join(__dirname, 'public', 'index.html');
    const html = fs.readFileSync(indexPath, 'utf8');
    const ogMeta = buildSocialMetaTags({
      title: 'Sistem Inventaris QR Code - PPM BKI',
      description: 'Manajemen Aset, Scan QR, dan Stock Opname - Pondok Pesantren Mahasiswa Bina Khoirul Insan Semarang',
      url: origin ? `${origin}/` : '',
      imageUrl: `${origin}/uploads/logo_ppm.jpeg`,
      imageWidth: 447,
      imageHeight: 447
    });
    res.set('Content-Type', 'text/html; charset=utf-8');
    res.set('Cache-Control', 'no-cache');
    return res.send(html.replace('<!--OG_META-->', ogMeta));
  });

  app.get('/api/qr/:kode', async (req, res) => {
    try {
      const kode = String(req.params.kode || '').trim();
      if (!kode) return res.status(400).send('Kode barang kosong');
      const targetUrl = `${getQrBaseUrl(req, port, db)}/?kode=${encodeURIComponent(kode)}`;
      const png = await QRCode.toBuffer(targetUrl, { width: 360, margin: 1 });
      res.set('Content-Type', 'image/png');
      res.set('Cache-Control', 'no-cache');
      return res.send(png);
    } catch (err) {
      return res.status(500).send('Gagal generate QR Code');
    }
  });

  // ==================== AUTH ROUTES ====================

  // ponytail: single-instance in-memory rate limit bucket; upgrade to SQLite/Redis store if scaled across multiple workers.
  const LOGIN_WINDOW_MS = 15 * 60 * 1000;
  const LOGIN_MAX_FAILS = 10;
  const LOGIN_IP_MAX_FAILS = 40;
  const loginFailures = new Map();
  const loginIpFailures = new Map();
  const pwChangeFailures = new Map();
  const PW_CHANGE_MAX_FAILS = 5;
  const PW_CHANGE_WINDOW_MS = 15 * 60 * 1000;
  const masukanRateMap = new Map();

  function getClientIp(req) {
    return String(req.ip || req.socket?.remoteAddress || 'unknown');
  }

  function getLoginBucketKey(req, username) {
    return `${getClientIp(req)}::${String(username || '').trim().toLowerCase()}`;
  }

  function pruneExpiredLoginBuckets(now) {
    if (loginFailures.size >= 200) {
      for (const [k, v] of loginFailures.entries()) {
        if (now >= v.resetAt) loginFailures.delete(k);
      }
    }
    if (loginIpFailures.size >= 200) {
      for (const [k, v] of loginIpFailures.entries()) {
        if (now >= v.resetAt) loginIpFailures.delete(k);
      }
    }
  }

  app.post('/api/auth/login', (req, res) => {
    const username = String(req.body && req.body.username || '').trim();
    const password = String(req.body && req.body.password || '');
    if (!username || !password) {
      return res.status(400).json({ success: false, message: 'Username dan password wajib diisi' });
    }

    const nowMs = Date.now();
    pruneExpiredLoginBuckets(nowMs);
    const ipKey = getClientIp(req);
    const bucketKey = getLoginBucketKey(req, username);
    const bucket = loginFailures.get(bucketKey);
    const ipBucket = loginIpFailures.get(ipKey);
    if (bucket && nowMs < bucket.resetAt && bucket.count >= LOGIN_MAX_FAILS) {
      const detik = Math.max(1, Math.ceil((bucket.resetAt - nowMs) / 1000));
      return res.status(429).set('Retry-After', String(detik)).json({
        success: false,
        message: 'Terlalu banyak percobaan login gagal. Coba lagi dalam 15 menit.'
      });
    }
    if (ipBucket && nowMs < ipBucket.resetAt && ipBucket.count >= LOGIN_IP_MAX_FAILS) {
      const detik = Math.max(1, Math.ceil((ipBucket.resetAt - nowMs) / 1000));
      return res.status(429).set('Retry-After', String(detik)).json({
        success: false,
        message: 'Terlalu banyak percobaan login dari jaringan ini. Coba lagi beberapa menit lagi.'
      });
    }

    const row = db.prepare('SELECT * FROM users WHERE LOWER(username) = LOWER(?)').get(username);
    if (!row || !verifyPassword(password, row.password_hash)) {
      const nextBucket = (!bucket || nowMs >= bucket.resetAt)
        ? { count: 1, resetAt: nowMs + LOGIN_WINDOW_MS }
        : { count: bucket.count + 1, resetAt: bucket.resetAt };
      loginFailures.set(bucketKey, nextBucket);
      const nextIpBucket = (!ipBucket || nowMs >= ipBucket.resetAt)
        ? { count: 1, resetAt: nowMs + LOGIN_WINDOW_MS }
        : { count: ipBucket.count + 1, resetAt: ipBucket.resetAt };
      loginIpFailures.set(ipKey, nextIpBucket);
      return res.status(401).json({ success: false, message: 'Username atau password salah' });
    }
    loginFailures.delete(bucketKey);

    const now = nowStr();
    if (!String(row.password_hash || '').startsWith('scrypt$')) {
      db.prepare('UPDATE users SET last_login = ?, password_hash = ? WHERE id = ?').run(now, hashPassword(password), row.id);
    } else {
      db.prepare('UPDATE users SET last_login = ? WHERE id = ?').run(now, row.id);
    }

    const sessionId = crypto.randomBytes(32).toString('hex');
    const expiresAt = Date.now() + SESSION_TTL_MS;
    db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(Date.now());
    db.prepare(`
      INSERT INTO sessions (session_id, user_id, username, nama, role, avatar, expires_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(sessionId, Number(row.id), String(row.username), String(row.nama), String(row.role), String(row.avatar || ''), expiresAt);

    addLog(db, String(row.nama || row.username), 'Login', 'User berhasil login');

    const secureAttr = isSecureRequest(req) ? '; Secure' : '';
    res.setHeader('Set-Cookie', `ppm_session=${encodeURIComponent(sessionId)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=86400${secureAttr}`);
    return res.json({
      success: true,
      user: {
        ...mapUserRow(row),
        lastLogin: now,
        sessionId
      }
    });
  });

  app.get('/api/auth/session', (req, res) => {
    const sid = extractSessionId(req);
    const user = loadValidSession(sid);
    if (!user) {
      return res.json({ success: false });
    }
    return res.json({ success: true, user });
  });

  app.post('/api/auth/change-password', requireAuth, (req, res) => {
    const oldPassword = String(req.body && req.body.oldPassword || '');
    const newPassword = String(req.body && req.body.newPassword || '');
    if (!oldPassword || !newPassword) {
      return res.status(400).json({ success: false, message: 'Password lama dan password baru wajib diisi.' });
    }
    if (newPassword.length < 6) {
      return res.status(400).json({ success: false, message: 'Password baru minimal 6 karakter.' });
    }

    const nowMs = Date.now();
    const pwKey = `user:${req.user.id}`;
    const curBucket = pwChangeFailures.get(pwKey);
    if (curBucket && nowMs < curBucket.resetAt && curBucket.count >= PW_CHANGE_MAX_FAILS) {
      const detik = Math.max(1, Math.ceil((curBucket.resetAt - nowMs) / 1000));
      return res.status(429).set('Retry-After', String(detik)).json({
        success: false,
        message: `Terlalu banyak percobaan password lama salah. Coba lagi dalam ${Math.max(1, Math.ceil(detik / 60))} menit.`
      });
    }

    const row = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(req.user.id);
    if (!row || !verifyPassword(oldPassword, row.password_hash)) {
      const next = (!curBucket || nowMs >= curBucket.resetAt)
        ? { count: 1, resetAt: nowMs + PW_CHANGE_WINDOW_MS }
        : { count: curBucket.count + 1, resetAt: curBucket.resetAt };
      pwChangeFailures.set(pwKey, next);
      return res.status(400).json({ success: false, message: 'Password lama salah.' });
    }
    pwChangeFailures.delete(pwKey);

    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(newPassword), req.user.id);
    db.prepare('DELETE FROM sessions WHERE user_id = ? AND session_id <> ?').run(req.user.id, req.user.sessionId);
    addLog(db, req.user.nama, 'Ganti Password', `Akun ${req.user.username} memperbarui password`);
    return res.json({ success: true, message: 'Password berhasil diperbarui.' });
  });

  app.post('/api/auth/logout', (req, res) => {
    const sid = extractSessionId(req);
    if (sid) {
      const existing = db.prepare('SELECT nama FROM sessions WHERE session_id = ?').get(sid);
      db.prepare('DELETE FROM sessions WHERE session_id = ?').run(sid);
      if (existing && existing.nama) {
        addLog(db, String(existing.nama), 'Logout', 'User logout dari sistem');
      }
    }
    const secureAttr = isSecureRequest(req) ? '; Secure' : '';
    res.setHeader('Set-Cookie', `ppm_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secureAttr}`);
    return res.json({ success: true });
  });

  // ==================== SYSTEM & DASHBOARD ====================

  app.get('/api/system', requireAuth, (req, res) => {
    const stats = getStats(db);
    const inventaris = db.prepare('SELECT * FROM inventaris ORDER BY id ASC').all().map(mapInventarisRow);
    const logs = canViewLaporan(req.user.role)
      ? db.prepare('SELECT * FROM logs ORDER BY id DESC LIMIT 200').all().map(mapLogRow)
      : [];
    const users = isAdmin(req.user.role)
      ? db.prepare('SELECT * FROM users ORDER BY id ASC').all().map(mapUserRow)
      : [];
    const config = getAllConfig(db);
    const scanLogs = db.prepare('SELECT * FROM scan_logs ORDER BY id DESC LIMIT 200').all().map(mapScanLogRow);
    const syncStatus = getSyncStatus(db, credentialsPath);
    const stickerTemplate = getStickerTemplate(db);
    const lanIp = getLanIp();
    const serverInfo = {
      port,
      lanIp: lanIp || '',
      lanUrl: lanIp ? `http://${lanIp}:${port}` : `http://localhost:${port}`
    };
    const masukanBaruCount = isAdmin(req.user.role)
      ? (Number(db.prepare("SELECT COUNT(*) AS cnt FROM masukan_pengguna WHERE status = 'Baru'").get().cnt) || 0)
      : 0;
    return res.json({
      success: true,
      data: { stats, inventaris, logs, scanLogs, users, config, syncStatus, stickerTemplate, serverInfo, masukanBaruCount }
    });
  });

  app.get('/api/stats', requireAuth, (req, res) => {
    return res.json({ success: true, stats: getStats(db) });
  });

  // ==================== INVENTARIS CRUD ====================

  app.get('/api/inventaris', requireAuth, (req, res) => {
    const inventaris = db.prepare('SELECT * FROM inventaris ORDER BY id ASC').all().map(mapInventarisRow);
    return res.json({ success: true, data: inventaris });
  });

  app.get('/api/inventaris/:id', requireAuth, (req, res) => {
    const idParam = String(req.params.id || '').trim();
    let row = db.prepare('SELECT * FROM inventaris WHERE id = ?').get(Number(idParam) || -1);
    if (!row) {
      row = db.prepare('SELECT * FROM inventaris WHERE LOWER(kode_barang) = LOWER(?)').get(idParam);
    }
    if (!row) {
      return res.status(404).json({ success: false, message: 'ID Barang tidak ditemukan' });
    }
    return res.json({ success: true, data: mapInventarisRow(row) });
  });

  app.post('/api/inventaris', requireAuth, (req, res) => {
    const body = req.body || {};
    const namaBarang = String(body.namaBarang || '').trim();
    if (!namaBarang) {
      return res.status(400).json({ success: false, message: 'Nama Barang wajib diisi!' });
    }

    const kategori = String(body.kategori || 'Lainnya').trim();
    const lokasi = String(body.lokasi || '').trim();
    const divisi = String(body.divisi || '').trim();
    let kodeBarang = String(body.kodeBarang || '').trim();

    if (!kodeBarang || body.autoKode === true) {
      const existingCodes = db.prepare('SELECT kode_barang FROM inventaris').all().map((r) => String(r.kode_barang || ''));
      kodeBarang = generateNextKodeBarang(existingCodes, { divisi, lokasi, kategori });
    }

    const dup = db.prepare('SELECT id FROM inventaris WHERE LOWER(kode_barang) = LOWER(?)').get(kodeBarang);
    if (dup) {
      return res.status(409).json({ success: false, message: `Kode Barang "${kodeBarang}" sudah ada!` });
    }

    const now = nowStr();
    const qrCode = qrPathForKode(kodeBarang);
    const jumlah = Math.max(0, parseInt(body.jumlah, 10) || 0);
    const tahun = String(body.tahun || '').trim();
    const bulan = String(body.bulan || '').trim();
    const kondisi = String(body.kondisi || 'Baik').trim();
    const foto = sanitizeSafeAssetUrl(body.foto);
    if (foto === null) {
      return res.status(400).json({ success: false, message: 'URL foto tidak valid. Gunakan upload lokal atau tautan http/https.' });
    }
    const catatan = String(body.catatan || '').trim();

    const info = db.prepare(`
      INSERT INTO inventaris (kode_barang, nama_barang, tahun, bulan, kategori, lokasi, kondisi, jumlah, qr_code, created_date, updated_date, foto, catatan)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(kodeBarang, namaBarang, tahun, bulan, kategori, lokasi, kondisi, jumlah, qrCode, now, now, foto, catatan);

    addLog(db, req.user.nama, 'Tambah Barang', `Menambahkan barang: ${namaBarang} (${kodeBarang})`);
    setSyncState(db, 'inventaris_dirty', '1');
    scheduler.trigger();
    return res.json({
      success: true,
      message: 'Barang berhasil ditambahkan',
      id: Number(info.lastInsertRowid),
      kodeBarang,
      qrCode
    });
  });

  app.put('/api/inventaris/:id', requireAuth, (req, res) => {
    const id = parseInt(req.params.id, 10);
    const existing = db.prepare('SELECT * FROM inventaris WHERE id = ?').get(Number.isFinite(id) ? id : -1);
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Barang tidak ditemukan' });
    }

    const body = req.body || {};
    const kodeBarang = String(body.kodeBarang || '').trim();
    const namaBarang = String(body.namaBarang || '').trim();
    if (!kodeBarang || !namaBarang) {
      return res.status(400).json({ success: false, message: 'Kode Barang dan Nama Barang wajib diisi!' });
    }

    const dup = db.prepare('SELECT id FROM inventaris WHERE LOWER(kode_barang) = LOWER(?) AND id != ?').get(kodeBarang, existing.id);
    if (dup) {
      return res.status(409).json({ success: false, message: `Kode Barang "${kodeBarang}" sudah digunakan barang lain!` });
    }

    const now = nowStr();
    const qrCode = qrPathForKode(kodeBarang);
    const jumlah = Math.max(0, parseInt(body.jumlah, 10) || 0);
    const tahun = String(body.tahun || '').trim();
    const bulan = String(body.bulan || '').trim();
    const kategori = String(body.kategori || 'Lainnya').trim();
    const lokasi = String(body.lokasi || '').trim();
    const kondisi = String(body.kondisi || 'Baik').trim();
    const foto = sanitizeSafeAssetUrl(body.foto);
    if (foto === null) {
      return res.status(400).json({ success: false, message: 'URL foto tidak valid. Gunakan upload lokal atau tautan http/https.' });
    }
    const catatan = String(body.catatan || '').trim();

    db.prepare(`
      UPDATE inventaris
      SET kode_barang = ?, nama_barang = ?, tahun = ?, bulan = ?, kategori = ?, lokasi = ?, kondisi = ?, jumlah = ?, qr_code = ?, updated_date = ?, foto = ?, catatan = ?
      WHERE id = ?
    `).run(kodeBarang, namaBarang, tahun, bulan, kategori, lokasi, kondisi, jumlah, qrCode, now, foto, catatan, existing.id);

    addLog(db, req.user.nama, 'Update Barang', `Mengupdate barang: ${namaBarang} (${kodeBarang})`);
    setSyncState(db, 'inventaris_dirty', '1');
    scheduler.trigger();
    return res.json({ success: true, message: 'Barang berhasil diupdate', qrCode });
  });

  app.patch('/api/inventaris/:id/foto', requireAuth, (req, res) => {
    const id = parseInt(req.params.id, 10);
    const existing = db.prepare('SELECT * FROM inventaris WHERE id = ?').get(Number.isFinite(id) ? id : -1);
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Barang tidak ditemukan' });
    }
    const foto = sanitizeSafeAssetUrl(req.body && req.body.foto);
    if (foto === null) {
      return res.status(400).json({ success: false, message: 'URL foto tidak valid. Gunakan upload lokal atau tautan http/https.' });
    }
    db.prepare('UPDATE inventaris SET foto = ?, updated_date = ? WHERE id = ?').run(foto, nowStr(), existing.id);
    addLog(db, req.user.nama, 'Update Foto', `Mengubah foto barang: ${existing.nama_barang} (${existing.kode_barang})`);
    setSyncState(db, 'inventaris_dirty', '1');
    scheduler.trigger();
    return res.json({ success: true, message: 'Foto barang berhasil diperbarui', foto });
  });

  app.post('/api/inventaris/:id/split', requireAuth, (req, res) => {
    const id = parseInt(req.params.id, 10);
    const existing = db.prepare('SELECT * FROM inventaris WHERE id = ?').get(Number.isFinite(id) ? id : -1);
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Barang tidak ditemukan' });
    }
    const currentQty = Number(existing.jumlah) || 0;
    if (currentQty < 2) {
      return res.status(400).json({ success: false, message: 'Minimal jumlah barang 2 unit untuk dipecah kondisinya.' });
    }
    const body = req.body || {};
    const splitQty = parseInt(body.jumlahPecah, 10);
    if (!Number.isFinite(splitQty) || splitQty < 1 || splitQty >= currentQty) {
      return res.status(400).json({ success: false, message: `Jumlah pecah harus antara 1 sampai ${currentQty - 1} unit.` });
    }
    const rawKondisi = String(body.kondisiBaru || '').trim();
    const kondisiMap = { baik: 'Baik', rusak: 'Rusak', hilang: 'Hilang' };
    const kondisiBaru = kondisiMap[rawKondisi.toLowerCase()];
    if (!kondisiBaru) {
      return res.status(400).json({ success: false, message: 'Kondisi baru harus Baik, Rusak, atau Hilang.' });
    }
    if (kondisiBaru.toLowerCase() === String(existing.kondisi || '').trim().toLowerCase()) {
      return res.status(400).json({ success: false, message: 'Kondisi baru harus berbeda dari kondisi saat ini.' });
    }

    const existingCodes = db.prepare('SELECT kode_barang FROM inventaris').all().map((r) => String(r.kode_barang || ''));
    const origPrefix = String(existing.kode_barang || '').includes('.') ? String(existing.kode_barang).split('.')[0] : '';
    const newKode = generateNextKodeBarang(existingCodes, {
      divisi: origPrefix,
      lokasi: existing.lokasi,
      kategori: existing.kategori
    });
    const newQr = qrPathForKode(newKode);
    const now = nowStr();
    const remainQty = currentQty - splitQty;
    const catatanBaru = String(body.catatanBaru !== undefined ? body.catatanBaru : `Pecahan dari ${existing.kode_barang}`).trim();
    const catatanSisa = body.catatanSisa !== undefined ? String(body.catatanSisa).trim() : String(existing.catatan || '').trim();

    let newId = 0;
    db.exec('BEGIN');
    try {
      db.prepare('UPDATE inventaris SET jumlah = ?, catatan = ?, updated_date = ? WHERE id = ?')
        .run(remainQty, catatanSisa, now, existing.id);
      const info = db.prepare(`
        INSERT INTO inventaris (kode_barang, nama_barang, tahun, bulan, kategori, lokasi, kondisi, jumlah, qr_code, created_date, updated_date, foto, catatan)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        newKode,
        existing.nama_barang,
        existing.tahun,
        existing.bulan,
        existing.kategori,
        existing.lokasi,
        kondisiBaru,
        splitQty,
        newQr,
        now,
        now,
        existing.foto || '',
        catatanBaru
      );
      newId = Number(info.lastInsertRowid);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    addLog(db, req.user.nama, 'Pecah Kondisi', `${existing.nama_barang} (${existing.kode_barang}): ${remainQty} ${existing.kondisi} + ${splitQty} ${kondisiBaru} (${newKode})`);
    setSyncState(db, 'inventaris_dirty', '1');
    scheduler.trigger();
    return res.json({
      success: true,
      message: `Berhasil pecah kondisi: ${remainQty} ${existing.kondisi} (${existing.kode_barang}) dan ${splitQty} ${kondisiBaru} (${newKode}).`,
      data: { originalId: existing.id, remainQty, newId, newKode, kondisiBaru, splitQty }
    });
  });

  app.post('/api/inventaris/bulk-update', requireAuth, (req, res) => {
    const body = req.body || {};
    const ids = Array.isArray(body.ids)
      ? [...new Set(body.ids.map((v) => parseInt(v, 10)).filter((v) => Number.isFinite(v) && v > 0))]
      : [];
    if (ids.length === 0) {
      return res.status(400).json({ success: false, message: 'Pilih minimal 1 barang untuk diperbarui.' });
    }
    const nextLokasi = body.lokasi !== undefined ? String(body.lokasi).trim() : '';
    const rawKondisi = body.kondisi !== undefined ? String(body.kondisi).trim() : '';
    const kondisiMap = { baik: 'Baik', rusak: 'Rusak', hilang: 'Hilang' };
    const nextKondisi = rawKondisi ? kondisiMap[rawKondisi.toLowerCase()] : '';
    if (rawKondisi && !nextKondisi) {
      return res.status(400).json({ success: false, message: 'Kondisi harus Baik, Rusak, atau Hilang.' });
    }
    if (!nextLokasi && !nextKondisi) {
      return res.status(400).json({ success: false, message: 'Isi Lokasi baru atau Kondisi baru untuk update massal.' });
    }

    const now = nowStr();
    let updated = 0;
    db.exec('BEGIN');
    try {
      for (const id of ids) {
        const sets = ['updated_date = ?'];
        const params = [now];
        if (nextLokasi) { sets.push('lokasi = ?'); params.push(nextLokasi); }
        if (nextKondisi) { sets.push('kondisi = ?'); params.push(nextKondisi); }
        params.push(id);
        const info = db.prepare(`UPDATE inventaris SET ${sets.join(', ')} WHERE id = ?`).run(...params);
        updated += info.changes;
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    const parts = [];
    if (nextLokasi) parts.push(`Lokasi -> ${nextLokasi}`);
    if (nextKondisi) parts.push(`Kondisi -> ${nextKondisi}`);
    addLog(db, req.user.nama, 'Update Massal', `Memperbarui ${updated} aset (${parts.join(', ')})`);
    setSyncState(db, 'inventaris_dirty', '1');
    scheduler.trigger();
    return res.json({
      success: true,
      message: `${updated} barang berhasil diperbarui (${parts.join(', ')}).`,
      updated
    });
  });

  app.delete('/api/inventaris/:id', requireAuth, requireCanDeleteInventaris, (req, res) => {
    const id = parseInt(req.params.id, 10);
    const existing = db.prepare('SELECT * FROM inventaris WHERE id = ?').get(Number.isFinite(id) ? id : -1);
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Barang tidak ditemukan' });
    }

    db.prepare('DELETE FROM inventaris WHERE id = ?').run(existing.id);
    addLog(db, req.user.nama, 'Hapus Barang', `Menghapus barang: ${existing.nama_barang} (${existing.kode_barang})`);
    setSyncState(db, 'inventaris_dirty', '1');
    scheduler.trigger();
    return res.json({ success: true, message: 'Barang berhasil dihapus' });
  });

  // ==================== LOGS & USERS ====================

  app.get('/api/logs', requireAuth, requireCanViewLaporan, (req, res) => {
    const logs = db.prepare('SELECT * FROM logs ORDER BY id DESC LIMIT 200').all().map(mapLogRow);
    return res.json({ success: true, data: logs });
  });

  app.get('/api/users', requireAuth, requireAdmin, (req, res) => {
    const users = db.prepare('SELECT * FROM users ORDER BY id ASC').all().map(mapUserRow);
    return res.json({ success: true, data: users });
  });

  app.post('/api/users', requireAuth, requireAdmin, (req, res) => {
    const body = req.body || {};
    const username = String(body.username || '').trim();
    const password = String(body.password || '');
    const nama = String(body.nama || '').trim();
    const role = String(body.role || 'Petugas').trim();
    if (!username || !password || !nama) {
      return res.status(400).json({ success: false, message: 'Username, Password, dan Nama wajib diisi!' });
    }

    const dup = db.prepare('SELECT id FROM users WHERE LOWER(username) = LOWER(?)').get(username);
    if (dup) {
      return res.status(409).json({ success: false, message: 'Username sudah digunakan!' });
    }

    const now = nowStr();
    const pwHash = hashPassword(password);
    const info = db.prepare(`
      INSERT INTO users (username, password_hash, nama, role, avatar, last_login, created_date)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(username, pwHash, nama, role, '', '-', now);

    addLog(db, req.user.nama, 'Tambah User', `Menambahkan pengguna baru: ${username}`);
    return res.json({ success: true, message: 'Pengguna baru berhasil ditambahkan', id: Number(info.lastInsertRowid) });
  });

  app.put('/api/users/:id', requireAuth, requireAdmin, (req, res) => {
    const id = parseInt(req.params.id, 10);
    const existing = db.prepare('SELECT * FROM users WHERE id = ?').get(Number.isFinite(id) ? id : -1);
    if (!existing) {
      return res.status(404).json({ success: false, message: 'User tidak ditemukan' });
    }

    const body = req.body || {};
    const username = String(body.username || '').trim();
    const password = String(body.password || '');
    const nama = String(body.nama || '').trim();
    const role = String(body.role || existing.role || 'Petugas').trim();
    if (!username || !nama) {
      return res.status(400).json({ success: false, message: 'Username dan Nama wajib diisi!' });
    }

    const dup = db.prepare('SELECT id FROM users WHERE LOWER(username) = LOWER(?) AND id != ?').get(username, existing.id);
    if (dup) {
      return res.status(409).json({ success: false, message: 'Username sudah digunakan pengguna lain!' });
    }

    if (password) {
      const pwHash = hashPassword(password);
      db.prepare('UPDATE users SET username = ?, password_hash = ?, nama = ?, role = ? WHERE id = ?')
        .run(username, pwHash, nama, role, existing.id);
    } else {
      db.prepare('UPDATE users SET username = ?, nama = ?, role = ? WHERE id = ?')
        .run(username, nama, role, existing.id);
    }

    db.prepare('UPDATE sessions SET username = ?, nama = ?, role = ? WHERE user_id = ?')
      .run(username, nama, role, existing.id);

    addLog(db, req.user.nama, 'Update User', `Memperbarui data pengguna: ${username} (${role})`);
    return res.json({ success: true, message: 'Data pengguna berhasil diperbarui' });
  });

  app.delete('/api/users/:id', requireAuth, requireAdmin, (req, res) => {
    const id = parseInt(req.params.id, 10);
    if (!Number.isFinite(id)) {
      return res.status(400).json({ success: false, message: 'ID user tidak valid' });
    }
    if (Number(req.user.id) === id) {
      return res.status(400).json({ success: false, message: 'Anda tidak bisa menghapus akun yang sedang Anda gunakan sendiri!' });
    }
    const existing = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    if (!existing) {
      return res.status(404).json({ success: false, message: 'User tidak ditemukan' });
    }

    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
    db.prepare('DELETE FROM users WHERE id = ?').run(id);
    addLog(db, req.user.nama, 'Hapus User', `Menghapus pengguna: ${existing.username}`);
    return res.json({ success: true, message: 'Pengguna berhasil dihapus' });
  });

  // ==================== CONFIG & UPLOAD ====================

  app.get('/api/config', requireAuth, (req, res) => {
    return res.json({ success: true, data: getAllConfig(db) });
  });

  app.put('/api/config', requireAuth, requireAdmin, (req, res) => {
    const body = req.body || {};
    const upsert = db.prepare('INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)');
    db.exec('BEGIN');
    try {
      for (const [k, v] of Object.entries(body)) {
        const key = String(k || '').trim();
        if (!key || !ALLOWED_CONFIG_KEYS.has(key)) continue;
        upsert.run(key, v === null || v === undefined ? '' : String(v));
      }
      db.exec('COMMIT');
    } catch (err) {
      try { db.exec('ROLLBACK'); } catch (_) {}
      console.error('Update Config error:', err);
      return res.status(500).json({ success: false, message: 'Terjadi kesalahan saat menyimpan konfigurasi.' });
    }
    addLog(db, req.user.nama, 'Update Config', 'Memperbarui konfigurasi aplikasi');
    return res.json({ success: true, message: 'Konfigurasi berhasil disimpan' });
  });

  app.post('/api/upload', requireAuth, (req, res) => {
    const body = req.body || {};
    const category = String(body.category || 'inventory').trim().toLowerCase();
    if ((category === 'logo' || category === 'signature') && !isAdmin(req.user.role)) {
      return res.status(403).json({ success: false, message: 'Akses ditolak: Hanya Admin yang dapat mengupload logo atau tanda tangan.' });
    }
    if (category === 'template' && !canManageTemplate(req.user)) {
      return res.status(403).json({ success: false, message: 'Akses ditolak: Hanya Admin dan PIC yang dapat mengupload template stiker QR.' });
    }

    let rawBase64 = String(body.base64 || '').trim();
    let mimeType = String(body.type || '').trim().toLowerCase();
    const dataUriMatch = rawBase64.match(/^data:([^;]+);base64,(.+)$/i);
    if (dataUriMatch) {
      mimeType = mimeType || dataUriMatch[1].toLowerCase();
      rawBase64 = dataUriMatch[2];
    }

    const ext = ALLOWED_MIME_EXT[mimeType];
    if (!ext) {
      return res.status(400).json({ success: false, message: 'Format file tidak didukung. Gunakan JPG, PNG, WEBP, atau GIF.' });
    }
    if (!rawBase64) {
      return res.status(400).json({ success: false, message: 'Data gambar kosong.' });
    }

    const buf = Buffer.from(rawBase64, 'base64');
    if (!buf || buf.length === 0) {
      return res.status(400).json({ success: false, message: 'File gambar tidak valid.' });
    }
    if (buf.length > MAX_UPLOAD_BYTES) {
      return res.status(400).json({ success: false, message: 'Ukuran file maksimal 5MB.' });
    }

    const detected = detectImageMagic(buf);
    if (!detected) {
      return res.status(400).json({ success: false, message: 'Isi file bukan gambar PNG, JPG, WEBP, atau GIF yang valid.' });
    }

    const prefix = category === 'logo'
      ? 'logo'
      : (category === 'signature' ? 'ttd_custom' : (category === 'template' ? 'tpl' : 'inv'));
    const outName = `${prefix}_${Date.now()}_${crypto.randomBytes(2).toString('hex')}${detected.ext}`;
    fs.mkdirSync(uploadsDir, { recursive: true });
    fs.writeFileSync(path.join(uploadsDir, outName), buf);

    return res.json({ success: true, url: `/uploads/${outName}` });
  });

  app.get('/api/sticker-template', requireAuth, (req, res) => {
    return res.json({ success: true, data: getStickerTemplate(db) });
  });

  app.put('/api/sticker-template', requireAuth, requireCanManageTemplate, (req, res) => {
    const clean = sanitizeStickerTemplate(req.body || {});
    setSyncState(db, 'sticker_template', JSON.stringify(clean));
    addLog(db, req.user.nama, 'Update Template Stiker', clean.imageUrl ? 'Menyimpan preset template stiker QR kustom' : 'Reset ke template stiker bawaan');
    return res.json({ success: true, message: 'Template stiker berhasil disimpan!', data: clean });
  });

  // ==================== REPORT PRINT & EXPORT XLSX ====================

  app.get('/api/report/print', requireAuth, (req, res) => {
    const allItems = db.prepare('SELECT * FROM inventaris ORDER BY id ASC').all().map(mapInventarisRow);
    const validRows = filterInventaris(allItems, req.query);
    const conf = getAllConfig(db);

    const logoKiri = imageToDataUri(conf.logo_kiri, uploadsDir);
    const logoKanan = imageToDataUri(conf.logo_kanan, uploadsDir);
    const ttdPimpinan = imageToDataUri(conf.ttd_pimpinan, uploadsDir);
    const ttdPetugas = imageToDataUri(conf.ttd_petugas, uploadsDir);

    const instansi1 = escapeHtml(conf.instansi_baris1 || 'YAYASAN BINA KHOIRUL INSAN');
    const instansi2 = escapeHtml(conf.instansi_baris2 || 'PONDOK PESANTREN MAHASISWA BINA KHOIRUL INSAN');
    const namaSekolah = escapeHtml(conf.nama_sekolah || 'PONDOK PESANTREN MAHASISWA BINA KHOIRUL INSAN');
    const alamat = escapeHtml(conf.alamat || 'Alamat Belum Diatur');
    const kontak = escapeHtml(conf.kontak || 'Kontak Belum Diatur');
    const kotaSurat = escapeHtml(conf.kota_surat || 'Semarang');
    const jabatanPimpinan = escapeHtml(conf.jabatan_pimpinan || 'Koordinator PPM');
    const namaKepsek = escapeHtml(conf.nama_kepsek || 'Egi Jaelani');
    const nipKepsek = String(conf.nip_kepsek || '-').trim();
    const jabatanPetugas = escapeHtml(conf.jabatan_petugas || 'Pengurus Barang');
    const namaPetugas = escapeHtml(conf.nama_petugas || '(Nama Pengurus)');
    const nipPetugas = String(conf.nip_petugas || '-').trim();

    const now = new Date();
    const months = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
    const dateStr = `${now.getDate()} ${months[now.getMonth()]} ${now.getFullYear()}`;

    const filterBadges = [];
    if (req.query.divisi && req.query.divisi !== 'all') filterBadges.push(`Divisi: ${req.query.divisi}`);
    if (req.query.kategori && req.query.kategori !== 'all') filterBadges.push(`Kategori: ${req.query.kategori}`);
    if (req.query.lokasi && req.query.lokasi !== 'all') filterBadges.push(`Lokasi: ${req.query.lokasi}`);
    if (req.query.kondisi && req.query.kondisi !== 'all') filterBadges.push(`Kondisi: ${req.query.kondisi}`);
    if (req.query.search) filterBadges.push(`Pencarian: "${req.query.search}"`);
    const filterInfoHtml = filterBadges.length > 0
      ? `<p style="font-size: 11px; color: #333; margin-top: 2px;"><b>Filter Aktif:</b> ${escapeHtml(filterBadges.join(' | '))}</p>`
      : '';

    let totalUnitCetak = 0;
    const rowsHtml = validRows.length > 0
      ? validRows.map((item, idx) => {
          const qty = Number(item.jumlah) || 0;
          totalUnitCetak += qty;
          return `
            <tr>
              <td class="text-center">${idx + 1}</td>
              <td class="text-center"><b>${escapeHtml(item.kodeBarang)}</b></td>
              <td>${escapeHtml(item.namaBarang)}</td>
              <td>${escapeHtml(item.kategori)}</td>
              <td>${escapeHtml(item.lokasi)}</td>
              <td class="text-center">${escapeHtml(item.kondisi)}</td>
              <td class="text-center">${escapeHtml(qty)}</td>
              <td class="text-center">${escapeHtml(item.tahun)}/${escapeHtml(item.bulan)}</td>
              <td>${escapeHtml(item.catatan || '-')}</td>
            </tr>`;
        }).join('')
      : `<tr><td colspan="9" class="text-center" style="padding: 24px;">Tidak ada data inventaris yang sesuai filter.</td></tr>`;

    const nipKepsekLine = (nipKepsek && nipKepsek !== '-') ? `<br>NIP. ${escapeHtml(nipKepsek)}` : '';
    const nipPetugasLine = (nipPetugas && nipPetugas !== '-') ? `<br>NIP. ${escapeHtml(nipPetugas)}` : '';
    const autoPrintScript = req.query.autoprint === '1' && validRows.length > 0
      ? '<script>window.addEventListener("load", function(){ setTimeout(function(){ window.print(); }, 350); });</script>'
      : '';

    const html = `<!DOCTYPE html>
<html lang="id">
<head>
  <meta charset="UTF-8">
  <title>Laporan Inventaris - ${namaSekolah}</title>
  <style>
    @page { size: A4 landscape; margin: 12mm; }
    body { font-family: 'Times New Roman', Times, serif; margin: 0; padding: 24px 36px; color: #000; background: #fff; }
    .print-toolbar {
      display: flex; justify-content: space-between; align-items: center; gap: 12px;
      background: #1e3a8a; color: #fff; padding: 12px 18px; border-radius: 10px;
      margin-bottom: 20px; font-family: Arial, sans-serif; font-size: 13px;
    }
    .print-toolbar button {
      background: #fff; color: #1e3a8a; border: none; padding: 8px 16px;
      border-radius: 6px; font-weight: 700; cursor: pointer;
    }
    .kop-container { width: 100%; border-bottom: 5px double #000; padding-bottom: 10px; margin-bottom: 20px; display: table; }
    .kop-column { display: table-cell; vertical-align: middle; text-align: center; }
    .col-logo { width: 15%; }
    .col-text { width: 70%; }
    .kop-logo-img { max-width: 85px; max-height: 85px; object-fit: contain; }
    .kop-text h3 { margin: 0; font-size: 16px; font-weight: normal; text-transform: uppercase; letter-spacing: 1px; }
    .kop-text h2 { margin: 5px 0; font-size: 18px; font-weight: bold; text-transform: uppercase; }
    .kop-text h1 { margin: 0; font-size: 22px; font-weight: 900; text-transform: uppercase; letter-spacing: 1.5px; }
    .kop-text p { margin: 5px 0 0; font-size: 11px; font-style: italic; }
    .judul-laporan { text-align: center; margin-bottom: 16px; font-family: Arial, sans-serif; }
    .judul-laporan h2 { margin: 0; font-size: 16px; text-decoration: underline; text-transform: uppercase; }
    .judul-laporan p { margin: 4px 0; font-size: 12px; }
    table { width: 100%; border-collapse: collapse; font-size: 11px; font-family: Arial, sans-serif; }
    thead th { background-color: #e0e0e0; border: 1px solid #000; padding: 8px; text-align: center; font-weight: bold; text-transform: uppercase; }
    tbody td { border: 1px solid #000; padding: 6px; vertical-align: middle; }
    .text-center { text-align: center; }
    .ttd-container { margin-top: 32px; width: 100%; display: table; font-family: Arial, sans-serif; font-size: 12px; page-break-inside: avoid; break-inside: avoid; }
    .ttd-box { display: table-cell; width: 32%; text-align: center; vertical-align: top; line-height: 1.45; }
    .ttd-sig-area { height: 68px; display: flex; align-items: center; justify-content: center; margin: 4px 0; }
    .ttd-img { max-height: 64px; max-width: 185px; width: auto; height: auto; object-fit: contain; mix-blend-mode: multiply; }
    @media print {
      body { padding: 0; }
      .print-toolbar { display: none !important; }
    }
  </style>
</head>
<body>
  <div class="print-toolbar">
    <div><strong>Siap Cetak / Simpan PDF:</strong> ${validRows.length} jenis aset (${totalUnitCetak} unit). Pilih <em>Save as PDF</em> di dialog Print jika ingin unduh file PDF.</div>
    <button type="button" onclick="window.print()">Cetak / Save PDF</button>
  </div>
  <div class="kop-container">
    <div class="kop-column col-logo">${logoKiri ? `<img src="${escapeHtml(logoKiri)}" class="kop-logo-img" alt="Logo Kiri">` : ''}</div>
    <div class="kop-column col-text kop-text">
      <h3>${instansi1}</h3>
      <h2>${instansi2}</h2>
      <h1>${namaSekolah}</h1>
      <p>${alamat}<br>${kontak}</p>
    </div>
    <div class="kop-column col-logo">${logoKanan ? `<img src="${escapeHtml(logoKanan)}" class="kop-logo-img" alt="Logo Kanan">` : ''}</div>
  </div>
  <div class="judul-laporan">
    <h2>Laporan Data Aset &amp; Inventaris</h2>
    <p>Per Tanggal: ${escapeHtml(dateStr)}</p>
    ${filterInfoHtml}
  </div>
  <table>
    <thead>
      <tr>
        <th style="width: 4%">No</th>
        <th style="width: 12%">Kode Barang</th>
        <th style="width: 24%">Nama Barang</th>
        <th style="width: 14%">Kategori</th>
        <th style="width: 15%">Lokasi</th>
        <th style="width: 8%">Kondisi</th>
        <th style="width: 5%">Jml</th>
        <th style="width: 8%">Thn/Bln</th>
        <th style="width: 10%">Catatan</th>
      </tr>
    </thead>
    <tbody>
      ${rowsHtml}
      <tr>
        <td colspan="6" style="text-align: right; font-weight: bold; background: #f5f5f5;">TOTAL (${validRows.length} Jenis Aset)</td>
        <td class="text-center" style="font-weight: bold; background: #f5f5f5;">${totalUnitCetak}</td>
        <td colspan="2" style="background: #f5f5f5;"></td>
      </tr>
    </tbody>
  </table>
  <div class="ttd-container">
    <div class="ttd-box">Mengetahui,<br>${jabatanPimpinan}<div class="ttd-sig-area">${ttdPimpinan ? `<img src="${escapeHtml(ttdPimpinan)}" alt="Tanda tangan pimpinan" class="ttd-img">` : ''}</div><b><u>${namaKepsek}</u></b>${nipKepsekLine}</div>
    <div style="display: table-cell; width: 36%;"></div>
    <div class="ttd-box">${kotaSurat}, ${escapeHtml(dateStr)}<br>${jabatanPetugas}<div class="ttd-sig-area">${ttdPetugas ? `<img src="${escapeHtml(ttdPetugas)}" alt="Tanda tangan pengurus" class="ttd-img">` : ''}</div><b><u>${namaPetugas}</u></b>${nipPetugasLine}</div>
  </div>
  ${autoPrintScript}
</body>
</html>`;

    res.set('Content-Type', 'text/html; charset=utf-8');
    return res.send(html);
  });

  app.get('/api/export/xlsx', requireAuth, (req, res) => {
    const allItems = db.prepare('SELECT * FROM inventaris ORDER BY id ASC').all().map(mapInventarisRow);
    const items = filterInventaris(allItems, req.query);

    const aoa = [
      ['No', 'Kode Barang', 'Nama Barang', 'Tahun', 'Bulan', 'Kategori', 'Lokasi', 'Kondisi', 'Jumlah', 'Catatan', 'Dibuat', 'Update Terakhir']
    ];
    items.forEach((item, idx) => {
      aoa.push([
        idx + 1,
        item.kodeBarang,
        item.namaBarang,
        item.tahun,
        item.bulan,
        item.kategori,
        item.lokasi,
        item.kondisi,
        Number(item.jumlah) || 0,
        item.catatan || '',
        item.createdDate || '',
        item.updatedDate || ''
      ]);
    });

    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    ws['!cols'] = [
      { wch: 5 }, { wch: 14 }, { wch: 32 }, { wch: 8 }, { wch: 12 },
      { wch: 20 }, { wch: 24 }, { wch: 10 }, { wch: 8 }, { wch: 30 },
      { wch: 18 }, { wch: 18 }
    ];
    XLSX.utils.book_append_sheet(wb, ws, 'Inventaris');
    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });

    const today = new Date().toISOString().slice(0, 10);
    res.set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.set('Content-Disposition', `attachment; filename="Data_Inventaris_PPM_BKI_${today}.xlsx"`);
    return res.send(buf);
  });

  // ==================== BACKUP & RESTORE ====================

  app.get('/api/backup', requireAuth, requireAdmin, (req, res) => {
    const today = new Date().toISOString().slice(0, 10);
    if (String(req.query.format || '').toLowerCase() === 'sqlite') {
      const tmpPath = path.join(path.dirname(dbPath), `.backup_tmp_${Date.now()}_${crypto.randomBytes(3).toString('hex')}.db`);
      try {
        db.exec(`VACUUM INTO '${tmpPath.replace(/'/g, "''")}'`);
        const fileBuf = fs.readFileSync(tmpPath);
        res.set('Content-Type', 'application/octet-stream');
        res.set('Content-Disposition', `attachment; filename="Backup_Inventaris_PPM_BKI_${today}.db"`);
        return res.send(fileBuf);
      } catch (err) {
        console.error('SQLite backup error:', err);
        return res.status(500).json({ success: false, message: 'Gagal membuat backup database SQLite.' });
      } finally {
        try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch (_) {}
      }
    }

    const inventaris = db.prepare('SELECT * FROM inventaris ORDER BY id ASC').all().map(mapInventarisRow);
    const users = db.prepare('SELECT * FROM users ORDER BY id ASC').all().map((r) => ({
      id: Number(r.id),
      username: String(r.username),
      passwordHash: String(r.password_hash),
      nama: String(r.nama),
      role: String(r.role),
      avatar: String(r.avatar || ''),
      lastLogin: String(r.last_login || ''),
      createdDate: String(r.created_date || '')
    }));
    const logs = db.prepare('SELECT * FROM logs ORDER BY id ASC').all().map(mapLogRow);
    const scanLogs = db.prepare('SELECT * FROM scan_logs ORDER BY id ASC').all().map(mapScanLogRow);
    const config = getAllConfig(db);

    const snapshot = {
      version: 1,
      exportedAt: new Date().toISOString(),
      inventaris,
      users,
      logs,
      scanLogs,
      config
    };
    res.set('Content-Type', 'application/json; charset=utf-8');
    res.set('Content-Disposition', `attachment; filename="Backup_Inventaris_PPM_BKI_${today}.json"`);
    return res.send(JSON.stringify(snapshot, null, 2));
  });

  app.post('/api/restore', requireAuth, requireAdmin, (req, res) => {
    try {
      const body = req.body || {};
      let counts;
      if (String(body.format || '').toLowerCase() === 'xlsx') {
        let b64 = String(body.base64 || '').trim();
        const m = b64.match(/^data:[^;]+;base64,(.+)$/i);
        if (m) b64 = m[1];
        if (!b64) {
          return res.status(400).json({ success: false, message: 'File Excel kosong.' });
        }
        const buf = Buffer.from(b64, 'base64');
        counts = importFromXlsxBuffer(db, buf, { isInitialSeed: false });
      } else {
        counts = restoreFromJsonData(db, body, { isInitialSeed: false });
      }
      addLog(db, req.user.nama, 'Restore Database', `Restore berhasil (${counts.inventaris} aset, ${counts.users} user)`);
      return res.json({ success: true, message: 'Database berhasil di-restore!', counts });
    } catch (err) {
      console.error('Restore error:', err);
      return res.status(400).json({ success: false, message: 'Restore gagal. Pastikan format file backup JSON atau Excel sesuai.' });
    }
  });

  // ==================== SCAN LOG & GOOGLE SHEETS SYNC ====================

  app.get('/api/scan-logs', requireAuth, requireCanViewLaporan, (req, res) => {
    const rows = db.prepare('SELECT * FROM scan_logs ORDER BY id DESC LIMIT 200').all().map(mapScanLogRow);
    return res.json({ success: true, data: rows });
  });

  app.post('/api/scan-log', requireAuth, (req, res) => {
    const body = req.body || {};
    const rawKode = String(body.kodeBarang || '').trim();
    if (!rawKode) {
      return res.status(400).json({ success: false, message: 'Kode Barang wajib diisi.' });
    }

    const row = db.prepare('SELECT * FROM inventaris WHERE LOWER(kode_barang) = LOWER(?)').get(rawKode)
      || db.prepare('SELECT * FROM inventaris WHERE id = ?').get(parseInt(rawKode, 10) || -1);
    if (!row) {
      return res.status(404).json({ success: false, message: 'Barang tidak ditemukan di database inventaris.' });
    }

    const item = mapInventarisRow(row);
    const metode = String(body.metode || 'Scan QR').trim() || 'Scan QR';
    const catatanScan = String(body.catatanScan || '').trim();
    const kondisiBaru = String(body.kondisiBaru || '').trim();
    let finalKondisi = item.kondisi;

    if (kondisiBaru && ['baik', 'rusak', 'hilang'].includes(kondisiBaru.toLowerCase()) && kondisiBaru !== item.kondisi) {
      const normalizedKondisi = kondisiBaru.charAt(0).toUpperCase() + kondisiBaru.slice(1).toLowerCase();
      db.prepare('UPDATE inventaris SET kondisi = ?, updated_date = ? WHERE id = ?')
        .run(normalizedKondisi, nowStr(), item.id);
      finalKondisi = normalizedKondisi;
      addLog(db, req.user.nama, 'Update Kondisi (Scan)', `Update kondisi ${item.namaBarang} (${item.kodeBarang}) -> ${normalizedKondisi}`);
      setSyncState(db, 'inventaris_dirty', '1');
    }

    const scanRow = addScanLog(db, {
      kodeBarang: item.kodeBarang,
      namaBarang: item.namaBarang,
      kategori: item.kategori,
      lokasi: item.lokasi,
      kondisi: finalKondisi,
      jumlah: item.jumlah,
      scannedBy: req.user.nama,
      metode,
      catatanScan,
      synced: 0
    });

    scheduler.trigger();
    return res.json({
      success: true,
      data: scanRow,
      syncStatus: getSyncStatus(db, credentialsPath)
    });
  });

  app.get('/api/sync/status', requireAuth, (req, res) => {
    return res.json({ success: true, data: getSyncStatus(db, credentialsPath) });
  });

  app.put('/api/sync/config', requireAuth, requireAdmin, (req, res) => {
    const body = req.body || {};
    if (body.spreadsheetId !== undefined) {
      const cleanId = extractSpreadsheetId(body.spreadsheetId);
      if (!cleanId) {
        return res.status(400).json({ success: false, message: 'Spreadsheet ID / URL tidak valid.' });
      }
      setSyncState(db, 'spreadsheet_id', cleanId);
    }
    if (body.autoSync !== undefined) {
      setSyncState(db, 'auto_sync', body.autoSync ? '1' : '0');
    }
    addLog(db, req.user.nama, 'Update Config Sync', 'Memperbarui pengaturan sinkronisasi Google Sheets');
    return res.json({ success: true, message: 'Pengaturan sinkronisasi disimpan.', data: getSyncStatus(db, credentialsPath) });
  });

  app.post('/api/sync/credentials', requireAuth, requireAdmin, (req, res) => {
    try {
      const body = req.body || {};
      const sa = saveServiceAccount(credentialsPath, body.credentialsJson !== undefined ? body.credentialsJson : body);
      addLog(db, req.user.nama, 'Upload Kredensial Sheets', `Mengunggah kredensial Service Account: ${sa.client_email}`);
      return res.json({
        success: true,
        message: 'File Service Account JSON berhasil disimpan.',
        data: getSyncStatus(db, credentialsPath)
      });
    } catch (err) {
      console.error('Sync credentials error:', err);
      return res.status(400).json({ success: false, message: 'File Service Account JSON tidak valid atau format kuncinya salah.' });
    }
  });

  app.delete('/api/sync/credentials', requireAuth, requireAdmin, (req, res) => {
    deleteServiceAccount(credentialsPath);
    addLog(db, req.user.nama, 'Hapus Kredensial Sheets', 'Menghapus file kredensial Service Account Google Sheets');
    return res.json({
      success: true,
      message: 'Kredensial Google Sheets dihapus.',
      data: getSyncStatus(db, credentialsPath)
    });
  });

  app.post('/api/sync/test', requireAuth, requireAdmin, async (req, res) => {
    const result = await testConnection(db, { credentialsPath, fetchFn });
    return res.status(result.success ? 200 : 400).json(result);
  });

  app.post('/api/sync/push', requireAuth, async (req, res) => {
    const forceFull = Boolean(req.body && req.body.forceFull);
    const result = await pushToSheets(db, { credentialsPath, fetchFn, forceFull, manual: true });
    const status = getSyncStatus(db, credentialsPath);
    if (!result.success) {
      return res.status(result.skipped ? 400 : 502).json({
        success: false,
        message: result.message || 'Gagal sinkronisasi ke Google Sheets.',
        syncStatus: status
      });
    }
    return res.json({
      success: true,
      message: `Sync selesai (${result.pushedInventaris} aset, ${result.pushedLogs} log, ${result.pushedScans} scan).`,
      result,
      syncStatus: status
    });
  });

  app.post('/api/sync/pull', requireAuth, requireCanManageSync, async (req, res) => {
    const result = await pullFromSheets(db, { credentialsPath, fetchFn, manual: true });
    const status = getSyncStatus(db, credentialsPath);
    if (!result.success) {
      return res.status(502).json({
        success: false,
        message: result.message || 'Gagal menarik data dari Google Sheets.',
        syncStatus: status
      });
    }
    addLog(db, req.user.nama, 'Pull Google Sheets', `Menarik data dari "${result.title}" (${result.counts.inventaris} aset)`);
    return res.json({
      success: true,
      message: `Berhasil menarik ${result.counts.inventaris} aset dari "${result.title}".`,
      counts: result.counts,
      syncStatus: status
    });
  });

  app.post('/api/sync/now', requireAuth, requireCanManageSync, async (req, res) => {
    const before = getSyncStatus(db, credentialsPath);
    if (!before.configured) {
      return res.status(400).json({
        success: false,
        message: 'Google Sheets belum dikonfigurasi.',
        syncStatus: before
      });
    }
    let pushed = null;
    if (before.totalPending > 0) {
      pushed = await pushToSheets(db, { credentialsPath, fetchFn, manual: true });
      if (!pushed.success) {
        return res.status(502).json({
          success: false,
          message: pushed.message || 'Gagal mengirim perubahan lokal ke Google Sheets.',
          syncStatus: getSyncStatus(db, credentialsPath)
        });
      }
    }
    const pulled = await syncInventarisFromSheets(db, { credentialsPath, fetchFn, manual: true });
    const status = getSyncStatus(db, credentialsPath);
    if (!pulled.success) {
      return res.status(502).json({
        success: false,
        message: pulled.message || 'Gagal memeriksa pembaruan dari Google Sheets.',
        syncStatus: status
      });
    }
    const parts = [];
    if (pushed) parts.push(`kirim ${pushed.pushedInventaris || 0} aset`);
    if (pulled.changed) parts.push(`tarik ${pulled.count || 0} aset terbaru`);
    const summary = parts.length ? parts.join(' & ') : 'data web dan Google Sheets sudah sinkron';
    return res.json({
      success: true,
      message: `Sinkronisasi selesai (${summary}).`,
      pushed,
      pulled,
      syncStatus: status
    });
  });

  // ==================== MASUKAN & LAPOR BUG ====================

  function mapMasukanRow(r) {
    return {
      id: Number(r.id),
      kategori: String(r.kategori || 'Saran'),
      pesan: String(r.pesan || ''),
      anonim: Boolean(r.anonim),
      pengirimNama: r.anonim ? 'Anonim' : String(r.pengirim_nama || ''),
      pengirimUsername: r.anonim ? '' : String(r.pengirim_username || ''),
      pengirimRole: String(r.pengirim_role || ''),
      buktiFoto: String(r.bukti_foto || ''),
      metaTeknis: String(r.meta_teknis || ''),
      status: String(r.status || 'Baru'),
      catatanAdmin: String(r.catatan_admin || ''),
      ditanganiOleh: String(r.ditangani_oleh || ''),
      createdAt: String(r.created_at || ''),
      updatedAt: String(r.updated_at || '')
    };
  }

  app.post('/api/masukan', requireAuth, (req, res) => {
    const body = req.body || {};
    const kategoriRaw = String(body.kategori || '').trim();
    const kategori = MASUKAN_KATEGORI.has(kategoriRaw) ? kategoriRaw : 'Saran';
    const pesan = String(body.pesan || '').trim();
    const anonim = Boolean(body.anonim);
    const metaTeknis = String(body.metaTeknis || '').trim().slice(0, 500);
    const buktiBase64 = String(body.buktiBase64 || '').trim();
    const buktiMime = String(body.buktiMime || '').trim().toLowerCase();

    if (pesan.length < 5) {
      return res.status(400).json({ success: false, message: 'Pesan minimal 5 karakter ya.' });
    }
    if (pesan.length > 2000) {
      return res.status(400).json({ success: false, message: 'Pesan maksimal 2000 karakter.' });
    }

    const rateKey = `user:${req.user.id}`;
    const nowMs = Date.now();
    const hits = (masukanRateMap.get(rateKey) || []).filter((t) => nowMs - t < 15 * 60 * 1000);
    if (hits.length >= 5) {
      return res.status(429).json({ success: false, message: 'Terlalu banyak kiriman dalam 15 menit. Coba lagi sebentar ya.' });
    }

    let buktiFoto = '';
    if (buktiBase64) {
      let rawB64 = buktiBase64;
      let mimeType = buktiMime;
      const m = rawB64.match(/^data:([^;]+);base64,(.+)$/i);
      if (m) {
        mimeType = mimeType || m[1].toLowerCase();
        rawB64 = m[2];
      }
      if (!ALLOWED_MIME_EXT[mimeType]) {
        return res.status(400).json({ success: false, message: 'Format gambar tidak didukung. Gunakan JPG, PNG, WEBP, atau GIF.' });
      }
      const buf = Buffer.from(rawB64, 'base64');
      if (!buf || buf.length === 0 || buf.length > MAX_UPLOAD_BYTES) {
        return res.status(400).json({ success: false, message: 'Ukuran foto lampiran tidak valid atau melebihi 5MB.' });
      }
      const detected = detectImageMagic(buf);
      if (!detected) {
        return res.status(400).json({ success: false, message: 'Isi file bukan gambar PNG, JPG, WEBP, atau GIF yang valid.' });
      }
      const outName = `masukan_${Date.now()}_${crypto.randomBytes(2).toString('hex')}${detected.ext}`;
      fs.mkdirSync(uploadsDir, { recursive: true });
      fs.writeFileSync(path.join(uploadsDir, outName), buf);
      buktiFoto = `/uploads/${outName}`;
    }

    const now = nowStr();
    const info = db.prepare(`
      INSERT INTO masukan_pengguna
        (kategori, pesan, anonim, pengirim_id, pengirim_role, pengirim_nama, pengirim_username, bukti_foto, meta_teknis, status, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'Baru', ?, ?)
    `).run(
      kategori,
      pesan,
      anonim ? 1 : 0,
      anonim ? 0 : Number(req.user.id || 0),
      String(req.user.role || ''),
      anonim ? 'Anonim' : String(req.user.nama || ''),
      anonim ? '' : String(req.user.username || ''),
      buktiFoto,
      metaTeknis,
      now,
      now
    );

    hits.push(nowMs);
    masukanRateMap.set(rateKey, hits);

    return res.json({
      success: true,
      id: Number(info.lastInsertRowid),
      message: 'Terima kasih! Masukan kamu sudah diterima pengurus.',
      waContacts: WA_MASUKAN_CONTACTS
    });
  });

  app.get('/api/masukan', requireAuth, requireAdmin, (req, res) => {
    const kategori = String(req.query.kategori || '').trim();
    const status = String(req.query.status || '').trim();
    const where = [];
    const params = [];
    if (kategori && kategori !== 'all' && MASUKAN_KATEGORI.has(kategori)) {
      where.push('kategori = ?');
      params.push(kategori);
    }
    if (status && status !== 'all' && MASUKAN_STATUS.has(status)) {
      where.push('status = ?');
      params.push(status);
    }
    const sql = `SELECT * FROM masukan_pengguna ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY id DESC LIMIT 200`;
    const rows = db.prepare(sql).all(...params);
    const countRows = db.prepare('SELECT status, COUNT(*) AS c FROM masukan_pengguna GROUP BY status').all();
    const counts = { baru: 0, diproses: 0, selesai: 0, total: 0 };
    for (const c of countRows) {
      const n = Number(c.c) || 0;
      counts.total += n;
      if (c.status === 'Baru') counts.baru = n;
      else if (c.status === 'Diproses') counts.diproses = n;
      else if (c.status === 'Selesai') counts.selesai = n;
    }
    return res.json({ success: true, items: rows.map(mapMasukanRow), counts, waContacts: WA_MASUKAN_CONTACTS });
  });

  app.patch('/api/masukan/:id', requireAuth, requireAdmin, (req, res) => {
    const id = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM masukan_pengguna WHERE id = ?').get(id);
    if (!existing) return res.status(404).json({ success: false, message: 'Data masukan tidak ditemukan.' });
    const nextStatus = String(req.body && req.body.status || '').trim();
    if (!MASUKAN_STATUS.has(nextStatus)) {
      return res.status(400).json({ success: false, message: 'Status tidak valid (Baru/Diproses/Selesai).' });
    }
    const catatanAdmin = req.body && req.body.catatanAdmin !== undefined
      ? String(req.body.catatanAdmin || '').trim().slice(0, 500)
      : String(existing.catatan_admin || '');
    const now = nowStr();
    db.prepare(`
      UPDATE masukan_pengguna
      SET status = ?, catatan_admin = ?, ditangani_oleh = ?, updated_at = ?
      WHERE id = ?
    `).run(nextStatus, catatanAdmin, String(req.user.nama || ''), now, id);
    const updated = db.prepare('SELECT * FROM masukan_pengguna WHERE id = ?').get(id);
    return res.json({ success: true, data: mapMasukanRow(updated), message: `Status masukan diubah jadi ${nextStatus}.` });
  });

  app.delete('/api/masukan/:id', requireAuth, requireAdmin, (req, res) => {
    const id = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM masukan_pengguna WHERE id = ?').get(id);
    if (!existing) return res.status(404).json({ success: false, message: 'Data masukan tidak ditemukan.' });
    db.prepare('DELETE FROM masukan_pengguna WHERE id = ?').run(id);
    if (existing.bukti_foto && String(existing.bukti_foto).startsWith('/uploads/masukan_')) {
      const fp = path.join(uploadsDir, path.basename(existing.bukti_foto));
      try { if (fs.existsSync(fp)) fs.unlinkSync(fp); } catch (_) {}
    }
    return res.json({ success: true, message: 'Masukan dihapus.' });
  });

  // Global error handler: pastikan JSON malformed, payload >15MB, dan error tak terduga tidak bocor stack trace
  app.use((err, req, res, next) => {
    if (!err) return next();
    if (res.headersSent) return next(err);
    if (err.type === 'entity.too.large' || err.status === 413) {
      return res.status(413).json({ success: false, message: 'Ukuran data atau lampiran terlalu besar (maksimal 15MB).' });
    }
    if (err.type === 'entity.parse.failed' || (err instanceof SyntaxError && err.status === 400)) {
      return res.status(400).json({ success: false, message: 'Format data kiriman tidak valid.' });
    }
    console.error(`[Unhandled Error] ${req.method} ${req.path}:`, err);
    return res.status(500).json({ success: false, message: 'Terjadi kesalahan pada server. Silakan coba lagi sebentar.' });
  });

  return app;
}

if (require.main === module) {
  const PORT = Number(process.env.PORT || 3000);
  const HOST = '0.0.0.0';
  const app = createApp({ port: PORT });

  const runPeriodicTwoWaySync = () => {
    const db = app.locals.db;
    const status = getSyncStatus(db, DEFAULT_CREDENTIALS_PATH);
    if (!status.configured || !status.autoSync) return;
    const userCount = Number(db.prepare('SELECT COUNT(*) AS cnt FROM users').get().cnt) || 0;
    if (userCount === 0) {
      void pullFromSheets(db, { credentialsPath: DEFAULT_CREDENTIALS_PATH }).then((r) => {
        if (r && r.success) {
          console.log(`[Bootstrap] Berhasil menarik data awal dari Google Sheets (${r.counts.inventaris} aset, ${r.counts.users} user).`);
        } else if (r && r.message) {
          console.error('[Bootstrap] Gagal tarik data awal dari Google Sheets:', r.message);
        }
      });
      return;
    }
    if (status.totalPending > 0) {
      void pushToSheets(db, { credentialsPath: DEFAULT_CREDENTIALS_PATH });
    } else {
      void syncInventarisFromSheets(db, { credentialsPath: DEFAULT_CREDENTIALS_PATH });
    }
  };

  // Immediate bootstrap pull when starting with an empty DB in cloud/container deployment
  const initialUsers = Number(app.locals.db.prepare('SELECT COUNT(*) AS cnt FROM users').get().cnt) || 0;
  if (initialUsers === 0) {
    const bootStatus = getSyncStatus(app.locals.db, DEFAULT_CREDENTIALS_PATH);
    if (bootStatus.configured) {
      console.log('[Bootstrap] Database kosong, menarik data terbaru dari Google Sheets...');
      void runPeriodicTwoWaySync();
    } else {
      console.warn('[Bootstrap] Database kosong dan kredensial Google Sheets belum disetel. Set env var GOOGLE_SERVICE_ACCOUNT_JSON.');
    }
  }

  const startupPullTimer = setTimeout(runPeriodicTwoWaySync, 5_000);
  if (typeof startupPullTimer.unref === 'function') startupPullTimer.unref();

  const retryTimer = setInterval(runPeriodicTwoWaySync, 30_000);
  if (typeof retryTimer.unref === 'function') retryTimer.unref();

  const server = app.listen(PORT, HOST, () => {
    const lanIp = getLanIp();
    console.log('====================================================');
    console.log('  SISTEM INVENTARIS QR CODE - PPM BINA KHOIRUL INSAN');
    console.log(`  Lokal : http://localhost:${PORT}`);
    if (lanIp) {
      console.log(`  LAN   : http://${lanIp}:${PORT}`);
    }
    console.log('====================================================');
  });

  let shuttingDown = false;
  const shutdown = (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[Shutdown] Menerima ${signal}, menutup server & SQLite...`);
    clearTimeout(startupPullTimer);
    clearInterval(retryTimer);
    server.close(() => {
      try { app.closeDb(); } catch (_) {}
      process.exit(0);
    });
    const forceTimer = setTimeout(() => {
      try { app.closeDb(); } catch (_) {}
      process.exit(1);
    }, 5_000);
    if (typeof forceTimer.unref === 'function') forceTimer.unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

module.exports = { createApp, getLanIp };
