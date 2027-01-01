    // ==========================================
    // 1. GLOBAL VARIABLES & STATE MANAGEMENT
    // ==========================================
    let currentUser = null;
    let html5QrCode = null;
    let isCameraMode = false;
    let isScanning = false;
    let editMode = false;
    let inventoryChart = null;
    let categoryChart = null;

    // Penampung Data (Caching)
    let globalData = {
        stats: {},
        inventaris: [],
        laporan: [],
        scanLogs: [],
        users: [],
        config: {},
        syncStatus: {},
        stickerTemplate: {},
        serverInfo: {}
    };

    // Status Filter & Pagination (dengan halaman aktif & multi-filter)
    let tableState = {
        inventaris: { limit: 10, page: 1, divisi: 'all', search: '', kategori: 'all', lokasi: 'all', kondisi: 'all', sortKey: '', sortDir: '' },
        laporan: { limit: 10, page: 1, search: '' },
        scanLogs: { limit: 10, page: 1, search: '' },
        users: { limit: 10, page: 1, search: '' }
    };
    const selectedInventarisIds = new Set();
    let deferredPwaPrompt = null;
    let quickPhotoTargetId = null;
    const INV_MONTH_ORDER = {
        januari: 1, februari: 2, maret: 3, april: 4, mei: 5, juni: 6,
        juli: 7, agustus: 8, september: 9, oktober: 10, november: 11, desember: 12
    };
    const DIVISI_LABELS = {
        DVR: 'Divisi DIVOR',
        PND: 'Pendidikan / Kantor',
        BNC: 'Divisi BNC',
        HMD: 'Divisi HUMED',
        KMH: 'Kemahasiswaan',
        KMD: 'Divisi Kemandirian',
        RT: 'Rumah Tangga',
        AST: 'Asrama ASTRA',
        ASR: 'Asrama ASTRI',
        KHD: 'Asrama KHODIJAH',
        RFT: 'Rooftop / Umum',
        PPM: 'Umum PPM'
    };
    const DEFAULT_LOKASI_OPTIONS = [
        'kantor ppm', 'GSG', 'Rooftop', 'Rooftop Astra', 'Rooftop Astri',
        'Astra 1', 'Astra 2', 'Astra 3',
        'Astri 1', 'Astri 2', 'Astri 3',
        'Basement', 'Aula', 'Masjid',
        'Divisi DIVOR', 'Divisi BNC', 'Divisi HUMED', 'Divisi Kemandirian', 'LEMARI DIVOR'
    ];
    const idTextCollator = new Intl.Collator('id', { numeric: true, sensitivity: 'base' });

    function getMergedLokasiOptions(items) {
        const existing = (items || []).map(i => i.lokasi).filter(Boolean);
        return [...new Set([...existing, ...DEFAULT_LOKASI_OPTIONS])]
            .sort((a, b) => idTextCollator.compare(a, b));
    }

    function getItemDivisiCode(item) {
        const kode = String((item && item.kodeBarang) || '').trim().toUpperCase();
        const dotIdx = kode.indexOf('.');
        if (dotIdx > 0) return kode.slice(0, dotIdx);
        return inferDivisiCode('', item && item.lokasi);
    }

    function formatDivisiLabel(code) {
        return DIVISI_LABELS[code] ? `${code} - ${DIVISI_LABELS[code]}` : String(code || '');
    }

    function buildDivisiOptionsHtml(items) {
        const counts = {};
        Object.keys(DIVISI_LABELS).forEach(code => { counts[code] = 0; });
        (items || []).forEach(item => {
            const code = getItemDivisiCode(item);
            if (code) counts[code] = (counts[code] || 0) + 1;
        });
        const codes = Object.keys(counts).sort((a, b) => a.localeCompare(b));
        return '<option value="all">Semua Divisi</option>' +
            codes.map(code => `<option value="${escHtml(code)}">${escHtml(formatDivisiLabel(code))} (${counts[code]})</option>`).join('');
    }

    function escHtml(v) {
        return String(v === null || v === undefined ? '' : v)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function safeAssetHref(url) {
        const s = String(url === null || url === undefined ? '' : url).trim();
        if (!s || /[\u0000-\u001f\u007f]/.test(s)) return '';
        if (s.startsWith('/uploads/')) {
            return (!s.includes('..') && !s.includes('\\') && !/\s/.test(s) && /^\/uploads\/[a-zA-Z0-9._-]+$/.test(s)) ? s : '';
        }
        try {
            const parsed = new URL(s);
            return (parsed.protocol === 'http:' || parsed.protocol === 'https:') ? parsed.toString() : '';
        } catch (e) {
            return '';
        }
    }

    function resolvePreviewUrl(url, size) {
        if (!url) return '';
        const str = String(url).trim();
        if (str.startsWith('data:image/')) return str;
        const safe = safeAssetHref(str);
        if (!safe) return '';
        if (safe.startsWith('/uploads/inv_') || safe.startsWith('/uploads/masukan_')) {
            const w = size === 's220' ? '160' : (size === 'detail' ? '1280' : '');
            return w ? `${safe}?w=${w}` : safe;
        }
        if (safe.startsWith('/uploads/')) return safe;
        const match = safe.match(/(?:\/d\/|[?&]id=)([-\w]{25,})/);
        if (match && /drive\.google\.com|googleusercontent\.com/i.test(safe)) {
            return 'https://lh3.googleusercontent.com/d/' + match[1] + (size ? '=' + size : '');
        }
        return safe;
    }

    async function apiRequest(url, options) {
        const opts = Object.assign({ method: 'GET', headers: {}, credentials: 'same-origin' }, options || {});
        if (opts.body && typeof opts.body === 'object' && !(opts.body instanceof FormData)) {
            opts.headers['Content-Type'] = 'application/json';
            opts.body = JSON.stringify(opts.body);
        }

        const res = await fetch(url, opts);
        const contentType = res.headers.get('content-type') || '';
        const data = contentType.includes('application/json') ? await res.json() : null;

        if (res.status === 401 && url !== '/api/auth/login') {
            try {
                localStorage.removeItem('sessionId');
                localStorage.removeItem('ppm_cached_user');
            } catch (e) {}
            currentUser = null;
            showLogin();
            throw new Error((data && data.message) || 'Sesi berakhir. Silakan login kembali.');
        }

        if (!res.ok) {
            return data || { success: false, message: 'HTTP ' + res.status };
        }
        return data;
    }

    // Helper Role-Based Access Control (RBAC)
    function getNormalizedRole(role) {
        return String(role || '').trim().toLowerCase();
    }
    function isUserAdmin() {
        return currentUser && getNormalizedRole(currentUser.role) === 'admin';
    }
    function canUserViewLaporan() {
        if (!currentUser) return false;
        const r = getNormalizedRole(currentUser.role);
        return ['admin', 'pic', 'dewan guru', 'koor div', 'koordinator', 'petugas'].includes(r);
    }
    function canUserDeleteInventaris() {
        if (!currentUser) return false;
        const r = getNormalizedRole(currentUser.role);
        return r !== 'dewan guru' && r !== 'viewer';
    }
    function canUserManageTemplate() {
        if (!currentUser) return false;
        const r = getNormalizedRole(currentUser.role);
        const u = getNormalizedRole(currentUser.username);
        return r === 'admin' || r === 'pic' || u === 'pic';
    }

    // Fallback aman jika SweetAlert2 belum selesai dimuat
    if (typeof window.Swal === 'undefined') {
        window.Swal = {
            fire: function(a, b, c) {
                if (typeof a === 'string') {
                    showToast(a + (b ? ': ' + b.replace(/<[^>]+>/g, '') : ''), c || 'info');
                    return Promise.resolve({ isConfirmed: true });
                }
                if (a && a.didOpen) return Promise.resolve({ isConfirmed: false });
                if (a && a.showCancelButton) {
                    const msg = (a.title ? a.title + '\n' : '') + (a.text || (a.html ? a.html.replace(/<[^>]+>/g, ' ') : 'Lanjutkan?'));
                    return window.PPMControls && window.PPMControls.confirm
                        ? window.PPMControls.confirm({ title: a.title || 'Konfirmasi', text: msg })
                        : Promise.resolve({ isConfirmed: false });
                }
                if (a && a.title) showToast(a.title, a.icon || 'info');
                return Promise.resolve({ isConfirmed: true });
            },
            showLoading: function() {},
            close: function() {}
        };
    }

    function initAppOnce() {
        if (window.__ppmAppInitialized) return;
        window.__ppmAppInitialized = true;
        if (window.PPMControls) window.PPMControls.enhanceAll();
        initDisplayPrefs();
        pasangLipatFilterInventaris();
        setupPwaSupport();
        setupSortableInventarisTable();
        setupHashNavigationAndShortcuts();
        checkSession();
        closeSidebarOnOutsideClick();
        window.addEventListener('resize', () => updateMobileNavPill(false));
        setTimeout(siapkanTinta, 600);
    }

    function setupPwaSupport() {
        if ('serviceWorker' in navigator) {
            const hadController = Boolean(navigator.serviceWorker.controller);
            let swReloadPrompted = false;
            navigator.serviceWorker.addEventListener('controllerchange', () => {
                if (!hadController || swReloadPrompted) return;
                swReloadPrompted = true;
                showToast('Versi terbaru ASET PPM BKI siap dipakai.', 'info', {
                    title: 'Update Tersedia',
                    duration: 9000,
                    actionLabel: 'Muat Ulang',
                    onAction: () => window.location.reload()
                });
            });
            navigator.serviceWorker.register('/sw.js').then((reg) => {
                if (reg && typeof reg.update === 'function') reg.update().catch(() => {});
            }).catch(() => {});
        }
        window.addEventListener('beforeinstallprompt', (e) => {
            e.preventDefault();
            deferredPwaPrompt = e;
            const btn = document.getElementById('btnInstallPwa');
            if (btn) btn.style.display = 'inline-flex';
        });
        window.addEventListener('appinstalled', () => {
            deferredPwaPrompt = null;
            const btn = document.getElementById('btnInstallPwa');
            if (btn) btn.style.display = 'none';
            showToast('Aplikasi ASET PPM BKI berhasil di-install!', 'success');
        });
    }

    async function promptInstallPwa() {
        if (!deferredPwaPrompt) {
            showToast('Gunakan menu browser "Tambahkan ke Layar Utama" untuk menginstall aplikasi.', 'info');
            return;
        }
        deferredPwaPrompt.prompt();
        try {
            const choice = await deferredPwaPrompt.userChoice;
            if (choice && choice.outcome === 'accepted') {
                const btn = document.getElementById('btnInstallPwa');
                if (btn) btn.style.display = 'none';
            }
        } catch (_) {}
        deferredPwaPrompt = null;
    }

    function setupSortableInventarisTable() {
        const table = document.getElementById('inventarisTable');
        if (!table) return;
        table.addEventListener('command', (event) => {
            if (event.command === '--sort' && event.source) {
                sortInventarisByButton(event.source);
            }
        });
        // Fallback only when Invoker Commands are unsupported (prevents double-sort)
        if (!('commandForElement' in HTMLButtonElement.prototype)) {
            table.tHead.querySelectorAll('button[command="--sort"]').forEach((btn) => {
                btn.addEventListener('click', () => sortInventarisByButton(btn));
            });
        }
    }

    function sortInventarisByButton(button) {
        const table = document.getElementById('inventarisTable');
        const th = button && button.closest('th');
        if (!table || !th || !th.dataset.sortKey) return;
        const direction = th.getAttribute('aria-sort') === 'ascending' ? 'descending' : 'ascending';
        for (const header of table.tHead.rows[0].cells) {
            header.removeAttribute('aria-sort');
        }
        th.setAttribute('aria-sort', direction);
        tableState.inventaris.sortKey = th.dataset.sortKey;
        tableState.inventaris.sortDir = direction;
        tableState.inventaris.page = 1;
        renderInventarisTable();
        const statusEl = document.getElementById('inventarisSortStatus');
        if (statusEl) {
            const label = button.textContent.trim();
            const dirLabel = direction === 'ascending' ? 'menaik' : 'menurun';
            statusEl.textContent = `Tabel diurutkan berdasarkan ${label} secara ${dirLabel}.`;
        }
    }

    function getValidHashPage() {
        const raw = String(window.location.hash || '').replace(/^#/, '').trim().toLowerCase();
        const valid = ['dashboard', 'inventaris', 'scan', 'template', 'laporan', 'users', 'config'];
        return valid.includes(raw) ? raw : '';
    }

    function setupHashNavigationAndShortcuts() {
        window.addEventListener('hashchange', () => {
            if (!currentUser) return;
            const page = getValidHashPage();
            if (page) showPage(page, { fromHash: true });
        });
        document.addEventListener('keydown', (event) => {
            if (!currentUser) return;
            if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey) return;
            const tag = (document.activeElement && document.activeElement.tagName || '').toUpperCase();
            if (['INPUT', 'TEXTAREA', 'SELECT'].includes(tag) || (document.activeElement && document.activeElement.isContentEditable)) return;
            if (document.querySelector('.modal.active')) return;
            event.preventDefault();
            showPage('inventaris');
            const searchEl = document.getElementById('searchInventaris');
            if (searchEl) {
                searchEl.focus();
                searchEl.select();
            }
        });
    }

    function openInventarisWithKondisi(kondisi) {
        tableState.inventaris.divisi = 'all';
        tableState.inventaris.kategori = 'all';
        tableState.inventaris.lokasi = 'all';
        tableState.inventaris.kondisi = kondisi || 'all';
        tableState.inventaris.search = '';
        tableState.inventaris.page = 1;
        const divEl = document.getElementById('filterDivisi');
        const katEl = document.getElementById('filterKategori');
        const lokEl = document.getElementById('filterLokasi');
        const konEl = document.getElementById('filterKondisi');
        const srcEl = document.getElementById('searchInventaris');
        if (divEl) divEl.value = 'all';
        if (katEl) katEl.value = 'all';
        if (lokEl) lokEl.value = 'all';
        if (konEl) konEl.value = tableState.inventaris.kondisi;
        if (srcEl) srcEl.value = '';
        updateResetFilterButton();
        showPage('inventaris');
    }

    // ==========================================
    // 2. HELPER: FILTER & PAGINATION LOGIC
    // ==========================================

    function getFilteredTableData(type) {
        const rawData = globalData[type] || [];
        const state = tableState[type];

        const filtered = rawData.filter(item => {
            if (type === 'inventaris') {
                if (state.divisi && state.divisi !== 'all' && getItemDivisiCode(item) !== state.divisi) return false;
                if (state.kategori && state.kategori !== 'all' && String(item.kategori) !== state.kategori) return false;
                if (state.lokasi && state.lokasi !== 'all' && String(item.lokasi) !== state.lokasi) return false;
                if (state.kondisi && state.kondisi !== 'all' && String(item.kondisi) !== state.kondisi) return false;
            }
            if (!state.search) return true;
            const searchStr = state.search.toLowerCase();
            const allValues = Object.values(item).join(' ').toLowerCase();
            return allValues.includes(searchStr);
        });

        if (type === 'inventaris' && state.sortKey && state.sortDir) {
            const mult = state.sortDir === 'descending' ? -1 : 1;
            const key = state.sortKey;
            filtered.sort((a, b) => {
                if (key === 'jumlah') {
                    return ((Number(a.jumlah) || 0) - (Number(b.jumlah) || 0)) * mult;
                }
                if (key === 'pengadaan') {
                    const va = (parseInt(a.tahun, 10) || 0) * 100 + (INV_MONTH_ORDER[String(a.bulan || '').trim().toLowerCase()] || 0);
                    const vb = (parseInt(b.tahun, 10) || 0) * 100 + (INV_MONTH_ORDER[String(b.bulan || '').trim().toLowerCase()] || 0);
                    return (va - vb) * mult;
                }
                return idTextCollator.compare(String(a[key] || ''), String(b[key] || '')) * mult;
            });
        }
        return filtered;
    }

    function processTableData(type) {
        const filtered = getFilteredTableData(type);
        const state = tableState[type];
        const total = filtered.length;

        if (state.limit === 'all') {
            renderPaginationBar(type, total, 1, 1, total);
            return filtered;
        }

        const perPage = parseInt(state.limit, 10) || 10;
        const totalPages = Math.max(1, Math.ceil(total / perPage));
        if (state.page > totalPages) state.page = totalPages;
        if (state.page < 1) state.page = 1;

        const startIdx = (state.page - 1) * perPage;
        const endIdx = Math.min(startIdx + perPage, total);
        const sliced = filtered.slice(startIdx, endIdx);

        renderPaginationBar(type, total, state.page, totalPages, perPage);
        return sliced;
    }

    function renderPaginationBar(type, total, currentPage, totalPages, perPage) {
        const container = document.getElementById(type + 'Pagination');
        if (!container) return;

        if (total === 0) {
            container.innerHTML = '<div class="pagination-info">Menampilkan 0 data</div><div></div>';
            return;
        }

        const startItem = tableState[type].limit === 'all' ? 1 : ((currentPage - 1) * perPage) + 1;
        const endItem = tableState[type].limit === 'all' ? total : Math.min(currentPage * perPage, total);

        let btnsHtml = '';
        if (totalPages > 1) {
            btnsHtml += `<button type="button" class="page-btn" aria-label="Halaman sebelumnya" onclick="changePage('${type}', ${currentPage - 1})" ${currentPage <= 1 ? 'disabled' : ''}><i class="fas fa-chevron-left" aria-hidden="true"></i></button>`;

            const maxVisible = 5;
            let startP = Math.max(1, currentPage - 2);
            let endP = Math.min(totalPages, startP + maxVisible - 1);
            if (endP - startP < maxVisible - 1) {
                startP = Math.max(1, endP - maxVisible + 1);
            }

            if (startP > 1) {
                btnsHtml += `<button type="button" class="page-btn" aria-label="Halaman 1" onclick="changePage('${type}', 1)">1</button>`;
                if (startP > 2) btnsHtml += '<span style="color:#64748b; padding:0 4px;">...</span>';
            }

            for (let p = startP; p <= endP; p++) {
                btnsHtml += `<button type="button" class="page-btn ${p === currentPage ? 'active' : ''}" aria-label="Halaman ${p}" ${p === currentPage ? 'aria-current="page"' : ''} onclick="changePage('${type}', ${p})">${p}</button>`;
            }

            if (endP < totalPages) {
                if (endP < totalPages - 1) btnsHtml += '<span style="color:#64748b; padding:0 4px;">...</span>';
                btnsHtml += `<button type="button" class="page-btn" aria-label="Halaman ${totalPages}" onclick="changePage('${type}', ${totalPages})">${totalPages}</button>`;
            }

            btnsHtml += `<button type="button" class="page-btn" aria-label="Halaman berikutnya" onclick="changePage('${type}', ${currentPage + 1})" ${currentPage >= totalPages ? 'disabled' : ''}><i class="fas fa-chevron-right" aria-hidden="true"></i></button>`;
        }

        container.innerHTML = `
            <div class="pagination-info">Menampilkan <strong>${startItem}-${endItem}</strong> dari <strong>${total}</strong> data</div>
            <div class="pagination-btns">${btnsHtml}</div>
        `;
    }

    function changePage(type, newPage) {
        tableState[type].page = newPage;
        if (type === 'inventaris') renderInventarisTable();
        else if (type === 'laporan') renderLaporanTable();
        else if (type === 'scanLogs') renderScanLogsTable();
        else if (type === 'users') renderUsersTable();
    }

    const _searchDebounceTimers = {};
    function updateTableState(type, key, value) {
        tableState[type][key] = value;
        if (key !== 'page') {
            tableState[type].page = 1;
        }
        const applyRender = () => {
            if (type === 'inventaris') {
                if (['divisi', 'kategori', 'lokasi', 'kondisi', 'search'].includes(key) && selectedInventarisIds.size > 0) {
                    const visibleIds = new Set(getFilteredTableData('inventaris').map(i => String(i.id)));
                    for (const id of [...selectedInventarisIds]) {
                        if (!visibleIds.has(id)) selectedInventarisIds.delete(id);
                    }
                }
                updateResetFilterButton();
                tulisRingkasFilterInventaris();
                renderInventarisTable();
            }
            else if (type === 'laporan') renderLaporanTable();
            else if (type === 'scanLogs') renderScanLogsTable();
            else if (type === 'users') renderUsersTable();
        };
        if (key === 'search') {
            clearTimeout(_searchDebounceTimers[type]);
            _searchDebounceTimers[type] = setTimeout(applyRender, 300);
            return;
        }
        applyRender();
    }

    function updateResetFilterButton() {
        const s = tableState.inventaris;
        const hasFilter = (s.divisi && s.divisi !== 'all') ||
                          (s.kategori && s.kategori !== 'all') ||
                          (s.lokasi && s.lokasi !== 'all') ||
                          (s.kondisi && s.kondisi !== 'all') ||
                          (s.search && s.search.trim() !== '');
        const btn = document.getElementById('btnResetFilter');
        if (btn) btn.style.display = hasFilter ? 'inline-flex' : 'none';
    }

    function resetInventarisFilters() {
        tableState.inventaris.divisi = 'all';
        tableState.inventaris.kategori = 'all';
        tableState.inventaris.lokasi = 'all';
        tableState.inventaris.kondisi = 'all';
        tableState.inventaris.search = '';
        tableState.inventaris.page = 1;

        const divEl = document.getElementById('filterDivisi');
        if (divEl) divEl.value = 'all';
        document.getElementById('filterKategori').value = 'all';
        document.getElementById('filterLokasi').value = 'all';
        document.getElementById('filterKondisi').value = 'all';
        document.getElementById('searchInventaris').value = '';
        updateResetFilterButton();
        tulisRingkasFilterInventaris();
        renderInventarisTable();
    }

    function populateInventarisFilters() {
        const data = globalData.inventaris || [];
        const divSelect = document.getElementById('filterDivisi');
        const katSelect = document.getElementById('filterKategori');
        const lokSelect = document.getElementById('filterLokasi');
        const datalist = document.getElementById('lokasiDatalist');

        const defaultKats = ['Elektronik', 'Furniture', 'Perlengkapan Kamar', 'Alat Tulis', 'Olahraga', 'Kebersihan', 'Media & Dokumentasi', 'Lainnya'];
        const allKats = [...new Set([...defaultKats, ...data.map(i => i.kategori).filter(Boolean)])];
        const mergedLoks = getMergedLokasiOptions(data);

        if (divSelect) {
            const curDiv = tableState.inventaris.divisi || 'all';
            divSelect.innerHTML = buildDivisiOptionsHtml(data);
            const hasDiv = Array.from(divSelect.options).some(o => o.value === curDiv);
            divSelect.value = hasDiv ? curDiv : 'all';
        }

        if (katSelect) {
            const curKat = tableState.inventaris.kategori || 'all';
            katSelect.innerHTML = '<option value="all">Semua Kategori</option>' +
                allKats.map(k => `<option value="${escHtml(k)}">${escHtml(k)}</option>`).join('');
            katSelect.value = allKats.includes(curKat) ? curKat : 'all';
        }

        if (lokSelect) {
            const curLok = tableState.inventaris.lokasi || 'all';
            lokSelect.innerHTML = '<option value="all">Semua Lokasi</option>' +
                mergedLoks.map(l => `<option value="${escHtml(l)}">${escHtml(l)}</option>`).join('');
            lokSelect.value = mergedLoks.includes(curLok) ? curLok : 'all';
        }

        if (datalist) {
            datalist.innerHTML = mergedLoks.map(l => `<option value="${escHtml(l)}">`).join('');
        }
        if (window.PPMControls) window.PPMControls.syncAll();
    }

    // ==========================================
    // 3. AUTENTIKASI, SESSION & DATA FETCHING
    // ==========================================

    async function checkSession() {
        try {
            const result = await apiRequest('/api/auth/session');
            if (result && result.success && result.user) {
                currentUser = result.user;
                showApp();
            } else {
                try {
                    localStorage.removeItem('sessionId');
                    localStorage.removeItem('ppm_cached_user');
                } catch (e) {}
                showLogin();
            }
        } catch (error) {
            console.error('Session Error:', error);
            showLogin();
        }
    }

    function sembunyikanMemuat() {
        const loader = document.getElementById('initialLoader');
        if (!loader) return;
        if (!document.documentElement.dataset.pembuka) loader.style.display = 'none';
        else setTimeout(tutupPembuka, 2200);
    }

    let _menutupPembuka = false;
    async function tutupPembuka() {
        const root = document.documentElement;
        if (!root.dataset.pembuka || _menutupPembuka) return;
        _menutupPembuka = true;
        const loader = document.getElementById('initialLoader');
        const lapisan = document.getElementById('pembuka');
        if (!loader || !lapisan) { delete root.dataset.pembuka; if (loader) loader.style.display = 'none'; return; }
        const kotak = lapisan.querySelector('.pembuka-kotak');
        const jalan = (el, bingkai, duration, delay = 0, easing = 'ease-out') => el.animate(bingkai, { duration, delay, easing, fill: 'both' }).finished;
        const tunggu = (ms) => new Promise((ok) => setTimeout(ok, ms));
        try {
            if (document.hidden) return;
            const pembukaan = lapisan.getAnimations({ subtree: true }).filter((a) => a.effect.getTiming().iterations === 1);
            await Promise.race([Promise.all(pembukaan.map((a) => a.finished)), tunggu(2400)]);
            const dari = kotak.getBoundingClientRect();
            const tujuan = [...document.querySelectorAll('.login-box, #appContainer .stat-card, #appContainer .table-container')].find((el) => el.getClientRects().length);
            const ke = tujuan ? tujuan.getBoundingClientRect() : { left: dari.left - 10, top: dari.top - 10, width: dari.width + 20, height: dari.height + 20 };
            const ukuran = (r, radius) => ({ left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${Math.min(r.height, window.innerHeight - r.top)}px`, borderRadius: radius });
            loader.style.pointerEvents = 'none';
            kotak.style.animation = 'none';
            await Promise.race([tunggu(2000), Promise.all([
                jalan(lapisan.querySelector('.pembuka-nama'), { opacity: [1, 0] }, 200),
                jalan(kotak.firstElementChild, { opacity: [1, 0] }, 280),
                jalan(kotak, [ukuran(dari, '28px'), ukuran(ke, tujuan ? getComputedStyle(tujuan).borderRadius : '20px')], 620, 0, 'cubic-bezier(0.3, 0, 0.1, 1)'),
                jalan(lapisan.querySelector('.pembuka-latar'), { opacity: [1, 0] }, 340, 300)
            ]).then(() => jalan(kotak, { opacity: [1, 0] }, 240))]);
        } finally {
            delete root.dataset.pembuka;
            loader.style.display = 'none';
        }
    }

    function showLogin() {
        closeMobileSidebar();
        sembunyikanMemuat();
        document.getElementById('loginPage').style.display = 'flex';
        document.getElementById('appContainer').classList.remove('active');
        tutupPembuka();
    }

    function showApp() {
        sembunyikanMemuat();
        document.getElementById('loginPage').style.display = 'none';
        document.getElementById('appContainer').classList.add('active');
        tutupPembuka();

        if (currentUser) {
            const initial = currentUser.nama ? currentUser.nama.charAt(0).toUpperCase() : 'U';
            document.getElementById('userAvatar').textContent = initial;
            document.getElementById('userName').textContent = currentUser.nama;
            document.getElementById('userRole').textContent = currentUser.role;

            // --- KONTROL MENU BERDASARKAN ROLE (RBAC PPM BKI) ---
            const menuUsers = document.getElementById('menuUsers');
            const menuConfig = document.getElementById('menuConfig');
            const menuLaporan = document.getElementById('menuLaporan');
            const menuTemplate = document.getElementById('menuTemplate');
            const mobileNavTemplate = document.getElementById('mobileNavTemplate');
            const topbarSyncTools = document.getElementById('topbarSyncTools');
            const allowTemplate = canUserManageTemplate();

            if (menuUsers) menuUsers.style.display = isUserAdmin() ? 'flex' : 'none';
            if (menuConfig) menuConfig.style.display = isUserAdmin() ? 'flex' : 'none';
            if (menuLaporan) menuLaporan.style.display = canUserViewLaporan() ? 'flex' : 'none';
            if (menuTemplate) menuTemplate.style.display = allowTemplate ? 'flex' : 'none';
            if (mobileNavTemplate) mobileNavTemplate.style.display = allowTemplate ? 'flex' : 'none';
            if (topbarSyncTools) topbarSyncTools.style.display = allowTemplate ? 'flex' : 'none';
        }

        const hashPage = getValidHashPage();
        if (hashPage && hashPage !== 'dashboard') {
            showPage(hashPage, { fromHash: true });
        } else {
            requestAnimationFrame(() => updateMobileNavPill(false));
        }
        fetchAllData();
        maybeShowWhatsNewOnLoad();
    }

    async function fetchAllData(isRefresh = false) {
        try {
            const result = await apiRequest('/api/system');
            if (!isRefresh && typeof Swal !== 'undefined' && Swal.close) Swal.close();

            if (result && result.success) {
                globalData.stats = result.data.stats;
                globalData.inventaris = result.data.inventaris;
                globalData.laporan = result.data.logs;
                globalData.scanLogs = result.data.scanLogs || [];
                globalData.users = result.data.users;
                globalData.config = result.data.config;
                globalData.syncStatus = result.data.syncStatus || {};
                globalData.stickerTemplate = result.data.stickerTemplate || {};
                globalData.serverInfo = result.data.serverInfo || {};
                updateMasukanNavBadge(Number(result.data.masukanBaruCount || 0));
                populateInventarisFilters();
                updateLanAccessBox();
                updateSyncStatusUI();

                const activePage = document.querySelector('.menu-item.active');
                if (activePage) {
                    const onclickAttr = activePage.getAttribute('onclick');
                    if (onclickAttr) {
                        const pageMatch = onclickAttr.match(/'([^']+)'/);
                        if (pageMatch) renderCurrentPageContent(pageMatch[1]);
                    }
                } else {
                    showPage('dashboard');
                }

                if (isRefresh) showToast('Data berhasil diperbarui', 'success');
            } else {
                showToast((result && result.message) || 'Gagal memuat data sistem', 'error');
            }
        } catch (error) {
            if (!isRefresh && typeof Swal !== 'undefined' && Swal.close) Swal.close();
            showToast('Koneksi Gagal: ' + error.message, 'error');
        }
    }

    function updateLanAccessBox() {
        const el = document.getElementById('lanAccessUrl');
        if (!el) return;
        const url = (globalData.serverInfo && globalData.serverInfo.lanUrl) || window.location.origin;
        el.textContent = url;
    }

    function copyLanUrl() {
        const el = document.getElementById('lanAccessUrl');
        const url = el ? el.textContent.trim() : window.location.origin;
        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(url).then(() => showToast('URL LAN disalin: ' + url, 'success'));
        } else {
            showToast('URL LAN: ' + url, 'info');
        }
    }

    function renderCurrentPageContent(page) {
        if (page === 'dashboard') {
            renderDashboardFromLocal();
        } else if (page === 'inventaris') {
            populateInventarisFilters();
            renderInventarisTable();
            populateChartFilter();
        } else if (page === 'template') {
            initTemplatePage();
        } else if (page === 'laporan') {
            renderLaporanTable();
            renderScanLogsTable();
            renderOpnameProgress();
            updateSyncStatusUI();
        } else if (page === 'users') {
            renderUsersTable();
        } else if (page === 'config') {
            fillConfigFormFromLocal();
            updateLanAccessBox();
            updateSyncStatusUI();
            if (isUserAdmin()) loadMasukanAdmin();
        }
    }

    document.getElementById('loginForm').addEventListener('submit', async function(e) {
        e.preventDefault();
        const username = document.getElementById('username').value;
        const password = document.getElementById('password').value;
        const btn = this.querySelector('button[type="submit"]') || this.querySelector('button');
        const originalBtnText = btn.innerHTML;

        btn.classList.remove('is-done');
        btn.classList.add('is-busy');
        btn.innerHTML = '<span class="btn-spin-ring" aria-hidden="true"></span><span>MEMUAT...</span>';
        btn.disabled = true;

        try {
            const result = await apiRequest('/api/auth/login', {
                method: 'POST',
                body: { username, password }
            });

            if (result && result.success) {
                currentUser = result.user;
                try {
                    localStorage.removeItem('sessionId');
                    localStorage.removeItem('ppm_cached_user');
                } catch (e2) {}
                btn.classList.remove('is-busy');
                btn.classList.add('is-done');
                btn.innerHTML = '<svg class="btn-check-svg" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 13l4 4L19 7"/></svg><span>Berhasil Masuk</span>';
                const delayMs = document.documentElement.dataset.animasi === 'kurang' ? 120 : 520;
                setTimeout(() => {
                    btn.classList.remove('is-done');
                    btn.innerHTML = originalBtnText;
                    btn.disabled = false;
                    showApp();
                }, delayMs);
            } else {
                btn.classList.remove('is-busy', 'is-done');
                btn.innerHTML = originalBtnText;
                btn.disabled = false;
                showToast(result ? result.message : 'Username atau Password Salah', 'error');
            }
        } catch (error) {
            btn.classList.remove('is-busy', 'is-done');
            btn.innerHTML = originalBtnText;
            btn.disabled = false;
            showToast('Terjadi kesalahan koneksi server', 'error');
        }
    });

    function logoutUser() {
        Swal.fire({
            title: 'Konfirmasi Logout',
            text: 'Apakah Anda yakin ingin keluar dari sistem?',
            icon: 'question',
            showCancelButton: true,
            confirmButtonColor: '#4361ee',
            cancelButtonColor: '#64748b',
            confirmButtonText: 'Ya, Logout',
            cancelButtonText: 'Batal'
        }).then(async (result) => {
            if (result.isConfirmed) {
                try { await apiRequest('/api/auth/logout', { method: 'POST' }); } catch (e) {}
                try {
                    localStorage.removeItem('sessionId');
                    localStorage.removeItem('ppm_cached_user');
                } catch (e) {}
                currentUser = null;
                globalData = { stats: {}, inventaris: [], laporan: [], scanLogs: [], users: [], config: {}, syncStatus: {}, stickerTemplate: {}, serverInfo: {} };
                tplInitialized = false;
                document.getElementById('username').value = '';
                document.getElementById('password').value = '';
                document.getElementById('sidebar').classList.remove('active');
                showLogin();
                showToast('Berhasil Logout', 'success');
            }
        });
    }

    // ==========================================
    // 4. NAVIGASI & SIDEBAR
    // ==========================================

    function syncSidebarExpandedAria() {
        const sidebar = document.getElementById('sidebar');
        if (!sidebar) return;
        const isMobile = window.matchMedia('(max-width: 768px)').matches;
        const expanded = isMobile ? sidebar.classList.contains('active') : !sidebar.classList.contains('collapsed');
        document.querySelectorAll('.sidebar-toggle').forEach(btn => {
            btn.setAttribute('aria-expanded', String(expanded));
            if (btn.closest('.sidebar-header')) {
                const lbl = expanded ? 'Perkecil sidebar' : 'Perlebar sidebar';
                btn.setAttribute('aria-label', lbl);
                btn.setAttribute('title', lbl);
            }
        });
        if (window.PPMControls && window.PPMControls.tooltip) window.PPMControls.tooltip.hide();
    }

    function closeMobileSidebar() {
        const sidebar = document.getElementById('sidebar');
        const backdrop = document.getElementById('sidebarBackdrop');
        if (sidebar) sidebar.classList.remove('active');
        if (backdrop) backdrop.classList.remove('active');
        document.body.style.overflow = '';
        syncSidebarExpandedAria();
    }

    function toggleSidebar() {
        const sidebar = document.getElementById('sidebar');
        const backdrop = document.getElementById('sidebarBackdrop');
        const mediaQuery = window.matchMedia('(max-width: 768px)').matches;
        if (mediaQuery) {
            const willOpen = !sidebar.classList.contains('active');
            sidebar.classList.toggle('active', willOpen);
            if (backdrop) backdrop.classList.toggle('active', willOpen);
            document.body.style.overflow = willOpen ? 'hidden' : '';
        } else {
            sidebar.classList.toggle('collapsed');
        }
        syncSidebarExpandedAria();
    }

    function closeSidebarOnOutsideClick() {
        const sidebar = document.getElementById('sidebar');
        const appContainer = document.getElementById('appContainer');

        appContainer.addEventListener('click', function(event) {
            const mediaQuery = window.matchMedia('(max-width: 768px)').matches;
            if (mediaQuery && sidebar.classList.contains('active')) {
                const isClickInsideSidebar = sidebar.contains(event.target);
                const isClickOnToggle = event.target.closest('.sidebar-toggle') || event.target.closest('.mobile-nav-menu-trigger');
                if (!isClickInsideSidebar && !isClickOnToggle) {
                    closeMobileSidebar();
                }
            }
        });

        document.addEventListener('keydown', function(event) {
            if (event.key === 'Escape' && sidebar && sidebar.classList.contains('active')) {
                closeMobileSidebar();
            }
        });
    }

    const MOBILE_NAV_ORDER = ['dashboard', 'inventaris', 'scan', 'template', 'menu'];
    let _lastActivePage = 'dashboard';

    function updateMobileNavPill(animate = true) {
        const nav = document.getElementById('mobileBottomNav');
        const pill = document.getElementById('mobileNavPill');
        if (!nav || !pill) return;
        const activeBtn = nav.querySelector('.mobile-nav-item.active');
        if (!activeBtn || getComputedStyle(nav).display === 'none') {
            pill.classList.remove('is-visible');
            return;
        }
        const navRect = nav.getBoundingClientRect();
        const btnRect = activeBtn.getBoundingClientRect();
        if (navRect.width <= 0 || btnRect.width <= 0) return;
        const x = btnRect.left - navRect.left;
        const y = btnRect.top - navRect.top;
        const noAnim = !animate || document.documentElement.dataset.animasi === 'kurang';
        pill.classList.toggle('is-instant', noAnim);
        pill.style.width = `${btnRect.width}px`;
        pill.style.height = `${btnRect.height}px`;
        pill.style.transform = `translate3d(${x}px, ${y}px, 0)`;
        pill.classList.add('is-visible');
        if (noAnim) {
            requestAnimationFrame(() => pill.classList.remove('is-instant'));
        }
    }

    function showPage(page, opts) {
        if (page === 'template' && !canUserManageTemplate()) {
            showToast('Akses ditolak: Hanya Admin dan PIC yang dapat mengakses Template Stiker QR.', 'warning');
            return;
        }
        if ((page === 'users' || page === 'config') && !isUserAdmin()) {
            showToast('Akses ditolak: Hanya Admin yang dapat mengakses halaman ini.', 'warning');
            return;
        }
        if (page === 'laporan' && !canUserViewLaporan()) {
            showToast('Akses ditolak: Role Anda tidak memiliki izin melihat laporan.', 'warning');
            return;
        }
        if (isScanning && page !== 'scan') {
            stopCamera();
            isCameraMode = false;
        }

        const prevPage = _lastActivePage;
        _lastActivePage = page;

        if (!(opts && opts.fromHash) && window.location.hash !== '#' + page) {
            try { history.pushState(null, '', '#' + page); } catch (_) { window.location.hash = page; }
        }

        const isMobile = window.matchMedia('(max-width: 768px)').matches;
        if (isMobile) {
            closeMobileSidebar();
        }

        document.querySelectorAll('.page-content').forEach(p => {
            p.classList.add('hidden');
            p.classList.remove('is-slide-left', 'is-slide-right', 'is-nav-sliding');
        });
        document.querySelectorAll('.menu-item').forEach(item => {
            const onclickVal = item.getAttribute('onclick') || '';
            const isMatch = onclickVal.includes("'" + page + "'");
            item.classList.toggle('active', isMatch);
            if (isMatch) item.setAttribute('aria-current', 'page');
            else item.removeAttribute('aria-current');
        });
        document.querySelectorAll('#mobileBottomNav .mobile-nav-item').forEach(btn => {
            const p = btn.dataset.page;
            const isActive = p === page || (p === 'menu' && ['laporan', 'users', 'config'].includes(page));
            btn.classList.toggle('active', isActive);
            if (isActive) btn.setAttribute('aria-current', 'page');
            else btn.removeAttribute('aria-current');
        });
        requestAnimationFrame(() => updateMobileNavPill(true));

        const pageMap = {
            'dashboard': 'dashboardPage',
            'inventaris': 'inventarisPage',
            'scan': 'scanPage',
            'template': 'templatePage',
            'laporan': 'laporanPage',
            'users': 'usersPage',
            'config': 'configPage'
        };

        const titleMap = {
            'dashboard': 'Dashboard',
            'inventaris': 'Data Inventaris',
            'scan': 'Scan QR Code',
            'template': 'Template Stiker QR Otomatis',
            'laporan': 'Laporan Aktivitas',
            'users': 'Manajemen Pengguna',
            'config': 'Konfigurasi Kop & Laporan'
        };

        const targetId = pageMap[page];
        const targetEl = document.getElementById(targetId);
        if (targetEl) {
            document.getElementById('pageTitle').textContent = titleMap[page];
            document.title = `${titleMap[page]} - ASET PPM BKI`;
            targetEl.classList.remove('hidden');
            if (isMobile && prevPage !== page && document.documentElement.dataset.animasi !== 'kurang') {
                const prevIdx = MOBILE_NAV_ORDER.indexOf(prevPage);
                const nextIdx = MOBILE_NAV_ORDER.indexOf(page);
                const slideCls = (prevIdx >= 0 && nextIdx >= 0 && nextIdx < prevIdx) ? 'is-slide-left' : 'is-slide-right';
                targetEl.classList.add('is-nav-sliding', slideCls);
                setTimeout(() => targetEl.classList.remove('is-slide-left', 'is-slide-right', 'is-nav-sliding'), 270);
            }
            if (page === 'dashboard') {
                requestAnimationFrame(() => {
                    if (categoryChart) categoryChart.resize();
                    if (inventoryChart) inventoryChart.resize();
                });
            }
        }

        if (page === 'scan') resetScanPage();
        renderCurrentPageContent(page);
        refreshPageData(page);
    }

    async function refreshPageData(page) {
        try {
            if (page === 'dashboard') {
                const result = await apiRequest('/api/stats');
                if (result && result.success) {
                    globalData.stats = result.stats;
                    renderDashboardFromLocal();
                }
            } else if (page === 'inventaris' || page === 'scan') {
                const result = await apiRequest('/api/inventaris');
                if (result && result.success) {
                    globalData.inventaris = result.data;
                    populateInventarisFilters();
                    if (page === 'inventaris') {
                        renderInventarisTable();
                        populateChartFilter();
                    }
                }
            } else if (page === 'template') {
                const [invRes, tplRes] = await Promise.all([
                    apiRequest('/api/inventaris'),
                    apiRequest('/api/sticker-template')
                ]);
                if (invRes && invRes.success) globalData.inventaris = invRes.data;
                if (tplRes && tplRes.success) globalData.stickerTemplate = tplRes.data;
                initTemplatePage();
            } else if (page === 'laporan') {
                const [logsRes, scanRes, syncRes] = await Promise.all([
                    apiRequest('/api/logs'),
                    apiRequest('/api/scan-logs'),
                    apiRequest('/api/sync/status')
                ]);
                if (logsRes && logsRes.success) {
                    globalData.laporan = logsRes.data;
                    renderLaporanTable();
                }
                if (scanRes && scanRes.success) {
                    globalData.scanLogs = scanRes.data;
                    renderScanLogsTable();
                }
                if (syncRes && syncRes.success) {
                    globalData.syncStatus = syncRes.data;
                    updateSyncStatusUI();
                }
            } else if (page === 'users') {
                const result = await apiRequest('/api/users');
                if (result && result.success) {
                    globalData.users = result.data;
                    renderUsersTable();
                }
            } else if (page === 'config') {
                const [cfgRes, syncRes] = await Promise.all([
                    apiRequest('/api/config'),
                    apiRequest('/api/sync/status')
                ]);
                if (cfgRes && cfgRes.success) {
                    globalData.config = cfgRes.data;
                    fillConfigFormFromLocal();
                }
                if (syncRes && syncRes.success) {
                    globalData.syncStatus = syncRes.data;
                    updateSyncStatusUI();
                }
            }
        } catch (e) {}
    }

    function resetScanPage() {
        document.getElementById('scanInput').value = '';
        document.getElementById('scanResult').innerHTML = '';
        document.getElementById('manualScanMode').style.display = 'block';
        document.getElementById('cameraScanMode').style.display = 'none';
        document.getElementById('toggleScanMode').innerHTML = '<i class="fas fa-camera"></i> Scan dengan Kamera';
        isCameraMode = false;
    }

    function formatDateID(dateString) {
        if (!dateString) return '-';
        try {
            const date = new Date(dateString);
            if (isNaN(date.getTime())) return dateString;
            return date.toLocaleString('id-ID', {
                year: 'numeric', month: 'short', day: 'numeric',
                hour: '2-digit', minute: '2-digit'
            });
        } catch (e) { return dateString; }
    }

    // ==========================================
    // 5. RENDER LOGIC (DASHBOARD & CHART)
    // ==========================================

    function renderDashboardFromLocal() {
        const stats = globalData.stats;
        if (!stats) return;

        const total = parseInt(stats.totalBarang, 10) || 0;
        const totalJenis = parseInt(stats.totalItem, 10) || (globalData.inventaris ? globalData.inventaris.length : 0);
        const baik = parseInt(stats.barangBaik, 10) || 0;
        const rusak = parseInt(stats.barangRusak, 10) || 0;
        const hilang = parseInt(stats.barangHilang, 10) || 0;

        const pctBaik = total > 0 ? Math.round((baik / total) * 100) : 0;
        const pctRusak = total > 0 ? Math.round((rusak / total) * 100) : 0;
        const pctHilang = total > 0 ? Math.round((hilang / total) * 100) : 0;

        document.getElementById('totalBarang').textContent = total;
        document.getElementById('barangBaik').textContent = baik;
        document.getElementById('barangRusak').textContent = rusak;
        document.getElementById('barangHilang').textContent = hilang;

        document.getElementById('descTotal').innerHTML = `<i class="fas fa-boxes"></i> ${totalJenis} Jenis Aset Terdaftar`;
        document.getElementById('descBaik').innerHTML = `<i class="fas fa-check"></i> Layak Pakai (${pctBaik}%)`;
        document.getElementById('descRusak').innerHTML = `<i class="fas fa-exclamation-circle"></i> Perlu Tindakan (${pctRusak}%)`;
        document.getElementById('descHilang').innerHTML = `<i class="fas fa-search"></i> Dalam Pencarian (${pctHilang}%)`;

        document.getElementById('progressTotal').style.width = (total > 0 ? 100 : 0) + '%';
        document.getElementById('progressBaik').style.width = pctBaik + '%';
        document.getElementById('progressRusak').style.width = pctRusak + '%';
        document.getElementById('progressHilang').style.width = pctHilang + '%';

        populateChartFilter();
        updateChartFromFilter();
    }

    function populateChartFilter() {
        const select = document.getElementById('chartFilter');
        const data = globalData.inventaris || [];

        const years = [...new Set(data.map(item => item.tahun).filter(t => t))];
        years.sort((a, b) => b - a);

        const currentVal = select.value;
        select.innerHTML = '<option value="all">Semua Waktu</option>';
        years.forEach(year => {
            const option = document.createElement('option');
            option.value = year;
            option.textContent = year;
            select.appendChild(option);
        });
        if (years.includes(currentVal) || currentVal === 'all') {
            select.value = currentVal;
        }
    }

    function updateChartFromFilter(skipAnimation) {
        const filterYear = document.getElementById('chartFilter').value;
        const groupModeEl = document.getElementById('chartGroupMode');
        const groupMode = groupModeEl ? groupModeEl.value : 'kategori';
        let data = globalData.inventaris || [];

        if (filterYear !== 'all') {
            data = data.filter(item => item.tahun.toString() === filterYear.toString());
        }

        let stats = { barangBaik: 0, barangRusak: 0, barangHilang: 0 };
        data.forEach(item => {
            let qty = parseInt(item.jumlah) || 0;
            if (item.kondisi === 'Baik') stats.barangBaik += qty;
            else if (item.kondisi === 'Rusak') stats.barangRusak += qty;
            else if (item.kondisi === 'Hilang') stats.barangHilang += qty;
        });
        renderChart(stats, 0, Boolean(skipAnimation));
        renderCategoryChart(data, groupMode, 0, Boolean(skipAnimation));
    }

    function resolveChartThemeColors() {
        const isDark = document.documentElement.dataset.theme === 'dark';
        const card = document.querySelector('.chart-section');
        const cardStyle = card ? getComputedStyle(card) : null;
        return {
            surface: (cardStyle && cardStyle.backgroundColor) || (isDark ? '#131b26' : '#ffffff'),
            border: 'rgba(148, 163, 184, 0.22)',
            text: isDark ? '#94a3b8' : '#64748b'
        };
    }

    function renderCategoryChart(data, groupMode, retryCount, skipAnimation) {
        retryCount = retryCount || 0;
        if (typeof Chart === 'undefined') {
            if (retryCount < 25) setTimeout(() => renderCategoryChart(data, groupMode, retryCount + 1, skipAnimation), 300);
            return;
        }
        const canvas = document.getElementById('categoryChart');
        if (!canvas) return;
        const ctx = canvas.getContext('2d');

        const groups = {};
        data.forEach(item => {
            const key = (groupMode === 'lokasi' ? item.lokasi : item.kategori) || 'Lainnya';
            if (!groups[key]) groups[key] = { baik: 0, rusak: 0, hilang: 0, total: 0 };
            const qty = parseInt(item.jumlah, 10) || 0;
            if (item.kondisi === 'Baik') groups[key].baik += qty;
            else if (item.kondisi === 'Rusak') groups[key].rusak += qty;
            else if (item.kondisi === 'Hilang') groups[key].hilang += qty;
            groups[key].total += qty;
        });

        let sortedKeys = Object.keys(groups).sort((a, b) => groups[b].total - groups[a].total);
        if (groupMode === 'lokasi') sortedKeys = sortedKeys.slice(0, 8);

        const chartTheme = resolveChartThemeColors();
        const tickColor = chartTheme.text;
        const gridColor = chartTheme.border;

        const nextLabels = sortedKeys.length ? sortedKeys : ['Belum Ada Data'];
        const baikData = sortedKeys.length ? sortedKeys.map(k => groups[k].baik) : [0];
        const rusakData = sortedKeys.length ? sortedKeys.map(k => groups[k].rusak) : [0];
        const hilangData = sortedKeys.length ? sortedKeys.map(k => groups[k].hilang) : [0];
        const isNarrow = window.innerWidth <= 640;
        const shortLabel = (lbl) => {
            const s = String(lbl || '');
            if (!isNarrow || s.length <= 10) return s;
            return s.replace(/^Perlengkapan\s+/i, 'Perl. ').replace(/^Media\s*&\s*/i, 'Media ').slice(0, 11).trim() + '…';
        };

        if (categoryChart && categoryChart.canvas === canvas) {
            categoryChart.data.labels = nextLabels;
            categoryChart.data.datasets[0].data = baikData;
            categoryChart.data.datasets[1].data = rusakData;
            categoryChart.data.datasets[2].data = hilangData;
            categoryChart.options.plugins.legend.labels.color = tickColor;
            categoryChart.options.scales.x.ticks.color = tickColor;
            categoryChart.options.scales.x.ticks.callback = function(val) {
                return shortLabel(this.getLabelForValue(val));
            };
            categoryChart.options.scales.y.ticks.color = tickColor;
            categoryChart.options.scales.y.grid.color = gridColor;
            categoryChart.update('none');
            return;
        }
        if (categoryChart) categoryChart.destroy();

        categoryChart = new Chart(ctx, {
            type: 'bar',
            data: {
                labels: nextLabels,
                datasets: [
                    {
                        label: 'Baik',
                        data: baikData,
                        backgroundColor: 'rgba(16, 185, 129, 0.86)',
                        borderRadius: 6
                    },
                    {
                        label: 'Rusak',
                        data: rusakData,
                        backgroundColor: 'rgba(245, 158, 11, 0.88)',
                        borderRadius: 6
                    },
                    {
                        label: 'Hilang',
                        data: hilangData,
                        backgroundColor: 'rgba(244, 63, 94, 0.86)',
                        borderRadius: 6
                    }
                ]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                animation: skipAnimation ? false : undefined,
                layout: { padding: { bottom: isNarrow ? 6 : 2, left: 2, right: 4 } },
                plugins: {
                    legend: { position: 'top', labels: { color: tickColor, boxWidth: 12, font: { size: 11 } } },
                    tooltip: { callbacks: { title: (items) => (items && items[0] ? String(items[0].label || '') : '') } }
                },
                scales: {
                    x: {
                        stacked: true,
                        grid: { display: false },
                        ticks: {
                            color: tickColor,
                            font: { size: isNarrow ? 10 : 11 },
                            autoSkip: false,
                            maxRotation: isNarrow ? 40 : 25,
                            minRotation: 0,
                            callback: function(val) { return shortLabel(this.getLabelForValue(val)); }
                        }
                    },
                    y: { stacked: true, beginAtZero: true, grid: { color: gridColor, borderDash: [4, 4] }, ticks: { color: tickColor, font: { size: 11 } } }
                }
            }
        });
    }

    function renderChart(stats, retryCount, skipAnimation) {
        retryCount = retryCount || 0;
        if (typeof Chart === 'undefined') {
            if (retryCount < 25) setTimeout(() => renderChart(stats, retryCount + 1, skipAnimation), 300);
            return;
        }
        const canvas = document.getElementById('inventoryChart');
        if (!canvas) return;
        const ctx = canvas.getContext('2d');

        const chartTheme = resolveChartThemeColors();
        const legendColor = chartTheme.text;
        const emptyColor = chartTheme.border;

        const total = (stats.barangBaik || 0) + (stats.barangRusak || 0) + (stats.barangHilang || 0);
        const nextData = total > 0 ? [stats.barangBaik, stats.barangRusak, stats.barangHilang] : [1, 0, 0];
        const nextBg = total > 0
            ? ['rgba(16, 185, 129, 0.88)', 'rgba(245, 158, 11, 0.90)', 'rgba(244, 63, 94, 0.88)']
            : [emptyColor, emptyColor, emptyColor];

        if (inventoryChart && inventoryChart.canvas === canvas) {
            inventoryChart.data.datasets[0].data = nextData;
            inventoryChart.data.datasets[0].backgroundColor = nextBg;
            inventoryChart.options.plugins.legend.labels.color = legendColor;
            inventoryChart.update('none');
            return;
        }
        if (inventoryChart) inventoryChart.destroy();

        inventoryChart = new Chart(ctx, {
            type: 'doughnut',
            data: {
                labels: ['Kondisi Baik', 'Kondisi Rusak', 'Barang Hilang'],
                datasets: [{
                    label: 'Unit Barang',
                    data: nextData,
                    backgroundColor: nextBg,
                    borderWidth: 0,
                    spacing: 2
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                animation: skipAnimation ? false : undefined,
                cutout: '62%',
                plugins: {
                    legend: { position: 'bottom', labels: { color: legendColor, padding: 16, boxWidth: 12, font: { size: 12 } } }
                }
            }
        });
    }

    // ==========================================
    // 6. LOGIKA INVENTARIS (+ UPLOAD FOTO)
    // ==========================================

    function compressImageFile(file, maxDim, quality) {
        maxDim = maxDim || 1280;
        quality = quality || 0.82;
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onerror = () => reject(new Error('Gagal membaca file gambar'));
            reader.onload = function(ev) {
                const rawData = ev.target.result;
                if (file.type === 'image/gif') {
                    resolve({
                        dataUrl: rawData,
                        base64: rawData.split(',')[1],
                        type: file.type,
                        filename: file.name || ('inv_' + Date.now() + '.gif')
                    });
                    return;
                }
                const img = new Image();
                img.onerror = () => reject(new Error('File bukan gambar yang valid'));
                img.onload = function() {
                    let w = img.naturalWidth || img.width;
                    let h = img.naturalHeight || img.height;
                    const scale = Math.min(1, maxDim / Math.max(w, h, 1));
                    w = Math.max(1, Math.round(w * scale));
                    h = Math.max(1, Math.round(h * scale));
                    const canvas = document.createElement('canvas');
                    canvas.width = w;
                    canvas.height = h;
                    const ctx = canvas.getContext('2d');
                    ctx.fillStyle = '#ffffff';
                    ctx.fillRect(0, 0, w, h);
                    ctx.drawImage(img, 0, 0, w, h);
                    const outType = 'image/jpeg';
                    const dataUrl = canvas.toDataURL(outType, quality);
                    const baseName = (file.name || ('inv_' + Date.now())).replace(/\.[^.]+$/, '');
                    resolve({
                        dataUrl,
                        base64: dataUrl.split(',')[1],
                        type: outType,
                        filename: baseName + '.jpg'
                    });
                };
                img.src = rawData;
            };
            reader.readAsDataURL(file);
        });
    }

    async function handleInventoryFile() {
        const fileInput = document.getElementById('fileFotoInput');
        const file = fileInput.files[0];

        if (!file) return;

        if (file.size > 15 * 1024 * 1024) {
            showToast('Ukuran file terlalu besar (Max 15MB sebelum kompresi)', 'warning');
            fileInput.value = '';
            return;
        }

        const statusEl = document.getElementById('uploadStatus');
        statusEl.style.display = 'block';
        statusEl.textContent = 'Mengompresi & mengupload...';

        try {
            const compressed = await compressImageFile(file, 1280, 0.82);
            const result = await apiRequest('/api/upload', {
                method: 'POST',
                body: { base64: compressed.base64, filename: compressed.filename, type: compressed.type, category: 'inventory' }
            });
            statusEl.style.display = 'none';
            if (result && result.success) {
                document.getElementById('urlFotoBarang').value = result.url;
                const img = document.getElementById('previewFotoBarang');
                img.src = compressed.dataUrl;
                img.style.display = 'block';
                document.getElementById('placeholderFoto').style.display = 'none';
                document.getElementById('btnHapusFoto').style.display = 'inline-block';
                showToast('Foto berhasil dikompresi & diupload', 'success');
            } else {
                showToast('Gagal upload: ' + ((result && result.message) || 'Unknown error'), 'error');
            }
        } catch (err) {
            statusEl.style.display = 'none';
            showToast('Gagal upload: ' + err.message, 'error');
        }
    }

    function triggerQuickPhotoUpload(itemId) {
        quickPhotoTargetId = String(itemId || '');
        const input = document.getElementById('quickFotoInput');
        if (!input || !quickPhotoTargetId) return;
        input.value = '';
        input.click();
    }

    async function handleQuickPhotoFile(input) {
        const file = input && input.files && input.files[0];
        const targetId = quickPhotoTargetId;
        quickPhotoTargetId = null;
        if (!file || !targetId) return;
        if (file.size > 15 * 1024 * 1024) {
            showToast('Ukuran foto terlalu besar (Max 15MB)', 'warning');
            input.value = '';
            return;
        }
        showToast('Mengompresi & menyimpan foto...', 'info');
        try {
            const compressed = await compressImageFile(file, 1280, 0.82);
            const uploadRes = await apiRequest('/api/upload', {
                method: 'POST',
                body: { base64: compressed.base64, filename: compressed.filename, type: compressed.type, category: 'inventory' }
            });
            if (!uploadRes || !uploadRes.success) {
                showToast('Gagal upload foto: ' + ((uploadRes && uploadRes.message) || 'Error'), 'error');
                return;
            }
            const patchRes = await apiRequest('/api/inventaris/' + encodeURIComponent(targetId) + '/foto', {
                method: 'PATCH',
                body: { foto: uploadRes.url }
            });
            if (patchRes && patchRes.success) {
                const targetItem = (globalData.inventaris || []).find(i => String(i.id) === String(targetId));
                if (targetItem) targetItem.foto = uploadRes.url;
                renderInventarisTable();
                if (!document.getElementById('scanPage').classList.contains('hidden') && targetItem) {
                    performSearch(targetItem.kodeBarang, 'Foto Cepat');
                }
                showToast('Foto barang berhasil disimpan!', 'success');
            } else {
                showToast((patchRes && patchRes.message) || 'Gagal menyimpan foto ke barang', 'error');
            }
        } catch (err) {
            showToast('Gagal menyimpan foto: ' + err.message, 'error');
        } finally {
            input.value = '';
        }
    }

    function clearInventoryFile() {
        document.getElementById('urlFotoBarang').value = '';
        document.getElementById('fileFotoInput').value = '';
        document.getElementById('previewFotoBarang').src = '';
        document.getElementById('previewFotoBarang').style.display = 'none';
        document.getElementById('placeholderFoto').style.display = 'block';
        document.getElementById('btnHapusFoto').style.display = 'none';
        document.getElementById('uploadStatus').style.display = 'none';
    }

    function renderInventarisTable() {
        const tbody = document.getElementById('inventarisTableBody');
        const dataToShow = processTableData('inventaris');

        if (dataToShow.length === 0) {
            const st = tableState.inventaris;
            const hasFilter = (st.divisi && st.divisi !== 'all') ||
                              (st.kategori && st.kategori !== 'all') ||
                              (st.lokasi && st.lokasi !== 'all') ||
                              (st.kondisi && st.kondisi !== 'all') ||
                              (st.search && st.search.trim() !== '');
            const emptyMsg = hasFilter
                ? 'Tidak ada barang yang cocok dengan filter atau pencarian saat ini.'
                : 'Belum ada data barang terdaftar di inventaris.';
            const actionBtn = hasFilter
                ? '<button type="button" class="btn btn-secondary btn-sm" onclick="resetInventarisFilters()"><i class="fas fa-undo" aria-hidden="true"></i> Reset Filter</button>'
                : '<button type="button" class="btn btn-primary btn-sm" onclick="showAddModal()"><i class="fas fa-plus" aria-hidden="true"></i> Tambah Barang</button>';
            tbody.innerHTML = `<tr><td colspan="10"><div class="empty-state-box"><p>${emptyMsg}</p>${actionBtn}</div></td></tr>`;
            updateBulkActionBar();
            return;
        }

        function getConditionBadgeClass(kondisi) {
            const k = String(kondisi || '').trim().toLowerCase();
            if (k === 'baik') return 'success';
            if (k === 'rusak') return 'warning';
            if (k === 'hilang') return 'danger';
            return 'info';
        }

        const allowDelete = canUserDeleteInventaris();
        let html = '';
        let allVisibleSelected = dataToShow.length > 0;
        dataToShow.forEach(item => {
            const badgeClass = getConditionBadgeClass(item.kondisi);
            const idStr = String(item.id);
            const isChecked = selectedInventarisIds.has(idStr);
            if (!isChecked) allVisibleSelected = false;

            let fotoHtml = `<button type="button" class="quick-photo-btn" onclick="triggerQuickPhotoUpload('${escHtml(idStr)}')" aria-label="Unggah foto cepat untuk ${escHtml(item.namaBarang)}" title="Unggah / Ambil Foto Cepat"><i class="fas fa-camera" aria-hidden="true"></i></button>`;

            const safeHref = safeAssetHref(item.foto);
            if (safeHref) {
                const imgUrl = resolvePreviewUrl(safeHref, 's220');
                if (imgUrl) {
                    fotoHtml = `
                        <a href="${escHtml(resolvePreviewUrl(safeHref, 'detail'))}" target="_blank" rel="noopener noreferrer" aria-label="Buka foto ${escHtml(item.namaBarang)}" style="width: 40px; height: 40px; border-radius: 6px; overflow: hidden; border: 1px solid var(--border-color); background: var(--bg-subtle); display: flex; align-items: center; justify-content: center;">
                            <img src="${escHtml(imgUrl)}" alt="Foto ${escHtml(item.namaBarang)}" width="40" height="40" loading="lazy" style="width: 40px; height: 40px; object-fit: cover;" onerror="this.style.display='none'; this.parentNode.innerHTML='<i class=\'fas fa-image\' style=\'color:#64748b;\' aria-hidden=\'true\'></i>';">
                        </a>
                    `;
                }
            }

            const noteHtml = item.catatan && String(item.catatan).trim() !== ''
                ? `<div><span class="note-tag"><i class="fas fa-sticky-note" aria-hidden="true"></i> ${escHtml(item.catatan)}</span></div>`
                : '';
            const pengadaanStr = [item.bulan, item.tahun].filter(Boolean).join(' ') || '-';
            const deleteBtnHtml = allowDelete
                ? `<button type="button" class="btn-icon btn-delete" onclick="deleteInventaris('${escHtml(item.id)}')" aria-label="Hapus ${escHtml(item.namaBarang)}" title="Hapus"><i class="fas fa-trash" aria-hidden="true"></i></button>`
                : '';

            html += `
                <tr>
                    <td style="text-align: center;">
                        <input type="checkbox" class="row-check-input" value="${escHtml(idStr)}" ${isChecked ? 'checked' : ''} aria-label="Pilih ${escHtml(item.namaBarang)}" onchange="toggleInventarisRowSelect('${escHtml(idStr)}', this.checked)">
                    </td>
                    <td>${fotoHtml}</td>
                    <td><strong>${escHtml(item.kodeBarang)}</strong></td>
                    <td>
                        <div style="font-weight: 600; color: var(--dark);">${escHtml(item.namaBarang)}</div>
                        ${noteHtml}
                        <div style="font-size: 11px; color: #64748b; margin-top: 3px;">Update: ${escHtml(item.updatedDate || '-')}</div>
                    </td>
                    <td>${escHtml(pengadaanStr)}</td>
                    <td>${escHtml(item.kategori)}</td>
                    <td>${escHtml(item.lokasi)}</td>
                    <td><span class="badge badge-${badgeClass}">${escHtml(item.kondisi)}</span></td>
                    <td><strong>${escHtml(item.jumlah)}</strong></td>
                    <td class="sticky-action">
                        <div class="action-buttons">
                            <button type="button" class="btn-icon btn-view" onclick="viewQR('${escHtml(item.id)}')" aria-label="Lihat QR ${escHtml(item.namaBarang)}" title="Lihat / Cetak QR"><i class="fas fa-qrcode" aria-hidden="true"></i></button>
                            <button type="button" class="btn-icon btn-edit" onclick="editInventaris('${escHtml(item.id)}')" aria-label="Edit ${escHtml(item.namaBarang)}" title="Edit"><i class="fas fa-edit" aria-hidden="true"></i></button>
                            ${deleteBtnHtml}
                        </div>
                    </td>
                </tr>
            `;
        });
        tbody.innerHTML = html;
        const masterChk = document.getElementById('selectAllInventaris');
        if (masterChk) masterChk.checked = allVisibleSelected;
        updateBulkActionBar();
    }

    function toggleInventarisRowSelect(idStr, checked) {
        if (checked) selectedInventarisIds.add(String(idStr));
        else selectedInventarisIds.delete(String(idStr));
        updateBulkActionBar();
    }

    function toggleSelectAllVisibleInventaris(checked) {
        document.querySelectorAll('#inventarisTableBody input.row-check-input').forEach((cb) => {
            cb.checked = checked;
            if (checked) selectedInventarisIds.add(String(cb.value));
            else selectedInventarisIds.delete(String(cb.value));
        });
        updateBulkActionBar();
    }

    function clearSelectedInventaris() {
        selectedInventarisIds.clear();
        const masterChk = document.getElementById('selectAllInventaris');
        if (masterChk) masterChk.checked = false;
        document.querySelectorAll('#inventarisTableBody input.row-check-input').forEach((cb) => { cb.checked = false; });
        updateBulkActionBar();
    }

    function getActiveInventarisScopeText(usingSelection, count) {
        if (usingSelection) return `${count} Barang Terpilih`;
        const s = tableState.inventaris;
        const parts = [];
        if (s.divisi && s.divisi !== 'all') parts.push(formatDivisiLabel(s.divisi));
        if (s.kategori && s.kategori !== 'all') parts.push(s.kategori);
        if (s.lokasi && s.lokasi !== 'all') parts.push(s.lokasi);
        if (s.kondisi && s.kondisi !== 'all') parts.push(s.kondisi);
        if (s.search && s.search.trim()) parts.push(`"${s.search.trim()}"`);
        return parts.length > 0 ? ('Filter: ' + parts.join(' · ')) : 'Semua Data';
    }

    function updateBulkActionBar() {
        const validIds = new Set((globalData.inventaris || []).map(i => String(i.id)));
        for (const id of [...selectedInventarisIds]) {
            if (!validIds.has(id)) selectedInventarisIds.delete(id);
        }
        const filtered = getFilteredTableData('inventaris');
        const selectedInFilterCount = selectedInventarisIds.size > 0
            ? filtered.filter(i => selectedInventarisIds.has(String(i.id))).length
            : 0;
        const bar = document.getElementById('bulkActionBar');
        const countEl = document.getElementById('bulkSelectedCount');
        if (countEl) countEl.textContent = String(selectedInventarisIds.size);
        if (bar) bar.classList.toggle('active', selectedInventarisIds.size > 0);
        const printBtn = document.getElementById('btnPrintMassQR');
        if (printBtn) {
            printBtn.innerHTML = selectedInFilterCount > 0
                ? `<i class="fas fa-print" aria-hidden="true"></i> Cetak Label QR (${selectedInFilterCount} Terpilih)`
                : `<i class="fas fa-print" aria-hidden="true"></i> Cetak Label QR (${filtered.length})`;
        }
    }

    function printSelectedQRCodes() {
        const items = (globalData.inventaris || []).filter(i => selectedInventarisIds.has(String(i.id)));
        if (!items.length) {
            showToast('Pilih minimal 1 barang terlebih dahulu.', 'warning');
            return;
        }
        printMassQRCodes(items);
    }

    async function openBulkUpdateModal() {
        const ids = [...selectedInventarisIds];
        if (!ids.length) {
            showToast('Pilih minimal 1 barang terlebih dahulu.', 'warning');
            return;
        }
        const { value: formValues } = await Swal.fire({
            title: `Update Massal (${ids.length} Barang)`,
            html: `
                <div style="text-align:left; display:flex; flex-direction:column; gap:12px; margin-top:8px;">
                    <div>
                        <label for="bulkLokasiInput" style="display:block; font-size:12px; font-weight:700; color:var(--dark); margin-bottom:4px;">Lokasi Baru (kosongkan jika tidak diubah)</label>
                        <input id="bulkLokasiInput" list="lokasiDatalist" class="form-control" placeholder="Contoh: ALMARI DIVOR / Aula / Kantor PPM">
                    </div>
                    <div>
                        <label for="bulkKondisiInput" style="display:block; font-size:12px; font-weight:700; color:var(--dark); margin-bottom:4px;">Kondisi Baru (opsional)</label>
                        <select id="bulkKondisiInput" class="form-control">
                            <option value="">-- Tidak diubah --</option>
                            <option value="Baik">Baik</option>
                            <option value="Rusak">Rusak</option>
                            <option value="Hilang">Hilang</option>
                        </select>
                    </div>
                </div>
            `,
            showCancelButton: true,
            confirmButtonText: 'Terapkan',
            cancelButtonText: 'Batal',
            confirmButtonColor: '#4361ee',
            preConfirm: () => {
                const lokasi = (document.getElementById('bulkLokasiInput').value || '').trim();
                const kondisi = (document.getElementById('bulkKondisiInput').value || '').trim();
                if (!lokasi && !kondisi) {
                    Swal.showValidationMessage('Isi Lokasi baru atau pilih Kondisi baru.');
                    return false;
                }
                return { lokasi, kondisi };
            }
        });
        if (!formValues) return;
        try {
            const res = await apiRequest('/api/inventaris/bulk-update', {
                method: 'POST',
                body: { ids, lokasi: formValues.lokasi || undefined, kondisi: formValues.kondisi || undefined }
            });
            if (res && res.success) {
                showToast(res.message || 'Update massal berhasil!', 'success');
                clearSelectedInventaris();
                fetchAllData(true);
            } else {
                showToast((res && res.message) || 'Update massal gagal', 'error');
            }
        } catch (err) {
            showToast('Update massal gagal: ' + err.message, 'error');
        }
    }

    function buildFilterQueryParams() {
        const params = new URLSearchParams();
        if (tableState.inventaris.divisi) params.set('divisi', tableState.inventaris.divisi);
        if (tableState.inventaris.kategori) params.set('kategori', tableState.inventaris.kategori);
        if (tableState.inventaris.lokasi) params.set('lokasi', tableState.inventaris.lokasi);
        if (tableState.inventaris.kondisi) params.set('kondisi', tableState.inventaris.kondisi);
        if (tableState.inventaris.search) params.set('search', tableState.inventaris.search);
        return params;
    }

    function downloadPDF() {
        const items = getFilteredTableData('inventaris');
        if (!items || items.length === 0) {
            showToast('Tidak ada data inventaris yang sesuai filter untuk dicetak.', 'warning');
            return;
        }
        const params = buildFilterQueryParams();
        params.set('autoprint', '1');
        const url = '/api/report/print?' + params.toString();
        const win = window.open(url, '_blank');
        if (!win) {
            showToast('Pop-up diblokir browser. Izinkan pop-up untuk mencetak / menyimpan PDF.', 'warning');
        }
    }

    async function downloadProtectedFile(url, defaultFilename) {
        const res = await fetch(url, { credentials: 'same-origin' });
        if (!res.ok) {
            let msg = 'Gagal mengunduh file';
            try {
                const errJson = await res.json();
                if (errJson && errJson.message) msg = errJson.message;
            } catch (e) {}
            throw new Error(msg);
        }
        const blob = await res.blob();
        const disp = res.headers.get('content-disposition') || '';
        const fnMatch = disp.match(/filename="?([^"]+)"?/i);
        const filename = fnMatch ? fnMatch[1] : defaultFilename;

        const blobUrl = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = blobUrl;
        link.download = filename;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        URL.revokeObjectURL(blobUrl);
    }

    async function exportInventarisXLSX() {
        const items = getFilteredTableData('inventaris');
        if (!items || items.length === 0) {
            showToast('Tidak ada data untuk di-export', 'warning');
            return;
        }
        try {
            const params = buildFilterQueryParams();
            await downloadProtectedFile('/api/export/xlsx?' + params.toString(), 'Data_Inventaris_PPM_BKI.xlsx');
            showToast(`Berhasil export ${items.length} data ke Excel (.xlsx)!`, 'success');
        } catch (err) {
            showToast('Export Excel gagal: ' + err.message, 'error');
        }
    }

    function exportInventarisCSV() {
        const items = getFilteredTableData('inventaris');
        if (!items || items.length === 0) {
            showToast('Tidak ada data untuk di-export', 'warning');
            return;
        }
        const headers = ['Kode Barang', 'Nama Barang', 'Tahun', 'Bulan', 'Kategori', 'Lokasi', 'Kondisi', 'Jumlah', 'Catatan', 'Update Terakhir'];
        const esc = function(v) {
            return '"' + String(v === null || v === undefined ? '' : v).split('"').join('""') + '"';
        };
        const rows = items.map(i => [
            esc(i.kodeBarang), esc(i.namaBarang), esc(i.tahun), esc(i.bulan),
            esc(i.kategori), esc(i.lokasi), esc(i.kondisi), esc(i.jumlah),
            esc(i.catatan || ''), esc(i.updatedDate || '')
        ].join(','));
        const csvContent = '\uFEFF' + [headers.join(','), ...rows].join('\r\n');
        const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = 'Data_Inventaris_PPM_BKI.csv';
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        URL.revokeObjectURL(url);
        showToast(`Berhasil export ${items.length} data ke CSV!`, 'success');
    }

    function getQrImageSrc(item) {
        if (item && item.qrCode) return item.qrCode;
        const kode = item && item.kodeBarang ? item.kodeBarang : '';
        return kode ? ('/api/qr/' + encodeURIComponent(kode)) : '';
    }

    function printMassQRCodes(customItems) {
        let items;
        let scopeLabel;
        if (Array.isArray(customItems)) {
            items = customItems;
            scopeLabel = `${items.length} Barang Terpilih`;
        } else {
            const filtered = getFilteredTableData('inventaris');
            const selectedInFilter = selectedInventarisIds.size > 0
                ? filtered.filter(i => selectedInventarisIds.has(String(i.id)))
                : [];
            if (selectedInFilter.length > 0) {
                items = selectedInFilter;
                scopeLabel = `${items.length} Barang Terpilih`;
            } else {
                items = filtered;
                scopeLabel = getActiveInventarisScopeText(false, items.length);
            }
        }
        if (!items || items.length === 0) {
            showToast('Tidak ada data barang untuk dicetak QR-nya', 'warning');
            return;
        }
        if (globalData.stickerTemplate && globalData.stickerTemplate.imageUrl) {
            printTemplatedStickers(items, false, scopeLabel);
            return;
        }
        const instansi = (globalData.config && globalData.config.nama_sekolah) ? globalData.config.nama_sekolah : 'INVENTARIS PPM BKI';
        const cardsHtml = items.map(item => {
            const qrSrc = escHtml(getQrImageSrc(item));
            return `
                <div class="label-card">
                    <div class="label-header">${escHtml(instansi)}</div>
                    <img class="label-qr" src="${qrSrc}" alt="QR ${escHtml(item.kodeBarang)}">
                    <div class="label-meta">
                        <div class="label-code">${escHtml(item.kodeBarang)}</div>
                        <div class="label-name">${escHtml(item.namaBarang)}</div>
                        <div class="label-loc">${escHtml(item.lokasi || '-')}</div>
                    </div>
                </div>
            `;
        }).join('');

        const win = window.open('', '_blank');
        if (!win) {
            showToast('Pop-up diblokir browser. Izinkan pop-up untuk mencetak label QR.', 'warning');
            return;
        }
        const hOpen = '<ht' + 'ml><he' + 'ad><meta charset="UTF-8"><tit' + 'le>Cetak Label Stiker QR - ' + escHtml(instansi) + '</tit' + 'le><st' + 'yle>';
        const hMid = '</st' + 'yle></he' + 'ad><bo' + 'dy>';
        const hClose = '</bo' + 'dy></ht' + 'ml>';
        win.document.write(
            '<!DOC' + 'TYPE html>' + hOpen + `
    @page { size: A4 portrait; margin: 8mm; }
    * { box-sizing: border-box; font-family: Arial, sans-serif; }
    html, body { margin: 0; padding: 0; background: #f8fafc; color: #0f172a; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    body { padding: 14px; }
    .toolbar { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 10px; background: #1e3a8a; color: #fff; padding: 12px 18px; border-radius: 10px; max-width: 194mm; margin: 0 auto 14px; }
    .toolbar-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
    .toolbar-actions label { font-size: 13px; font-weight: 600; color: #e2e8f0; cursor: pointer; }
    .toolbar-actions select { background: #fff; color: #0f172a; border: 1px solid #cbd5e1; padding: 7px 10px; border-radius: 6px; font-size: 13px; font-weight: 600; cursor: pointer; }
    .toolbar button { background: #fff; color: #1e3a8a; border: none; padding: 8px 16px; border-radius: 6px; font-weight: 700; cursor: pointer; }
    .grid {
      --cols: 3; --gap: 3mm; --card-h: 67mm; --card-pad: 2mm 2.5mm;
      --qr-size: 40mm; --hdr-fs: 6.3pt; --code-fs: 8.2pt; --name-fs: 7.8pt; --loc-fs: 6.6pt;
      display: grid;
      grid-template-columns: repeat(var(--cols), minmax(0, 1fr));
      gap: var(--gap);
      width: 100%;
      max-width: 194mm;
      margin: 0 auto;
    }
    .grid[data-layout="4"] {
      --cols: 4; --gap: 2.5mm; --card-h: 66mm; --card-pad: 1.8mm 1.8mm;
      --qr-size: 38mm; --hdr-fs: 5.5pt; --code-fs: 7.5pt; --name-fs: 7.2pt; --loc-fs: 6.2pt;
    }
    .grid[data-layout="2"] {
      --cols: 2; --gap: 5mm; --card-h: 89.5mm; --card-pad: 3mm 4mm;
      --qr-size: 56mm; --hdr-fs: 8pt; --code-fs: 10.5pt; --name-fs: 9.5pt; --loc-fs: 8pt;
    }
    .label-card {
      min-width: 0;
      height: var(--card-h);
      overflow: hidden;
      background: #fff;
      border: 0.4mm dashed #334155;
      border-radius: 2.2mm;
      padding: var(--card-pad);
      text-align: center;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: space-between;
      page-break-inside: avoid;
      break-inside: avoid;
    }
    .label-header {
      width: 100%;
      font-size: var(--hdr-fs);
      font-weight: 800;
      color: #1e3a8a;
      text-transform: uppercase;
      line-height: 1.15;
      border-bottom: 0.3mm solid #cbd5e1;
      padding-bottom: 0.9mm;
      overflow: hidden;
      display: -webkit-box;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
      word-break: break-word;
    }
    .label-qr {
      width: min(var(--qr-size), 100%);
      aspect-ratio: 1 / 1;
      height: auto;
      object-fit: contain;
      image-rendering: pixelated;
      display: block;
      margin: 0 auto;
      flex-shrink: 0;
    }
    .label-meta {
      width: 100%;
      min-width: 0;
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 0.5mm;
    }
    .label-code {
      display: inline-block;
      max-width: 100%;
      background: #eff6ff;
      color: #1d4ed8;
      border: 0.3mm solid #bfdbfe;
      font-weight: 800;
      font-size: var(--code-fs);
      line-height: 1.15;
      padding: 0.45mm 2.4mm;
      border-radius: 99px;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .label-name {
      width: 100%;
      font-size: var(--name-fs);
      font-weight: 700;
      color: #0f172a;
      line-height: 1.15;
      overflow: hidden;
      display: -webkit-box;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
      word-break: break-word;
    }
    .label-loc {
      width: 100%;
      font-size: var(--loc-fs);
      color: #475569;
      line-height: 1.15;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    @media print {
      body { background: #fff; padding: 0; }
      .toolbar { display: none; }
      .grid { max-width: none; width: 100%; margin: 0; }
    }
` + hMid + `
  <div class="toolbar">
    <div><strong>Siap Cetak: ${items.length} Label Stiker QR</strong> (${escHtml(scopeLabel)} · A4 Portrait)</div>
    <div class="toolbar-actions">
      <label for="qrLayoutSelect">Ukuran:</label>
      <select id="qrLayoutSelect" onchange="document.getElementById('qrGrid').dataset.layout=this.value">
        <option value="3" selected>3 Kolom (QR Besar 4.0 cm, 12/hal)</option>
        <option value="4">4 Kolom (Standar 3.8 cm, 16/hal)</option>
        <option value="2">2 Kolom (Jumbo 5.6 cm, 6/hal)</option>
      </select>
      <button type="button" onclick="window.print()">Cetak Sekarang (Print)</button>
    </div>
  </div>
  <div class="grid" id="qrGrid" data-layout="3">${cardsHtml}</div>
` + hClose
        );
        win.document.close();
    }

    // ==========================================
    // 7. LOGIKA LOGS & USERS
    // ==========================================

    function switchLaporanTab(tab) {
        const activeTab = (tab === 'scan' || tab === 'opname') ? tab : 'logs';
        const sections = {
            logs: document.getElementById('laporanLogsSection'),
            scan: document.getElementById('laporanScanSection'),
            opname: document.getElementById('laporanOpnameSection')
        };
        const buttons = {
            logs: document.getElementById('tabBtnLogs'),
            scan: document.getElementById('tabBtnScanLogs'),
            opname: document.getElementById('tabBtnOpname')
        };
        Object.keys(sections).forEach((key) => {
            const isCur = key === activeTab;
            if (sections[key]) sections[key].classList.toggle('hidden', !isCur);
            if (buttons[key]) {
                buttons[key].classList.toggle('active', isCur);
                buttons[key].setAttribute('aria-selected', isCur ? 'true' : 'false');
            }
        });
        if (activeTab === 'scan') renderScanLogsTable();
        else if (activeTab === 'opname') renderOpnameProgress();
        else renderLaporanTable();
    }

    function parseIndonesianTimestamp(tsStr) {
        const s = String(tsStr || '').trim();
        const m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2}))?/);
        if (m) {
            return new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1]), Number(m[4] || 0), Number(m[5] || 0));
        }
        const d = new Date(s);
        return isNaN(d.getTime()) ? null : d;
    }

    function openInventarisWithLokasi(lokasi) {
        tableState.inventaris.divisi = 'all';
        tableState.inventaris.kategori = 'all';
        tableState.inventaris.lokasi = lokasi || 'all';
        tableState.inventaris.kondisi = 'all';
        tableState.inventaris.search = '';
        tableState.inventaris.page = 1;
        populateInventarisFilters();
        const divEl = document.getElementById('filterDivisi');
        const katEl = document.getElementById('filterKategori');
        const lokEl = document.getElementById('filterLokasi');
        const konEl = document.getElementById('filterKondisi');
        const srcEl = document.getElementById('searchInventaris');
        if (divEl) divEl.value = 'all';
        if (katEl) katEl.value = 'all';
        if (lokEl) lokEl.value = tableState.inventaris.lokasi;
        if (konEl) konEl.value = 'all';
        if (srcEl) srcEl.value = '';
        updateResetFilterButton();
        showPage('inventaris');
    }

    function renderOpnameProgress() {
        const summaryEl = document.getElementById('opnameSummaryBar');
        const gridEl = document.getElementById('opnameRoomsGrid');
        if (!summaryEl || !gridEl) return;

        const period = (document.getElementById('opnamePeriodFilter') || {}).value || 'month';
        const statusFilter = (document.getElementById('opnameStatusFilter') || {}).value || 'all';
        const q = String((document.getElementById('opnameSearchInput') || {}).value || '').trim().toLowerCase();

        const now = new Date();
        const scans = (globalData.scanLogs || []).filter((s) => {
            if (period === 'all') return true;
            const d = parseIndonesianTimestamp(s.timestamp);
            if (!d) return false;
            if (period === 'month') {
                return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth();
            }
            if (period === '30d') {
                return (now.getTime() - d.getTime()) <= 30 * 24 * 60 * 60 * 1000;
            }
            return true;
        });

        const scannedCodes = new Map();
        scans.forEach((s) => {
            const code = String(s.kodeBarang || '').trim().toUpperCase();
            if (!code) return;
            if (!scannedCodes.has(code)) scannedCodes.set(code, s.timestamp || '');
        });

        const roomsMap = new Map();
        const allItems = globalData.inventaris || [];
        let totalAssets = 0;
        let totalScanned = 0;

        allItems.forEach((item) => {
            const loc = String(item.lokasi || '').trim() || 'Tanpa Lokasi';
            const code = String(item.kodeBarang || '').trim().toUpperCase();
            if (!roomsMap.has(loc)) {
                roomsMap.set(loc, { lokasi: loc, total: 0, scanned: 0, lastScan: '' });
            }
            const room = roomsMap.get(loc);
            room.total += 1;
            totalAssets += 1;
            if (scannedCodes.has(code)) {
                room.scanned += 1;
                totalScanned += 1;
                const ts = scannedCodes.get(code);
                if (!room.lastScan) room.lastScan = ts;
            }
        });

        const overallPct = totalAssets > 0 ? Math.round((totalScanned / totalAssets) * 100) : 0;
        const overallClass = overallPct >= 100 ? 'is-done' : (overallPct === 0 ? 'is-empty' : '');
        const periodLabel = period === 'month' ? 'Bulan Ini' : (period === '30d' ? '30 Hari Terakhir' : 'Semua Waktu');

        summaryEl.innerHTML = `
            <div class="opname-summary-meta">
                <div class="opname-summary-title">Ringkasan Opname (${escHtml(periodLabel)})</div>
                <div class="opname-summary-sub">${totalScanned} dari ${totalAssets} aset telah di-scan di ${roomsMap.size} ruangan/lokasi</div>
            </div>
            <div class="opname-summary-meter">
                <progress class="opname-progress ${overallClass}" value="${totalScanned}" max="${Math.max(totalAssets, 1)}" aria-label="Progress opname keseluruhan ${overallPct} persen"></progress>
                <span class="opname-summary-pct">${overallPct}%</span>
            </div>
        `;

        let rooms = [...roomsMap.values()].map((r) => ({
            ...r,
            pct: r.total > 0 ? Math.round((r.scanned / r.total) * 100) : 0,
            remaining: Math.max(0, r.total - r.scanned)
        }));

        if (statusFilter === 'pending') rooms = rooms.filter((r) => r.remaining > 0);
        else if (statusFilter === 'done') rooms = rooms.filter((r) => r.remaining === 0 && r.total > 0);
        if (q) rooms = rooms.filter((r) => r.lokasi.toLowerCase().includes(q));

        // Prioritize rooms with most unchecked items first, then alphabetical
        rooms.sort((a, b) => (b.remaining - a.remaining) || idTextCollator.compare(a.lokasi, b.lokasi));

        if (rooms.length === 0) {
            gridEl.innerHTML = `<div style="grid-column: 1 / -1; text-align: center; padding: 32px 16px; color: #475569;">Tidak ada ruangan yang cocok dengan filter opname saat ini.</div>`;
            return;
        }

        gridEl.innerHTML = rooms.map((r) => {
            const isDone = r.remaining === 0 && r.total > 0;
            const badgeClass = isDone ? 'success' : (r.scanned > 0 ? 'info' : 'warning');
            const badgeText = isDone ? 'Lengkap' : (r.scanned > 0 ? `${r.remaining} Belum` : 'Belum Dicek');
            const barClass = isDone ? 'is-done' : (r.scanned === 0 ? 'is-empty' : '');
            const lastScanInfo = r.lastScan ? `Scan terakhir: ${escHtml(formatDateID(r.lastScan))}` : 'Belum ada scan periode ini';
            return `
                <article class="opname-room-card">
                    <div class="opname-room-head">
                        <div class="opname-room-name">${escHtml(r.lokasi)}</div>
                        <span class="badge badge-${badgeClass}">${escHtml(badgeText)}</span>
                    </div>
                    <div class="opname-room-stats">
                        <span><strong>${r.scanned} / ${r.total}</strong> aset dicek</span>
                        <span>${r.pct}%</span>
                    </div>
                    <progress class="opname-progress ${barClass}" value="${r.scanned}" max="${Math.max(r.total, 1)}" aria-label="Progress opname ${escHtml(r.lokasi)}: ${r.scanned} dari ${r.total} aset"></progress>
                    <div class="opname-room-foot">
                        <span style="font-size: 11px; color: #64748b;">${lastScanInfo}</span>
                        <button type="button" class="btn btn-secondary btn-sm" style="padding: 5px 10px; font-size: 12px;" onclick="openInventarisWithLokasi('${escHtml(r.lokasi)}')">
                            Lihat Aset
                        </button>
                    </div>
                </article>
            `;
        }).join('');
    }

    function renderScanLogsTable() {
        const tbody = document.getElementById('scanLogsTableBody');
        if (!tbody) return;
        const dataToShow = processTableData('scanLogs');

        if (dataToShow.length === 0) {
            const hasSearch = Boolean(tableState.scanLogs.search && tableState.scanLogs.search.trim() !== '');
            const msg = hasSearch
                ? 'Tidak ada riwayat scan yang sesuai kata kunci pencarian.'
                : 'Belum ada riwayat scan QR. Gunakan halaman Scan QR untuk mencatat opname.';
            const cta = hasSearch
                ? '<button type="button" class="btn btn-secondary btn-sm" onclick="clearSubTableSearch(\'scanLogs\')"><i class="fas fa-undo" aria-hidden="true"></i> Reset Pencarian</button>'
                : '<button type="button" class="btn btn-primary btn-sm" onclick="showPage(\'scan\')"><i class="fas fa-qrcode" aria-hidden="true"></i> Buka Scan QR</button>';
            tbody.innerHTML = `<tr><td colspan="9"><div class="empty-state-box"><p>${msg}</p>${cta}</div></td></tr>`;
            return;
        }

        let html = '';
        dataToShow.forEach(s => {
            const condClass = s.kondisi === 'Baik' ? 'success' : (s.kondisi === 'Rusak' ? 'warning' : 'danger');
            const syncBadge = s.synced
                ? '<span class="badge badge-success"><i class="fas fa-check" aria-hidden="true"></i> Tersinkron</span>'
                : '<span class="badge badge-warning"><i class="fas fa-clock" aria-hidden="true"></i> Pending</span>';
            html += `
                <tr>
                    <td>${escHtml(formatDateID(s.timestamp))}</td>
                    <td><strong>${escHtml(s.kodeBarang)}</strong></td>
                    <td>${escHtml(s.namaBarang)}</td>
                    <td>${escHtml(s.lokasi || '-')}</td>
                    <td><span class="badge badge-${condClass}">${escHtml(s.kondisi || '-')}</span></td>
                    <td>${escHtml(s.scannedBy || '-')}</td>
                    <td><span class="badge badge-info">${escHtml(s.metode || 'Scan QR')}</span></td>
                    <td>${escHtml(s.catatanScan || '-')}</td>
                    <td>${syncBadge}</td>
                </tr>
            `;
        });
        tbody.innerHTML = html;
    }

    function renderLaporanTable() {
        const tbody = document.getElementById('laporanTableBody');
        const dataToShow = processTableData('laporan');

        if (dataToShow.length === 0) {
            const hasSearch = Boolean(tableState.laporan.search && tableState.laporan.search.trim() !== '');
            const msg = hasSearch
                ? 'Tidak ada log aktivitas yang sesuai pencarian.'
                : 'Belum ada log aktivitas tercatat.';
            const cta = hasSearch
                ? '<button type="button" class="btn btn-secondary btn-sm" onclick="clearSubTableSearch(\'laporan\')"><i class="fas fa-undo" aria-hidden="true"></i> Reset Pencarian</button>'
                : '';
            tbody.innerHTML = `<tr><td colspan="4"><div class="empty-state-box"><p>${msg}</p>${cta}</div></td></tr>`;
            return;
        }

        let html = '';
        dataToShow.forEach(log => {
            html += `
                <tr>
                    <td>${escHtml(formatDateID(log.timestamp))}</td>
                    <td>${escHtml(log.user)}</td>
                    <td><span class="badge badge-info">${escHtml(log.action)}</span></td>
                    <td>${escHtml(log.details)}</td>
                </tr>
            `;
        });
        tbody.innerHTML = html;
    }

    function renderUsersTable() {
        const tbody = document.getElementById('usersTableBody');
        const dataToShow = processTableData('users');

        if (dataToShow.length === 0) {
            const hasSearch = Boolean(tableState.users.search && tableState.users.search.trim() !== '');
            const msg = hasSearch
                ? 'Tidak ada pengguna yang sesuai pencarian.'
                : 'Belum ada pengguna terdaftar.';
            const btn = hasSearch
                ? '<button type="button" class="btn btn-secondary btn-sm" onclick="clearSubTableSearch(\'users\')"><i class="fas fa-undo" aria-hidden="true"></i> Reset Pencarian</button>'
                : '<button type="button" class="btn btn-primary btn-sm" onclick="showAddUserModal()"><i class="fas fa-plus" aria-hidden="true"></i> Tambah Pengguna</button>';
            tbody.innerHTML = `<tr><td colspan="5"><div class="empty-state-box"><p>${msg}</p>${btn}</div></td></tr>`;
            return;
        }

        let html = '';
        dataToShow.forEach(user => {
            const rNorm = getNormalizedRole(user.role);
            const roleBadge = rNorm === 'admin' ? 'danger' : (rNorm === 'dewan guru' ? 'warning' : 'info');
            html += `
                <tr>
                    <td><strong>${escHtml(user.username)}</strong></td>
                    <td>${escHtml(user.nama || '-')}</td>
                    <td><span class="badge badge-${roleBadge}">${escHtml(user.role || 'Petugas')}</span></td>
                    <td>${escHtml(formatDateID(user.lastLogin))}</td>
                    <td class="sticky-action">
                        <div class="action-buttons">
                            <button type="button" class="btn-icon btn-edit" onclick="editUser('${escHtml(user.id)}')" aria-label="Edit pengguna ${escHtml(user.username)}" title="Edit User"><i class="fas fa-edit" aria-hidden="true"></i></button>
                            <button type="button" class="btn-icon btn-delete" onclick="deleteUser('${escHtml(user.id)}')" aria-label="Hapus pengguna ${escHtml(user.username)}" title="Hapus User"><i class="fas fa-trash" aria-hidden="true"></i></button>
                        </div>
                    </td>
                </tr>
            `;
        });
        tbody.innerHTML = html;
    }

    // ==========================================
    // 8. LOGIKA KONFIGURASI, BACKUP & RESTORE
    // ==========================================

    function fillConfigFormFromLocal() {
        const data = globalData.config || {};

        document.getElementById('conf_instansi_baris1').value = data.instansi_baris1 || '';
        document.getElementById('conf_instansi_baris2').value = data.instansi_baris2 || '';
        document.getElementById('conf_nama_sekolah').value = data.nama_sekolah || '';
        document.getElementById('conf_alamat').value = data.alamat || '';
        document.getElementById('conf_kontak').value = data.kontak || '';
        document.getElementById('conf_kota_surat').value = data.kota_surat || '';
        const jp = document.getElementById('conf_jabatan_pimpinan');
        if (jp) jp.value = data.jabatan_pimpinan || 'Koordinator PPM';
        const jpet = document.getElementById('conf_jabatan_petugas');
        if (jpet) jpet.value = data.jabatan_petugas || 'Pengurus Barang';
        document.getElementById('conf_nama_kepsek').value = data.nama_kepsek || '';
        document.getElementById('conf_nip_kepsek').value = data.nip_kepsek || '';
        document.getElementById('conf_nama_petugas').value = data.nama_petugas || '';
        document.getElementById('conf_nip_petugas').value = data.nip_petugas || '';

        updateLogoPreview('kiri', data.logo_kiri);
        updateLogoPreview('kanan', data.logo_kanan);
        updateSignaturePreview('pimpinan', data.ttd_pimpinan || '');
        updateSignaturePreview('petugas', data.ttd_petugas || '');
    }

    function updateSignaturePreview(side, url) {
        const input = document.getElementById('conf_ttd_' + side);
        const img = document.getElementById('preview_ttd_' + side);
        const placeholder = document.getElementById('placeholder_ttd_' + side);
        const clrBtn = document.getElementById('btn_clear_ttd_' + side);
        if (!input || !img || !placeholder) return;
        const clean = String(url || '').trim();
        input.value = clean;
        if (clean) {
            img.src = resolvePreviewUrl(clean);
            img.style.display = 'block';
            placeholder.style.display = 'none';
            if (clrBtn) clrBtn.style.display = 'inline-flex';
        } else {
            img.removeAttribute('src');
            img.style.display = 'none';
            placeholder.style.display = 'block';
            if (clrBtn) clrBtn.style.display = 'none';
        }
    }

    function cleanSignatureImageToPng(file, removeWhiteBg) {
        return new Promise((resolve, reject) => {
            if (!removeWhiteBg) {
                const reader = new FileReader();
                reader.onload = (e) => resolve({ dataUrl: String(e.target.result || ''), mime: file.type || 'image/png' });
                reader.onerror = () => reject(new Error('Gagal membaca file gambar.'));
                reader.readAsDataURL(file);
                return;
            }
            const objUrl = URL.createObjectURL(file);
            const img = new Image();
            img.onload = () => {
                try {
                    const maxDim = 760;
                    const scale = Math.min(1, maxDim / Math.max(img.width || 1, img.height || 1));
                    const w = Math.max(1, Math.round((img.width || 1) * scale));
                    const h = Math.max(1, Math.round((img.height || 1) * scale));
                    const canvas = document.createElement('canvas');
                    canvas.width = w;
                    canvas.height = h;
                    const ctx = canvas.getContext('2d');
                    ctx.clearRect(0, 0, w, h);
                    ctx.drawImage(img, 0, 0, w, h);
                    const imageData = ctx.getImageData(0, 0, w, h);
                    const data = imageData.data;
                    let minX = w, minY = h, maxX = -1, maxY = -1;
                    for (let y = 0; y < h; y++) {
                        for (let x = 0; x < w; x++) {
                            const i = (y * w + x) * 4;
                            const origA = data[i + 3];
                            if (origA < 10) { data[i + 3] = 0; continue; }
                            const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
                            if (lum >= 205) {
                                data[i + 3] = 0;
                            } else {
                                const factor = Math.min(1, Math.max(0, (205 - lum) / 68));
                                const nextA = Math.round(origA * factor);
                                data[i + 3] = nextA;
                                if (nextA > 14) {
                                    data[i] = 15; data[i + 1] = 23; data[i + 2] = 42;
                                    if (x < minX) minX = x;
                                    if (y < minY) minY = y;
                                    if (x > maxX) maxX = x;
                                    if (y > maxY) maxY = y;
                                }
                            }
                        }
                    }
                    ctx.putImageData(imageData, 0, 0);
                    if (maxX >= minX && maxY >= minY) {
                        const pad = 8;
                        const cx0 = Math.max(0, minX - pad);
                        const cy0 = Math.max(0, minY - pad);
                        const cw = Math.min(w - cx0, maxX - minX + 1 + pad * 2);
                        const ch = Math.min(h - cy0, maxY - minY + 1 + pad * 2);
                        const trimCanvas = document.createElement('canvas');
                        trimCanvas.width = Math.max(1, cw);
                        trimCanvas.height = Math.max(1, ch);
                        trimCanvas.getContext('2d').drawImage(canvas, cx0, cy0, cw, ch, 0, 0, cw, ch);
                        resolve({ dataUrl: trimCanvas.toDataURL('image/png'), mime: 'image/png' });
                    } else {
                        resolve({ dataUrl: canvas.toDataURL('image/png'), mime: 'image/png' });
                    }
                } catch (err) {
                    reject(err);
                } finally {
                    URL.revokeObjectURL(objUrl);
                }
            };
            img.onerror = () => {
                URL.revokeObjectURL(objUrl);
                reject(new Error('Gagal memproses gambar TTD.'));
            };
            img.src = objUrl;
        });
    }

    async function handleSignatureSelect(side) {
        const fileInput = document.getElementById('file_ttd_' + side);
        const file = fileInput && fileInput.files && fileInput.files[0];
        if (!file) return;
        if (file.size > 2 * 1024 * 1024) {
            showToast('Ukuran file TTD maksimal 2MB', 'warning');
            fileInput.value = '';
            return;
        }
        const loadEl = document.getElementById('loading_ttd_' + side);
        const chkEl = document.getElementById('chk_clean_ttd_' + side);
        if (loadEl) loadEl.style.display = 'block';
        try {
            const cleanBg = Boolean(chkEl && chkEl.checked);
            const processed = await cleanSignatureImageToPng(file, cleanBg);
            const base64Data = processed.dataUrl.split(',')[1] || processed.dataUrl;
            const result = await apiRequest('/api/upload', {
                method: 'POST',
                body: {
                    base64: base64Data,
                    filename: 'ttd_' + side + '_' + Date.now() + '.png',
                    type: processed.mime,
                    category: 'signature'
                }
            });
            if (result && result.success) {
                updateSignaturePreview(side, result.url);
                showToast('TTD berhasil diupload! Klik "Simpan Konfigurasi" untuk menerapkan.', 'success');
            } else {
                showToast('Upload TTD gagal: ' + ((result && result.message) || 'Unknown error'), 'error');
            }
        } catch (err) {
            showToast('Upload TTD gagal: ' + err.message, 'error');
        } finally {
            if (loadEl) loadEl.style.display = 'none';
            fileInput.value = '';
        }
    }

    function clearSignature(side) {
        updateSignaturePreview(side, '');
        showToast('TTD dikosongkan. Klik "Simpan Konfigurasi" untuk menyimpan perubahan.', 'info');
    }

    function updateLogoPreview(side, url) {
        const input = document.getElementById('conf_logo_' + side);
        const img = document.getElementById('preview_logo_' + side);
        const placeholder = document.getElementById('placeholder_logo_' + side);

        input.value = url || '';
        if (url) {
            img.src = resolvePreviewUrl(url);
            img.style.display = 'block';
            placeholder.style.display = 'none';
        } else {
            img.style.display = 'none';
            placeholder.style.display = 'block';
        }
    }

    function handleFileSelect(side) {
        const fileInput = document.getElementById('file_logo_' + side);
        const file = fileInput.files[0];

        if (!file) return;

        if (file.size > 2 * 1024 * 1024) {
            showToast('Ukuran file maksimal 2MB', 'warning');
            fileInput.value = '';
            return;
        }

        document.getElementById('loading_' + side).style.display = 'block';
        const reader = new FileReader();
        reader.onload = async function(e) {
            const rawData = e.target.result;
            const base64Data = rawData.split(',')[1];
            const type = file.type;
            const filename = file.name || ('logo_' + side + '_' + Date.now() + '.png');

            try {
                const result = await apiRequest('/api/upload', {
                    method: 'POST',
                    body: { base64: base64Data, filename, type, category: 'logo' }
                });
                document.getElementById('loading_' + side).style.display = 'none';
                if (result && result.success) {
                    showToast('Logo berhasil diupload!', 'success');
                    updateLogoPreview(side, result.url);
                } else {
                    showToast('Upload gagal: ' + ((result && result.message) || 'Unknown error'), 'error');
                }
            } catch (err) {
                document.getElementById('loading_' + side).style.display = 'none';
                showToast('Upload gagal: ' + err.message, 'error');
            }
        };
        reader.readAsDataURL(file);
    }

    async function saveConfiguration() {
        const btn = document.querySelector('#configPage .btn-primary');
        const originalText = btn.innerHTML;
        btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Menyimpan...';
        btn.disabled = true;

        const configData = {
            instansi_baris1: document.getElementById('conf_instansi_baris1').value,
            instansi_baris2: document.getElementById('conf_instansi_baris2').value,
            nama_sekolah: document.getElementById('conf_nama_sekolah').value,
            alamat: document.getElementById('conf_alamat').value,
            kontak: document.getElementById('conf_kontak').value,
            logo_kiri: document.getElementById('conf_logo_kiri').value,
            logo_kanan: document.getElementById('conf_logo_kanan').value,
            kota_surat: document.getElementById('conf_kota_surat').value,
            jabatan_pimpinan: (document.getElementById('conf_jabatan_pimpinan') && document.getElementById('conf_jabatan_pimpinan').value) || 'Koordinator PPM',
            jabatan_petugas: (document.getElementById('conf_jabatan_petugas') && document.getElementById('conf_jabatan_petugas').value) || 'Pengurus Barang',
            nama_kepsek: document.getElementById('conf_nama_kepsek').value,
            nip_kepsek: document.getElementById('conf_nip_kepsek').value,
            nama_petugas: document.getElementById('conf_nama_petugas').value,
            nip_petugas: document.getElementById('conf_nip_petugas').value,
            ttd_pimpinan: (document.getElementById('conf_ttd_pimpinan') && document.getElementById('conf_ttd_pimpinan').value) || '',
            ttd_petugas: (document.getElementById('conf_ttd_petugas') && document.getElementById('conf_ttd_petugas').value) || ''
        };

        try {
            const result = await apiRequest('/api/config', {
                method: 'PUT',
                body: configData
            });
            btn.innerHTML = originalText;
            btn.disabled = false;

            if (result && result.success) {
                showToast(result.message, 'success');
                fetchAllData(true);
            } else {
                showToast('Gagal menyimpan: ' + ((result && result.message) || 'Unknown error'), 'error');
            }
        } catch (err) {
            btn.innerHTML = originalText;
            btn.disabled = false;
            showToast('Gagal menyimpan: ' + err.message, 'error');
        }
    }

    function updateSyncStatusUI() {
        const st = globalData.syncStatus || {};
        const badgeEl = document.getElementById('syncConfigBadge');
        const pendingEl = document.getElementById('syncPendingBadge');
        const lastAtEl = document.getElementById('syncLastAt');
        const errEl = document.getElementById('syncLastError');
        const idInput = document.getElementById('sync_spreadsheet_id');
        const autoChk = document.getElementById('sync_auto_sync');
        const emailEl = document.getElementById('sync_client_email');
        const delBtn = document.getElementById('btnDeleteSyncCred');
        const laporanSyncBtn = document.getElementById('laporanSyncBtn');

        const pending = Number(st.totalPending) || 0;
        if (badgeEl) {
            badgeEl.className = st.configured ? 'badge badge-success' : 'badge badge-warning';
            badgeEl.textContent = st.configured ? 'Kredensial Terpasang' : 'Belum Dikonfigurasi';
        }
        if (pendingEl) {
            pendingEl.className = pending > 0 ? 'badge badge-warning' : 'badge badge-info';
            pendingEl.textContent = pending + ' pending';
        }
        if (lastAtEl) lastAtEl.textContent = st.lastSyncAt || '-';
        if (errEl) {
            if (st.lastSyncError) {
                errEl.style.display = 'block';
                errEl.textContent = 'Error Sync Terakhir: ' + st.lastSyncError;
            } else {
                errEl.style.display = 'none';
                errEl.textContent = '';
            }
        }
        if (idInput && st.spreadsheetId) idInput.value = st.spreadsheetId;
        if (autoChk) autoChk.checked = st.autoSync !== false;
        if (emailEl) emailEl.textContent = st.clientEmail || 'Belum ada file Service Account JSON';
        if (delBtn) delBtn.style.display = st.configured ? 'inline-flex' : 'none';
        if (laporanSyncBtn) {
            laporanSyncBtn.innerHTML = pending > 0
                ? `<i class="fas fa-sync-alt"></i> Sync ke Sheets (${pending})`
                : '<i class="fas fa-sync-alt"></i> Sync ke Sheets';
        }
        updateTopbarSyncUI();
    }

    function updateTopbarSyncUI() {
        const tools = document.getElementById('topbarSyncTools');
        if (!tools) return;
        const allowed = canUserManageTemplate();
        tools.style.display = allowed ? 'flex' : 'none';
        if (!allowed) return;

        const st = globalData.syncStatus || {};
        const pill = document.getElementById('topbarSyncPill');
        const textEl = document.getElementById('topbarSyncText');
        const sheetLink = document.getElementById('btnOpenSheetDb');
        const pending = Number(st.totalPending) || 0;

        if (pill && textEl) {
            pill.classList.remove('is-pending', 'is-error', 'is-offline');
            if (!st.configured) {
                pill.classList.add('is-offline');
                textEl.textContent = 'Sheet belum aktif';
            } else if (st.lastSyncError) {
                pill.classList.add('is-error');
                textEl.textContent = 'Sync error';
                pill.title = 'Error terakhir: ' + st.lastSyncError;
            } else if (pending > 0) {
                pill.classList.add('is-pending');
                textEl.textContent = `Pending (${pending})`;
            } else {
                const timePart = st.lastSyncAt ? String(st.lastSyncAt).split(' ').pop() : '';
                textEl.textContent = timePart ? `Sinkron ${timePart}` : 'Sinkron';
                pill.title = 'Sinkron terakhir: ' + (st.lastSyncAt || '-');
            }
        }
        if (sheetLink) {
            if (st.spreadsheetId) {
                sheetLink.href = 'https://docs.google.com/spreadsheets/d/' + encodeURIComponent(st.spreadsheetId) + '/edit';
                sheetLink.style.display = 'inline-flex';
            } else {
                sheetLink.style.display = 'none';
            }
        }
    }

    async function triggerQuickSyncNow() {
        const btn = document.getElementById('btnQuickSyncNow');
        const prevHtml = btn ? btn.innerHTML : '';
        if (btn) {
            btn.disabled = true;
            btn.innerHTML = '<i class="fas fa-spinner fa-spin" aria-hidden="true"></i> <span>Sync...</span>';
        }
        try {
            const res = await apiRequest('/api/sync/now', { method: 'POST' });
            if (res && res.syncStatus) {
                globalData.syncStatus = res.syncStatus;
                updateSyncStatusUI();
            }
            if (res && res.success) {
                showToast(res.message || 'Sinkronisasi berhasil!', 'success');
                await fetchAllData(true);
            } else {
                showToast((res && res.message) || 'Sinkronisasi gagal', 'error');
            }
        } catch (err) {
            showToast('Sinkronisasi gagal: ' + err.message, 'error');
        } finally {
            if (btn) {
                btn.disabled = false;
                btn.innerHTML = prevHtml;
            }
        }
    }

    function copyServiceAccountEmail() {
        const email = (globalData.syncStatus && globalData.syncStatus.clientEmail) || '';
        if (!email) {
            showToast('Upload dulu file credentials.json Service Account', 'warning');
            return;
        }
        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(email).then(() => showToast('Email Service Account disalin!', 'success'));
        } else {
            showToast('Email: ' + email, 'info');
        }
    }

    function handleSyncCredFile(input) {
        const file = input.files && input.files[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = async function(ev) {
            try {
                const res = await apiRequest('/api/sync/credentials', {
                    method: 'POST',
                    body: { credentialsJson: String(ev.target.result || '') }
                });
                input.value = '';
                if (res && res.success) {
                    globalData.syncStatus = res.data || {};
                    updateSyncStatusUI();
                    showToast(res.message, 'success');
                } else {
                    showToast((res && res.message) || 'Gagal mengunggah kredensial', 'error');
                }
            } catch (err) {
                input.value = '';
                showToast('Gagal mengunggah kredensial: ' + err.message, 'error');
            }
        };
        reader.readAsText(file, 'utf-8');
    }

    async function deleteSyncCred() {
        const confirmRes = await Swal.fire({
            title: 'Hapus Kredensial Sheets?',
            text: 'Sinkronisasi otomatis ke Google Sheets akan berhenti sampai file credentials.json baru diunggah.',
            icon: 'warning',
            showCancelButton: true,
            confirmButtonColor: '#ef476f',
            cancelButtonColor: '#64748b',
            confirmButtonText: 'Ya, Hapus',
            cancelButtonText: 'Batal'
        });
        if (!confirmRes.isConfirmed) return;
        try {
            const res = await apiRequest('/api/sync/credentials', { method: 'DELETE' });
            if (res && res.success) {
                globalData.syncStatus = res.data || {};
                updateSyncStatusUI();
                showToast(res.message, 'success');
            }
        } catch (err) {
            showToast('Gagal menghapus kredensial: ' + err.message, 'error');
        }
    }

    async function saveSyncConfig() {
        const spreadsheetId = document.getElementById('sync_spreadsheet_id').value.trim();
        const autoSync = document.getElementById('sync_auto_sync').checked;
        try {
            const res = await apiRequest('/api/sync/config', {
                method: 'PUT',
                body: { spreadsheetId, autoSync }
            });
            if (res && res.success) {
                globalData.syncStatus = res.data || {};
                updateSyncStatusUI();
                showToast(res.message, 'success');
            } else {
                showToast((res && res.message) || 'Gagal menyimpan pengaturan sync', 'error');
            }
        } catch (err) {
            showToast('Gagal menyimpan: ' + err.message, 'error');
        }
    }

    async function testSyncConnection() {
        showToast('Menguji koneksi ke Google Sheets...', 'info');
        try {
            const res = await apiRequest('/api/sync/test', { method: 'POST', body: {} });
            if (res && res.success) {
                Swal.fire('Terhubung!', `Spreadsheet: <b>${escHtml(res.title)}</b><br>Sheets: ${escHtml((res.sheets || []).join(', '))}`, 'success');
            } else {
                Swal.fire('Gagal Terhubung', escHtml((res && res.message) || 'Koneksi gagal'), 'error');
            }
        } catch (err) {
            Swal.fire('Gagal Terhubung', escHtml(err.message), 'error');
        }
    }

    async function pushSyncNow(forceFull = false) {
        showToast('Mengirim data ke Google Sheets...', 'info');
        try {
            const res = await apiRequest('/api/sync/push', {
                method: 'POST',
                body: { forceFull: Boolean(forceFull) }
            });
            if (res && res.syncStatus) {
                globalData.syncStatus = res.syncStatus;
                updateSyncStatusUI();
            }
            if (res && res.success) {
                showToast(res.message, 'success');
                refreshPageData('laporan');
            } else {
                showToast((res && res.message) || 'Gagal sync ke Sheets', 'error');
            }
        } catch (err) {
            showToast('Gagal sync: ' + err.message, 'error');
        }
    }

    async function pullSyncNow() {
        const confirmRes = await Swal.fire({
            title: 'Tarik Data dari Google Sheets?',
            text: 'Data lokal SQLite akan disamakan dengan isi Google Sheets saat ini.',
            icon: 'warning',
            showCancelButton: true,
            confirmButtonColor: '#4361ee',
            cancelButtonColor: '#64748b',
            confirmButtonText: 'Ya, Tarik Data',
            cancelButtonText: 'Batal'
        });
        if (!confirmRes.isConfirmed) return;
        try {
            const res = await apiRequest('/api/sync/pull', { method: 'POST', body: {} });
            if (res && res.syncStatus) {
                globalData.syncStatus = res.syncStatus;
                updateSyncStatusUI();
            }
            if (res && res.success) {
                Swal.fire('Berhasil!', escHtml(res.message), 'success');
                fetchAllData(true);
            } else {
                Swal.fire('Gagal!', escHtml((res && res.message) || 'Gagal menarik data'), 'error');
            }
        } catch (err) {
            Swal.fire('Gagal!', escHtml(err.message), 'error');
        }
    }

    async function downloadBackup(fmt) {
        try {
            const isSqlite = fmt === 'sqlite';
            const url = isSqlite ? '/api/backup?format=sqlite' : '/api/backup';
            const fallbackName = isSqlite ? 'Backup_Inventaris_PPM_BKI.db' : 'Backup_Inventaris_PPM_BKI.json';
            await downloadProtectedFile(url, fallbackName);
            showToast('Backup berhasil diunduh!', 'success');
        } catch (err) {
            showToast('Gagal backup: ' + err.message, 'error');
        }
    }

    function handleRestoreFile(input) {
        const file = input.files && input.files[0];
        if (!file) return;
        const nameLower = file.name.toLowerCase();
        const isXlsx = nameLower.endsWith('.xlsx');
        const isJson = nameLower.endsWith('.json');
        if (!isXlsx && !isJson) {
            showToast('Format tidak didukung. Pilih file .json atau .xlsx', 'warning');
            input.value = '';
            return;
        }

        Swal.fire({
            title: 'Restore Database?',
            html: `Data saat ini akan diganti dengan isi file:<br><strong>${escHtml(file.name)}</strong><br><small style="color:#ef476f;">Disarankan download Backup terlebih dahulu sebelum restore.</small>`,
            icon: 'warning',
            showCancelButton: true,
            confirmButtonColor: '#ef476f',
            cancelButtonColor: '#64748b',
            confirmButtonText: 'Ya, Restore Sekarang',
            cancelButtonText: 'Batal'
        }).then((confirmRes) => {
            if (!confirmRes.isConfirmed) {
                input.value = '';
                return;
            }
            const reader = new FileReader();
            reader.onload = async function(ev) {
                try {
                    let body;
                    if (isXlsx) {
                        const raw = String(ev.target.result || '');
                        const b64 = raw.includes(',') ? raw.split(',')[1] : raw;
                        body = { format: 'xlsx', base64: b64 };
                    } else {
                        body = JSON.parse(String(ev.target.result || '{}'));
                    }
                    const result = await apiRequest('/api/restore', { method: 'POST', body });
                    input.value = '';
                    if (result && result.success) {
                        Swal.fire('Berhasil!', `Database di-restore (${result.counts.inventaris} aset, ${result.counts.users} user).`, 'success');
                        fetchAllData(true);
                    } else {
                        Swal.fire('Gagal!', (result && result.message) || 'Restore gagal', 'error');
                    }
                } catch (err) {
                    input.value = '';
                    Swal.fire('Gagal!', 'File tidak valid: ' + err.message, 'error');
                }
            };
            if (isXlsx) reader.readAsDataURL(file);
            else reader.readAsText(file, 'utf-8');
        });
    }

    // ==========================================
    // 9. CRUD ACTIONS (INVENTARIS & USERS)
    // ==========================================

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

    const KNOWN_DIVISI_CODES = Object.keys(DIVISI_LABELS);

    function inferDivisiCode(divSelectVal, lokasiVal) {
        const explicit = String(divSelectVal || '').trim().toUpperCase();
        if (explicit) return explicit;
        const lok = String(lokasiVal || '').trim().toLowerCase();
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

    function setKodeAutoMode(isAuto) {
        const kodeInput = document.getElementById('kodeBarang');
        const badgeEl = document.getElementById('kodeModeBadge');
        const btnEl = document.getElementById('btnToggleKodeMode');
        if (!kodeInput) return;
        kodeInput.readOnly = Boolean(isAuto);
        kodeInput.dataset.autoGenerated = isAuto ? '1' : '0';
        kodeInput.style.background = isAuto ? '#f0fdf4' : '';
        if (badgeEl) {
            badgeEl.textContent = isAuto ? 'Otomatis' : 'Manual';
            badgeEl.style.background = isAuto ? '#dcfce7' : '#e2e8f0';
            badgeEl.style.color = isAuto ? '#15803d' : '#475569';
        }
        if (btnEl) {
            btnEl.innerHTML = isAuto
                ? '<i class="fas fa-pen" aria-hidden="true"></i> Edit Manual'
                : '<i class="fas fa-barcode" aria-hidden="true"></i> Auto-Kode';
        }
    }

    function toggleKodeManualMode() {
        const kodeInput = document.getElementById('kodeBarang');
        if (!kodeInput) return;
        const currentlyAuto = kodeInput.dataset.autoGenerated === '1';
        if (currentlyAuto) {
            setKodeAutoMode(false);
            kodeInput.focus();
            kodeInput.select();
        } else {
            setKodeAutoMode(true);
            generateAutoKode(true);
        }
    }

    function generateAutoKode(forceOverwrite) {
        const kodeInput = document.getElementById('kodeBarang');
        const hasVal = Boolean(kodeInput.value && kodeInput.value.trim() !== '');
        const wasAuto = kodeInput.dataset.autoGenerated === '1';
        if (!forceOverwrite && hasVal && !wasAuto) return;

        const divSelectEl = document.getElementById('kodeDivisi');
        const lokasiEl = document.getElementById('lokasi');
        const katEl = document.getElementById('kategori');

        const divCode = inferDivisiCode(divSelectEl ? divSelectEl.value : '', lokasiEl ? lokasiEl.value : '');
        const katLetter = KATEGORI_CODE_MAP[katEl ? katEl.value : ''] || 'L';
        const prefix = `${divCode}.${katLetter}`;
        const upperPrefix = prefix.toUpperCase();

        const existing = (globalData.inventaris || []).map(i => String(i.kodeBarang || '').trim().toUpperCase());
        let maxNum = 0;
        existing.forEach(code => {
            if (!code.startsWith(upperPrefix)) return;
            const tail = code.slice(upperPrefix.length);
            if (/^\d+$/.test(tail)) {
                const n = parseInt(tail, 10);
                if (n > maxNum) maxNum = n;
            }
        });

        let nextNum = maxNum + 1;
        let candidate = `${prefix}${String(nextNum).padStart(3, '0')}`;
        while (existing.includes(candidate.toUpperCase())) {
            nextNum++;
            candidate = `${prefix}${String(nextNum).padStart(3, '0')}`;
        }
        kodeInput.value = candidate;
        kodeInput.dataset.autoGenerated = '1';
    }

    function showAddModal() {
        editMode = false;
        document.getElementById('modalTitle').innerHTML = '<i class="fas fa-box-open"></i> Tambah Barang';
        document.getElementById('inventarisForm').reset();
        document.getElementById('itemId').value = '';
        document.getElementById('catatan').value = '';
        const divEl = document.getElementById('kodeDivisi');
        if (divEl) divEl.value = '';

        const now = new Date();
        const months = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
        document.getElementById('tahun').value = now.getFullYear();
        document.getElementById('bulan').value = months[now.getMonth()];
        document.getElementById('jumlah').value = 1;
        populateInventarisFilters();

        setKodeAutoMode(true);
        generateAutoKode(true);
        clearInventoryFile();
        const splitBtn = document.getElementById('btnSplitCondition');
        if (splitBtn) splitBtn.style.display = 'none';
        if (window.PPMControls) window.PPMControls.syncAll();
        openAccessibleModal('inventarisModal');
    }

    function editInventaris(id) {
        const item = globalData.inventaris.find(i => i.id.toString() === id.toString());
        if (!item) return;

        editMode = true;
        populateInventarisFilters();
        document.getElementById('modalTitle').innerHTML = '<i class="fas fa-edit" aria-hidden="true"></i> Edit Barang';
        document.getElementById('itemId').value = item.id;
        setKodeAutoMode(false);
        const kodeEl = document.getElementById('kodeBarang');
        kodeEl.value = item.kodeBarang;
        const divEl = document.getElementById('kodeDivisi');
        if (divEl) {
            const rawPrefix = String(item.kodeBarang || '').split(/[.\-]/)[0].toUpperCase();
            divEl.value = KNOWN_DIVISI_CODES.includes(rawPrefix) ? rawPrefix : '';
        }
        document.getElementById('namaBarang').value = item.namaBarang;
        document.getElementById('tahun').value = item.tahun || '';
        document.getElementById('bulan').value = item.bulan || '';
        document.getElementById('kategori').value = item.kategori;
        document.getElementById('lokasi').value = item.lokasi;
        document.getElementById('kondisi').value = item.kondisi;
        document.getElementById('jumlah').value = item.jumlah;
        document.getElementById('catatan').value = item.catatan || '';

        clearInventoryFile();
        const safeHref = safeAssetHref(item.foto);
        if (safeHref) {
            document.getElementById('urlFotoBarang').value = safeHref;
            document.getElementById('previewFotoBarang').src = resolvePreviewUrl(safeHref, 's220');
            document.getElementById('previewFotoBarang').style.display = 'block';
            document.getElementById('placeholderFoto').style.display = 'none';
            document.getElementById('btnHapusFoto').style.display = 'inline-block';
        }

        const splitBtn = document.getElementById('btnSplitCondition');
        if (splitBtn) splitBtn.style.display = (Number(item.jumlah) >= 2) ? 'inline-flex' : 'none';
        if (window.PPMControls) window.PPMControls.syncAll();
        openAccessibleModal('inventarisModal');
    }

    async function openSplitConditionDialog() {
        const id = document.getElementById('itemId').value;
        const item = (globalData.inventaris || []).find(i => String(i.id) === String(id));
        if (!item || Number(item.jumlah) < 2) {
            showToast('Minimal jumlah barang 2 unit untuk dipecah kondisinya.', 'warning');
            return;
        }
        const maxSplit = Number(item.jumlah) - 1;
        const opsiKondisi = ['Rusak', 'Hilang', 'Baik'].filter(k => k.toLowerCase() !== String(item.kondisi || '').toLowerCase());
        const optionsHtml = opsiKondisi.map(k => `<option value="${k}">${k}</option>`).join('');

        const { value: formValues } = await Swal.fire({
            title: `Pecah Kondisi: ${escHtml(item.namaBarang)}`,
            html: `
                <div style="text-align:left; font-size:13px; color:var(--gray); margin-bottom:10px;">
                    Saat ini: <strong>${escHtml(item.jumlah)} unit</strong> (${escHtml(item.kondisi)}). Unit yang dipisah akan dibuatkan kode baru otomatis agar angka dashboard akurat.
                </div>
                <div style="text-align:left; display:flex; flex-direction:column; gap:10px;">
                    <div>
                        <label for="splitQtyInput" style="display:block; font-size:12px; font-weight:700; color:var(--dark); margin-bottom:4px;">Jumlah unit yang dipisah (1 - ${maxSplit})</label>
                        <input id="splitQtyInput" type="number" class="form-control" min="1" max="${maxSplit}" value="1">
                    </div>
                    <div>
                        <label for="splitKondisiInput" style="display:block; font-size:12px; font-weight:700; color:var(--dark); margin-bottom:4px;">Kondisi untuk unit yang dipisah</label>
                        <select id="splitKondisiInput" class="form-control">${optionsHtml}</select>
                    </div>
                    <div>
                        <label for="splitCatatanBaru" style="display:block; font-size:12px; font-weight:700; color:var(--dark); margin-bottom:4px;">Catatan unit baru</label>
                        <input id="splitCatatanBaru" type="text" class="form-control" value="${escHtml(item.catatan || ('Pecahan dari ' + item.kodeBarang))}">
                    </div>
                    <div>
                        <label for="splitCatatanSisa" style="display:block; font-size:12px; font-weight:700; color:var(--dark); margin-bottom:4px;">Catatan unit sisa (${escHtml(item.kondisi)})</label>
                        <input id="splitCatatanSisa" type="text" class="form-control" placeholder="Kosongkan bila unit sisa normal" value="">
                    </div>
                </div>
            `,
            showCancelButton: true,
            confirmButtonText: 'Pecah Sekarang',
            cancelButtonText: 'Batal',
            confirmButtonColor: '#4361ee',
            preConfirm: () => {
                const jumlahPecah = parseInt(document.getElementById('splitQtyInput').value, 10);
                const kondisiBaru = document.getElementById('splitKondisiInput').value;
                const catatanBaru = document.getElementById('splitCatatanBaru').value.trim();
                const catatanSisa = document.getElementById('splitCatatanSisa').value.trim();
                if (!Number.isFinite(jumlahPecah) || jumlahPecah < 1 || jumlahPecah > maxSplit) {
                    Swal.showValidationMessage(`Masukkan jumlah antara 1 sampai ${maxSplit}.`);
                    return false;
                }
                return { jumlahPecah, kondisiBaru, catatanBaru, catatanSisa };
            }
        });
        if (!formValues) return;
        try {
            const res = await apiRequest('/api/inventaris/' + encodeURIComponent(item.id) + '/split', {
                method: 'POST',
                body: formValues
            });
            if (res && res.success) {
                closeModal();
                showToast(res.message || 'Kondisi barang berhasil dipecah!', 'success');
                fetchAllData(true);
            } else {
                showToast((res && res.message) || 'Gagal memecah kondisi', 'error');
            }
        } catch (err) {
            showToast('Gagal memecah kondisi: ' + err.message, 'error');
        }
    }

    async function saveInventaris() {
        const btn = document.querySelector('#inventarisModal .btn-primary');
        const originalText = btn.innerHTML;
        btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Menyimpan...';
        btn.disabled = true;

        const kodeInputEl = document.getElementById('kodeBarang');
        if (!editMode && kodeInputEl && !kodeInputEl.value.trim()) {
            generateAutoKode(true);
        }
        const divSelectEl = document.getElementById('kodeDivisi');

        const item = {
            id: document.getElementById('itemId').value,
            kodeBarang: kodeInputEl ? kodeInputEl.value : '',
            divisi: divSelectEl ? divSelectEl.value : '',
            namaBarang: document.getElementById('namaBarang').value,
            tahun: document.getElementById('tahun').value,
            bulan: document.getElementById('bulan').value,
            kategori: document.getElementById('kategori').value,
            lokasi: document.getElementById('lokasi').value,
            kondisi: document.getElementById('kondisi').value,
            jumlah: document.getElementById('jumlah').value,
            catatan: document.getElementById('catatan').value,
            foto: document.getElementById('urlFotoBarang').value
        };

        try {
            const url = editMode ? ('/api/inventaris/' + encodeURIComponent(item.id)) : '/api/inventaris';
            const method = editMode ? 'PUT' : 'POST';
            const result = await apiRequest(url, { method, body: item });

            btn.innerHTML = originalText;
            btn.disabled = false;

            if (result && result.success) {
                const msg = !editMode && result.kodeBarang
                    ? `Barang berhasil ditambahkan (${result.kodeBarang})`
                    : result.message;
                showToast(msg, 'success');
                closeModal();
                fetchAllData(true);
            } else {
                showToast(result ? result.message : 'Gagal menyimpan', 'error');
            }
        } catch (err) {
            btn.innerHTML = originalText;
            btn.disabled = false;
            showToast('Gagal menyimpan: ' + err.message, 'error');
        }
    }

    function deleteInventaris(id) {
        if (!canUserDeleteInventaris()) {
            showToast('Role Anda tidak memiliki izin untuk menghapus data inventaris', 'error');
            return;
        }
        const item = globalData.inventaris.find(i => i.id.toString() === id.toString());
        if (!item) {
            showToast('Data barang tidak ditemukan dalam memori', 'error');
            return;
        }

        Swal.fire({
            title: 'Hapus Barang?',
            html: `Apakah Anda yakin ingin menghapus:<br>
                   <div style="margin: 10px 0; font-size: 16px; font-weight: 700; color: var(--dark);">
                       ${escHtml(item.kodeBarang)} - ${escHtml(item.namaBarang)}
                   </div>
                   <small style="color: var(--gray);">Data yang dihapus tidak dapat dikembalikan!</small>`,
            icon: 'warning',
            showCancelButton: true,
            confirmButtonColor: '#be123c',
            cancelButtonColor: '#64748b',
            confirmButtonText: 'Hapus Barang',
            cancelButtonText: 'Batal'
        }).then(async (result) => {
            if (result.isConfirmed) {
                Swal.fire({ title: 'Menghapus...', text: 'Mohon tunggu sebentar', allowOutsideClick: false, didOpen: () => { Swal.showLoading(); } });
                try {
                    const res = await apiRequest('/api/inventaris/' + encodeURIComponent(id), { method: 'DELETE' });
                    if (res && res.success) {
                        Swal.fire('Terhapus!', `Barang <b>${escHtml(item.namaBarang)}</b> berhasil dihapus.`, 'success');
                        fetchAllData(true);
                    } else {
                        Swal.fire('Gagal!', res ? res.message : 'Gagal menghapus data', 'error');
                    }
                } catch (err) {
                    Swal.fire('Gagal!', err.message, 'error');
                }
            }
        });
    }

    async function viewQR(id) {
        const item = globalData.inventaris.find(i => i.id.toString() === id.toString());
        if (item) {
            displayQRModal(item);
        } else {
            showToast('Memuat QR Code dari server...', 'info');
            try {
                const result = await apiRequest('/api/inventaris/' + encodeURIComponent(id));
                if (result && result.success) {
                    displayQRModal(result.data);
                } else {
                    showToast(result ? result.message : 'Gagal memuat data QR', 'error');
                }
            } catch (err) {
                showToast('Gagal memuat data QR: ' + err.message, 'error');
            }
        }
    }

    function displayQRModal(item) {
        const qrSrc = escHtml(getQrImageSrc(item));
        const instansi = (globalData.config && globalData.config.nama_sekolah) ? globalData.config.nama_sekolah : 'INVENTARIS PPM BKI';
        const hasCustomTpl = Boolean(globalData.stickerTemplate && globalData.stickerTemplate.imageUrl);
        const tplBtnHtml = hasCustomTpl
            ? `<button type="button" class="btn btn-secondary btn-sm" onclick="downloadCompositeStickerPngById('${escHtml(item.id)}')"><i class="fas fa-id-card" aria-hidden="true"></i> Stiker Template (PNG)</button>`
            : (canUserManageTemplate()
                ? `<button type="button" class="btn btn-secondary btn-sm" onclick="closeQRModal(); showPage('template');"><i class="fas fa-sliders-h" aria-hidden="true"></i> Atur Template</button>`
                : '');
        document.getElementById('qrDisplay').innerHTML = `
            <div class="qr-sticker-card" id="singleStickerCard">
                <div class="qr-sticker-header">${escHtml(instansi)}</div>
                <img src="${qrSrc}" alt="QR Code ${escHtml(item.kodeBarang)}" width="175" height="175" style="width:175px; height:175px; object-fit: contain; margin-bottom: 8px;">
                <div style="display:inline-block; background:#eff6ff; color:#1d4ed8; border:1px solid #bfdbfe; font-weight:800; font-size:13px; padding:3px 12px; border-radius:99px; margin-bottom:6px;">
                    ${escHtml(item.kodeBarang)}
                </div>
                <h3 style="font-size: 16px; margin-bottom: 4px; color: #0f172a;">${escHtml(item.namaBarang)}</h3>
                <p style="color: #64748b; font-size: 12px; margin: 0;"><i class="fas fa-map-marker-alt" aria-hidden="true"></i> ${escHtml(item.lokasi || '-')}</p>
            </div>
            <div style="margin-top: 18px; display: flex; gap: 8px; justify-content: center; flex-wrap: wrap;">
                <button type="button" class="btn btn-primary btn-sm" onclick="printSingleQRSticker('${escHtml(item.id)}')">
                    <i class="fas fa-print" aria-hidden="true"></i> Cetak Stiker QR
                </button>
                ${tplBtnHtml}
                <a href="${qrSrc}" download="qr_${escHtml(item.kodeBarang)}.png" class="btn btn-secondary btn-sm">
                    <i class="fas fa-download" aria-hidden="true"></i> Gambar QR
                </a>
            </div>
        `;
        openAccessibleModal('qrModal');
    }

    function printSingleQRSticker(id) {
        const item = globalData.inventaris.find(i => i.id.toString() === id.toString());
        if (!item) return;
        if (globalData.stickerTemplate && globalData.stickerTemplate.imageUrl) {
            printTemplatedStickers([item], false);
            return;
        }
        const instansi = (globalData.config && globalData.config.nama_sekolah) ? globalData.config.nama_sekolah : 'INVENTARIS PPM BKI';
        const qrSrc = escHtml(getQrImageSrc(item));
        const win = window.open('', '_blank');
        if (!win) {
            showToast('Pop-up diblokir browser. Izinkan pop-up untuk mencetak stiker.', 'warning');
            return;
        }
        const sOpen = '<ht' + 'ml><he' + 'ad><meta charset="UTF-8"><tit' + 'le>Stiker QR ' + escHtml(item.kodeBarang) + '</tit' + 'le><st' + 'yle>';
        const sMid = '</st' + 'yle></he' + 'ad><bo' + 'dy onload="setTimeout(function(){ window.print(); }, 400)">';
        const sClose = '</bo' + 'dy></ht' + 'ml>';
        win.document.write(
            '<!DOC' + 'TYPE html>' + sOpen + `
    @page { size: A4 portrait; margin: 10mm; }
    * { box-sizing: border-box; font-family: Arial, sans-serif; }
    body { margin: 0; padding: 20px; text-align: center; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    .sticker { width: 240px; max-width: 100%; overflow: hidden; border: 2px dashed #334155; border-radius: 12px; padding: 14px 12px; margin: 0 auto; text-align: center; }
    .hdr { font-size: 10px; font-weight: 800; color: #1e3a8a; text-transform: uppercase; border-bottom: 1.5px solid #cbd5e1; padding-bottom: 6px; margin-bottom: 8px; overflow-wrap: anywhere; }
    img { width: 196px; height: 196px; max-width: 100%; object-fit: contain; image-rendering: pixelated; display: block; margin: 0 auto 8px; }
    .code { display: inline-block; max-width: 100%; background: #eff6ff; color: #1d4ed8; border: 1px solid #bfdbfe; font-weight: 800; font-size: 13px; padding: 3px 12px; border-radius: 99px; margin-bottom: 6px; overflow-wrap: anywhere; }
    .name { font-size: 14px; font-weight: 700; color: #0f172a; margin-bottom: 4px; overflow-wrap: anywhere; }
    .loc { font-size: 11px; color: #475569; overflow-wrap: anywhere; }
` + sMid + `
  <div class="sticker">
    <div class="hdr">${escHtml(instansi)}</div>
    <img src="${qrSrc}" alt="QR ${escHtml(item.kodeBarang)}">
    <div class="code">${escHtml(item.kodeBarang)}</div>
    <div class="name">${escHtml(item.namaBarang)}</div>
    <div class="loc">${escHtml(item.lokasi || '-')}</div>
  </div>
` + sClose
        );
        win.document.close();
    }

    // --- MANAJEMEN PENGGUNA ---

    function resetUserPasswordVisibility() {
        const pwInput = document.getElementById('userPassword');
        const pwBtn = document.getElementById('toggleUserPasswordBtn');
        if (pwInput) pwInput.type = 'password';
        if (pwBtn) {
            pwBtn.setAttribute('aria-label', 'Tampilkan password');
            pwBtn.innerHTML = '<i class="fas fa-eye" aria-hidden="true"></i>';
        }
    }

    function toggleUserPasswordVisibility() {
        const pwInput = document.getElementById('userPassword');
        const pwBtn = document.getElementById('toggleUserPasswordBtn');
        if (!pwInput) return;
        const willShow = pwInput.type === 'password';
        pwInput.type = willShow ? 'text' : 'password';
        if (pwBtn) {
            pwBtn.setAttribute('aria-label', willShow ? 'Sembunyikan password' : 'Tampilkan password');
            pwBtn.innerHTML = willShow
                ? '<i class="fas fa-eye-slash" aria-hidden="true"></i>'
                : '<i class="fas fa-eye" aria-hidden="true"></i>';
        }
    }

    function showAddUserModal() {
        document.getElementById('userForm').reset();
        document.getElementById('userId').value = '';
        document.getElementById('userModalTitle').innerHTML = '<i class="fas fa-user-plus" aria-hidden="true"></i> Tambah Pengguna';
        document.getElementById('userPassword').placeholder = 'Masukkan password...';
        document.getElementById('userPassword').required = true;
        resetUserPasswordVisibility();
        openAccessibleModal('userModal');
    }

    function closeUserModal() { closeAccessibleModal('userModal'); }

    function editUser(id) {
        const user = globalData.users.find(u => u.id.toString() === id.toString());
        if (!user) return;

        document.getElementById('userModalTitle').innerHTML = '<i class="fas fa-user-edit" aria-hidden="true"></i> Edit Pengguna';
        document.getElementById('userId').value = user.id;
        document.getElementById('userUsername').value = user.username;
        document.getElementById('userNama').value = user.nama;
        const roleSelect = document.getElementById('userRoleInput');
        const userRoleVal = user.role || 'Petugas';
        if (![...roleSelect.options].some(o => o.value === userRoleVal)) {
            const opt = document.createElement('option');
            opt.value = userRoleVal;
            opt.textContent = userRoleVal;
            roleSelect.appendChild(opt);
        }
        roleSelect.value = userRoleVal;
        document.getElementById('userPassword').value = '';
        document.getElementById('userPassword').placeholder = 'Isi jika ingin ganti password';
        document.getElementById('userPassword').required = false;
        resetUserPasswordVisibility();

        openAccessibleModal('userModal');
    }

    async function saveUser() {
        const btn = document.querySelector('#userModal .btn-primary');
        const originalText = btn.innerHTML;

        const id = document.getElementById('userId').value;
        const username = document.getElementById('userUsername').value;
        const password = document.getElementById('userPassword').value;
        const nama = document.getElementById('userNama').value;
        const role = document.getElementById('userRoleInput').value;

        if (!username || !nama) {
            showToast('Username dan Nama wajib diisi', 'warning');
            return;
        }
        if (!id && !password) {
            showToast('Password wajib diisi untuk pengguna baru', 'warning');
            return;
        }

        btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Menyimpan...';
        btn.disabled = true;
        const userObj = { id, username, password, nama, role };

        try {
            const url = id ? ('/api/users/' + encodeURIComponent(id)) : '/api/users';
            const method = id ? 'PUT' : 'POST';
            const result = await apiRequest(url, { method, body: userObj });

            btn.innerHTML = originalText;
            btn.disabled = false;

            if (result && result.success) {
                showToast(result.message, 'success');
                closeUserModal();
                fetchAllData(true);
            } else {
                showToast(result ? result.message : 'Gagal menyimpan', 'error');
            }
        } catch (err) {
            btn.innerHTML = originalText;
            btn.disabled = false;
            showToast('Gagal menyimpan: ' + err.message, 'error');
        }
    }

    function deleteUser(id) {
        if (currentUser && currentUser.id.toString() === id.toString()) {
            Swal.fire({ title: 'Akses Ditolak', text: 'Anda tidak bisa menghapus akun yang sedang Anda gunakan sendiri!', icon: 'error', confirmButtonColor: '#4361ee' });
            return;
        }

        const user = globalData.users.find(u => u.id.toString() === id.toString());
        if (!user) {
            showToast('Data pengguna tidak ditemukan', 'error');
            return;
        }

        Swal.fire({
            title: 'Hapus Pengguna?',
            html: `Apakah Anda yakin ingin menghapus akses untuk:<br>
                   <div style="margin: 10px 0; font-size: 18px; font-weight: 700; color: var(--dark);">${escHtml(user.nama)}</div>
                   <span style="color: var(--gray); font-size: 14px;">Username: @${escHtml(user.username)}</span><br><br>
                   <small style="color: var(--danger-text);">Tindakan ini tidak dapat dibatalkan!</small>`,
            icon: 'warning',
            showCancelButton: true,
            confirmButtonColor: '#be123c',
            cancelButtonColor: '#64748b',
            confirmButtonText: 'Hapus Pengguna',
            cancelButtonText: 'Batal'
        }).then(async (result) => {
            if (result.isConfirmed) {
                Swal.fire({ title: 'Memproses...', allowOutsideClick: false, didOpen: () => { Swal.showLoading(); } });
                try {
                    const res = await apiRequest('/api/users/' + encodeURIComponent(id), { method: 'DELETE' });
                    if (res && res.success) {
                        Swal.fire('Terhapus!', `Pengguna <b>${escHtml(user.nama)}</b> berhasil dihapus dari sistem.`, 'success');
                        fetchAllData(true);
                    } else {
                        Swal.fire('Gagal!', res ? res.message : 'Gagal menghapus pengguna', 'error');
                    }
                } catch (err) {
                    Swal.fire('Gagal!', err.message, 'error');
                }
            }
        });
    }

    // ==========================================
    // 10. SCANNER LOGIC
    // ==========================================

    function toggleScanMode() {
        isCameraMode = !isCameraMode;
        const manualMode = document.getElementById('manualScanMode');
        const cameraMode = document.getElementById('cameraScanMode');
        const toggleBtn = document.getElementById('toggleScanMode');
        if (isCameraMode) {
            manualMode.style.display = 'none';
            cameraMode.style.display = 'block';
            toggleBtn.innerHTML = '<i class="fas fa-keyboard"></i> Input Manual';
            startCamera();
        } else {
            manualMode.style.display = 'block';
            cameraMode.style.display = 'none';
            toggleBtn.innerHTML = '<i class="fas fa-camera"></i> Scan dengan Kamera';
            stopCamera();
        }
    }

    function startCamera() {
        if (isScanning) return;
        const config = { fps: 10, qrbox: { width: 250, height: 250 }, aspectRatio: 1.0 };

        html5QrCode = new Html5Qrcode('qr-reader');
        const statusEl = document.getElementById('cameraStatus');
        statusEl.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Memulai kamera...';

        Html5Qrcode.getCameras().then(devices => {
            if (!devices || devices.length === 0) {
                throw new Error('Kamera tidak ditemukan');
            }
            const backCam = devices.find(d => /back|rear|environment/i.test(d.label));
            const cameraId = backCam ? backCam.id : devices[0].id;
            return html5QrCode.start(cameraId, config, onScanSuccess);
        })
        .then(() => {
            isScanning = true;
            statusEl.innerHTML = '<i class="fas fa-check-circle text-success"></i> Kamera aktif';
        })
        .catch(err => {
            console.error('Error starting camera', err);
            statusEl.innerHTML = `
                <div style="color: #dc2626; font-weight: 600; margin-bottom: 6px;">
                    Live kamera tidak tersedia di koneksi ini.
                </div>
                <div style="color: #64748b; font-size: 13px;">
                    Live kamera di Chrome HP membutuhkan HTTPS jika diakses lewat IP LAN. Gunakan tombol <b>Ambil Foto / Pilih Gambar QR</b> di atas, atau buka via <code>http://localhost:3000</code> di laptop.
                </div>
            `;
            showToast('Live kamera dibatasi browser pada HTTP LAN, gunakan Foto / Upload QR', 'warning');
        });
    }

    function scanQRFromFile(input) {
        const file = input.files && input.files[0];
        if (!file) return;

        stopCamera();
        showToast('Membaca QR Code dari gambar...', 'info');

        const fileScanner = new Html5Qrcode('qr-reader');
        fileScanner.scanFile(file, false)
            .then(decodedText => {
                input.value = '';
                showToast('QR Code terdeteksi!', 'success');
                searchBarang(decodedText, 'Upload Foto');
                isCameraMode = false;
                document.getElementById('manualScanMode').style.display = 'block';
                document.getElementById('cameraScanMode').style.display = 'none';
                document.getElementById('toggleScanMode').innerHTML = '<i class="fas fa-camera"></i> Scan dengan Kamera';
                try { fileScanner.clear(); } catch (e) {}
            })
            .catch(err => {
                input.value = '';
                console.error('Error scanning QR file', err);
                showToast('QR Code tidak terbaca di gambar tersebut. Pastikan QR jelas dan tidak terpotong.', 'error');
                try { fileScanner.clear(); } catch (e) {}
            });
    }

    function stopCamera() {
        if (html5QrCode && isScanning) {
            html5QrCode.stop().then(() => {
                isScanning = false;
                html5QrCode.clear();
                document.getElementById('cameraStatus').innerHTML = '';
            }).catch(err => console.error(err));
        }
    }

    function onScanSuccess(decodedText) {
        if (navigator.vibrate) navigator.vibrate(200);
        stopCamera();
        showToast('QR Code terdeteksi!', 'success');
        searchBarang(decodedText, 'Kamera');

        setTimeout(() => {
            isCameraMode = false;
            document.getElementById('manualScanMode').style.display = 'block';
            document.getElementById('cameraScanMode').style.display = 'none';
            document.getElementById('toggleScanMode').innerHTML = '<i class="fas fa-camera"></i> Scan dengan Kamera';
        }, 500);
    }

    function scanQRCode() {
        const code = document.getElementById('scanInput').value;
        if (!code) {
            showToast('Masukkan kode', 'warning');
            return;
        }
        searchBarang(code, 'Manual');
    }

    function searchBarang(code, metode) {
        if (!code) return;
        performSearch(code, metode || 'Manual');
    }

    async function recordScanEvent(kodeBarang, metode, catatanScan, kondisiBaru) {
        try {
            const res = await apiRequest('/api/scan-log', {
                method: 'POST',
                body: { kodeBarang, metode, catatanScan, kondisiBaru }
            });
            const badgeEl = document.getElementById('scanAutoLogStatus');
            if (res && res.success) {
                if (res.data) {
                    globalData.scanLogs = [res.data, ...(globalData.scanLogs || [])];
                }
                if (res.syncStatus) {
                    globalData.syncStatus = res.syncStatus;
                    updateSyncStatusUI();
                }
                if (badgeEl) {
                    const syncHint = (res.syncStatus && res.syncStatus.configured)
                        ? (res.syncStatus.autoSync ? 'Auto-sync Sheets aktif' : 'Pending sync Sheets')
                        : 'Tersimpan lokal';
                    badgeEl.className = 'badge badge-success';
                    badgeEl.innerHTML = `<i class="fas fa-check-circle"></i> Tercatat di Riwayat Scan (${escHtml(syncHint)})`;
                }
                return res;
            }
            if (badgeEl) {
                badgeEl.className = 'badge badge-warning';
                badgeEl.textContent = 'Gagal mencatat riwayat scan';
            }
        } catch (err) {
            const badgeEl = document.getElementById('scanAutoLogStatus');
            if (badgeEl) {
                badgeEl.className = 'badge badge-warning';
                badgeEl.textContent = 'Gagal mencatat riwayat scan';
            }
        }
        return null;
    }

    async function submitStockOpnameNote(kodeBarang, metode) {
        const kondisiEl = document.getElementById('scanOpnameKondisi');
        const catatanEl = document.getElementById('scanOpnameCatatan');
        const kondisiBaru = kondisiEl ? kondisiEl.value : '';
        const catatanScan = catatanEl ? catatanEl.value.trim() : '';
        const res = await recordScanEvent(kodeBarang, (metode || 'Scan') + ' (Opname)', catatanScan, kondisiBaru);
        if (res && res.success) {
            if (catatanEl) catatanEl.value = '';
            showToast('Catatan Stock Opname tercatat & disinkronkan!', 'success');
            fetchAllData(false);
        } else {
            showToast('Gagal menyimpan catatan Stock Opname', 'error');
        }
    }

    function performSearch(code, metode = 'Manual') {
        let normalizedCode = String(code).trim();
        try {
            const lowerCode = normalizedCode.toLowerCase();
            if (lowerCode.indexOf('http://') === 0 || lowerCode.indexOf('https://') === 0) {
                const parsedUrl = new URL(normalizedCode);
                const kodeParam = parsedUrl.searchParams.get('kode');
                if (kodeParam) normalizedCode = kodeParam.trim();
            }
        } catch (e) {}

        const searchStr = normalizedCode.toLowerCase();
        const item = globalData.inventaris.find(i => {
            const kodeDB = String(i.kodeBarang).toLowerCase();
            const namaDB = String(i.namaBarang).toLowerCase();
            const qrDB = `inv-${i.id}-${i.kodeBarang}`.toLowerCase();
            return kodeDB === searchStr || qrDB === searchStr || kodeDB.includes(searchStr) || namaDB.includes(searchStr);
        });
        const resultDiv = document.getElementById('scanResult');

        if (item) {
            const badgeClass = item.kondisi === 'Baik' ? 'success' : (item.kondisi === 'Rusak' ? 'warning' : 'danger');

            let imageHtml = '<div class="stat-icon-wrapper bg-gradient-primary"><i class="fas fa-box-open" aria-hidden="true"></i></div>';
            const safeHref = safeAssetHref(item.foto);
            if (safeHref) {
                const imgUrl = resolvePreviewUrl(safeHref, 's500');
                if (imgUrl) {
                    imageHtml = `
                        <div style="width: 100%; height: 200px; border-radius: 12px; overflow: hidden; margin-bottom: 15px; border: 1px solid var(--border-color); background: var(--bg-subtle);">
                            <a href="${escHtml(safeHref)}" target="_blank" rel="noopener noreferrer" aria-label="Buka foto ${escHtml(item.namaBarang)}" style="display: block; width: 100%; height: 100%;">
                                <img src="${escHtml(imgUrl)}" alt="Foto ${escHtml(item.namaBarang)}" style="width: 100%; height: 100%; object-fit: contain;">
                            </a>
                        </div>
                    `;
                }
            }

            const catatanHtml = item.catatan && String(item.catatan).trim() !== ''
                ? `<p><strong>Catatan / NB:</strong> <span class="note-tag"><i class="fas fa-sticky-note"></i> ${escHtml(item.catatan)}</span></p>`
                : '';

            resultDiv.innerHTML = `
                <div class="stat-card" style="max-width: 500px; margin: 0 auto; border-left: 4px solid var(--primary);">
                    <div class="stat-body" style="flex-direction: column; align-items: center; text-align: center;">
                        ${imageHtml}
                        <div class="stat-info" style="width: 100%;">
                            <span class="stat-title asset-code">${escHtml(item.kodeBarang)}</span>
                            <h3 class="stat-value" style="font-size: 24px;">${escHtml(item.namaBarang)}</h3>
                            <div style="margin-top: 10px;">
                                <span class="badge badge-${badgeClass}">${escHtml(item.kondisi)}</span>
                                <span class="badge badge-info">${escHtml(item.lokasi)}</span>
                            </div>
                            <div style="margin-top: 10px;">
                                <span id="scanAutoLogStatus" class="badge badge-info">Mencatat scan ke riwayat...</span>
                            </div>
                        </div>
                    </div>
                    <div style="margin-top: 20px; padding-top: 20px; border-top: 1px solid var(--border-color);">
                        <p><strong>Pengadaan:</strong> ${escHtml(item.tahun || '-')} ${escHtml(item.bulan || '')}</p>
                        <p><strong>Kategori:</strong> ${escHtml(item.kategori)}</p>
                        <p><strong>Jumlah:</strong> ${escHtml(item.jumlah)}</p>
                        ${catatanHtml}
                        <p><strong>Update Terakhir:</strong> ${escHtml(formatDateID(item.updatedDate))}</p>

                        <div class="scan-opname-box">
                            <div style="font-size: 12px; font-weight: 700; color: var(--dark); margin-bottom: 8px;">
                                <i class="fas fa-clipboard-check" style="color: var(--accent-text);"></i> Catat Stock Opname / Cek Kondisi
                            </div>
                            <div style="display: flex; gap: 8px; flex-wrap: wrap;">
                                <select id="scanOpnameKondisi" class="form-control" style="flex: 1; min-width: 120px; padding: 8px 10px; font-size: 13px;">
                                    <option value="Baik" ${item.kondisi === 'Baik' ? 'selected' : ''}>Kondisi: Baik</option>
                                    <option value="Rusak" ${item.kondisi === 'Rusak' ? 'selected' : ''}>Kondisi: Rusak</option>
                                    <option value="Hilang" ${item.kondisi === 'Hilang' ? 'selected' : ''}>Kondisi: Hilang</option>
                                </select>
                                <input type="text" id="scanOpnameCatatan" class="form-control" placeholder="Catatan hasil cek..." style="flex: 2; min-width: 160px; padding: 8px 10px; font-size: 13px;">
                            </div>
                            <button type="button" class="btn btn-primary btn-sm" style="margin-top: 8px; width: 100%;" onclick="submitStockOpnameNote('${escHtml(item.kodeBarang)}', '${escHtml(metode)}')">
                                <i class="fas fa-save"></i> Simpan Catatan Stock Opname
                            </button>
                        </div>

                        <div style="margin-top: 16px; display: flex; gap: 10px; justify-content: center; flex-wrap: wrap;">
                            <button type="button" class="btn btn-primary btn-sm" onclick="triggerQuickPhotoUpload('${escHtml(item.id)}')">
                                <i class="fas fa-camera" aria-hidden="true"></i> Foto Cepat
                            </button>
                            <button type="button" class="btn btn-secondary btn-sm" onclick="editInventaris('${escHtml(item.id)}')">
                                <i class="fas fa-edit" aria-hidden="true"></i> Edit Detail Barang
                            </button>
                            <button type="button" class="btn btn-secondary btn-sm" onclick="viewQR('${escHtml(item.id)}')">
                                <i class="fas fa-qrcode" aria-hidden="true"></i> Lihat Label QR
                            </button>
                        </div>
                    </div>
                </div>
            `;
            showToast('Barang ditemukan!', 'success');
            recordScanEvent(item.kodeBarang, metode, '', '');
        } else {
            resultDiv.innerHTML = `
                <div style="text-align: center; padding: 30px; color: var(--gray);">
                    <i class="fas fa-search" style="font-size: 40px; margin-bottom: 10px; opacity: 0.5;"></i>
                    <p>Barang tidak ditemukan</p>
                    <small>Kode: "${escHtml(code)}"</small>
                </div>
            `;
            showToast('Barang tidak ditemukan', 'error');
        }
    }

    // ==========================================
    // 11. TEMPLATE STIKER QR OTOMATIS
    // ==========================================

    const ALLOWED_STICKER_FONTS = [
        'Plus Jakarta Sans',
        'Poppins',
        'Nunito',
        'Montserrat',
        'JetBrains Mono',
        'Arial'
    ];

    const DEFAULT_TPL_STATE = {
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

    let tplDraft = null;
    let tplInitialized = false;
    let tplDragBound = false;
    const tplSelectedIds = new Set();
    let stickerMeasureCtx = null;

    function getStickerMeasureCtx() {
        if (!stickerMeasureCtx) {
            const c = document.createElement('canvas');
            stickerMeasureCtx = c.getContext('2d');
        }
        return stickerMeasureCtx;
    }

    function resolveStickerFontFamily(tpl, cfg) {
        const specific = cfg && cfg.fontFamily && cfg.fontFamily !== 'inherit' ? cfg.fontFamily : '';
        const candidate = specific || (tpl && tpl.fontFamily) || DEFAULT_TPL_STATE.fontFamily;
        return ALLOWED_STICKER_FONTS.includes(candidate) ? candidate : 'Plus Jakarta Sans';
    }

    function resolveStickerFontStack(familyName) {
        if (familyName === 'JetBrains Mono') return '"JetBrains Mono", ui-monospace, monospace';
        return `"${familyName}", "Plus Jakarta Sans", Arial, sans-serif`;
    }

    function fitStickerFontPx(text, basePx, familyName, fontWeight, maxPxWidth) {
        const str = String(text || '').trim();
        if (!str || !maxPxWidth || maxPxWidth <= 0) return basePx;
        const ctx = getStickerMeasureCtx();
        if (!ctx) return basePx;
        ctx.font = `${fontWeight} ${basePx}px ${resolveStickerFontStack(familyName)}`;
        const measured = ctx.measureText(str).width;
        if (measured <= maxPxWidth) return basePx;
        const shrunk = basePx * (maxPxWidth / measured) * 0.96;
        return Math.max(6, Math.round(shrunk * 10) / 10);
    }

    function cloneTpl(src) {
        const s = src && typeof src === 'object' ? src : {};
        return {
            imageUrl: String(s.imageUrl || ''),
            aspectRatio: Number(s.aspectRatio) || DEFAULT_TPL_STATE.aspectRatio,
            fontFamily: ALLOWED_STICKER_FONTS.includes(s.fontFamily) ? s.fontFamily : DEFAULT_TPL_STATE.fontFamily,
            textHalo: s.textHalo !== undefined ? Boolean(s.textHalo) : DEFAULT_TPL_STATE.textHalo,
            qr: Object.assign({}, DEFAULT_TPL_STATE.qr, s.qr || {}),
            kode: Object.assign({}, DEFAULT_TPL_STATE.kode, s.kode || {}),
            nama: Object.assign({}, DEFAULT_TPL_STATE.nama, s.nama || {}),
            lokasi: Object.assign({}, DEFAULT_TPL_STATE.lokasi, s.lokasi || {}),
            grid: Object.assign({}, DEFAULT_TPL_STATE.grid, s.grid || {})
        };
    }

    function getActiveStickerTemplate(useDraft) {
        if (useDraft && tplDraft) return tplDraft;
        if (globalData.stickerTemplate && Object.keys(globalData.stickerTemplate).length > 0) {
            return cloneTpl(globalData.stickerTemplate);
        }
        return cloneTpl(DEFAULT_TPL_STATE);
    }

    function initTemplatePage() {
        const saved = getActiveStickerTemplate(false);
        if (!tplDraft) tplDraft = cloneTpl(saved);
        else if (!tplInitialized) tplDraft = cloneTpl(saved);

        const items = globalData.inventaris || [];
        if (!tplInitialized && items.length > 0) {
            tplSelectedIds.clear();
            getFilteredTemplateItems().forEach(i => tplSelectedIds.add(String(i.id)));
            tplInitialized = true;
        } else if (tplInitialized) {
            const validIds = new Set(items.map(i => String(i.id)));
            for (const id of [...tplSelectedIds]) {
                if (!validIds.has(id)) tplSelectedIds.delete(id);
            }
        }

        initStickerStageDrag();
        syncTplInputsFromDraft();
        populateTemplateItemPicker();
        renderStickerPreviewStage();
        renderTemplateItemPicker();
        if (document.fonts && document.fonts.ready) {
            document.fonts.ready.then(() => {
                if (!document.getElementById('templatePage').classList.contains('hidden')) {
                    renderStickerPreviewStage();
                }
            }).catch(() => {});
        }
    }

    function syncTplInputsFromDraft() {
        const t = tplDraft || cloneTpl(DEFAULT_TPL_STATE);
        const setVal = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
        const setChk = (id, v) => { const el = document.getElementById(id); if (el) el.checked = Boolean(v); };
        const setTxt = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };

        setVal('tpl_font_family', t.fontFamily || 'Plus Jakarta Sans');
        setVal('tpl_kode_font', t.kode.fontFamily || 'inherit');
        setChk('tpl_text_halo', t.textHalo);

        setChk('tpl_qr_bg', t.qr.bgWhite);
        setChk('tpl_qr_rounded', t.qr.rounded);
        setVal('tpl_qr_x', t.qr.x);
        setVal('tpl_qr_y', t.qr.y);
        setVal('tpl_qr_size', t.qr.size);
        setTxt('val_tpl_qr_x', Math.round(t.qr.x) + '%');
        setTxt('val_tpl_qr_y', Math.round(t.qr.y) + '%');
        setTxt('val_tpl_qr_size', Math.round(t.qr.size) + '%');

        setChk('tpl_kode_show', t.kode.show);
        setVal('tpl_kode_weight', String(t.kode.fontWeight || 800));
        setVal('tpl_kode_color', t.kode.color);
        setVal('tpl_kode_x', t.kode.x);
        setVal('tpl_kode_y', t.kode.y);
        setVal('tpl_kode_size', t.kode.fontSize);
        setVal('tpl_kode_width', t.kode.maxWidth || 88);
        setTxt('val_tpl_kode_xy', `${Math.round(t.kode.x)},${Math.round(t.kode.y)}`);
        setTxt('val_tpl_kode_size', Math.round(t.kode.fontSize) + 'px');
        setTxt('val_tpl_kode_width', Math.round(t.kode.maxWidth || 88) + '%');

        setChk('tpl_nama_show', t.nama.show);
        setVal('tpl_nama_weight', String(t.nama.fontWeight || 600));
        setVal('tpl_nama_color', t.nama.color);
        setVal('tpl_nama_x', t.nama.x);
        setVal('tpl_nama_y', t.nama.y);
        setVal('tpl_nama_size', t.nama.fontSize);
        setVal('tpl_nama_width', t.nama.maxWidth || 88);
        setTxt('val_tpl_nama_xy', `${Math.round(t.nama.x)},${Math.round(t.nama.y)}`);
        setTxt('val_tpl_nama_size', Math.round(t.nama.fontSize) + 'px');
        setTxt('val_tpl_nama_width', Math.round(t.nama.maxWidth || 88) + '%');

        setChk('tpl_lokasi_show', t.lokasi.show);
        setVal('tpl_lokasi_weight', String(t.lokasi.fontWeight || 500));
        setVal('tpl_lokasi_color', t.lokasi.color);
        setVal('tpl_lokasi_x', t.lokasi.x);
        setVal('tpl_lokasi_y', t.lokasi.y);
        setVal('tpl_lokasi_size', t.lokasi.fontSize);
        setVal('tpl_lokasi_width', t.lokasi.maxWidth || 88);
        setTxt('val_tpl_lokasi_xy', `${Math.round(t.lokasi.x)},${Math.round(t.lokasi.y)}`);
        setTxt('val_tpl_lokasi_size', Math.round(t.lokasi.fontSize) + 'px');
        setTxt('val_tpl_lokasi_width', Math.round(t.lokasi.maxWidth || 88) + '%');

        setVal('tpl_grid_cols', String(t.grid.cols));
        setVal('tpl_grid_orient', t.grid.orientation);
        setChk('tpl_grid_border', t.grid.cutBorder);
        setVal('tpl_grid_gap', String(t.grid.gapMm));

        const statusEl = document.getElementById('tplImageStatus');
        const removeBtn = document.getElementById('btnRemoveTplImage');
        if (statusEl) {
            statusEl.textContent = t.imageUrl
                ? 'Template aktif: ' + t.imageUrl.split('/').pop()
                : 'Belum ada gambar kustom (memakai latar bawaan).';
        }
        if (removeBtn) removeBtn.style.display = t.imageUrl ? 'inline-flex' : 'none';
        if (window.PPMControls) window.PPMControls.syncAll();
    }

    function onTplControlChange() {
        if (!tplDraft) tplDraft = cloneTpl(DEFAULT_TPL_STATE);
        const num = (id, fb) => {
            const el = document.getElementById(id);
            const v = el ? parseFloat(el.value) : fb;
            return Number.isFinite(v) ? v : fb;
        };
        const chk = (id) => Boolean(document.getElementById(id) && document.getElementById(id).checked);
        const val = (id, fb) => (document.getElementById(id) ? document.getElementById(id).value : fb);

        tplDraft.fontFamily = val('tpl_font_family', 'Plus Jakarta Sans');
        tplDraft.textHalo = chk('tpl_text_halo');

        tplDraft.qr.bgWhite = chk('tpl_qr_bg');
        tplDraft.qr.rounded = chk('tpl_qr_rounded');
        tplDraft.qr.x = num('tpl_qr_x', 50);
        tplDraft.qr.y = num('tpl_qr_y', 42);
        tplDraft.qr.size = num('tpl_qr_size', 52);

        tplDraft.kode.show = chk('tpl_kode_show');
        tplDraft.kode.fontFamily = val('tpl_kode_font', 'inherit');
        tplDraft.kode.fontWeight = parseInt(val('tpl_kode_weight', '800'), 10) || 800;
        tplDraft.kode.color = val('tpl_kode_color', '#1e3a8a');
        tplDraft.kode.x = num('tpl_kode_x', 50);
        tplDraft.kode.y = num('tpl_kode_y', 74);
        tplDraft.kode.fontSize = num('tpl_kode_size', 16);
        tplDraft.kode.maxWidth = num('tpl_kode_width', 88);

        tplDraft.nama.show = chk('tpl_nama_show');
        tplDraft.nama.fontWeight = parseInt(val('tpl_nama_weight', '600'), 10) || 600;
        tplDraft.nama.color = val('tpl_nama_color', '#0f172a');
        tplDraft.nama.x = num('tpl_nama_x', 50);
        tplDraft.nama.y = num('tpl_nama_y', 84);
        tplDraft.nama.fontSize = num('tpl_nama_size', 12);
        tplDraft.nama.maxWidth = num('tpl_nama_width', 88);

        tplDraft.lokasi.show = chk('tpl_lokasi_show');
        tplDraft.lokasi.fontWeight = parseInt(val('tpl_lokasi_weight', '500'), 10) || 500;
        tplDraft.lokasi.color = val('tpl_lokasi_color', '#475569');
        tplDraft.lokasi.x = num('tpl_lokasi_x', 50);
        tplDraft.lokasi.y = num('tpl_lokasi_y', 92);
        tplDraft.lokasi.fontSize = num('tpl_lokasi_size', 10);
        tplDraft.lokasi.maxWidth = num('tpl_lokasi_width', 88);

        tplDraft.grid.cols = parseInt(val('tpl_grid_cols', '4'), 10) || 4;
        tplDraft.grid.orientation = val('tpl_grid_orient', 'portrait') === 'landscape' ? 'landscape' : 'portrait';
        tplDraft.grid.cutBorder = chk('tpl_grid_border');
        tplDraft.grid.gapMm = Math.max(0, Math.min(20, num('tpl_grid_gap', 4)));

        syncTplInputsFromDraft();
        renderStickerPreviewStage();
    }

    function handleTemplateUpload(input) {
        const file = input.files && input.files[0];
        if (!file) return;
        if (file.size > 5 * 1024 * 1024) {
            showToast('Ukuran gambar template maksimal 5MB', 'warning');
            input.value = '';
            return;
        }
        const reader = new FileReader();
        reader.onload = function(ev) {
            const rawData = String(ev.target.result || '');
            const probeImg = new Image();
            probeImg.onload = async function() {
                const ratio = probeImg.naturalWidth > 0
                    ? Math.round((probeImg.naturalHeight / probeImg.naturalWidth) * 1000) / 1000
                    : 0.75;
                const base64 = rawData.includes(',') ? rawData.split(',')[1] : rawData;
                showToast('Mengupload gambar template...', 'info');
                try {
                    const res = await apiRequest('/api/upload', {
                        method: 'POST',
                        body: { base64, filename: file.name || 'template.png', type: file.type, category: 'template' }
                    });
                    input.value = '';
                    if (res && res.success) {
                        if (!tplDraft) tplDraft = cloneTpl(DEFAULT_TPL_STATE);
                        tplDraft.imageUrl = res.url;
                        tplDraft.aspectRatio = ratio;
                        syncTplInputsFromDraft();
                        renderStickerPreviewStage();
                        showToast('Gambar template terpasang! Geser posisi QR lalu klik Simpan.', 'success');
                    } else {
                        showToast((res && res.message) || 'Gagal upload template', 'error');
                    }
                } catch (err) {
                    input.value = '';
                    showToast('Gagal upload template: ' + err.message, 'error');
                }
            };
            probeImg.onerror = function() {
                input.value = '';
                showToast('File gambar tidak valid', 'error');
            };
            probeImg.src = rawData;
        };
        reader.readAsDataURL(file);
    }

    function clearTemplateImage() {
        if (!tplDraft) tplDraft = cloneTpl(DEFAULT_TPL_STATE);
        tplDraft.imageUrl = '';
        tplDraft.aspectRatio = 0.75;
        syncTplInputsFromDraft();
        renderStickerPreviewStage();
        showToast('Gambar template dihapus (pakai latar bawaan)', 'info');
    }

    async function saveStickerTemplate() {
        if (!tplDraft) tplDraft = cloneTpl(DEFAULT_TPL_STATE);
        try {
            const res = await apiRequest('/api/sticker-template', {
                method: 'PUT',
                body: tplDraft
            });
            if (res && res.success) {
                globalData.stickerTemplate = res.data;
                tplDraft = cloneTpl(res.data);
                syncTplInputsFromDraft();
                showToast(res.message, 'success');
            } else {
                showToast((res && res.message) || 'Gagal menyimpan preset template', 'error');
            }
        } catch (err) {
            showToast('Gagal menyimpan template: ' + err.message, 'error');
        }
    }

    function resetStickerTemplate() {
        const keepUrl = tplDraft ? tplDraft.imageUrl : '';
        const keepRatio = tplDraft ? tplDraft.aspectRatio : 0.75;
        tplDraft = cloneTpl(DEFAULT_TPL_STATE);
        tplDraft.imageUrl = keepUrl;
        tplDraft.aspectRatio = keepRatio;
        syncTplInputsFromDraft();
        renderStickerPreviewStage();
        showToast('Posisi QR & label teks dikembalikan ke default', 'info');
    }

    function getPreviewSampleItem() {
        const items = globalData.inventaris || [];
        const sel = document.getElementById('tplPreviewItemSelect');
        if (sel && sel.value) {
            const found = items.find(i => String(i.id) === String(sel.value));
            if (found) return found;
        }
        return items[0] || { id: 1, kodeBarang: 'PND-001', namaBarang: 'Contoh Barang', lokasi: 'Kantor PPM' };
    }

    function renderStickerPreviewStage() {
        const stage = document.getElementById('stickerPreviewStage');
        if (!stage) return;
        const t = tplDraft || getActiveStickerTemplate(false);
        const item = getPreviewSampleItem();
        const qrSrc = escHtml(getQrImageSrc(item));

        const cssAspect = (1 / (Number(t.aspectRatio) || 0.75)).toFixed(4);
        stage.style.aspectRatio = cssAspect;

        const stageWidth = stage.clientWidth || 320;
        const scale = stageWidth / 320;

        const bgHtml = t.imageUrl
            ? `<img src="${escHtml(t.imageUrl)}" class="tpl-stage-bg" alt="Template">`
            : `<div class="tpl-stage-empty"><i class="fas fa-image" style="font-size:28px; margin-bottom:6px;"></i><span>Upload gambar template Anda<br>atau atur posisi di sini</span></div>`;

        const qrRadius = t.qr.rounded ? 'border-radius:10px;' : 'border-radius:0;';
        const qrBgStyle = t.qr.bgWhite ? `background:#ffffff; padding:5px; ${qrRadius} box-shadow:0 2px 6px rgba(0,0,0,0.08);` : qrRadius;
        const qrImgRadius = t.qr.rounded ? 'border-radius:6px;' : '';
        const qrHtml = `
            <div class="tpl-draggable tpl-qr-box" data-tpl-key="qr" style="left:${t.qr.x}%; top:${t.qr.y}%; width:${t.qr.size}%; ${qrBgStyle}">
                <img src="${qrSrc}" alt="QR" style="${qrImgRadius}">
            </div>`;

        const haloCls = t.textHalo ? ' tpl-text-halo' : '';
        const buildText = (key, cfg, text) => {
            if (!cfg.show) return '';
            const fam = resolveStickerFontFamily(t, cfg);
            const wt = cfg.fontWeight || 700;
            const maxW = Math.min(96, Math.max(20, Number(cfg.maxWidth) || 88));
            const basePx = Math.max(6, Math.round(cfg.fontSize * scale * 10) / 10);
            const fittedPx = fitStickerFontPx(text, basePx, fam, wt, (maxW / 100) * stageWidth);
            const tracking = key === 'kode' ? 'letter-spacing: 0.02em;' : '';
            return `<div class="tpl-draggable tpl-text-box${haloCls}" data-tpl-key="${key}" style="left:${cfg.x}%; top:${cfg.y}%; max-width:${maxW}%; font-family:${escHtml(resolveStickerFontStack(fam))}; font-weight:${wt}; font-size:${fittedPx}px; color:${escHtml(cfg.color)}; ${tracking}">${escHtml(text)}</div>`;
        };

        stage.innerHTML = bgHtml + qrHtml
            + buildText('kode', t.kode, item.kodeBarang || '-')
            + buildText('nama', t.nama, item.namaBarang || '-')
            + buildText('lokasi', t.lokasi, item.lokasi || '-');
    }

    function initStickerStageDrag() {
        if (tplDragBound) return;
        const stage = document.getElementById('stickerPreviewStage');
        if (!stage) return;
        tplDragBound = true;

        let activeKey = null;
        let activeEl = null;

        stage.addEventListener('pointerdown', (e) => {
            const target = e.target.closest('.tpl-draggable[data-tpl-key]');
            if (!target || !tplDraft) return;
            activeKey = target.getAttribute('data-tpl-key');
            activeEl = target;
            activeEl.classList.add('dragging');
            if (activeEl.setPointerCapture) {
                try { activeEl.setPointerCapture(e.pointerId); } catch (_) {}
            }
            e.preventDefault();
        });

        window.addEventListener('pointermove', (e) => {
            if (!activeKey || !activeEl || !tplDraft) return;
            const rect = stage.getBoundingClientRect();
            if (rect.width <= 0 || rect.height <= 0) return;
            const x = Math.min(95, Math.max(5, Math.round(((e.clientX - rect.left) / rect.width) * 1000) / 10));
            const y = Math.min(95, Math.max(5, Math.round(((e.clientY - rect.top) / rect.height) * 1000) / 10));
            tplDraft[activeKey].x = x;
            tplDraft[activeKey].y = y;
            activeEl.style.left = x + '%';
            activeEl.style.top = y + '%';
            syncTplInputsFromDraft();
        });

        const endDrag = () => {
            if (activeEl) activeEl.classList.remove('dragging');
            activeKey = null;
            activeEl = null;
        };
        window.addEventListener('pointerup', endDrag);
        window.addEventListener('pointercancel', endDrag);
    }

    function populateTemplateItemPicker() {
        const data = globalData.inventaris || [];
        const divSel = document.getElementById('tplFilterDivisi');
        const katSel = document.getElementById('tplFilterKat');
        const lokSel = document.getElementById('tplFilterLok');
        const prevSel = document.getElementById('tplPreviewItemSelect');

        if (divSel) {
            const cur = divSel.value || 'all';
            divSel.innerHTML = buildDivisiOptionsHtml(data);
            const hasCur = Array.from(divSel.options).some(o => o.value === cur);
            divSel.value = hasCur ? cur : 'all';
        }
        if (katSel) {
            const cur = katSel.value || 'all';
            const kats = [...new Set(data.map(i => i.kategori).filter(Boolean))].sort((a, b) => a.localeCompare(b));
            katSel.innerHTML = '<option value="all">Semua Kategori</option>' + kats.map(k => `<option value="${escHtml(k)}">${escHtml(k)}</option>`).join('');
            katSel.value = kats.includes(cur) ? cur : 'all';
        }
        if (lokSel) {
            const cur = lokSel.value || 'all';
            const loks = getMergedLokasiOptions(data);
            lokSel.innerHTML = '<option value="all">Semua Lokasi</option>' + loks.map(l => `<option value="${escHtml(l)}">${escHtml(l)}</option>`).join('');
            lokSel.value = loks.includes(cur) ? cur : 'all';
        }
        if (prevSel) {
            const cur = prevSel.value;
            prevSel.innerHTML = data.map(i => `<option value="${escHtml(i.id)}">${escHtml(i.kodeBarang)} - ${escHtml(i.namaBarang)}</option>`).join('');
            if (cur && data.some(i => String(i.id) === String(cur))) prevSel.value = cur;
        }
    }

    function getFilteredTemplateItems() {
        const data = globalData.inventaris || [];
        const div = document.getElementById('tplFilterDivisi') ? document.getElementById('tplFilterDivisi').value : 'all';
        const kat = document.getElementById('tplFilterKat') ? document.getElementById('tplFilterKat').value : 'all';
        const lok = document.getElementById('tplFilterLok') ? document.getElementById('tplFilterLok').value : 'all';
        const q = document.getElementById('tplSearchItem') ? document.getElementById('tplSearchItem').value.trim().toLowerCase() : '';
        return data.filter(i => {
            if (div !== 'all' && getItemDivisiCode(i) !== div) return false;
            if (kat !== 'all' && String(i.kategori) !== kat) return false;
            if (lok !== 'all' && String(i.lokasi) !== lok) return false;
            if (q && !`${i.kodeBarang} ${i.namaBarang} ${i.lokasi}`.toLowerCase().includes(q)) return false;
            return true;
        });
    }

    let _tplSearchTimer = null;
    function onTplFilterChange() {
        clearTimeout(_tplSearchTimer);
        _tplSearchTimer = setTimeout(() => {
            const filtered = getFilteredTemplateItems();
            tplSelectedIds.clear();
            filtered.forEach(i => tplSelectedIds.add(String(i.id)));
            const prevSel = document.getElementById('tplPreviewItemSelect');
            if (prevSel && filtered.length > 0) {
                const curVal = String(prevSel.value || '');
                if (!filtered.some(i => String(i.id) === curVal)) {
                    prevSel.value = String(filtered[0].id);
                    renderStickerPreviewStage();
                }
            }
            renderTemplateItemPicker();
        }, 220);
    }

    function renderTemplateItemPicker() {
        const listEl = document.getElementById('tplPickerList');
        if (!listEl) return;
        const items = getFilteredTemplateItems();
        if (items.length === 0) {
            listEl.innerHTML = '<div style="padding: 20px; text-align: center; color: #94a3b8; font-size: 13px;">Tidak ada barang yang cocok dengan filter</div>';
            updateTplSelectedCounts();
            return;
        }
        listEl.innerHTML = items.map(item => {
            const checked = tplSelectedIds.has(String(item.id)) ? 'checked' : '';
            return `
                <label class="tpl-picker-item">
                    <input type="checkbox" ${checked} onchange="toggleTemplateItem('${escHtml(item.id)}', this.checked)">
                    <span class="asset-code" style="font-weight: 700; color: var(--accent-text); min-width: 78px;">${escHtml(item.kodeBarang)}</span>
                    <span style="flex: 1; font-weight: 600; color: var(--dark);">${escHtml(item.namaBarang)}</span>
                    <span style="font-size: 11px; color: var(--gray);">${escHtml(item.lokasi || '-')}</span>
                </label>
            `;
        }).join('');
        updateTplSelectedCounts();
    }

    function toggleTemplateItem(id, checked) {
        const key = String(id);
        if (checked) tplSelectedIds.add(key);
        else tplSelectedIds.delete(key);
        updateTplSelectedCounts();
    }

    function toggleAllTemplateItems(selectAll) {
        tplSelectedIds.clear();
        if (selectAll) {
            getFilteredTemplateItems().forEach(i => tplSelectedIds.add(String(i.id)));
        }
        renderTemplateItemPicker();
    }

    function updateTplSelectedCounts() {
        const count = tplSelectedIds.size;
        const filteredCount = getFilteredTemplateItems().length;
        const badge = document.getElementById('tplSelectedBadge');
        const btnCnt = document.getElementById('tplSelectedCountBtn');
        if (badge) badge.textContent = `${count} dipilih (dari ${filteredCount} tampil)`;
        if (btnCnt) btnCnt.textContent = String(count);
    }

    function printSelectedTemplatedStickers() {
        const filtered = getFilteredTemplateItems();
        const items = filtered.filter(i => tplSelectedIds.has(String(i.id)));
        const fallbackItems = items.length > 0
            ? items
            : (globalData.inventaris || []).filter(i => tplSelectedIds.has(String(i.id)));
        if (fallbackItems.length === 0) {
            showToast('Pilih minimal 1 barang untuk dicetak!', 'warning');
            return;
        }
        const div = document.getElementById('tplFilterDivisi') ? document.getElementById('tplFilterDivisi').value : 'all';
        const kat = document.getElementById('tplFilterKat') ? document.getElementById('tplFilterKat').value : 'all';
        const lok = document.getElementById('tplFilterLok') ? document.getElementById('tplFilterLok').value : 'all';
        const q = document.getElementById('tplSearchItem') ? document.getElementById('tplSearchItem').value.trim() : '';
        const parts = [];
        if (div !== 'all') parts.push(formatDivisiLabel(div));
        if (kat !== 'all') parts.push(kat);
        if (lok !== 'all') parts.push(lok);
        if (q) parts.push(`"${q}"`);
        const scopeLabel = (items.length === filtered.length && parts.length > 0)
            ? ('Filter: ' + parts.join(' · '))
            : `${fallbackItems.length} Barang Terpilih`;
        printTemplatedStickers(fallbackItems, true, scopeLabel);
    }

    function printTemplatedStickers(items, useDraft, scopeLabel) {
        if (!items || items.length === 0) {
            showToast('Tidak ada data barang untuk dicetak QR-nya', 'warning');
            return;
        }
        const tpl = getActiveStickerTemplate(useDraft);
        const cols = Math.max(1, Math.min(6, Number(tpl.grid.cols) || 4));
        const orient = tpl.grid.orientation === 'landscape' ? 'landscape' : 'portrait';
        const gapMm = Math.max(0, Math.min(20, Number(tpl.grid.gapMm) || 4));
        const pageWidthPx = orient === 'landscape' ? 1040 : 718;
        const gapPx = gapMm * 3.78;
        const cardWidthPx = (pageWidthPx - gapPx * (cols - 1)) / cols;
        const scale = cardWidthPx / 320;
        const aspectCss = (1 / (Number(tpl.aspectRatio) || 0.75)).toFixed(4);
        const safeColor = (c, fb) => (/^#[0-9a-fA-F]{6}$/.test(String(c || '')) ? c : fb);
        const borderCss = tpl.grid.cutBorder ? 'border: 1px dashed #94a3b8;' : 'border: 1px solid #e2e8f0;';
        const instansi = (globalData.config && globalData.config.nama_sekolah) ? globalData.config.nama_sekolah : 'INVENTARIS PPM BKI';

        const cardsHtml = items.map(item => {
            const qrSrc = escHtml(getQrImageSrc(item));
            const bgImg = tpl.imageUrl
                ? `<img src="${escHtml(tpl.imageUrl)}" class="tpl-bg" alt="">`
                : `<div class="tpl-default-hdr">${escHtml(instansi)}</div>`;
            const qrRadiusCss = tpl.qr.rounded ? 'border-radius:8px;' : 'border-radius:0;';
            const qrBg = tpl.qr.bgWhite ? `background:#fff; padding:4px; ${qrRadiusCss}` : qrRadiusCss;
            const qrImgRadiusCss = tpl.qr.rounded ? 'border-radius:4px;' : '';
            const haloCls = tpl.textHalo ? ' tpl-ov-halo' : '';
            const txtEl = (key, cfg, text, fbColor) => {
                if (!cfg.show) return '';
                const fam = resolveStickerFontFamily(tpl, cfg);
                const wt = cfg.fontWeight || 700;
                const maxW = Math.min(96, Math.max(20, Number(cfg.maxWidth) || 88));
                const baseFs = Math.max(5.5, Math.round(cfg.fontSize * scale * 10) / 10);
                const fs = fitStickerFontPx(text, baseFs, fam, wt, (maxW / 100) * cardWidthPx);
                const tracking = key === 'kode' ? 'letter-spacing:0.02em;' : '';
                return `<div class="tpl-ov-txt${haloCls}" style="left:${cfg.x}%; top:${cfg.y}%; max-width:${maxW}%; font-family:${escHtml(resolveStickerFontStack(fam))}; font-weight:${wt}; font-size:${fs}px; color:${safeColor(cfg.color, fbColor)}; ${tracking}">${escHtml(text)}</div>`;
            };
            return `
                <div class="tpl-card">
                    ${bgImg}
                    <div class="tpl-ov-qr" style="left:${tpl.qr.x}%; top:${tpl.qr.y}%; width:${tpl.qr.size}%; ${qrBg}">
                        <img src="${qrSrc}" alt="QR ${escHtml(item.kodeBarang)}" style="${qrImgRadiusCss}">
                    </div>
                    ${txtEl('kode', tpl.kode, item.kodeBarang || '-', '#1e3a8a')}
                    ${txtEl('nama', tpl.nama, item.namaBarang || '-', '#0f172a')}
                    ${txtEl('lokasi', tpl.lokasi, item.lokasi || '-', '#475569')}
                </div>
            `;
        }).join('');

        const win = window.open('', '_blank');
        if (!win) {
            showToast('Pop-up diblokir browser. Izinkan pop-up untuk mencetak label QR.', 'warning');
            return;
        }
        const fontCssHref = `${window.location.origin}/vendor/fonts/sticker-fonts.css`;
        const hOpen = '<ht' + 'ml><he' + 'ad><meta charset="UTF-8"><tit' + 'le>Cetak Template Stiker QR - ' + escHtml(instansi) + '</tit' + 'le><link rel="stylesheet" href="' + escHtml(fontCssHref) + '"><st' + 'yle>';
        const hMid = '</st' + 'yle></he' + 'ad><bo' + 'dy>';
        const hClose = '</bo' + 'dy></ht' + 'ml>';
        const tplMaxWidthMm = orient === 'landscape' ? '277mm' : '190mm';
        win.document.write(
            '<!DOC' + 'TYPE html>' + hOpen + `
    @page { size: A4 ${orient}; margin: 10mm; }
    * { box-sizing: border-box; font-family: "Plus Jakarta Sans", Arial, sans-serif; }
    body { margin: 0; padding: 12px; background: #f8fafc; color: #0f172a; }
    .toolbar { display: flex; justify-content: space-between; align-items: center; background: #1e3a8a; color: #fff; padding: 12px 18px; border-radius: 10px; max-width: ${tplMaxWidthMm}; margin: 0 auto 16px; }
    .toolbar button { background: #fff; color: #1e3a8a; border: none; padding: 8px 16px; border-radius: 6px; font-weight: 700; cursor: pointer; }
    .grid { display: grid; grid-template-columns: repeat(${cols}, minmax(0, 1fr)); gap: ${gapMm}mm; width: 100%; max-width: ${tplMaxWidthMm}; margin: 0 auto; }
    .tpl-card { position: relative; min-width: 0; width: 100%; aspect-ratio: ${aspectCss}; background: #fff; ${borderCss} border-radius: 4px; overflow: hidden; page-break-inside: avoid; break-inside: avoid; }
    .tpl-bg { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: fill; }
    .tpl-default-hdr { position: absolute; top: 6px; left: 6px; right: 6px; text-align: center; font-size: 8px; font-weight: 800; color: #1e3a8a; border-bottom: 1px solid #cbd5e1; padding-bottom: 3px; text-transform: uppercase; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .tpl-ov-qr { position: absolute; transform: translate(-50%, -50%); aspect-ratio: 1 / 1; }
    .tpl-ov-qr img { width: 100%; height: 100%; display: block; image-rendering: pixelated; }
    .tpl-ov-txt { position: absolute; transform: translate(-50%, -50%); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; text-align: center; line-height: 1.2; font-variant-numeric: tabular-nums; }
    .tpl-ov-halo { text-shadow: 0 0 3px rgba(255,255,255,0.96), -1px -1px 0 rgba(255,255,255,0.92), 1px -1px 0 rgba(255,255,255,0.92), -1px 1px 0 rgba(255,255,255,0.92), 1px 1px 0 rgba(255,255,255,0.92); }
    @media print {
      body { background: #fff; padding: 0; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
      .toolbar { display: none; }
      .grid { max-width: none; margin: 0; }
    }
` + hMid + `
  <div class="toolbar">
    <div><strong>Siap Cetak: ${items.length} Stiker QR Otomatis</strong> (${scopeLabel ? escHtml(scopeLabel) + ' · ' : ''}${cols} kolom · A4 ${orient})</div>
    <button onclick="window.print()">Cetak Sekarang / Save PDF</button>
  </div>
  <div class="grid">${cardsHtml}</div>
` + hClose
        );
        win.document.close();
    }

    function loadImageElement(src) {
        return new Promise((resolve, reject) => {
            const img = new Image();
            img.crossOrigin = 'anonymous';
            img.onload = () => resolve(img);
            img.onerror = () => reject(new Error('Gagal memuat gambar: ' + src));
            img.src = src;
        });
    }

    function downloadPreviewCompositePng() {
        return downloadCompositeStickerPng(getPreviewSampleItem(), true);
    }

    function downloadCompositeStickerPngById(id) {
        const item = (globalData.inventaris || []).find(i => String(i.id) === String(id));
        if (item) return downloadCompositeStickerPng(item, false);
    }

    async function downloadCompositeStickerPng(item, useDraft) {
        if (!item) return;
        const tpl = getActiveStickerTemplate(useDraft);
        showToast('Membuat stiker PNG resolusi penuh...', 'info');
        try {
            if (document.fonts && document.fonts.ready) {
                const neededFonts = [
                    `${tpl.kode.fontWeight || 800} 24px ${resolveStickerFontStack(resolveStickerFontFamily(tpl, tpl.kode))}`,
                    `${tpl.nama.fontWeight || 600} 20px ${resolveStickerFontStack(resolveStickerFontFamily(tpl, tpl.nama))}`,
                    `${tpl.lokasi.fontWeight || 500} 18px ${resolveStickerFontStack(resolveStickerFontFamily(tpl, tpl.lokasi))}`
                ];
                await Promise.all(neededFonts.map(f => document.fonts.load(f).catch(() => {})));
                await document.fonts.ready;
            }
            const qrImg = await loadImageElement(getQrImageSrc(item));
            const bgImg = tpl.imageUrl ? await loadImageElement(tpl.imageUrl) : null;

            const canvas = document.createElement('canvas');
            const w = bgImg ? bgImg.naturalWidth : 960;
            const h = bgImg ? bgImg.naturalHeight : Math.round(960 * (Number(tpl.aspectRatio) || 0.75));
            canvas.width = w;
            canvas.height = h;
            const ctx = canvas.getContext('2d');

            if (bgImg) {
                ctx.drawImage(bgImg, 0, 0, w, h);
            } else {
                ctx.fillStyle = '#ffffff';
                ctx.fillRect(0, 0, w, h);
                ctx.strokeStyle = '#334155';
                ctx.lineWidth = Math.max(4, Math.round(w * 0.008));
                ctx.setLineDash([14, 10]);
                ctx.strokeRect(10, 10, w - 20, h - 20);
                ctx.setLineDash([]);
            }

            const qrSize = (tpl.qr.size / 100) * w;
            const qrCenterX = (tpl.qr.x / 100) * w;
            const qrCenterY = (tpl.qr.y / 100) * h;
            const qrX = qrCenterX - qrSize / 2;
            const qrY = qrCenterY - qrSize / 2;
            const drawRoundedRect = (x, y, rw, rh, rad) => {
                const r = Math.min(rad, rw / 2, rh / 2);
                ctx.beginPath();
                ctx.moveTo(x + r, y);
                ctx.arcTo(x + rw, y, x + rw, y + rh, r);
                ctx.arcTo(x + rw, y + rh, x, y + rh, r);
                ctx.arcTo(x, y + rh, x, y, r);
                ctx.arcTo(x, y, x + rw, y, r);
                ctx.closePath();
            };
            if (tpl.qr.bgWhite) {
                const pad = Math.max(6, Math.round(w * 0.015));
                ctx.fillStyle = '#ffffff';
                if (tpl.qr.rounded) {
                    drawRoundedRect(qrX - pad, qrY - pad, qrSize + pad * 2, qrSize + pad * 2, Math.round(w * 0.025));
                    ctx.fill();
                } else {
                    ctx.fillRect(qrX - pad, qrY - pad, qrSize + pad * 2, qrSize + pad * 2);
                }
            }
            if (tpl.qr.rounded) {
                ctx.save();
                drawRoundedRect(qrX, qrY, qrSize, qrSize, Math.round(w * 0.014));
                ctx.clip();
                ctx.drawImage(qrImg, qrX, qrY, qrSize, qrSize);
                ctx.restore();
            } else {
                ctx.drawImage(qrImg, qrX, qrY, qrSize, qrSize);
            }

            const scale = w / 320;
            const drawLabel = (cfg, text) => {
                if (!cfg.show || !text) return;
                const fam = resolveStickerFontFamily(tpl, cfg);
                const wt = cfg.fontWeight || 700;
                const maxW = ((Math.min(96, Math.max(20, Number(cfg.maxWidth) || 88))) / 100) * w;
                const basePx = Math.round(cfg.fontSize * scale);
                const px = fitStickerFontPx(text, basePx, fam, wt, maxW);
                ctx.font = `${wt} ${px}px ${resolveStickerFontStack(fam)}`;
                ctx.textAlign = 'center';
                ctx.textBaseline = 'middle';
                const tx = (cfg.x / 100) * w;
                const ty = (cfg.y / 100) * h;
                if (tpl.textHalo) {
                    ctx.lineJoin = 'round';
                    ctx.miterLimit = 2;
                    ctx.lineWidth = Math.max(4, Math.round(px * 0.16));
                    ctx.strokeStyle = 'rgba(255, 255, 255, 0.94)';
                    ctx.strokeText(String(text), tx, ty, maxW);
                }
                ctx.fillStyle = /^#[0-9a-fA-F]{6}$/.test(cfg.color) ? cfg.color : '#0f172a';
                ctx.fillText(String(text), tx, ty, maxW);
            };
            drawLabel(tpl.kode, item.kodeBarang || '');
            drawLabel(tpl.nama, item.namaBarang || '');
            drawLabel(tpl.lokasi, item.lokasi || '');

            const link = document.createElement('a');
            link.href = canvas.toDataURL('image/png');
            link.download = `stiker_${item.kodeBarang || 'qr'}.png`;
            document.body.appendChild(link);
            link.click();
            document.body.removeChild(link);
            showToast('Stiker PNG berhasil diunduh!', 'success');
        } catch (err) {
            showToast('Gagal export stiker PNG: ' + err.message, 'error');
        }
    }

    // ==========================================
    // 12. UTILITIES
    // ==========================================

    const modalTriggerMap = {};

    function getModalFocusableElements(modalEl) {
        if (!modalEl) return [];
        const selector = 'button:not([disabled]), [href], input:not([type="hidden"]):not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
        return [...modalEl.querySelectorAll(selector)].filter(el => el.offsetParent !== null && !el.closest('.hidden'));
    }

    function openAccessibleModal(modalId, originEl) {
        const modal = document.getElementById(modalId);
        if (!modal) return;
        const trigger = originEl || document.activeElement;
        modalTriggerMap[modalId] = trigger;
        const content = modal.querySelector('.modal-content');
        if (content && trigger && typeof trigger.getBoundingClientRect === 'function') {
            const r = trigger.getBoundingClientRect();
            if (r.width > 0 || r.height > 0) {
                const cx = r.left + r.width / 2 - window.innerWidth / 2;
                const cy = r.top + r.height / 2 - window.innerHeight / 2;
                const clamp = (v, lim) => Math.max(-lim, Math.min(lim, Math.round(v)));
                content.style.setProperty('--ox', `${clamp(cx * 0.25, 110)}px`);
                content.style.setProperty('--oy', `${clamp(cy * 0.25, 90)}px`);
            } else {
                content.style.removeProperty('--ox');
                content.style.removeProperty('--oy');
            }
        }
        modal.classList.remove('is-closing');
        modal.classList.add('active');
        const app = document.getElementById('appContainer');
        if (app) app.inert = true;
        requestAnimationFrame(() => {
            const focusables = getModalFocusableElements(modal);
            const firstTarget = focusables.find(el => !el.classList.contains('modal-close')) || focusables[0];
            if (firstTarget && typeof firstTarget.focus === 'function') {
                firstTarget.focus();
            }
        });
    }

    function closeAccessibleModal(modalId) {
        const modal = document.getElementById(modalId);
        if (!modal || !modal.classList.contains('active')) return;
        const finishClose = () => {
            modal.classList.remove('active', 'is-closing');
            if (!document.querySelector('.modal.active')) {
                const app = document.getElementById('appContainer');
                if (app) app.inert = false;
            }
            const trigger = modalTriggerMap[modalId];
            delete modalTriggerMap[modalId];
            if (trigger && document.contains(trigger) && typeof trigger.focus === 'function') {
                trigger.focus();
            }
        };
        if (document.documentElement.dataset.animasi === 'kurang') {
            finishClose();
            return;
        }
        modal.classList.add('is-closing');
        setTimeout(finishClose, 155);
    }

    function closeModal() { closeAccessibleModal('inventarisModal'); }
    function closeQRModal() { closeAccessibleModal('qrModal'); }

    function showToast(message, type = 'info', opts = {}) {
        const container = document.getElementById('toastContainer');
        if (!container) return;
        const duration = Number(opts.duration) || 3500;
        const title = opts.title || '';
        const item = document.createElement('div');
        item.className = `toast-item ${type}`;
        item.style.setProperty('--toast-duration', `${duration}ms`);
        const iconCls = type === 'success' ? 'fa-check'
            : (type === 'error' ? 'fa-exclamation-triangle'
            : (type === 'warning' ? 'fa-bell' : 'fa-info'));
        item.innerHTML = `
            <span class="toast-icon-wrap"><i class="fas ${iconCls}" aria-hidden="true"></i></span>
            <div class="toast-content">
                ${title ? `<div class="toast-title">${escHtml(title)}</div>` : ''}
                <div class="toast-body">${escHtml(message)}</div>
            </div>
            <div class="toast-actions">
                ${opts.actionLabel ? `<button type="button" class="toast-action-btn">${escHtml(opts.actionLabel)}</button>` : ''}
                <button type="button" class="toast-close-btn" aria-label="Tutup notifikasi"><i class="fas fa-times" aria-hidden="true"></i></button>
            </div>
            <div class="toast-progress" aria-hidden="true"></div>
        `;
        let closeTimer = null;
        let remaining = duration;
        let startedAt = Date.now();
        const removeSlow = () => {
            if (item.classList.contains('is-closing')) return;
            item.classList.add('is-closing');
            setTimeout(() => item.remove(), 160);
        };
        const scheduleClose = (ms) => {
            clearTimeout(closeTimer);
            startedAt = Date.now();
            remaining = ms;
            closeTimer = setTimeout(removeSlow, ms);
        };
        item.addEventListener('mouseenter', () => {
            clearTimeout(closeTimer);
            remaining = Math.max(400, remaining - (Date.now() - startedAt));
        });
        item.addEventListener('mouseleave', () => scheduleClose(remaining));
        item.querySelector('.toast-close-btn').addEventListener('click', () => {
            clearTimeout(closeTimer);
            removeSlow();
        });
        if (opts.actionLabel && typeof opts.onAction === 'function') {
            item.querySelector('.toast-action-btn').addEventListener('click', () => {
                clearTimeout(closeTimer);
                item.remove();
                opts.onAction();
            });
        }
        container.appendChild(item);
        while (container.children.length > 4) {
            container.firstElementChild.remove();
        }
        scheduleClose(duration);
    }

    document.addEventListener('keydown', function(event) {
        if (document.querySelector('.swal2-container')) return;
        const activeModals = [...document.querySelectorAll('.modal.active')];
        if (activeModals.length === 0) return;
        const topModal = activeModals[activeModals.length - 1];
        if (event.key === 'Escape') {
            event.preventDefault();
            closeAccessibleModal(topModal.id);
            return;
        }
        if (event.key === 'Tab') {
            const focusables = getModalFocusableElements(topModal);
            if (focusables.length === 0) return;
            const first = focusables[0];
            const last = focusables[focusables.length - 1];
            if (event.shiftKey) {
                if (document.activeElement === first || !topModal.contains(document.activeElement)) {
                    event.preventDefault();
                    last.focus();
                }
            } else if (document.activeElement === last || !topModal.contains(document.activeElement)) {
                event.preventDefault();
                first.focus();
            }
        }
    });

    // ==========================================
    // COLOR SCHEME & GLASS TOGGLE + VIEW TRANSITIONS INK-BLEED (1:1 WEB ABSENSI)
    // ==========================================
    const gerakDikurangi = () => document.documentElement.dataset.animasi === 'kurang';

    // Efek tinta ganti tema & toggle glass: 60 bingkai rekaman shader ink-bleed (codemure, MIT) dipakai sebagai topeng.
    const TINTA = {
        tegak: { src: '/vendor/ink-bleed/tegak.webp', kolom: 10, baris: 6, lebar: 450, tinggi: 960, x: 392, y: 75 },
        datar: { src: '/vendor/ink-bleed/datar.webp', kolom: 6, baris: 10, lebar: 1640, tinggi: 940, x: 1560, y: 75 }
    };

    function siapkanTinta() {
        if (gerakDikurangi() || !document.startViewTransition || !CSS.supports('mask-image', 'none')) return null;
        const t = window.innerWidth > window.innerHeight ? TINTA.datar : TINTA.tegak;
        if (!t.muat) {
            t.muat = fetch(t.src).then((res) => {
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                return res.blob();
            }).then(async (blob) => {
                const url = URL.createObjectURL(blob);
                t.gambar = new Image();
                t.gambar.crossOrigin = 'anonymous';
                t.gambar.src = url;
                await t.gambar.decode();
                t.url = url;
            }).catch(() => { t.muat = null; });
        }
        return t.url ? t : null;
    }

    window.__tintaSiap = () => Boolean((window.innerWidth > window.innerHeight ? TINTA.datar : TINTA.tegak).url);

    function bingkaiTinta(t, tombol) {
        const tinggi = Math.max(window.innerHeight, parseFloat(getComputedStyle(document.documentElement, '::view-transition').height) || 0);
        const bilah = tinggi - window.innerHeight;
        const x = tombol.left + tombol.width / 2;
        const y = tombol.top + tombol.height / 2 + (bilah <= 80 ? bilah : 0);
        const skala = 1.02 * Math.max(x / t.x, (window.innerWidth - x) / (t.lebar - t.x), y / t.y, (tinggi - y) / (t.tinggi - t.y));
        const w = t.lebar * skala;
        const h = t.tinggi * skala;
        const n = t.kolom * t.baris;
        return Array.from({ length: n + 1 }, (_, i) => {
            const k = Math.min(i, n - 1);
            return {
                offset: i / n,
                easing: 'step-end',
                maskImage: `url("${t.url}")`,
                maskRepeat: 'no-repeat',
                maskSize: `${w * t.kolom}px ${h * t.baris}px`,
                maskPosition: `${x - t.x * skala - (k % t.kolom) * w}px ${y - t.y * skala - Math.floor(k / t.kolom) * h}px`
            };
        });
    }

    let _temaTujuan = null;
    let _temaTransisi = null;

    function getSystemColorScheme() {
        return 'light';
    }

    function getStoredColorScheme() {
        try {
            const val = localStorage.getItem('color-scheme');
            return (val === 'light' || val === 'dark') ? val : null;
        } catch (_) {
            return null;
        }
    }

    function refreshThemeCharts() {
        if (typeof updateChartFromFilter === 'function' && (categoryChart || inventoryChart)) {
            try { updateChartFromFilter(true); } catch (_) {}
        }
    }

    function gantiSerentak(ubah) {
        const root = document.documentElement;
        root.classList.add('ganti-tema');
        ubah(root);
        refreshThemeCharts();
        void root.offsetWidth;
        root.classList.remove('ganti-tema');
    }

    function syncThemeToggleIcon(effective) {
        const btn = document.getElementById('btnThemeToggle');
        if (!btn) return;
        const isDark = effective === 'dark';
        btn.dataset.iconMode = isDark ? 'sun' : 'moon';
        btn.setAttribute('aria-pressed', String(isDark));
        const sr = document.getElementById('themeToggleSrText');
        if (sr) sr.textContent = isDark ? 'Aktifkan mode terang' : 'Aktifkan mode gelap';
    }

    function applyColorSchemeState(scheme, opts) {
        const effective = (scheme === 'light' || scheme === 'dark') ? scheme : getSystemColorScheme();
        const deferIcon = Boolean(opts && opts.deferIcon);
        gantiSerentak((root) => {
            root.dataset.theme = effective;
            const meta = document.querySelector('meta[name="color-scheme"]');
            if (meta) meta.content = effective;
            if (!deferIcon) syncThemeToggleIcon(effective);
        });
    }

    function applyKacaState(aktif) {
        gantiSerentak((root) => {
            if (aktif) root.dataset.tampilan = 'kaca';
            else delete root.dataset.tampilan;
            document.querySelectorAll('.js-glass').forEach((s) => { s.checked = aktif; });
        });
        try {
            if (aktif) localStorage.setItem('inventaris-tampilan-kaca', '1');
            else localStorage.removeItem('inventaris-tampilan-kaca');
        } catch (_) {}
        requestAnimationFrame(() => updateMobileNavPill(false));
    }

    // Tinta merembes dari tombol tema (dipakai untuk ganti tema Dark/Light maupun toggle Tampilan Glass, persis Web Absensi)
    function gantiDenganTinta(ubah, saatSiap) {
        const root = document.documentElement;
        if (_temaTransisi) _temaTransisi.skipTransition();
        let siapDipanggil = false;
        const panggilSiap = () => {
            if (siapDipanggil || typeof saatSiap !== 'function') return;
            siapDipanggil = true;
            saatSiap();
        };
        const tinta = siapkanTinta();
        if (!tinta) {
            ubah();
            requestAnimationFrame(panggilSiap);
            return;
        }
        const btnEl = document.getElementById('btnThemeToggle');
        const tombol = (btnEl && btnEl.getClientRects().length)
            ? btnEl.getBoundingClientRect()
            : { left: window.innerWidth - 46, top: 12, width: 34, height: 34 };
        const transisi = document.startViewTransition(ubah);
        _temaTransisi = transisi;
        transisi.ready.then(() => {
            root.animate(bingkaiTinta(tinta, tombol), { duration: 1400, pseudoElement: '::view-transition-new(root)' });
            requestAnimationFrame(panggilSiap);
        }).catch(() => {
            panggilSiap();
        });
        transisi.finished.finally(() => {
            panggilSiap();
            if (_temaTransisi === transisi) _temaTransisi = null;
        }).catch(() => {});
    }

    function toggleColorScheme() {
        const currentRendered = (_temaTujuan || document.documentElement.dataset.theme) === 'dark' ? 'dark' : 'light';
        const target = currentRendered === 'dark' ? 'light' : 'dark';
        _temaTujuan = target;
        const sys = getSystemColorScheme();
        const nextStored = target !== sys ? target : null;
        try {
            if (nextStored) localStorage.setItem('color-scheme', nextStored);
            else localStorage.removeItem('color-scheme');
        } catch (_) {}
        gantiDenganTinta(
            () => applyColorSchemeState(nextStored, { deferIcon: true }),
            () => syncThemeToggleIcon(target)
        );
    }

    // Selama transisi tinta berjalan, ketukan ke <html> langsung menyelesaikan transisi lalu meneruskan kliknya
    document.addEventListener('click', async (e) => {
        if (!_temaTransisi || e.target !== document.documentElement) return;
        const transisi = _temaTransisi;
        transisi.skipTransition();
        await transisi.finished.catch(() => {});
        const el = document.elementFromPoint(e.clientX, e.clientY);
        if (!el) return;
        if (el.matches('input, textarea')) el.focus();
        el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window, detail: 1, clientX: e.clientX, clientY: e.clientY }));
    }, true);

    // Sync initial ARIA pressed state on script load
    applyColorSchemeState(getStoredColorScheme());

    window.addEventListener('storage', function(event) {
        if (event.key === 'color-scheme') {
            _temaTujuan = null;
            applyColorSchemeState(getStoredColorScheme());
        }
    });

    window.onclick = function(event) {
        if (event.target && event.target.classList && event.target.classList.contains('modal') && event.target.id) {
            closeAccessibleModal(event.target.id);
        }
    };
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initAppOnce);
    } else {
        initAppOnce();
    }
    window.addEventListener('load', initAppOnce);

    // ==========================================
    // 13. SETELAN TAMPILAN (GLASS, TEKS BESAR, ANIMASI) & FILTER LIPAT HP
    // ==========================================
    function initDisplayPrefs() {
        const root = document.documentElement;
        const syncSwitches = () => {
            const isGlass = root.dataset.tampilan === 'kaca';
            const isTeks = root.dataset.teks === 'besar';
            const isAnimOn = !gerakDikurangi();
            document.querySelectorAll('.js-glass').forEach((el) => { el.checked = isGlass; });
            document.querySelectorAll('.js-teks').forEach((el) => { el.checked = isTeks; });
            document.querySelectorAll('.js-animasi').forEach((el) => { el.checked = isAnimOn; });
        };
        syncSwitches();
        document.querySelectorAll('.js-glass').forEach((el) => {
            el.addEventListener('change', () => {
                const aktif = el.checked;
                gantiDenganTinta(() => applyKacaState(aktif));
            });
        });
        document.querySelectorAll('.js-teks').forEach((el) => {
            el.addEventListener('change', () => {
                if (el.checked) {
                    root.dataset.teks = 'besar';
                    try { localStorage.setItem('inventaris-teks-besar', '1'); } catch (_) {}
                } else {
                    delete root.dataset.teks;
                    try { localStorage.removeItem('inventaris-teks-besar'); } catch (_) {}
                }
                syncSwitches();
                requestAnimationFrame(() => updateMobileNavPill(false));
                refreshThemeCharts();
            });
        });
        document.querySelectorAll('.js-animasi').forEach((el) => {
            el.addEventListener('change', () => {
                const pilihan = el.checked ? 'penuh' : 'kurang';
                root.dataset.animasi = pilihan;
                try { localStorage.setItem('inventaris-animasi', pilihan); } catch (_) {}
                syncSwitches();
                siapkanTinta();
            });
        });
    }

    function pasangLipatFilterInventaris() {
        const bar = document.getElementById('inventarisFilter');
        if (!bar || bar.dataset.lipatReady) return;
        bar.dataset.lipatReady = '1';
        bar.classList.add('is-lipat');
        const tombol = document.createElement('button');
        tombol.type = 'button';
        tombol.className = 'lipat-tombol';
        tombol.setAttribute('aria-controls', 'inventarisFilter');
        tombol.setAttribute('aria-expanded', 'false');
        tombol.innerHTML = '<i class="fas fa-sliders-h" aria-hidden="true"></i> <span>Filter</span> <i class="fas fa-chevron-down" aria-hidden="true"></i>';
        tombol.addEventListener('click', () => {
            const terbuka = !bar.classList.toggle('is-lipat');
            tombol.setAttribute('aria-expanded', String(terbuka));
        });
        bar.before(tombol);
        tulisRingkasFilterInventaris();
    }

    function tulisRingkasFilterInventaris() {
        const bar = document.getElementById('inventarisFilter');
        if (!bar) return;
        const tombol = bar.previousElementSibling;
        if (!tombol || !tombol.classList.contains('lipat-tombol')) return;
        const s = tableState.inventaris;
        const bagian = [];
        if (s.divisi && s.divisi !== 'all') bagian.push(s.divisi);
        if (s.kategori && s.kategori !== 'all') bagian.push(s.kategori);
        if (s.kondisi && s.kondisi !== 'all') bagian.push(s.kondisi);
        if (s.lokasi && s.lokasi !== 'all') bagian.push(s.lokasi);
        const label = tombol.querySelector('span');
        if (label) label.textContent = bagian.length ? `Filter: ${bagian.join(' • ')}` : 'Filter';
    }

    function clearSubTableSearch(type) {
        if (!tableState[type]) return;
        tableState[type].search = '';
        tableState[type].page = 1;
        const pageMap = { laporan: '#laporanPage', scanLogs: '#laporanPage', users: '#usersPage' };
        const scope = document.querySelector(pageMap[type] || 'body');
        if (scope) {
            scope.querySelectorAll('input.table-search').forEach((inp) => { inp.value = ''; });
        }
        if (type === 'laporan') renderLaporanTable();
        else if (type === 'scanLogs') renderScanLogsTable();
        else if (type === 'users') renderUsersTable();
    }

    // ==========================================
    // 14. GANTI PASSWORD MANDIRI
    // ==========================================
    function openChangePasswordModal(originEl) {
        const form = document.getElementById('changePasswordForm');
        if (form) form.reset();
        if (window.PPMControls && window.PPMControls.clearValidation) {
            window.PPMControls.clearValidation(form);
        }
        openAccessibleModal('changePasswordModal', originEl);
    }

    function closeChangePasswordModal() {
        closeAccessibleModal('changePasswordModal');
    }

    async function submitChangePassword() {
        const form = document.getElementById('changePasswordForm');
        if (form && !form.reportValidity()) return;
        const oldPassword = document.getElementById('cpOldPassword').value;
        const newPassword = document.getElementById('cpNewPassword').value;
        const confirmPassword = document.getElementById('cpConfirmPassword').value;
        if (newPassword !== confirmPassword) {
            showToast('Konfirmasi password baru tidak sama.', 'warning');
            return;
        }
        const btn = document.getElementById('btnSaveChangePassword');
        const orig = btn.innerHTML;
        btn.disabled = true;
        btn.innerHTML = '<span class="btn-spin-ring" aria-hidden="true"></span> Menyimpan...';
        try {
            const res = await apiRequest('/api/auth/change-password', {
                method: 'POST',
                body: { oldPassword, newPassword }
            });
            if (res && res.success) {
                showToast(res.message || 'Password berhasil diperbarui.', 'success');
                closeChangePasswordModal();
            } else {
                showToast((res && res.message) || 'Gagal mengganti password.', 'error');
            }
        } catch (err) {
            showToast('Gagal mengganti password: ' + err.message, 'error');
        } finally {
            btn.disabled = false;
            btn.innerHTML = orig;
        }
    }

    // ==========================================
    // 15. MASUKAN, KRITIK, SARAN & LAPOR BUG
    // ==========================================
    const WA_ALFARO_PHONE = '6285691127685';

    function updateMasukanNavBadge(count) {
        const n = Number(count) || 0;
        const badge = document.getElementById('menuConfigBadge');
        if (badge) {
            badge.textContent = String(n);
            badge.classList.toggle('hidden', n <= 0);
        }
        const summary = document.getElementById('masukanCountSummary');
        if (summary) summary.textContent = `${n} Baru`;
    }

    function openMasukanModal(originEl) {
        const form = document.getElementById('masukanForm');
        if (form) form.reset();
        selectMasukanKategori('Bug');
        if (window.PPMControls && window.PPMControls.clearValidation) {
            window.PPMControls.clearValidation(form);
        }
        updateMasukanWaLink();
        openAccessibleModal('masukanModal', originEl);
    }

    function closeMasukanModal() {
        closeAccessibleModal('masukanModal');
    }

    function selectMasukanKategori(kat) {
        const input = document.getElementById('masukanKategori');
        if (input) input.value = kat;
        document.querySelectorAll('#masukanCatTabs .masukan-cat-btn').forEach((btn) => {
            const active = btn.dataset.masukanKat === kat;
            btn.classList.toggle('active', active);
            btn.setAttribute('aria-selected', String(active));
        });
        updateMasukanWaLink();
    }

    function getMasukanMetaTeknis() {
        const page = _lastActivePage || 'dashboard';
        const theme = document.documentElement.dataset.theme || 'light';
        const glass = document.documentElement.dataset.tampilan === 'kaca' ? 'glass' : 'solid';
        return `v15 | page=${page} | ${window.innerWidth}x${window.innerHeight} | ${theme}/${glass}`;
    }

    function updateMasukanWaLink() {
        const link = document.getElementById('masukanWaAlfaro');
        if (!link) return;
        const kat = (document.getElementById('masukanKategori') && document.getElementById('masukanKategori').value) || 'Bug';
        const pesan = ((document.getElementById('masukanPesan') && document.getElementById('masukanPesan').value) || '').trim();
        const pengirim = (document.getElementById('masukanAnonim') && document.getElementById('masukanAnonim').checked)
            ? 'Anonim'
            : ((currentUser && currentUser.nama) || 'Pengguna');
        const text = `Assalamualaikum Alfaro, [${kat}] Web Inventaris PPM BKI\nDari: ${pengirim}\nInfo: ${getMasukanMetaTeknis()}\n\n${pesan || '(Tulis kendala atau saran di sini)'}`;
        link.href = `https://wa.me/${WA_ALFARO_PHONE}?text=${encodeURIComponent(text)}`;
    }

    const _masukanPesanEl = document.getElementById('masukanPesan');
    if (_masukanPesanEl) _masukanPesanEl.addEventListener('input', updateMasukanWaLink);
    const _masukanAnonEl = document.getElementById('masukanAnonim');
    if (_masukanAnonEl) _masukanAnonEl.addEventListener('change', updateMasukanWaLink);

    function fileToCompressedDataUrl(file) {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onerror = () => reject(new Error('Gagal membaca file gambar.'));
            reader.onload = () => {
                const img = new Image();
                img.onerror = () => resolve({ base64: String(reader.result || ''), mime: file.type || 'image/png' });
                img.onload = () => {
                    const maxDim = 1280;
                    let w = img.naturalWidth || img.width;
                    let h = img.naturalHeight || img.height;
                    if (w > maxDim || h > maxDim) {
                        const ratio = Math.min(maxDim / w, maxDim / h);
                        w = Math.round(w * ratio);
                        h = Math.round(h * ratio);
                    }
                    const canvas = document.createElement('canvas');
                    canvas.width = w;
                    canvas.height = h;
                    const ctx = canvas.getContext('2d');
                    ctx.drawImage(img, 0, 0, w, h);
                    const out = canvas.toDataURL('image/jpeg', 0.82);
                    resolve({ base64: out, mime: 'image/jpeg' });
                };
                img.src = String(reader.result || '');
            };
            reader.readAsDataURL(file);
        });
    }

    async function submitMasukanForm() {
        const form = document.getElementById('masukanForm');
        if (form && !form.reportValidity()) return;
        const kategori = document.getElementById('masukanKategori').value || 'Bug';
        const pesan = document.getElementById('masukanPesan').value.trim();
        const anonim = Boolean(document.getElementById('masukanAnonim').checked);
        const fileInp = document.getElementById('masukanFoto');
        const btn = document.getElementById('btnSubmitMasukan');
        const orig = btn.innerHTML;
        btn.disabled = true;
        btn.innerHTML = '<span class="btn-spin-ring" aria-hidden="true"></span> Mengirim...';
        try {
            let buktiBase64 = '';
            let buktiMime = '';
            if (fileInp && fileInp.files && fileInp.files[0]) {
                const compressed = await fileToCompressedDataUrl(fileInp.files[0]);
                buktiBase64 = compressed.base64;
                buktiMime = compressed.mime;
            }
            const res = await apiRequest('/api/masukan', {
                method: 'POST',
                body: { kategori, pesan, anonim, buktiBase64, buktiMime, metaTeknis: getMasukanMetaTeknis() }
            });
            if (res && res.success) {
                showToast(res.message || 'Masukan terkirim!', 'success');
                closeMasukanModal();
                if (isUserAdmin()) loadMasukanAdmin();
            } else {
                showToast((res && res.message) || 'Gagal mengirim masukan.', 'error');
            }
        } catch (err) {
            showToast('Gagal mengirim masukan: ' + err.message, 'error');
        } finally {
            btn.disabled = false;
            btn.innerHTML = orig;
        }
    }

    async function loadMasukanAdmin() {
        const listEl = document.getElementById('masukanAdminList');
        if (!listEl || !isUserAdmin()) return;
        const kat = (document.getElementById('masukanFilterKat') && document.getElementById('masukanFilterKat').value) || 'all';
        const status = (document.getElementById('masukanFilterStatus') && document.getElementById('masukanFilterStatus').value) || 'all';
        try {
            const qs = new URLSearchParams({ kategori: kat, status }).toString();
            const res = await apiRequest(`/api/masukan?${qs}`);
            if (!res || !res.success) return;
            updateMasukanNavBadge(res.counts ? res.counts.baru : 0);
            const items = res.items || [];
            if (items.length === 0) {
                const filtered = kat !== 'all' || status !== 'all';
                listEl.innerHTML = `<div class="empty-state-box"><p>${filtered ? 'Tidak ada masukan yang cocok dengan filter.' : 'Belum ada masukan atau laporan dari pengguna.'}</p>${filtered ? '<button type="button" class="btn btn-secondary btn-sm" onclick="resetMasukanFilter()"><i class="fas fa-undo" aria-hidden="true"></i> Tampilkan Semua</button>' : ''}</div>`;
                return;
            }
            listEl.innerHTML = items.map((m) => {
                const stCls = m.status === 'Selesai' ? 'success' : (m.status === 'Diproses' ? 'warning' : 'danger');
                const katCls = m.kategori === 'Bug' ? 'danger' : (m.kategori === 'Kritik' ? 'warning' : 'info');
                const fotoHtml = m.buktiFoto
                    ? `<div><a href="${escHtml(resolvePreviewUrl(m.buktiFoto, 'detail'))}" target="_blank" rel="noopener noreferrer" class="btn btn-secondary btn-sm"><i class="fas fa-image" aria-hidden="true"></i> Lihat Lampiran</a></div>`
                    : '';
                return `
                    <article class="masukan-card">
                        <div class="masukan-card-head">
                            <div class="masukan-card-meta">
                                <span class="badge badge-${katCls}">${escHtml(m.kategori)}</span>
                                <span class="badge badge-${stCls}">${escHtml(m.status)}</span>
                                <strong>${escHtml(m.pengirimNama)}</strong>
                                <span>(${escHtml(m.pengirimRole || 'User')})</span>
                            </div>
                            <span class="muted-note">${escHtml(formatDateID(m.createdAt))}</span>
                        </div>
                        <div class="masukan-card-msg">${escHtml(m.pesan)}</div>
                        ${fotoHtml}
                        ${m.metaTeknis ? `<div class="masukan-card-tech">${escHtml(m.metaTeknis)}</div>` : ''}
                        <div class="masukan-card-foot">
                            <div style="display:flex; gap:6px; flex-wrap:wrap;">
                                <button type="button" class="btn btn-secondary btn-sm" onclick="updateMasukanStatus(${m.id}, 'Diproses')">Diproses</button>
                                <button type="button" class="btn btn-primary btn-sm" onclick="updateMasukanStatus(${m.id}, 'Selesai')">Selesai</button>
                            </div>
                            <button type="button" class="btn btn-danger btn-sm" onclick="deleteMasukanItem(${m.id})"><i class="fas fa-trash" aria-hidden="true"></i> Hapus</button>
                        </div>
                    </article>
                `;
            }).join('');
        } catch (err) {
            listEl.innerHTML = `<div class="empty-state-box"><p>Gagal memuat daftar masukan.</p></div>`;
        }
    }

    function resetMasukanFilter() {
        const k = document.getElementById('masukanFilterKat');
        const s = document.getElementById('masukanFilterStatus');
        if (k) k.value = 'all';
        if (s) s.value = 'all';
        loadMasukanAdmin();
    }

    async function updateMasukanStatus(id, status) {
        try {
            const res = await apiRequest(`/api/masukan/${encodeURIComponent(id)}`, {
                method: 'PATCH',
                body: { status }
            });
            if (res && res.success) {
                showToast(res.message || 'Status diperbarui.', 'success');
                loadMasukanAdmin();
            }
        } catch (err) {
            showToast('Gagal mengubah status: ' + err.message, 'error');
        }
    }

    async function deleteMasukanItem(id) {
        try {
            const res = await apiRequest(`/api/masukan/${encodeURIComponent(id)}`, { method: 'DELETE' });
            if (res && res.success) {
                showToast('Masukan dihapus.', 'success');
                loadMasukanAdmin();
            }
        } catch (err) {
            showToast('Gagal menghapus masukan: ' + err.message, 'error');
        }
    }

    // ==========================================
    // 16. WHAT'S NEW SPOTLIGHT MODAL (v15)
    // ==========================================
    const WHATS_NEW_KEY = 'inventaris-whatsnew-v15';
    const WHATS_NEW_SLIDES = [
        {
            pill: 'Tampilan Glass & Tema',
            title: 'Tampilan Glass, Teks Besar & Kontrol Animasi',
            desc: 'Sekarang Web Inventaris punya 3 sakelar seragam di sidebar: Tampilan Glass (terang & gelap), Teks Besar, dan Animasi ON/OFF, sama persis seperti Web Absensi.',
            video: '/whatsnew/glass-theme.mp4',
            afterImg: '/whatsnew/glass-theme-after.png',
            beforeImg: '/whatsnew/glass-theme-before.png'
        },
        {
            pill: 'Navigasi HP',
            title: 'Navbar Bawah Liquid & Transisi Halus',
            desc: 'Kapsul aktif di bar bawah HP kini meluncur mulus mengikuti tab yang dipilih, lengkap dengan animasi geser antar halaman tanpa tabrakan.',
            video: '/whatsnew/mobile-navbar.mp4',
            afterImg: '/whatsnew/mobile-navbar-after.png',
            beforeImg: '/whatsnew/mobile-navbar-before.png'
        },
        {
            pill: 'Login & Kontrol UI',
            title: 'Mata Password, Validasi Ramah & Centang Login',
            desc: 'Semua kolom password punya tombol lihat/sembunyikan, pesan validasi Bahasa Indonesia tampil rapi, dan tombol masuk menampilkan animasi centang hijau.',
            video: '/whatsnew/login-polish.mp4',
            afterImg: '/whatsnew/login-polish-after.png',
            beforeImg: '/whatsnew/login-polish-before.png'
        },
        {
            pill: 'Masukan & Keamanan',
            title: 'Lapor Bug ke Alfaro, Ganti Password & Lebih Cepat',
            desc: 'Kirim saran atau laporan kendala langsung dari tombol Masukan (plus chat WA Alfaro), ganti password mandiri, foto barang otomatis WebP ringan, dan pencarian lebih responsif.',
            video: '/whatsnew/masukan-ready.mp4',
            afterImg: '/whatsnew/masukan-ready-after.png',
            beforeImg: '/whatsnew/masukan-ready-before.png'
        }
    ];
    let _wnIdx = 0;
    let _wnViewMode = 'video';

    function maybeShowWhatsNewOnLoad() {
        try {
            if (localStorage.getItem(WHATS_NEW_KEY) === 'seen') return;
        } catch (_) {}
        setTimeout(() => openWhatsNewModal(), 650);
    }

    function openWhatsNewModal(originEl) {
        _wnIdx = 0;
        _wnViewMode = 'video';
        renderWhatsNewSlide();
        openAccessibleModal('whatsNewModal', originEl);
    }

    function closeWhatsNewModal() {
        try { localStorage.setItem(WHATS_NEW_KEY, 'seen'); } catch (_) {}
        closeAccessibleModal('whatsNewModal');
    }

    function setWhatsNewMode(mode) {
        _wnViewMode = mode;
        renderWhatsNewSlide();
    }

    function stepWhatsNew(delta) {
        const next = _wnIdx + delta;
        if (next < 0) return;
        if (next >= WHATS_NEW_SLIDES.length) {
            closeWhatsNewModal();
            return;
        }
        _wnIdx = next;
        _wnViewMode = 'video';
        renderWhatsNewSlide();
    }

    function jumpWhatsNew(idx) {
        _wnIdx = Math.max(0, Math.min(WHATS_NEW_SLIDES.length - 1, idx));
        _wnViewMode = 'video';
        renderWhatsNewSlide();
    }

    function renderWhatsNewSlide() {
        const s = WHATS_NEW_SLIDES[_wnIdx];
        if (!s) return;
        const pill = document.getElementById('wnPillLabel');
        const step = document.getElementById('wnStepTxt');
        const title = document.getElementById('wnSlideTitle');
        const desc = document.getElementById('wnSlideDesc');
        const stage = document.getElementById('wnMediaStage');
        const dots = document.getElementById('wnDots');
        const prevBtn = document.getElementById('wnBtnPrev');
        const nextBtn = document.getElementById('wnBtnNext');

        if (pill) pill.textContent = s.pill;
        if (step) step.textContent = `${_wnIdx + 1} / ${WHATS_NEW_SLIDES.length}`;
        if (title) title.textContent = s.title;
        if (desc) desc.textContent = s.desc;
        if (prevBtn) prevBtn.disabled = _wnIdx === 0;
        if (nextBtn) nextBtn.textContent = _wnIdx === WHATS_NEW_SLIDES.length - 1 ? 'Mulai Gunakan' : 'Lanjut';

        if (dots) {
            dots.innerHTML = WHATS_NEW_SLIDES.map((_, i) =>
                `<button type="button" class="wn-dot ${i === _wnIdx ? 'active' : ''}" aria-label="Slide ${i + 1}" onclick="jumpWhatsNew(${i})"></button>`
            ).join('');
        }
        if (stage) {
            const noAnim = document.documentElement.dataset.animasi === 'kurang';
            const mode = (noAnim && _wnViewMode === 'video') ? 'after' : _wnViewMode;
            const mediaHtml = mode === 'video'
                ? `<video src="${escHtml(s.video)}" poster="${escHtml(s.afterImg)}" autoplay loop muted playsinline width="640" height="400"></video>`
                : `<img src="${escHtml(mode === 'before' ? s.beforeImg : s.afterImg)}" alt="${escHtml(s.title)}" width="640" height="400">`;
            stage.innerHTML = `
                ${mediaHtml}
                <div class="wn-ba-toggle" role="group" aria-label="Mode pratinjau">
                    <button type="button" class="wn-ba-btn ${mode === 'video' ? 'active' : ''}" onclick="setWhatsNewMode('video')">Video</button>
                    <button type="button" class="wn-ba-btn ${mode === 'after' ? 'active' : ''}" onclick="setWhatsNewMode('after')">Sesudah</button>
                    <button type="button" class="wn-ba-btn ${mode === 'before' ? 'active' : ''}" onclick="setWhatsNewMode('before')">Sebelum</button>
                </div>
            `;
        }
    }
