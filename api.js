/* =========================================================================
   api.js — PRODUCTION SYNC LAYER (added; your original UI code is untouched)
   -------------------------------------------------------------------------
   How it works, without changing any screen:
   • Your original inline script keeps running exactly as before.
   • This file WRAPS your existing save/submit/delete functions. After the
     original function updates the page, the wrapper reads the same tables /
     draft stores you already use and syncs the difference to Google Sheets
     through the Apps Script backend (see gas/Code.gs).
   • On sign-in it loads all records from Sheets and re-renders the SAME
     tables/cards with the SAME markup/classes your design already uses.
   • Invoice PDFs and logo/receipt images are uploaded to Google Drive.
   • If config.js has no API_URL yet, this file does nothing and the portal
     behaves exactly like the original demo file (offline mode).
   ========================================================================= */
(function () {
  'use strict';

  var API_URL = ((window.APP_CONFIG && window.APP_CONFIG.API_URL) || '').trim();
  if (!API_URL || API_URL.indexOf('PASTE_') === 0) {
    console.info('[Portal] DEMO/OFFLINE mode: set APP_CONFIG.API_URL in config.js to enable Google Sheets/Drive sync. See README.md.');
    return;
  }

  var SESSION_KEY = 'krishi_session_v1';
  var session = null;
  try { session = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null'); } catch (e) { session = null; }
  if (session && session.expiresAt && new Date(session.expiresAt) < new Date()) session = null;

  /* ----------------------------- utilities ----------------------------- */
  function $(id) { return document.getElementById(id); }
  function esc(v) {
    return String(v === undefined || v === null ? '' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function txt(el) { return el ? el.textContent.trim() : ''; }
  function cellText(tr, i) { var tds = tr.querySelectorAll('td'); return tds[i] ? tds[i].textContent.trim() : ''; }
  function parseNum(v) {
    if (typeof v === 'number') return v;
    var n = parseFloat(String(v || '').replace(/[^0-9.\-]/g, ''));
    return isNaN(n) ? 0 : n;
  }
  function fmtInr(n) {
    if (typeof window.formatInr === 'function') { try { return window.formatInr(n); } catch (e) {} }
    return '₹' + Math.round(parseNum(n)).toLocaleString('en-IN');
  }
  function fmtDmy(d) {
    d = d || new Date();
    var p = function (x) { return String(x).padStart(2, '0'); };
    return p(d.getDate()) + '-' + p(d.getMonth() + 1) + '-' + d.getFullYear();
  }
  function safeCall(name) {
    try { if (typeof window[name] === 'function') return window[name].apply(null, Array.prototype.slice.call(arguments, 1)); }
    catch (e) { /* filter/renderer refresh must never break sync */ }
  }
  function refreshTableFilters() {
    ['filterSubmittedPrs', 'filterIssuedPos', 'filterReceivedInvs', 'filterPaymentLedger',
     'filterPdcRows', 'filterAdminUsers', 'filterAuditLogs', 'updateDashboardKpis',
     'updateProjectsCount', 'updateLocationsCount', 'updateMaterialsCount', 'updateVendorsCount',
     'syncMasterVendorsToDropdowns'].forEach(function (n) { safeCall(n); });
  }

  /* ------------------------- loading + toasts -------------------------- */
  var loadingCount = 0, loadingTimer = null;
  function ensureLoadingEl() {
    var el = $('api-loading-overlay');
    if (!el) {
      el = document.createElement('div');
      el.id = 'api-loading-overlay';
      el.className = 'fixed inset-0 z-[100] bg-surface/70 backdrop-blur-sm hidden items-center justify-center';
      el.innerHTML = '<div class="flex items-center gap-2 bg-surface-container border border-outline-variant rounded-lg px-4 py-3">' +
        '<span class="material-symbols-outlined text-primary animate-spin">progress_activity</span>' +
        '<span id="api-loading-text" class="text-label-md text-on-surface">Syncing with server…</span></div>';
      document.body.appendChild(el);
    }
    return el;
  }
  function setLoading(on, label) {
    var el = ensureLoadingEl();
    if (on) {
      loadingCount++;
      var t = $('api-loading-text'); if (t && label) t.textContent = label;
      el.classList.remove('hidden'); el.classList.add('flex');
      clearTimeout(loadingTimer);
    } else {
      loadingCount = Math.max(0, loadingCount - 1);
      if (!loadingCount) {
        loadingTimer = setTimeout(function () {
          el.classList.add('hidden'); el.classList.remove('flex');
        }, 250);
      }
    }
  }
  function toast(msg, isError) {
    var box = document.createElement('div');
    box.setAttribute('role', 'status');
    box.className = 'fixed bottom-4 right-4 z-[110] max-w-sm rounded-lg border px-3 py-2 shadow-lg ' +
      (isError
        ? 'bg-surface-container-high border-error text-error'
        : 'bg-primary-container border-primary text-on-primary-container');
    box.innerHTML = '<span class="text-label-md">' + esc(msg) + '</span>';
    document.body.appendChild(box);
    setTimeout(function () { box.remove(); }, isError ? 8000 : 4000);
  }

  /* ------------------------------ API call ----------------------------- */
  function apiCall(action, payload, opts) {
    opts = opts || {};
    setLoading(true, opts.label || 'Syncing with server…');
    var body = Object.assign({ action: action }, payload || {});
    if (session && session.token && action !== 'login') body.token = session.token;
    return fetch(API_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(body)
    }).then(function (r) {
      return r.text().then(function (text) {
        var json = null;
        try { json = JSON.parse(text); } catch (e) { /* non-JSON below */ }
        if (!json) {
          throw new Error('Server returned an unexpected response. Check the Apps Script deployment (new version, access = Anyone).');
        }
        if (!json.ok) throw new Error(json.error || 'Server error.');
        return json;
      });
    }).catch(function (err) {
      if (err && /Failed to fetch|NetworkError|Load failed/i.test(String(err.message || err))) {
        throw new Error('Could not reach the server. Check your internet connection and config.js API_URL.');
      }
      throw err;
    }).finally(function () { setLoading(false); });
  }

  /* --------------------------- session store --------------------------- */
  function saveSession() {
    try {
      if (session) localStorage.setItem(SESSION_KEY, JSON.stringify(session));
      else localStorage.removeItem(SESSION_KEY);
    } catch (e) {}
  }

  /* -------- Session countdown timer + 2-minute warning popup -------- */
  var sessionTimerId = null;
  var sessionWarnShownFor = null;
  function fmtRemaining(ms) {
    var s = Math.max(0, Math.ceil(ms / 1000));
    var p = function (x) { return String(x).padStart(2, '0'); };
    return p(Math.floor(s / 3600)) + ':' + p(Math.floor((s % 3600) / 60)) + ':' + p(s % 60);
  }
  function ensureSessionWarningModal() {
    var modal = $('session-warning-modal');
    if (modal) return modal;
    modal = document.createElement('div');
    modal.id = 'session-warning-modal';
    modal.className = 'fixed inset-0 z-[95] bg-surface/80 backdrop-blur-sm hidden items-center justify-center p-gutter-sm';
    modal.innerHTML =
      '<div class="w-full max-w-sm bg-surface-container-low border border-outline-variant rounded-xl p-gutter-lg flex flex-col gap-gutter-md shadow-lg text-center" role="alertdialog" aria-label="Session expiring">' +
      '<span class="material-symbols-outlined text-[32px] text-error self-center">timer_off</span>' +
      '<h2 class="font-headline text-title-md text-on-surface">Session Expiring</h2>' +
      '<p id="session-warning-text" class="text-body-sm text-on-surface-variant">Your session will expire soon.</p>' +
      '<div class="flex items-center justify-center gap-2">' +
      '<button type="button" id="session-continue-btn" class="inline-flex items-center gap-1.5 bg-primary-container text-on-primary-container px-4 py-2 rounded font-title text-label-md hover:opacity-90"><span class="material-symbols-outlined text-[15px]">play_arrow</span>Continue Session</button>' +
      '<button type="button" id="session-end-btn" class="inline-flex items-center gap-1.5 bg-secondary-container text-on-secondary-container border border-outline-variant px-4 py-2 rounded font-title text-label-md hover:bg-surface-container">End Session</button>' +
      '</div></div>';
    document.body.appendChild(modal);
    $('session-continue-btn').addEventListener('click', renewCurrentSession);
    $('session-end-btn').addEventListener('click', function () {
      hideSessionWarning();
      window.handlePortalLogout();
    });
    return modal;
  }
  function showSessionWarning(remainingMs) {
    var modal = ensureSessionWarningModal();
    var txt = $('session-warning-text');
    if (txt) txt.textContent = 'Your session will expire in ' + fmtRemaining(remainingMs) + '. Continue working?';
    modal.classList.remove('hidden');
    modal.classList.add('flex');
  }
  function hideSessionWarning() {
    var modal = $('session-warning-modal');
    if (modal) { modal.classList.add('hidden'); modal.classList.remove('flex'); }
  }
  function renewCurrentSession() {
    if (!session || !session.token) return;
    apiCall('renewSession', {}, { label: 'Extending your session…' }).then(function (res) {
      session = { token: res.token, user: res.user || session.user, expiresAt: res.expiresAt };
      saveSession();
      sessionWarnShownFor = null;
      hideSessionWarning();
      tickSessionTimer();
      toast('Session extended.');
    }).catch(function (e) {
      toast('Could not extend session: ' + e.message, true);
    });
  }
  function tickSessionTimer() {
    var el = $('session-timer');
    if (!session || !session.expiresAt) {
      if (el) el.classList.add('hidden');
      return;
    }
    var remaining = new Date(session.expiresAt).getTime() - Date.now();
    if (el) {
      el.classList.remove('hidden');
      el.textContent = 'Session: ' + fmtRemaining(remaining);
      el.classList.toggle('text-error', remaining <= 120000);
      el.classList.toggle('text-primary', remaining > 120000);
    }
    if (remaining <= 0) {
      stopSessionTimer();
      session = null;
      saveSession();
      window.handlePortalLogout();
      var err = $('login-error-msg');
      if (err) {
        err.textContent = 'Session expired. Please sign in again.';
        err.classList.remove('hidden');
      }
      return;
    }
    if (remaining <= 120000) {
      if (sessionWarnShownFor !== session.expiresAt) {
        sessionWarnShownFor = session.expiresAt;
        showSessionWarning(remaining);
      } else {
        var modal = $('session-warning-modal');
        if (modal && !modal.classList.contains('hidden')) showSessionWarning(remaining);
      }
    }
  }
  function startSessionTimer() {
    tickSessionTimer();
    if (!sessionTimerId) sessionTimerId = setInterval(tickSessionTimer, 1000);
  }
  function stopSessionTimer() {
    if (sessionTimerId) { clearInterval(sessionTimerId); sessionTimerId = null; }
    hideSessionWarning();
    var el = $('session-timer');
    if (el) el.classList.add('hidden');
  }

  /* --------------------------- record cache ---------------------------- */
  var KEYFIELDS = {
    users: ['username'], projects: ['name'], locations: ['project', 'name'],
    materials: ['category', 'type', 'spec'], vendors: ['name'],
    prs: ['prNo'], prDrafts: ['id'], enquiries: ['id'], enqDrafts: ['id'],
    pos: ['poNo'], poDrafts: ['id'], invoices: ['invNo'], invDrafts: ['id'],
    payments: ['invoiceLabel'], pdcs: ['pdcNo', 'invoiceRef']
  };
  var EXCLUDE = { updatedAt: 1, updatedBy: 1, createdBy: 1, createdAt: 1, passwordHash: 1, salt: 1 };
  var cache = {};        // entity -> { keyStr -> record }
  var cacheSettings = {};
  var pdfIdByName = {};  // pdf file name -> Drive fileId (this session)
  // Files chosen in a form are NOT uploaded on select — only when the user
  // presses that section's Save/Commit button (save-on-button-press only).
  var pendingPortalLogoFile = null;
  var pendingReceiptLogoFile = null;
  var pendingReceiptSignFile = null;
  var pendingBulkPdfFiles = {}; // invoice bulk-import PDFs, by file name
  var lastUploadedPdfKey = '';

  function normVal(v) { return String(v === undefined || v === null ? '' : v).trim(); }
  function keyOf(entity, rec) {
    return (KEYFIELDS[entity] || []).map(function (f) { return normVal(rec[f]).toLowerCase(); }).join('||');
  }
  function keyObject(entity, rec) {
    var o = {}; (KEYFIELDS[entity] || []).forEach(function (f) { o[f] = rec[f]; }); return o;
  }
  function comparable(entity, rec) {
    var o = {};
    Object.keys(rec || {}).sort().forEach(function (k) {
      if (EXCLUDE[k]) return;
      if (k === 'password' && !(entity === 'users' && rec.password)) return;
      o[k] = rec[k] === undefined ? '' : rec[k];
    });
    return JSON.stringify(o);
  }
  function stripForCache(entity, rec) {
    var o = {}; Object.keys(rec || {}).forEach(function (k) {
      if (k !== 'passwordHash' && k !== 'salt' && k !== 'password') o[k] = rec[k];
    }); return o;
  }
  function cacheSet(entity, records) {
    var map = {};
    (records || []).forEach(function (r) { map[keyOf(entity, r)] = r; });
    cache[entity] = map;
  }
  function cacheRecords(entity) { return Object.keys(cache[entity] || {}).map(function (k) { return cache[entity][k]; }); }
  function cacheGet(entity, keyRec) { return (cache[entity] || {})[keyOf(entity, keyRec)]; }

  var queue = Promise.resolve();
  function enqueue(task) {
    var run = queue.then(task);
    queue = run.catch(function () {}); // keep the queue alive after a failure
    return run; // caller still sees the rejection (no false "saved" toast)
  }

  function syncCollection(entity, records) {
    if (!session || !session.token) return Promise.resolve();
    return enqueue(function () {
      // Dedupe by key (last row wins), drop rows without a key.
      var incoming = {}, order = [];
      (records || []).forEach(function (r) {
        var k = keyOf(entity, r);
        if (!k.replace(/\|\|/g, '')) return;
        if (!incoming[k]) order.push(k);
        incoming[k] = r;
      });
      var existing = cache[entity] || {};
      var upserts = [], deletes = [];
      order.forEach(function (k) {
        var rec = incoming[k];
        var old = existing[k];
        if (!old || comparable(entity, rec) !== comparable(entity, old)) upserts.push(rec);
      });
      Object.keys(existing).forEach(function (k) {
        if (incoming[k]) return;
        // Safety: never delete the currently signed-in user's own account.
        if (entity === 'users' && session.user &&
            normVal(existing[k].username).toLowerCase() === String(session.user.username).toLowerCase()) return;
        deletes.push(keyObject(entity, existing[k]));
      });
      if (!upserts.length && !deletes.length) return null;
      return apiCall('bulkUpsert', { entity: entity, records: upserts, deletes: deletes }, { label: 'Saving to Google Sheets…' })
        .then(function (res) {
          // Cache = what we sent (stripped of secrets), server echoes updated rows.
          var finalRecs = (res.records && res.records.length) ? res.records : upserts;
          var newCache = {};
          Object.keys(incoming).forEach(function (k) { newCache[k] = stripForCache(entity, incoming[k]); });
          finalRecs.forEach(function (r) {
            var k2 = keyOf(entity, r);
            if (newCache[k2]) newCache[k2] = stripForCache(entity, Object.assign({}, newCache[k2], r));
          });
          cache[entity] = newCache;
          return res;
        });
    }).catch(function (err) {
      toast('Saved in this tab, but server sync failed: ' + err.message + ' (will retry on next save)', true);
      throw err;
    });
  }

  function upsertOne(entity, record) {
    if (!session || !session.token) return Promise.resolve();
    return enqueue(function () {
      return apiCall('upsert', { entity: entity, record: record }, { label: 'Saving to Google Sheets…' })
        .then(function (res) {
          cache[entity] = cache[entity] || {};
          var saved = (res.record && Object.keys(res.record).length) ? res.record : record;
          cache[entity][keyOf(entity, saved)] = stripForCache(entity, saved);
          return res;
        });
    }).catch(function (err) {
      toast('Save failed on server: ' + err.message, true);
      throw err;
    });
  }

  function setSetting(key, value) {
    if (!session || !session.token || applyingRemote) return Promise.resolve();
    cacheSettings[key] = value;
    return enqueue(function () {
      return apiCall('upsert', {
        entity: 'settings',
        record: { key: key, valueJson: JSON.stringify(value) }
      }, { label: 'Saving settings…' });
    }).catch(function (err) { toast('Settings sync failed: ' + err.message, true); });
  }

  // Persist the role-label registry (permission key -> display label) whenever
  // a new/custom role appears in Admin -> Users, so it shows correctly in
  // Admin -> Permissions on every device. No-op when unchanged.
  function persistRoleLabelsIfChanged() {
    var current;
    try { current = JSON.parse(JSON.stringify(roleKeyLabels)); } catch (e) { return Promise.resolve(); }
    if (JSON.stringify(current) === JSON.stringify(cacheSettings.roleLabels || {})) return Promise.resolve();
    return setSetting('roleLabels', current);
  }

  /* ============================ SCRAPERS ============================= */
  function scrPRs() {
    return Array.from(document.querySelectorAll('#submitted-pr-tbody tr')).map(function (tr) {
      return {
        prNo: cellText(tr, 1), prDate: cellText(tr, 2), neededBy: cellText(tr, 3),
        projectText: cellText(tr, 4), projectCode: tr.dataset.project || '',
        contact: cellText(tr, 5), categories: cellText(tr, 6) || tr.dataset.categories || '',
        itemCount: cellText(tr, 7), status: tr.dataset.status || cellText(tr, 8) || 'Open',
        itemsJson: (cacheGet('prs', { prNo: cellText(tr, 1) }) || {}).itemsJson || ''
      };
    }).filter(function (r) { return r.prNo; });
  }
  function scrPOs() {
    return Array.from(document.querySelectorAll('#issued-po-tbody tr')).map(function (tr) {
      var tds = tr.querySelectorAll('td');
      var poNo = cellText(tr, 1);
      var prev = cacheGet('pos', { poNo: poNo }) || {};
      var deliveryBy = '', grandTotalText = '', source = '';
      if (tds.length >= 9) {
        deliveryBy = cellText(tr, 5); grandTotalText = cellText(tr, 6); source = cellText(tr, 8).replace(/(\s+(edit|delete))+\s*$/i, '').trim();
      } else {
        grandTotalText = cellText(tr, 5);
      }
      return {
        poNo: poNo, vendor: tr.dataset.vendor || cellText(tr, 2),
        prRef: tr.dataset.pr || cellText(tr, 3), orderDate: tr.dataset.date || cellText(tr, 4),
        deliveryBy: deliveryBy, grandTotalText: grandTotalText, grandTotalNum: parseNum(grandTotalText),
        status: tr.dataset.status || cellText(tr, 7) || 'Pending Delivery',
        source: source,
        itemsJson: tr.dataset.itemsJson || prev.itemsJson || '',
        poPendingJson: tr.dataset.pendingJson || prev.poPendingJson || ''
      };
    }).filter(function (r) { return r.poNo; });
  }
  function scrInvoices() {
    return Array.from(document.querySelectorAll('#received-inv-tbody tr')).map(function (tr) {
      var invNo = cellText(tr, 2);
      var pdfName = cellText(tr, 8).replace(/(\s+(edit|delete))+\s*$/i, '').trim();
      var prev = cacheGet('invoices', { invNo: invNo }) || {};
      return {
        grnNo: cellText(tr, 1), invNo: invNo, recvDate: tr.dataset.date || cellText(tr, 3),
        invDate: prev.invDate || '', poRef: tr.dataset.po || cellText(tr, 4),
        vendor: tr.dataset.vendor || cellText(tr, 5),
        locationLabel: prev.locationLabel || '',
        totalAmt: cellText(tr, 6), totalNum: parseNum(cellText(tr, 6)),
        qcStatus: tr.dataset.status || cellText(tr, 7) || 'Pass',
        pdfName: pdfName,
        pdfFileId: prev.pdfFileId || pdfIdByName[pdfName] || '',
        eway: prev.eway || '', taxable: prev.taxable || '', gstAmt: prev.gstAmt || '',
        status: tr.dataset.status || '',
        itemsJson: tr.dataset.itemsJson || prev.itemsJson || ''
      };
    }).filter(function (r) { return r.invNo; });
  }
  function scrPayments() {
    return Array.from(document.querySelectorAll('#payment-ledger-tbody tr')).map(function (tr) {
      var cnDn = cellText(tr, 5).split('/').map(function (s) { return s.trim(); });
      var prev = cacheGet('payments', { invoiceLabel: cellText(tr, 1) }) || {};
      return {
        invoiceLabel: cellText(tr, 1), vendor: tr.dataset.vendor || cellText(tr, 2),
        invoiceTotal: parseNum(cellText(tr, 3)), advance: parseNum(cellText(tr, 4)),
        creditNote: parseNum(cnDn[0] || ''), debitNote: parseNum(cnDn[1] || ''),
        pdcNo: cellText(tr, 6), pdcVal: parseNum(cellText(tr, 7)),
        balanceText: cellText(tr, 8), balanceNum: parseNum(cellText(tr, 8)),
        dueDate: tr.dataset.due || prev.dueDate || '', aging: tr.dataset.aging || cellText(tr, 9),
        status: tr.dataset.status || cellText(tr, 10),
        amountPaid: parseNum(tr.dataset.paid || '') || prev.amountPaid || 0,
        payDate: tr.dataset.paydate || prev.payDate || ''
      };
    }).filter(function (r) { return r.invoiceLabel; });
  }
  function scrPDCs() {
    return Array.from(document.querySelectorAll('#pdc-tracking-tbody tr')).map(function (tr) {
      var sel = tr.querySelector('select');
      var ref = cellText(tr, 4);
      var parts = ref.split('·').map(function (s) { return s.trim(); });
      var invNo = parts[1] || '';
      var prev = cacheGet('pdcs', { pdcNo: cellText(tr, 1), invoiceRef: invNo }) || {};
      return {
        pdcNo: cellText(tr, 1), invoiceRef: invNo, vendor: tr.dataset.vendor || cellText(tr, 3),
        poRef: parts[0] || prev.poRef || '', dueDate: cellText(tr, 2),
        amountText: cellText(tr, 5), amountNum: parseNum(cellText(tr, 5)),
        status: sel ? sel.value : (tr.dataset.status || 'Issued')
      };
    }).filter(function (r) { return r.pdcNo; });
  }
  function scrProjects() {
    return Array.from(document.querySelectorAll('#projects-list .proj-item')).map(function (el) {
      return { name: el.dataset.name || '', entity: el.dataset.entity || '', gstin: el.dataset.gstin || '', address: el.dataset.address || '' };
    }).filter(function (r) { return r.name; });
  }
  function scrLocations() {
    return Array.from(document.querySelectorAll('#locations-list .loc-item')).map(function (el) {
      return {
        project: el.dataset.project || '', name: el.dataset.name || '',
        address: el.dataset.address || '', contact: el.dataset.contact || '', mapUrl: el.dataset.map || ''
      };
    }).filter(function (r) { return r.project && r.name; });
  }
  function scrMaterials() {
    return Array.from(document.querySelectorAll('#materials-catalog-list .mat-item')).map(function (el) {
      return {
        category: el.dataset.cat || '', type: el.dataset.type || '',
        spec: el.dataset.spec || '', units: el.dataset.units || ''
      };
    }).filter(function (r) { return r.category && r.type; });
  }
  function scrVendors() {
    return Array.from(document.querySelectorAll('#vendors-saved-list .vendor-item')).map(function (el) {
      return {
        name: el.dataset.name || '', category: el.dataset.cat || '', phone: el.dataset.phone || '',
        city: el.dataset.city || '', gstin: el.dataset.gstin || '', address: el.dataset.address || ''
      };
    }).filter(function (r) { return r.name; });
  }
  function scrUsers() {
    return Array.from(document.querySelectorAll('#admin-users-tbody tr')).map(function (tr) {
      var tds = tr.querySelectorAll('td');
      var pw = tr.dataset.password || (tds[6] ? tds[6].textContent.trim() : '');
      if (/^•+$/.test(pw) || pw === '••••••••') pw = ''; // masked on server render → keep old password
      return {
        userId: tds[1] ? tds[1].textContent.trim() : '',
        name: tds[2] ? tds[2].textContent.trim() : '',
        role: tr.dataset.role || (tds[3] ? tds[3].textContent.trim() : ''),
        project: tr.dataset.project || (tds[4] ? tds[4].textContent.trim() : 'All Projects'),
        username: (tr.dataset.username || (tds[5] ? tds[5].textContent.trim() : '')).toLowerCase(),
        password: pw,
        contact: tds[7] ? tds[7].textContent.trim() : '',
        status: tr.dataset.status || (tds[8] ? tds[8].textContent.trim() : 'Active')
      };
    }).filter(function (r) { return r.username; });
  }
  function scrPrDrafts() {
    var store = []; try { store = prDraftsStore || []; } catch (e) {}
    return store.map(function (d) {
      return {
        id: d.id, prNo: d.prNo || '', prDate: d.prDate || '', neededBy: d.neededBy || '',
        projectVal: d.projectVal || '', projectText: d.projectText || '', contact: d.contact || '',
        catStr: d.catStr || '', itemsJson: JSON.stringify(d.rows || [])
      };
    });
  }
  function scrEnqDrafts() {
    var store = []; try { store = enqDraftsStore || []; } catch (e) {}
    return store.map(function (d) {
      return {
        id: d.id, quoteNo: d.quoteNo || '', quoteDate: d.quoteDate || '', leadTime: d.leadTime || '',
        vendor: d.vendor || '', valuesJson: JSON.stringify(d.values || []), prRef: d.prRef || ''
      };
    });
  }
  function scrPoDrafts() {
    var store = []; try { store = poDraftsStore || []; } catch (e) {}
    return store.map(function (d) {
      return {
        id: d.id, poNo: d.poNo || '', poDate: d.poDate || '', deliveryBy: d.deliveryBy || '',
        vendor: d.vendor || '', grandTotal: d.grandTotal || '', advPay: d.advPay || '',
        pdcNo: d.pdcNo || '', pdcVal: d.pdcVal || '', payTerms: d.payTerms || '', itemsJson: d.itemsJson || ''
      };
    });
  }
  function scrInvDrafts() {
    var store = []; try { store = invDraftsStore || []; } catch (e) {}
    return store.map(function (d) {
      return {
        id: d.id, invNo: d.invNo || '', invDate: d.invDate || '', poRef: d.poRef || '',
        locKey: d.locKey || '', locLabel: d.locLabel || '', eway: d.eway || '',
        taxable: d.taxable || '', gstAmt: d.gstAmt || '', invAmt: d.invAmt || '',
        verifiedBy: d.verifiedBy || '', pdfName: d.pdfName || '',
        pdfFileId: d.pdfFileId || pdfIdByName[d.pdfName] || ''
      };
    });
  }

  /* ============================ RENDERERS ============================ */
  // NOTE: markup/classes below intentionally mirror your existing static
  // rows exactly (same Tailwind tokens), so nothing looks different.
  function rowAlt(idx, base) {
    return base + (idx % 2 === 1 ? ' bg-surface-container-low/40' : '');
  }
  function renderPRs(records) {
    var tb = $('submitted-pr-tbody'); if (!tb) return;
    tb.innerHTML = (records || []).map(function (r, i) {
      var badge = r.status === 'PO Issued'
        ? 'bg-primary-container text-on-primary-container'
        : (r.status === 'Enquiry Sent'
          ? 'bg-surface-container border border-outline-variant text-primary'
          : 'bg-surface-container border border-outline-variant text-on-surface-variant');
      return '<tr data-status="' + esc(r.status) + '" data-project="' + esc(r.projectCode) + '" data-categories="' + esc(r.categories) + '" data-date="' + esc(r.prDate) + '" data-items-json="' + esc(r.itemsJson || '') + '" class="border-b border-outline-variant hover:bg-surface-container/60">' +
        '<td class="border-r border-outline-variant bg-surface-container px-2 py-2 font-mono text-label-sm text-on-surface-variant text-center tabular-nums"><span data-design-text-token="label-sm">' + (i + 1) + '</span></td>' +
        '<td class="border-r border-outline-variant px-3 py-2 font-mono text-mono-sm text-primary whitespace-nowrap cursor-pointer" title="Click to view PR details"><span data-design-text-token="mono-sm">' + esc(r.prNo) + '</span></td>' +
        '<td class="border-r border-outline-variant px-3 py-2 text-body-sm text-on-surface tabular-nums whitespace-nowrap"><span data-design-text-token="body-sm">' + esc(r.prDate) + '</span></td>' +
        '<td class="border-r border-outline-variant px-3 py-2 text-body-sm text-on-surface tabular-nums whitespace-nowrap"><span data-design-text-token="body-sm">' + esc(r.neededBy) + '</span></td>' +
        '<td class="border-r border-outline-variant px-3 py-2 text-body-sm text-on-surface whitespace-nowrap"><span data-design-text-token="body-sm">' + esc(r.projectText) + '</span></td>' +
        '<td class="border-r border-outline-variant px-3 py-2 text-body-sm text-on-surface-variant whitespace-nowrap"><span data-design-text-token="body-sm">' + esc(r.contact) + '</span></td>' +
        '<td class="border-r border-outline-variant px-3 py-2 text-body-sm text-on-surface-variant whitespace-nowrap"><span data-design-text-token="body-sm">' + esc(r.categories) + '</span></td>' +
        '<td class="border-r border-outline-variant px-3 py-2 font-mono text-mono-sm text-on-surface text-right tabular-nums"><span data-design-text-token="mono-sm">' + esc(r.itemCount) + '</span></td>' +
        '<td class="px-3 py-2 whitespace-nowrap"><span class="inline-block text-label-sm ' + badge + ' px-2 py-0.5 rounded" data-design-text-token="label-sm">' + esc(r.status) + '</span></td></tr>';
    }).join('');
  }
  function renderPOs(records) {
    var tb = $('issued-po-tbody'); if (!tb) return;
    tb.innerHTML = (records || []).map(function (r, i) {
      var poCell = '<span data-design-text-token="mono-sm">' + esc(r.poNo) + '</span>';
      // Keep the original click-to-open behaviour for the two demo POs.
      try {
        if (typeof poData !== 'undefined') {
          var keys = Object.keys(poData);
          for (var j = 0; j < keys.length; j++) {
            if (poData[keys[j]].number === r.poNo) {
              poCell = '<button type="button" onclick="showPoEntryWorkspace(); switchPo(\'' + keys[j] + '\', document.querySelectorAll(\'.po-tab\')[' + j + '])" class="underline hover:opacity-80" data-design-text-token="mono-sm">' + esc(r.poNo) + '</button>';
              break;
            }
          }
        }
      } catch (e) {}
      var statusCls = r.status === 'Pending PO' ? 'text-error' : '';
      return '<tr data-status="' + esc(r.status) + '" data-vendor="' + esc(r.vendor) + '" data-pr="' + esc(r.prRef) + '" data-date="' + esc(r.orderDate) + '" data-items-json="' + esc(r.itemsJson || '') + '" data-pending-json="' + esc(r.poPendingJson || '') + '" class="' + rowAlt(i, 'border-b border-outline-variant hover:bg-surface-container/60') + '">' +
        '<td class="border-r border-outline-variant bg-surface-container px-2 py-2 font-mono text-label-sm text-on-surface-variant text-center tabular-nums"><span data-design-text-token="label-sm">' + (i + 1) + '</span></td>' +
        '<td class="border-r border-outline-variant px-3 py-2 font-mono text-mono-sm text-primary whitespace-nowrap cursor-pointer" title="Click to view PO details">' + poCell + '</td>' +
        '<td class="border-r border-outline-variant px-3 py-2 text-body-sm text-on-surface whitespace-nowrap"><span data-design-text-token="body-sm">' + esc(r.vendor) + '</span></td>' +
        '<td class="border-r border-outline-variant px-3 py-2 font-mono text-mono-sm text-on-surface-variant whitespace-nowrap"><span data-design-text-token="mono-sm">' + esc(r.prRef) + '</span></td>' +
        '<td class="border-r border-outline-variant px-3 py-2 text-body-sm text-on-surface-variant tabular-nums whitespace-nowrap"><span data-design-text-token="body-sm">' + esc(r.orderDate) + '</span></td>' +
        '<td class="border-r border-outline-variant px-3 py-2 text-body-sm text-on-surface-variant tabular-nums whitespace-nowrap"><span data-design-text-token="body-sm">' + esc(r.deliveryBy) + '</span></td>' +
        '<td class="border-r border-outline-variant px-3 py-2 font-mono text-mono-sm text-on-surface text-right tabular-nums whitespace-nowrap"><span data-design-text-token="mono-sm">' + esc(r.grandTotalText) + '</span></td>' +
        '<td class="border-r border-outline-variant px-3 py-2 whitespace-nowrap"><span class="inline-block text-label-sm bg-surface-container border border-outline-variant ' + statusCls + ' px-2 py-0.5 rounded" data-design-text-token="label-sm">' + esc(r.status) + '</span></td>' +
        '<td class="px-3 py-2 text-body-sm text-on-surface-variant whitespace-nowrap"><span data-design-text-token="body-sm">' + esc(String(r.source || '').replace(/(\s+(edit|delete))+\s*$/i, '').trim()) + '</span></td></tr>';
    }).join('');
  }
  function renderInvoices(records) {
    var tb = $('received-inv-tbody'); if (!tb) return;
    tb.innerHTML = (records || []).map(function (r, i) {
      var qc = r.qcStatus === 'Pass'
        ? '<span class="inline-block text-label-sm bg-primary-container text-on-primary-container px-2 py-0.5 rounded" data-design-text-token="label-sm">Pass</span>'
        : '<span class="inline-block text-label-sm bg-surface-container border border-outline-variant text-error px-2 py-0.5 rounded" data-design-text-token="label-sm">' + esc(r.qcStatus || 'QC Hold') + '</span>';
      var pdfLabel = String(r.pdfName || '').replace(/(\s+(edit|delete))+\s*$/i, '').trim() || 'Pending PDF';
      var pdfCell = r.pdfFileId
        ? '<button type="button" data-pdf-file-id="' + esc(r.pdfFileId) + '" class="underline hover:opacity-80" title="Download from Google Drive">' + esc(pdfLabel) + '</button>'
        : '<span data-design-text-token="label-sm">' + esc(pdfLabel) + '</span>';
      return '<tr data-status="' + esc(r.qcStatus) + '" data-vendor="' + esc(r.vendor) + '" data-po="' + esc(r.poRef) + '" data-date="' + esc(r.recvDate) + '" data-taxable="' + esc(r.taxable || '') + '" data-gst-amt="' + esc(r.gstAmt || '') + '" class="' + rowAlt(i, 'border-b border-outline-variant hover:bg-surface-container/60') + '">' +
        '<td class="border-r border-outline-variant bg-surface-container px-2 py-2 font-mono text-label-sm text-on-surface-variant text-center tabular-nums"><span data-design-text-token="label-sm">' + (i + 1) + '</span></td>' +
        '<td class="border-r border-outline-variant px-3 py-2 font-mono text-mono-sm text-on-surface-variant whitespace-nowrap"><span data-design-text-token="mono-sm">' + esc(r.grnNo) + '</span></td>' +
        '<td class="border-r border-outline-variant px-3 py-2 font-mono text-mono-sm text-primary whitespace-nowrap cursor-pointer" title="Click to view invoice details"><span data-design-text-token="mono-sm">' + esc(r.invNo) + '</span></td>' +
        '<td class="border-r border-outline-variant px-3 py-2 text-body-sm text-on-surface tabular-nums whitespace-nowrap"><span data-design-text-token="body-sm">' + esc(r.recvDate) + '</span></td>' +
        '<td class="border-r border-outline-variant px-3 py-2 font-mono text-mono-sm text-on-surface-variant whitespace-nowrap"><span data-design-text-token="mono-sm">' + esc(r.poRef) + '</span></td>' +
        '<td class="border-r border-outline-variant px-3 py-2 text-body-sm text-on-surface whitespace-nowrap"><span data-design-text-token="body-sm">' + esc(r.vendor) + '</span></td>' +
        '<td class="border-r border-outline-variant px-3 py-2 font-mono text-mono-sm text-on-surface text-right tabular-nums whitespace-nowrap"><span data-design-text-token="mono-sm">' + esc(r.totalAmt) + '</span></td>' +
        '<td class="border-r border-outline-variant px-3 py-2 whitespace-nowrap">' + qc + '</td>' +
        '<td class="px-3 py-2 font-mono text-label-sm ' + (r.pdfName ? 'text-primary' : 'text-on-surface-variant') + ' whitespace-nowrap">' + pdfCell + '</td></tr>';
    }).join('');
  }
  function renderPayments(records) {
    var tb = $('payment-ledger-tbody'); if (!tb) return;
    tb.innerHTML = (records || []).map(function (r, i) {
      var cnDn = fmtInr(r.creditNote) + ' / ' + fmtInr(r.debitNote);
      var balCls = (r.status === 'Overdue') ? 'text-error' : 'text-primary';
      var agingCls = String(r.aging || '').indexOf('Overdue') !== -1 ? 'text-error' : 'text-on-surface-variant';
      var statusBadge = r.status === 'Overdue'
        ? 'bg-surface-container border border-error text-error'
        : 'bg-surface-container border border-outline-variant text-on-surface-variant';
      return '<tr data-status="' + esc(r.status) + '" data-vendor="' + esc(r.vendor) + '" data-aging="' + esc(r.aging) + '" data-due="' + esc(r.dueDate) + '" data-paid="' + esc(r.amountPaid || '') + '" data-paydate="' + esc(r.payDate || '') + '" class="' + rowAlt(i, 'border-b border-outline-variant hover:bg-surface-container/60') + '">' +
        '<td class="border-r border-outline-variant bg-surface-container px-2 py-2 font-mono text-label-sm text-on-surface-variant text-center tabular-nums"><span data-design-text-token="label-sm">' + (i + 1) + '</span></td>' +
        '<td class="border-r border-outline-variant px-3 py-2 font-mono text-mono-sm text-primary whitespace-nowrap cursor-pointer" title="Click to view payment details"><span data-design-text-token="mono-sm">' + esc(r.invoiceLabel) + '</span></td>' +
        '<td class="border-r border-outline-variant px-3 py-2 text-body-sm text-on-surface whitespace-nowrap"><span data-design-text-token="body-sm">' + esc(r.vendor) + '</span></td>' +
        '<td class="border-r border-outline-variant px-3 py-2 font-mono text-mono-sm text-on-surface text-right tabular-nums whitespace-nowrap"><span data-design-text-token="mono-sm">' + esc(fmtInr(r.invoiceTotal)) + '</span></td>' +
        '<td class="border-r border-outline-variant px-3 py-2 font-mono text-mono-sm text-on-surface text-right tabular-nums whitespace-nowrap"><span data-design-text-token="mono-sm">' + esc(fmtInr(r.advance)) + '</span></td>' +
        '<td class="border-r border-outline-variant px-3 py-2 font-mono text-mono-sm text-on-surface-variant text-right tabular-nums whitespace-nowrap"><span data-design-text-token="mono-sm">' + esc(cnDn) + '</span></td>' +
        '<td class="border-r border-outline-variant px-3 py-2 font-mono text-mono-sm text-on-surface-variant whitespace-nowrap"><span data-design-text-token="mono-sm">' + esc(r.pdcNo || '—') + '</span></td>' +
        '<td class="border-r border-outline-variant px-3 py-2 font-mono text-mono-sm text-on-surface text-right tabular-nums whitespace-nowrap"><span data-design-text-token="mono-sm">' + esc(fmtInr(r.pdcVal)) + '</span></td>' +
        '<td class="border-r border-outline-variant px-3 py-2 font-mono text-mono-sm ' + balCls + ' text-right tabular-nums whitespace-nowrap"><span data-design-text-token="mono-sm">' + esc(r.balanceText || fmtInr(r.balanceNum)) + '</span></td>' +
        '<td class="border-r border-outline-variant px-3 py-2 text-label-sm ' + agingCls + ' whitespace-nowrap"><span data-design-text-token="label-sm">' + esc(r.aging) + '</span></td>' +
        '<td class="px-3 py-2 whitespace-nowrap"><span class="inline-block text-label-sm ' + statusBadge + ' px-2 py-0.5 rounded" data-design-text-token="label-sm">' + esc(r.status) + '</span></td></tr>';
    }).join('');
  }
  function renderPDCs(records) {
    var tb = $('pdc-tracking-tbody'); if (!tb) return;
    var opts = ['Issued', 'Cleared', 'On Hold', 'Bounced'];
    tb.innerHTML = (records || []).map(function (r, i) {
      var ref = [r.poRef, r.invoiceRef].filter(Boolean).join(' · ');
      var options = opts.map(function (o) {
        return '<option value="' + o + '"' + (o === r.status ? ' selected' : '') + '>' + o + '</option>';
      }).join('');
      return '<tr data-vendor="' + esc(r.vendor) + '" data-status="' + esc(r.status) + '" class="' + rowAlt(i, 'hover:bg-surface-container/60') + '">' +
        '<td class="border-r border-outline-variant bg-surface-container px-2 py-2 font-mono text-label-sm text-on-surface-variant text-center tabular-nums"><span data-design-text-token="label-sm">' + (i + 1) + '</span></td>' +
        '<td class="border-r border-outline-variant px-3 py-2 font-mono text-mono-sm text-primary whitespace-nowrap"><span data-design-text-token="mono-sm">' + esc(r.pdcNo) + '</span></td>' +
        '<td class="border-r border-outline-variant px-3 py-2 text-body-sm text-on-surface tabular-nums whitespace-nowrap"><span data-design-text-token="body-sm">' + esc(r.dueDate) + '</span></td>' +
        '<td class="border-r border-outline-variant px-3 py-2 text-body-sm text-on-surface whitespace-nowrap"><span data-design-text-token="body-sm">' + esc(r.vendor) + '</span></td>' +
        '<td class="border-r border-outline-variant px-3 py-2 font-mono text-mono-sm text-on-surface-variant whitespace-nowrap"><span data-design-text-token="mono-sm">' + esc(ref) + '</span></td>' +
        '<td class="border-r border-outline-variant px-3 py-2 font-mono text-mono-sm text-on-surface text-right tabular-nums whitespace-nowrap"><span data-design-text-token="mono-sm">' + esc(r.amountText || fmtInr(r.amountNum)) + '</span></td>' +
        '<td class="px-3 py-2 whitespace-nowrap"><select aria-label="Status ' + esc(r.pdcNo) + '" class="bg-surface-container text-on-surface border border-outline-variant rounded px-2 py-1 text-label-sm focus:border-primary focus:ring-0">' + options + '</select></td></tr>';
    }).join('');
  }
  function editBtns(editFn, deleteFn, label) {
    return '<button type="button" onclick="' + editFn + '(this)" aria-label="Edit ' + label + '" class="text-primary p-1 rounded hover:bg-surface-container-high"><svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></svg></button>' +
      '<button type="button" onclick="' + deleteFn + '(this)" aria-label="Delete ' + label + '" class="text-error p-1 rounded hover:bg-surface-container-high"><svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/></svg></button>';
  }
  function renderProjects(records) {
    var list = $('projects-list'); if (!list) return;
    list.innerHTML = (records || []).map(function (r) {
      return '<article class="proj-item bg-surface-container-low border border-outline-variant rounded-lg p-gutter-md flex flex-col gap-gutter-xs" data-name="' + esc(r.name) + '" data-entity="' + esc(r.entity) + '" data-gstin="' + esc(r.gstin) + '" data-address="' + esc(r.address) + '">' +
        '<div class="flex items-start justify-between gap-2"><div class="flex flex-col">' +
        '<span class="proj-title text-title-sm text-on-surface" data-design-text-token="title-sm">' + esc(r.name) + '</span>' +
        '<span class="proj-entity text-body-sm text-on-surface-variant" data-design-text-token="body-sm">' + esc(r.entity) + '</span></div>' +
        '<div class="flex items-center gap-1">' + editBtns('editProject', 'deleteProject', 'project') + '</div></div>' +
        '<span class="proj-addr text-label-sm text-on-surface-variant" data-design-text-token="label-sm">' + esc(r.address) + '</span>' +
        '<span class="text-label-sm text-on-surface-variant tabular-nums" data-design-text-token="label-sm">GSTIN: ' + esc(r.gstin) + '</span></article>';
    }).join('');
  }
  function renderLocations(records) {
    var list = $('locations-list'); if (!list) return;
    list.innerHTML = (records || []).map(function (r) {
      return '<article class="loc-item bg-surface-container-low border border-outline-variant rounded-lg p-gutter-md flex flex-col gap-gutter-xs" data-project="' + esc(r.project) + '" data-name="' + esc(r.name) + '" data-address="' + esc(r.address) + '" data-contact="' + esc(r.contact) + '" data-map="' + esc(r.mapUrl) + '">' +
        '<div class="flex items-start justify-between gap-2">' +
        '<span class="loc-title text-title-sm text-on-surface" data-design-text-token="title-sm">' + esc(r.project) + ' — ' + esc(r.name) + '</span>' +
        '<div class="flex items-center gap-1">' + editBtns('editLocationItem', 'deleteLocationItem', 'location') + '</div></div>' +
        '<p class="loc-addr text-label-sm text-on-surface-variant" data-design-text-token="label-sm">' + esc(r.address) + '</p>' +
        '<span class="loc-contact text-body-sm text-primary tabular-nums" data-design-text-token="body-sm">' + esc(r.contact) + '</span></article>';
    }).join('');
  }
  function renderMaterials(records) {
    var list = $('materials-catalog-list'); if (!list) return;
    list.innerHTML = (records || []).map(function (r) {
      var label = (r.spec && r.spec !== '—') ? r.category + ' · ' + r.type + ' (' + r.spec + ')' : r.category + ' · ' + r.type;
      return '<div class="mat-item py-1.5 flex items-center justify-between gap-2" data-cat="' + esc(r.category) + '" data-type="' + esc(r.type) + '" data-spec="' + esc(r.spec) + '" data-units="' + esc(r.units) + '">' +
        '<span data-design-text-token="body-sm">' + esc(label) + '</span>' +
        '<div class="flex items-center gap-2 shrink-0"><span class="font-mono text-mono-sm text-on-surface-variant" data-design-text-token="mono-sm">' + esc(r.units) + '</span>' +
        editBtns('editMaterialItem', 'deleteMaterialItem', 'material') + '</div></div>';
    }).join('');
  }
  function renderVendors(records) {
    var list = $('vendors-saved-list'); if (!list) return;
    list.innerHTML = (records || []).map(function (r) {
      return '<div class="vendor-item py-2 flex flex-col gap-0.5" data-name="' + esc(r.name) + '" data-cat="' + esc(r.category) + '" data-phone="' + esc(r.phone) + '" data-city="' + esc(r.city) + '" data-gstin="' + esc(r.gstin) + '" data-address="' + esc(r.address) + '">' +
        '<div class="flex items-center justify-between gap-2">' +
        '<span class="vendor-title" data-design-text-token="body-sm">' + esc(r.name) + ' · ' + esc(r.city) + '</span>' +
        '<div class="flex items-center gap-2 shrink-0"><span class="vendor-cat text-label-sm text-primary" data-design-text-token="label-sm">' + esc(r.category) + '</span>' +
        editBtns('editVendorItem', 'deleteVendorItem', 'vendor') + '</div></div>' +
        '<span class="vendor-addr text-label-sm text-on-surface-variant" data-design-text-token="label-sm">' + esc(r.address) + '</span>' +
        '<span class="vendor-gstin text-label-sm text-on-surface-variant tabular-nums" data-design-text-token="label-sm">GSTIN: ' + esc(r.gstin) + '</span></div>';
    }).join('');
  }
  function renderUsers(records) {
    var tb = $('admin-users-tbody'); if (!tb) return;
    tb.innerHTML = (records || []).map(function (u, i) {
      var badge = u.status === 'Inactive'
        ? '<span class="inline-block text-label-sm bg-surface-container border border-outline-variant text-on-surface-variant px-2 py-0.5 rounded" data-design-text-token="label-sm">Inactive</span>'
        : '<span class="inline-block text-label-sm bg-primary-container text-on-primary-container px-2 py-0.5 rounded" data-design-text-token="label-sm">Active</span>';
      return '<tr data-role="' + esc(u.role) + '" data-project="' + esc(u.project) + '" data-status="' + esc(u.status) + '" data-username="' + esc(u.username) + '" data-password="" class="' + rowAlt(i, 'border-b border-outline-variant hover:bg-surface-container/60') + '">' +
        '<td class="border-r border-outline-variant bg-surface-container px-2 py-2 font-mono text-label-sm text-on-surface-variant text-center tabular-nums"><span data-design-text-token="label-sm">' + (i + 1) + '</span></td>' +
        '<td class="border-r border-outline-variant px-3 py-2 font-mono text-mono-sm text-primary whitespace-nowrap"><span data-design-text-token="mono-sm">' + esc(u.userId) + '</span></td>' +
        '<td class="border-r border-outline-variant px-3 py-2 text-body-sm text-on-surface whitespace-nowrap"><span data-design-text-token="body-sm">' + esc(u.name) + '</span></td>' +
        '<td class="border-r border-outline-variant px-3 py-2 text-body-sm text-on-surface-variant whitespace-nowrap"><span data-design-text-token="body-sm">' + esc(u.role) + '</span></td>' +
        '<td class="border-r border-outline-variant px-3 py-2 text-body-sm text-on-surface whitespace-nowrap"><span data-design-text-token="body-sm">' + esc(u.project) + '</span></td>' +
        '<td class="border-r border-outline-variant px-3 py-2 font-mono text-mono-sm text-on-surface whitespace-nowrap"><span data-design-text-token="mono-sm">' + esc(u.username) + '</span></td>' +
        '<td class="border-r border-outline-variant px-3 py-2 font-mono text-mono-sm text-on-surface-variant whitespace-nowrap"><span data-design-text-token="mono-sm">••••••••</span></td>' +
        '<td class="border-r border-outline-variant px-3 py-2 font-mono text-mono-sm text-on-surface whitespace-nowrap"><span data-design-text-token="mono-sm">' + esc(u.contact) + '</span></td>' +
        '<td class="border-r border-outline-variant px-3 py-2 whitespace-nowrap">' + badge + '</td>' +
        '<td class="px-3 py-2 text-right whitespace-nowrap"><button type="button" onclick="editAdminUser(this)" class="text-primary p-1 rounded hover:bg-surface-container-high" aria-label="Edit ' + esc(u.name) + '"><svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></svg></button></td></tr>';
    }).join('');
    // Keep Admin -> Permissions roles in sync with the roles in Users.
    safeCall('refreshPermissionsRoleDropdown');
    safeCall('refreshUserFilterDropdowns');
  }
  function renderAudit(records) {
    var tb = $('audit-logs-tbody'); if (!tb) return;
    tb.innerHTML = (records || []).map(function (r, i) {
      var ts = fmtDmy(new Date(r.timestamp)) + ' ' + (function () {
        var d = new Date(r.timestamp); if (isNaN(d)) return '';
        return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
      })();
      return '<tr data-module="' + esc(r.module) + '" data-action="' + esc(r.action) + '" data-user="' + esc(r.username) + '" class="' + rowAlt(i, 'border-b border-outline-variant hover:bg-surface-container/60') + '">' +
        '<td class="border-r border-outline-variant bg-surface-container px-2 py-2 font-mono text-label-sm text-on-surface-variant text-center tabular-nums"><span data-design-text-token="label-sm">' + (i + 1) + '</span></td>' +
        '<td class="border-r border-outline-variant px-3 py-2 font-mono text-mono-sm text-on-surface-variant tabular-nums whitespace-nowrap"><span data-design-text-token="mono-sm">' + esc(r.timestamp ? ts : '') + '</span></td>' +
        '<td class="border-r border-outline-variant px-3 py-2 text-body-sm text-on-surface whitespace-nowrap"><span data-design-text-token="body-sm">' + esc(r.username) + '</span></td>' +
        '<td class="border-r border-outline-variant px-3 py-2 text-body-sm text-on-surface-variant whitespace-nowrap"><span data-design-text-token="body-sm">' + esc(r.module) + '</span></td>' +
        '<td class="border-r border-outline-variant px-3 py-2 font-mono text-mono-sm text-primary whitespace-nowrap"><span data-design-text-token="mono-sm">' + esc(r.recordId) + '</span></td>' +
        '<td class="border-r border-outline-variant px-3 py-2 whitespace-nowrap"><span class="inline-block text-label-sm bg-primary-container text-on-primary-container px-2 py-0.5 rounded" data-design-text-token="label-sm">' + esc(r.action) + '</span></td>' +
        '<td class="px-3 py-2 text-body-sm text-on-surface-variant whitespace-nowrap"><span data-design-text-token="body-sm">' + esc(r.details) + '</span></td></tr>';
    }).join('');
  }

  function inboxRow(cellsHtml, actionHtml) {
    return '<tr class="inbox-row hover:bg-surface-container/60">' + cellsHtml +
      '<td class="px-2.5 py-1.5 text-right whitespace-nowrap"><span class="inline-flex items-center gap-2">' + actionHtml + '</span></td></tr>';
  }
  function idxCell(i) {
    return '<td class="border-r border-outline-variant bg-surface-container px-2 py-1.5 font-mono text-label-sm text-on-surface-variant text-center tabular-nums"><span data-design-text-token="label-sm">' + (i + 1) + '</span></td>';
  }
  function monoCell(v, primary) {
    return '<td class="border-r border-outline-variant px-2.5 py-1.5 font-mono text-mono-sm ' + (primary ? 'text-primary' : 'text-on-surface-variant') + ' whitespace-nowrap"><span data-design-text-token="mono-sm">' + esc(v) + '</span></td>';
  }
  function textCell(v, cls) {
    return '<td class="border-r border-outline-variant px-2.5 py-1.5 text-body-sm ' + (cls || 'text-on-surface') + ' whitespace-nowrap"><span data-design-text-token="body-sm">' + esc(v) + '</span></td>';
  }
  function actionBtn(label, onclick) {
    return '<button type="button" onclick="' + onclick + '" class="text-label-sm text-primary font-title hover:underline" data-design-text-token="label-sm">' + label + '</button>';
  }
  function renderInbox() {
    var prs = cacheRecords('prs'), pos = cacheRecords('pos'), invs = cacheRecords('invoices'),
        pays = cacheRecords('payments'), enqs = cacheRecords('enquiries');
    var issuedPrNos = {};
    pos.forEach(function (r) {
      if (r.status && r.status !== 'Pending PO' && r.prRef) issuedPrNos[String(r.prRef).trim()] = 1;
    });
    var prStatusByNo = (typeof window !== 'undefined' && window.__portalPrStatusByNo) || {};
    var openPrs = prs.filter(function (r) {
      return r.status === 'Open' && !issuedPrNos[String(r.prNo || '').trim()] && prStatusByNo[String(r.prNo || '').trim()] !== 'PO Issued';
    });
    var pendingPos = pos.filter(function (r) { return r.status === 'Pending PO'; });
    var qcInv = invs.filter(function (r) { return r.qcStatus && r.qcStatus !== 'Pass'; });
    // Issued POs awaiting invoice/delivery belong in Invoice Received inbox.
    var invPendingPos = pos.filter(function (r) {
      return r.status === 'Pending Delivery' || r.status === 'Partially Delivered';
    });
    var invSeen = {};
    var invInboxRows = [];
    invPendingPos.forEach(function (r) {
      invInboxRows.push({ kind: 'po', poNo: r.poNo, vendor: r.vendor, status: r.status, amount: r.grandTotalText || '', deliveryBy: r.deliveryBy || '' });
      invSeen[String(r.poNo).trim()] = 1;
    });
    qcInv.forEach(function (r) {
      invInboxRows.push({ kind: 'inv', grnNo: r.grnNo, invNo: r.invNo, vendor: r.vendor, qcStatus: r.qcStatus, amount: r.totalAmt || '' });
    });
    var payByLabel = {};
    pays.forEach(function (r) { payByLabel[String(r.invoiceLabel || '').trim()] = r; });
    var _invLabelsSeen = {};
    var paymentPending = invs.map(function (r) {
      var label = String(r.invNo || '').trim();
      if (!label) return null;
      _invLabelsSeen[label] = 1;
      var pay = payByLabel[label] || null;
      var invTotal = parseNum(r.totalNum || r.totalAmt || (pay ? pay.invoiceTotal : 0));
      var bal = invTotal;
      if (pay) {
        bal = parseNum(pay.balanceNum);
        if (!bal && !(pay.balanceNum === 0 || pay.balanceNum === '0')) {
          bal = Math.max(0, invTotal - (parseNum(pay.advance) + parseNum(pay.creditNote) + parseNum(pay.debitNote) + parseNum(pay.pdcVal) + parseNum(pay.amountPaid)));
        }
      }
      if (!(bal > 0)) return null;
      if (pay && pay.status === 'Paid') return null;
      var due = pay ? (pay.dueDate || '') : '';
      var dueTs = null;
      try { dueTs = due && typeof parseDmy === 'function' ? parseDmy(due) : null; } catch (e) {}
      var _now = new Date(); _now.setHours(0, 0, 0, 0);
      var isOver = !!((pay && pay.status === 'Overdue') || (dueTs && dueTs < _now.getTime()));
      var agingText = (pay && pay.aging) || '';
      if (!agingText && dueTs) {
        var _days = Math.round((_now.getTime() - dueTs) / 86400000);
        agingText = _days > 0 ? (_days + ' days overdue') : (_days === 0 ? 'Due today' : ((-_days) + ' days left'));
      }
      var statusText = isOver ? 'Overdue' : ((pay && pay.status) ? pay.status : 'Pending');
      if (r.qcStatus && r.qcStatus !== 'Pass') statusText = 'On Hold (QC)';
      return { invoiceLabel: label, vendor: (pay && pay.vendor) || r.vendor || '', aging: agingText, balanceNum: bal, status: statusText, _over: isOver ? 1 : 0, _due: due };
    }).filter(Boolean);
    pays.forEach(function (r) {
      var label = String(r.invoiceLabel || '').trim();
      if (!label || _invLabelsSeen[label]) return;
      var bal = parseNum(r.balanceNum);
      if (bal > 0 && r.status !== 'Paid') paymentPending.push({ invoiceLabel: label, vendor: r.vendor || '', aging: r.aging || '', balanceNum: bal, status: r.status === 'Overdue' ? 'Overdue' : (r.status || 'Pending'), _over: r.status === 'Overdue' ? 1 : 0, _due: r.dueDate || '' });
    });
    paymentPending.sort(function (a, b) { return (b._over - a._over) || String(a._due || '').localeCompare(String(b._due || '')); });
    var overdue = paymentPending;
    var enqPending = enqs.filter(function (r) {
      var ref = String(r.prRef || r.prNo || '').trim();
      var prPart = ref.split(' · ')[0].trim();
      if (issuedPrNos[ref] || issuedPrNos[prPart]) return false;
      return !r.status || r.status.indexOf('MD Approval') !== -1 || r.status === 'Pending';
    });

    var t;
    t = $('inbox-tbl-req') && $('inbox-tbl-req').querySelector('tbody');
    if (t) t.innerHTML = openPrs.map(function (r, i) {
      return inboxRow(idxCell(i) + monoCell(r.prNo, true) + textCell(r.neededBy) +
        textCell(r.projectText) + textCell(r.categories, 'text-on-surface-variant') +
        '<td class="border-r border-outline-variant px-2.5 py-1.5 font-mono text-mono-sm text-on-surface text-right tabular-nums"><span data-design-text-token="mono-sm">' + esc(r.itemCount) + '</span></td>',
        actionBtn('Send Enquiry →', "openEnquiryForPr('" + esc(r.prNo) + "')"));
    }).join('');
    t = $('inbox-tbl-enq') && $('inbox-tbl-enq').querySelector('tbody');
    if (t) t.innerHTML = enqPending.map(function (r, i) {
      var vendors = '', total = '', cats = '';
      try { var a = JSON.parse(r.awardsJson || '{}'); vendors = Object.keys(a.byVendor || {}).join(' & '); total = a.grandTotal ? fmtInr(a.grandTotal) : ''; } catch (e) {}
      try {
        var items = JSON.parse(r.selectedItemsJson || '[]');
        var set = {}; items.forEach(function (it) { if (it.category) set[it.category] = 1; });
        cats = Object.keys(set).join(', ');
      } catch (e) {}
      return inboxRow(idxCell(i) + monoCell((r.prRef ? r.prRef + ' · ' : '') + r.id, true) +
        textCell(vendors) + textCell(cats, 'text-on-surface-variant') +
        '<td class="border-r border-outline-variant px-2.5 py-1.5 font-mono text-mono-sm text-on-surface text-right tabular-nums whitespace-nowrap"><span data-design-text-token="mono-sm">' + esc(total) + '</span></td>' +
        '<td class="border-r border-outline-variant px-2.5 py-1.5 whitespace-nowrap"><span class="text-label-sm text-primary" data-design-text-token="label-sm">MD Approval</span></td>',
        actionBtn('Review &amp; Approve →', 'openComparisonInEnquiry()'));
    }).join('');
    t = $('inbox-tbl-po') && $('inbox-tbl-po').querySelector('tbody');
    if (t) t.innerHTML = pendingPos.map(function (r, i) {
      return inboxRow(idxCell(i) + monoCell(r.poNo, true) + textCell(r.deliveryBy) + textCell(r.vendor) +
        '<td class="border-r border-outline-variant px-2.5 py-1.5 font-mono text-mono-sm text-on-surface text-right tabular-nums whitespace-nowrap"><span data-design-text-token="mono-sm">' + esc(r.grandTotalText) + '</span></td>' +
        '<td class="border-r border-outline-variant px-2.5 py-1.5 whitespace-nowrap"><span class="text-label-sm text-error" data-design-text-token="label-sm">' + esc(r.status) + '</span></td>',
        actionBtn('Open PO →', "openPendingPoEntry('" + esc(r.poNo) + "')"));
    }).join('');
    t = $('inbox-tbl-inv') && $('inbox-tbl-inv').querySelector('tbody');
    if (t) t.innerHTML = invInboxRows.map(function (r, i) {
      if (r.kind === 'po') {
        return inboxRow(idxCell(i) + monoCell(r.poNo + ' · Awaiting Invoice', true) + textCell(r.vendor) +
          '<td class="border-r border-outline-variant px-2.5 py-1.5 text-body-sm text-on-surface-variant whitespace-nowrap"><span data-design-text-token="body-sm">' + esc(r.status) + (r.deliveryBy ? ' · ' + r.deliveryBy : '') + '</span></td>' +
          '<td class="border-r border-outline-variant px-2.5 py-1.5 font-mono text-mono-sm text-on-surface text-right tabular-nums whitespace-nowrap"><span data-design-text-token="mono-sm">' + esc(r.amount) + '</span></td>' +
          '<td class="border-r border-outline-variant px-2.5 py-1.5 whitespace-nowrap"><span class="text-label-sm text-error" data-design-text-token="label-sm">' + esc(r.status) + '</span></td>',
          actionBtn('Receive Invoice →', "openInvoiceForPo('" + esc(r.poNo) + "')"));
      }
      return inboxRow(idxCell(i) + monoCell((r.grnNo ? r.grnNo + ' · ' : '') + r.invNo, true) + textCell(r.vendor) +
        '<td class="border-r border-outline-variant px-2.5 py-1.5 text-body-sm text-error whitespace-nowrap"><span data-design-text-token="body-sm">QC Variance</span></td>' +
        '<td class="border-r border-outline-variant px-2.5 py-1.5 font-mono text-mono-sm text-on-surface text-right tabular-nums whitespace-nowrap"><span data-design-text-token="mono-sm">' + esc(r.amount) + '</span></td>' +
        '<td class="border-r border-outline-variant px-2.5 py-1.5 whitespace-nowrap"><span class="text-label-sm text-error" data-design-text-token="label-sm">' + esc(r.qcStatus) + '</span></td>',
        actionBtn('Review QC →', "switchModule('inv')"));
    }).join('');
    t = $('inbox-tbl-pay') && $('inbox-tbl-pay').querySelector('tbody');
    if (t) t.innerHTML = overdue.map(function (r, i) {
      return inboxRow(idxCell(i) + monoCell(r.invoiceLabel, true) + textCell(r.vendor) +
        '<td class="border-r border-outline-variant px-2.5 py-1.5 text-label-sm text-error whitespace-nowrap"><span data-design-text-token="label-sm">' + esc(r.aging) + '</span></td>' +
        '<td class="border-r border-outline-variant px-2.5 py-1.5 font-mono text-mono-sm text-error text-right tabular-nums whitespace-nowrap"><span data-design-text-token="mono-sm">' + esc(r.balanceText || fmtInr(r.balanceNum)) + '</span></td>' +
        '<td class="border-r border-outline-variant px-2.5 py-1.5 whitespace-nowrap"><span class="text-label-sm text-error" data-design-text-token="label-sm">' + esc(r.status) + '</span></td>',
        actionBtn('Settle Payment →', "openPaymentForInvoice('" + esc(r.invoiceLabel) + "')"));
    }).join('');

    var counts = [openPrs.length, enqPending.length, pendingPos.length, invInboxRows.length, overdue.length];
    document.querySelectorAll('.inbox-cat-section .inbox-cat-badge').forEach(function (b, i) {
      if (counts[i] !== undefined) b.textContent = counts[i] + ' pending';
    });
    var total = counts.reduce(function (a, b) { return a + b; }, 0);
    var hb = $('inbox-header-badge'); if (hb) hb.textContent = total + ' pending';
    var db = $('inbox-desk-badge'); if (db) db.textContent = String(total);
    var mb = $('inbox-mob-badge'); if (mb) mb.textContent = 'Inbox (' + total + ')';
  }

  /* ============================ FILES / DRIVE ============================ */
  function fileToBase64(file) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function () { resolve(String(reader.result || '')); };
      reader.onerror = function () { reject(new Error('Could not read file ' + file.name)); };
      reader.readAsDataURL(file);
    });
  }
  function shrinkDataUrl(dataUrl, maxW) {
    if (!dataUrl || dataUrl.length < 45000) return Promise.resolve(dataUrl || '');
    return new Promise(function (resolve) {
      var img = new Image();
      img.onload = function () {
        try {
          var scale = Math.min(1, (maxW || 480) / img.width);
          var canvas = document.createElement('canvas');
          canvas.width = Math.round(img.width * scale);
          canvas.height = Math.round(img.height * scale);
          canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
          var isJpeg = /^data:image\/jpe?g/.test(dataUrl);
          resolve(canvas.toDataURL(isJpeg ? 'image/jpeg' : 'image/png', 0.85));
        } catch (e) { resolve(dataUrl); }
      };
      img.onerror = function () { resolve(dataUrl); };
      img.src = dataUrl;
    });
  }
  var MAX_UPLOAD_BYTES = 60 * 1024 * 1024;    // 60 MB hard limit
  var SINGLE_UPLOAD_LIMIT = 8 * 1024 * 1024;   // <= 8 MB: one request
  var UPLOAD_CHUNK_BYTES = 3 * 1024 * 1024;    // larger: resumable chunks
  function uploadFile(file, folder, linkedEntity, linkedId) {
    if (!file) return Promise.resolve(null);
    if (file.size > MAX_UPLOAD_BYTES) {
      toast('"' + file.name + '" is over the 60 MB upload limit — saved the record without the file. Please split/compress it below 60 MB.', true);
      return Promise.resolve(null);
    }
    if (file.size <= SINGLE_UPLOAD_LIMIT) {
      return fileToBase64(file).then(function (dataUrl) {
        return apiCall('uploadFile', {
          folder: folder, fileName: file.name, mimeType: file.type || 'application/octet-stream',
          dataBase64: dataUrl, linkedEntity: linkedEntity || '', linkedId: linkedId || ''
        }, { label: 'Uploading ' + file.name + ' to Google Drive…' });
      }).then(function (res) { return res.file || null; });
    }
    // Large file: resumable Drive upload in 3 MB chunks (server action
    // uploadStart/uploadChunk in Code.gs). Progress shows chunk i/N.
    var totalChunks = Math.ceil(file.size / UPLOAD_CHUNK_BYTES);
    var uploadId = 'upl-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
    var result = null;
    var chain = apiCall('uploadStart', {
      folder: folder, fileName: file.name, mimeType: file.type || 'application/octet-stream',
      totalSize: file.size, linkedEntity: linkedEntity || '', linkedId: linkedId || ''
    }, { label: 'Preparing upload of ' + file.name + '…' });
    for (let ci = 0; ci < totalChunks; ci++) {
      chain = chain.then(function () {
        if (result) return result;
        var start = ci * UPLOAD_CHUNK_BYTES;
        var end = Math.min(file.size, start + UPLOAD_CHUNK_BYTES);
        return fileToBase64(file.slice(start, end)).then(function (dataUrl) {
          return apiCall('uploadChunk', {
            uploadId: uploadId, chunkIndex: ci, start: start, end: end,
            totalSize: file.size, dataBase64: dataUrl
          }, { label: 'Uploading ' + file.name + ' — chunk ' + (ci + 1) + '/' + totalChunks + '…' });
        }).then(function (res) { if (res.done) result = res.file; return result; });
      });
    }
    return chain.then(function () {
      if (!result) throw new Error('Upload of "' + file.name + '" did not complete. Please retry.');
      return result;
    });
  }
  function downloadDriveFile(fileId) {
    apiCall('downloadFile', { fileId: fileId }, { label: 'Downloading from Google Drive…' })
      .then(function (res) {
        var bin = atob(res.dataBase64 || '');
        var bytes = new Uint8Array(bin.length);
        for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        var url = URL.createObjectURL(new Blob([bytes], { type: res.mimeType || 'application/octet-stream' }));
        var a = document.createElement('a');
        a.href = url; a.download = res.fileName || 'download';
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(function () { URL.revokeObjectURL(url); }, 5000);
      })
      .catch(function (err) { toast('Download failed: ' + err.message, true); });
  }
  function selectedInvoicePdf() {
    try { if (typeof selectedInvPdfRenamedFile !== 'undefined' && selectedInvPdfRenamedFile) return selectedInvPdfRenamedFile; } catch (e) {}
    try { if (typeof selectedInvPdfRawFile !== 'undefined' && selectedInvPdfRawFile) return selectedInvPdfRawFile; } catch (e) {}
    return null;
  }
  function uploadSelectedInvoicePdf(linkedEntity, linkedId) {
    var f = selectedInvoicePdf();
    if (!f) return Promise.resolve(null);
    var key = f.name + '|' + f.size + '|' + f.lastModified;
    if (key === lastUploadedPdfKey && pdfIdByName[f.name]) {
      return Promise.resolve({ fileId: pdfIdByName[f.name], name: f.name });
    }
    return uploadFile(f, 'invoices', linkedEntity, linkedId).then(function (meta) {
      if (meta) { pdfIdByName[meta.name] = meta.fileId; lastUploadedPdfKey = key; }
      return meta;
    });
  }

  /* ============================ SETTINGS ============================ */
  var applyingRemote = false;
  function applySettings(s) {
    if (!s) return;
    applyingRemote = true;
    try {
      if (s.roleLabels) {
        try {
          if (typeof roleKeyLabels !== 'undefined') {
            Object.keys(s.roleLabels).forEach(function (k) { roleKeyLabels[k] = s.roleLabels[k]; });
          }
        } catch (e) {}
      }
      if (s.permissions && typeof rolePermissionsStore !== 'undefined') {
        Object.keys(s.permissions).forEach(function (k) { rolePermissionsStore[k] = s.permissions[k]; });
        safeCall('refreshPermissionsRoleDropdown');
        safeCall('loadRolePermissions', $('perms-role-select') ? $('perms-role-select').value : 'APPROVER');
        // Saved permissions load AFTER the initial login apply (which used
        // code defaults) — re-apply so nav/buttons reflect the saved matrix.
        safeCall('applyRolePermissions', (typeof activeRoleKey !== 'undefined' ? activeRoleKey : undefined));
      }
      if (s.receipt && typeof receiptSettingsStore !== 'undefined') {
        Object.keys(s.receipt).forEach(function (sec) {
          if (receiptSettingsStore[sec] && typeof s.receipt[sec] === 'object') {
            Object.assign(receiptSettingsStore[sec], s.receipt[sec]);
          }
        });
        safeCall('loadReceiptSection', $('receipt-section-select') ? $('receipt-section-select').value : 'po');
        safeCall('updateReceiptPreview');
      }
      if (s.branding) {
        var bn = $('portal-brand-name-input'), bs = $('portal-brand-subtitle-input');
        if (bn && s.branding.companyName) bn.value = s.branding.companyName;
        if (bs && s.branding.subtitle) bs.value = s.branding.subtitle;
        try { if (typeof portalLogoDataUrl !== 'undefined') portalLogoDataUrl = s.branding.logoDataUrl || ''; } catch (e) {}
        if (typeof window.applyPortalBranding === 'function') window.applyPortalBranding(false);
      }
      if (s.poNumbering && typeof poNumberingState !== 'undefined') {
        Object.assign(poNumberingState, s.poNumbering);
        safeCall('updatePoNumberInput');
      }
      if (s.prNumbering && typeof prProjectSiteNumberingStore !== 'undefined') {
        Object.keys(s.prNumbering).forEach(function (k) { prProjectSiteNumberingStore[k] = s.prNumbering[k]; });
        safeCall('loadProjectPrNumbering');
      }
      if (typeof s.qcTolerance !== 'undefined' && s.qcTolerance !== null) {
        try { qcTolerancePct = parseNum(s.qcTolerance); } catch (e) {}
        var disp = $('master-tol-display'), badge = $('inv-tolerance-badge');
        if (disp) disp.textContent = '±' + qcTolerancePct + '%';
        if (badge) badge.textContent = 'Tolerance: ±' + qcTolerancePct + '% (Master)';
      }
    } catch (e) { /* settings apply must never block login */ }
    applyingRemote = false;
  }
  function currentBranding() {
    var logo = '';
    try { logo = portalLogoDataUrl || ''; } catch (e) {}
    return {
      companyName: $('portal-brand-name-input') ? $('portal-brand-name-input').value.trim() : '',
      subtitle: $('portal-brand-subtitle-input') ? $('portal-brand-subtitle-input').value.trim() : '',
      logoDataUrl: logo
    };
  }
  function syncBranding() {
    var b = currentBranding();
    var jobs = [shrinkDataUrl(b.logoDataUrl).then(function (small) { b.logoDataUrl = small; })];
    if (pendingPortalLogoFile) {
      var logoFile = pendingPortalLogoFile;
      jobs.push(uploadFile(logoFile, 'logos', 'settings', 'branding')
        .then(function () { pendingPortalLogoFile = null; })
        .catch(function (e) {
          pendingPortalLogoFile = null;
          toast('Logo upload to Drive failed (settings still saved): ' + e.message, true);
        }));
    }
    return Promise.all(jobs).then(function () { return setSetting('branding', b); });
  }
  function syncReceiptSettings() {
    var copy;
    try { copy = JSON.parse(JSON.stringify(receiptSettingsStore)); } catch (e) { return Promise.resolve(); }
    var sec = $('receipt-section-select') ? $('receipt-section-select').value : 'po';
    var jobs = [];
    // Upload logo/signature files chosen earlier — only now, on Save.
    if (pendingReceiptLogoFile) {
      var lf = pendingReceiptLogoFile;
      jobs.push(uploadFile(lf, 'logos', 'settings', 'receipt-' + sec)
        .then(function () { pendingReceiptLogoFile = null; })
        .catch(function (e) { pendingReceiptLogoFile = null; toast('Receipt logo upload failed (settings still saved): ' + e.message, true); }));
    }
    if (pendingReceiptSignFile) {
      var sf = pendingReceiptSignFile;
      jobs.push(uploadFile(sf, 'logos', 'settings', 'receipt-' + sec)
        .then(function () { pendingReceiptSignFile = null; })
        .catch(function (e) { pendingReceiptSignFile = null; toast('Signature upload failed (settings still saved): ' + e.message, true); }));
    }
    Object.keys(copy).forEach(function (skey) {
      var s = copy[skey] || {};
      if (s.logoDataUrl) jobs.push(shrinkDataUrl(s.logoDataUrl).then(function (v) { s.logoDataUrl = v; }));
      if (s.signDataUrl) jobs.push(shrinkDataUrl(s.signDataUrl).then(function (v) { s.signDataUrl = v; }));
    });
    return Promise.all(jobs).then(function () { return setSetting('receipt', copy); });
  }

  /* ============================ BOOTSTRAP ============================ */
  function hasAnyServerData(data) {
    if (!data) return false;
    return ['prs', 'pos', 'invoices', 'payments', 'projects', 'vendors', 'locations', 'materials']
      .some(function (k) { return (data[k] || []).length > 0; });
  }
  function seedFromCurrentDom() {
    // Empty database: do NOT copy any on-screen/demo rows into Sheets.
    // Only persist the signed-in admin account (already on the server) and
    // the default settings stores, so the portal starts clean with zero
    // records. Masters/transactions are entered by the user after login.
    var serverUsers = cacheRecords('users').map(function (u) {
      return Object.assign({}, u, { password: '' });
    });
    return syncCollection('users', serverUsers)
      .then(function () { return Promise.all([
        setSetting('permissions', cloneStore('rolePermissionsStore')),
        setSetting('roleLabels', cloneStore('roleKeyLabels')),
        setSetting('receipt', cloneStore('receiptSettingsStore')),
        setSetting('poNumbering', cloneStore('poNumberingState')),
        setSetting('prNumbering', cloneStore('prProjectSiteNumberingStore')),
        setSetting('qcTolerance', safeGet('qcTolerancePct')),
        setSetting('seeded', { at: new Date().toISOString(), by: session.user.username, source: 'empty-start' })
      ]); })
      .then(function () { toast('Connected to Google Sheets — portal starts empty. Enter Masters first.'); });
  }
  function safeGet(name) { try { return eval(name); } catch (e) { return undefined; } }
  function cloneStore(name) {
    try { return JSON.parse(JSON.stringify(eval(name))); } catch (e) { return {}; }
  }
  function nextSeq(store, prefix) {
    var max = 0;
    (store || []).forEach(function (d) {
      var m = String(d.id || '').match(/(\d+)$/);
      if (m) max = Math.max(max, parseInt(m[1], 10));
    });
    return max + 1;
  }
  function loadDrafts(data) {
    try {
      if (typeof prDraftsStore !== 'undefined') {
        prDraftsStore.length = 0;
        (data.prDrafts || []).forEach(function (r) {
          var rows = []; try { rows = JSON.parse(r.itemsJson || '[]'); } catch (e) {}
          prDraftsStore.push({
            id: r.id, prNo: r.prNo, prDate: r.prDate, neededBy: r.neededBy,
            projectVal: r.projectVal, projectText: r.projectText, contact: r.contact,
            catStr: r.catStr, rows: rows
          });
        });
        try { prDraftSeq = nextSeq(prDraftsStore); } catch (e) {}
        safeCall('renderPrDrafts');
      }
    } catch (e) {}
    try {
      if (typeof enqDraftsStore !== 'undefined') {
        enqDraftsStore.length = 0;
        (data.enqDrafts || []).forEach(function (r) {
          var values = []; try { values = JSON.parse(r.valuesJson || '[]'); } catch (e) {}
          enqDraftsStore.push({ id: r.id, quoteNo: r.quoteNo, quoteDate: r.quoteDate, leadTime: r.leadTime, vendor: r.vendor, values: values, prRef: r.prRef || '' });
        });
        try { enqDraftSeq = nextSeq(enqDraftsStore); } catch (e) {}
        safeCall('renderEnqDrafts');
      }
    } catch (e) {}
    try {
      if (typeof poDraftsStore !== 'undefined') {
        poDraftsStore.length = 0;
        (data.poDrafts || []).forEach(function (r) { poDraftsStore.push(Object.assign({}, r)); });
        try { poDraftSeq = nextSeq(poDraftsStore); } catch (e) {}
        safeCall('renderPoDrafts');
      }
    } catch (e) {}
    try {
      if (typeof invDraftsStore !== 'undefined') {
        invDraftsStore.length = 0;
        (data.invDrafts || []).forEach(function (r) { invDraftsStore.push(Object.assign({}, r)); });
        try { invDraftSeq = nextSeq(invDraftsStore); } catch (e) {}
        safeCall('renderInvDrafts');
      }
    } catch (e) {}
  }
  function renderAllFromData(data) {
    renderPRs(data.prs); renderPOs(data.pos); renderInvoices(data.invoices);
    renderPayments(data.payments); renderPDCs(data.pdcs);
    renderProjects(data.projects); renderLocations(data.locations);
    renderMaterials(data.materials); renderVendors(data.vendors);
    renderUsers(data.users); renderAudit(data.auditLog);
    loadDrafts(data);
    renderInbox();
    refreshTableFilters();
    safeCall('refreshAllDropdowns');
  }
  function processBootstrapData(data) {
    data = data || {};
    Object.keys(KEYFIELDS).forEach(function (entity) {
      if (entity === 'users') cacheSet(entity, data.users);
      else cacheSet(entity, data[entity]);
    });
    cacheSettings = data.settings || {};
    // One enquiry per PR: drop duplicate enquiry records for the same PR
    // (created by repeated Send Enquiry clicks before this fix).
    try {
      var _prNos = {};
      (data.prs || []).forEach(function (r) { if (r.prNo) _prNos[String(r.prNo).trim()] = 1; });
      var _seenRef = {};
      var _dupIds = [];
      data.enquiries = (data.enquiries || []).filter(function (r) {
        var ref = String(r.prRef || r.prNo || '').trim();
        var prKey = '';
        Object.keys(_prNos).forEach(function (pn) { if (!prKey && (ref === pn || ref.indexOf(pn + ' ·') === 0)) prKey = pn; });
        if (!prKey) return true;
        if (_seenRef[prKey]) { _dupIds.push(r.id); return false; }
        _seenRef[prKey] = 1;
        return true;
      });
      if (_dupIds.length) {
        cacheSet('enquiries', data.enquiries);
        _dupIds.forEach(function (id) {
          if (cache['enquiries']) delete cache['enquiries'][keyOf('enquiries', { id: id })];
          apiCall('delete', { entity: 'enquiries', key: { id: id } }).catch(function () {});
        });
      }
    } catch (e) {}
    // Repair legacy PO records saved by the old 7-cell issuePo template
    // (delivery/total fields swapped) so displays and re-saves are correct.
    (data.pos || []).forEach(function (r) {
      if (r.deliveryBy && String(r.deliveryBy).indexOf('₹') === 0 && String(r.grandTotalText || '').indexOf('₹') !== 0) {
        r.grandTotalText = r.deliveryBy;
        r.grandTotalNum = parseNum(r.deliveryBy);
        r.deliveryBy = '';
      }
    });
    // Expose PR line items by PR number for the Enquiry section item list.
    window.__portalPrItems = {};
    (data.prs || []).forEach(function (r) {
      try { window.__portalPrItems[r.prNo] = JSON.parse(r.itemsJson || '[]'); } catch (e) {}
    });
    // Receipt numbering counters (Enquiry / GRN / Payment voucher numbers).
    window.__portalPoItems = {};
    (data.pos || []).forEach(function (r) {
      try { if (r.itemsJson) window.__portalPoItems[r.poNo] = JSON.parse(r.itemsJson); } catch (e) {}
    });
    window.__portalInvItems = {};
    (data.invoices || []).forEach(function (r) {
      try { if (r.itemsJson) window.__portalInvItems[r.invNo] = JSON.parse(r.itemsJson); } catch (e) {}
    });
    window.__portalEnqCount = (data.enquiries || []).length;
    window.__portalGrnCount = (data.invoices || []).length;
    window.__portalPayCount = (data.payments || []).length;
    (data.invoices || []).forEach(function (r) { if (r.pdfName && r.pdfFileId) pdfIdByName[r.pdfName] = r.pdfFileId; });

    var needsSeed = !hasAnyServerData(data) && !(data.settings && data.settings.seeded);
    if (needsSeed) {
      return seedFromCurrentDom().then(function () {
        renderUsers(cacheRecords('users'));
        applySettings(cacheSettings);
        refreshTableFilters();
        renderInbox();
      });
    }
    renderAllFromData(data);
    applySettings(data.settings);
    if (session && session.user) {
      try { applyAssignedProjectScope(session.user.project || 'All Projects'); } catch (e) {}
    }
    return null;
  }
  // preloadedData: when login response already carries the dataset (fast path,
  // one server round-trip instead of two), pass it here to skip the fetch.
  function bootstrapAndRender(preloadedData) {
    if (preloadedData) {
      return Promise.resolve(preloadedData).then(processBootstrapData);
    }
    return apiCall('bootstrap', {}, { label: 'Loading data from Google Sheets…' })
      .then(function (res) { return processBootstrapData(res.data || {}); });
  }

  /* ============================ LOGIN / LOGOUT ============================ */
  var origLogin = window.handlePortalLogin;
  var origLogout = window.handlePortalLogout;
  var origSidebarAuth = window.handleSidebarAuthAction;

  function enterPortalWithUser(user) {
    var roleKey = 'SITE_ENGINEER';
    try { roleKey = ensurePermissionRole(user.role || ''); } catch (e) {}
    try { activeRoleKey = roleKey; } catch (e) {}
    var n = $('active-user-name'), r = $('active-user-role'), m = $('mobile-active-user');
    if (n) n.textContent = user.name || user.username;
    if (r) r.textContent = user.role || '';
    if (m) m.textContent = user.name || user.username;
    try { isUserLoggedIn = true; } catch (e) {}
    var shell = $('portal-app-shell'); if (shell) shell.classList.remove('hidden');
    safeCall('syncAuthButtonUi');
    safeCall('applyRolePermissions', roleKey);
    try { applyAssignedProjectScope(user.project || 'All Projects'); } catch (e) {}
  }

  window.handlePortalLogin = function () {
    var uname = ($('login-username') ? $('login-username').value : '').trim().toLowerCase();
    var pwd = $('login-password') ? $('login-password').value.trim() : '';
    var err = $('login-error-msg');
    if (!uname || !pwd) {
      if (err) { err.textContent = 'Enter your username and password.'; err.classList.remove('hidden'); }
      return;
    }
    if (err) err.classList.add('hidden');
    apiCall('login', { username: uname, password: pwd }, {})
      .then(function (got) {
        session = { token: got.token, user: got.user, expiresAt: got.expiresAt };
        saveSession();
        startSessionTimer();
        enterPortalWithUser(got.user);
        var form = $('portal-login-form'); if (form) form.reset();
        safeCall('closeLoginModal');
        return bootstrapAndRender(got.data); // login response includes data (fast path)
      })
      .then(function () { toast('Signed in as ' + session.user.name + ' (' + session.user.role + ')'); })
      .catch(function (e) {
        if (err) { err.textContent = e.message; err.classList.remove('hidden'); }
      });
  };

  window.handlePortalLogout = function () {
    stopSessionTimer();
    var token = session && session.token;
    session = null; saveSession();
    cache = {}; cacheSettings = {};
    if (typeof origLogout === 'function') origLogout();
    if (token) {
      // best-effort server invalidation (no loading spinner on logout)
      fetch(API_URL, {
        method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ action: 'logout', token: token })
      }).catch(function () {});
    }
  };
  window.handleSidebarAuthAction = function () {
    var logged = false;
    try { logged = isUserLoggedIn; } catch (e) { logged = !!session; }
    if (logged && session) window.handlePortalLogout();
    else if (typeof origSidebarAuth === 'function') origSidebarAuth();
  };

  /* ============================ WRAPPERS ============================ */
  function wrap(name, afterFn) {
    var orig = window[name];
    if (typeof orig !== 'function') return;
    window[name] = function () {
      var self = this, args = arguments;
      var result = orig.apply(self, args);
      Promise.resolve(result).catch(function () {}).then(function () {
        return afterFn(args);
      }).catch(function (e) {
        console.warn('[Portal sync]', name, e);
      });
      return result;
    };
    window[name].__portalOrig = orig;
  }
  function afterSync(label) {
    return function () {
      renderInbox();
      refreshTableFilters();
      safeCall('refreshAllDropdowns');
      if (label) toast(label);
    };
  }

  function registerWrappers() {
    // ---- Site Requirement (PR) ----
    var origSubmitPr = window.submitPrForm;
    if (typeof origSubmitPr === 'function') {
      window.submitPrForm = function () {
        var snap = null;
        try { snap = collectPrFormSnapshot(); } catch (e) {}
        var r = origSubmitPr.apply(this, arguments);
        Promise.resolve(r).then(function () {
          var records = scrPRs();
          if (snap && snap.prNo) {
            window.__portalPrItems = window.__portalPrItems || {};
            window.__portalPrItems[snap.prNo] = snap.rows || [];
            records = records.map(function (rec) {
              if (rec.prNo === snap.prNo) {
                rec.itemsJson = JSON.stringify(snap.rows || []);
                rec.projectCode = (snap.projectText || '').split(',')[0].split(' ')[0].trim();
              }
              return rec;
            });
          }
          return syncCollection('prs', records)
            .then(function () { return syncCollection('prDrafts', scrPrDrafts()); })
            .then(function () { return setSetting('prNumbering', cloneStore('prProjectSiteNumberingStore')); })
            .then(function () { afterSync('PR saved to Google Sheets.'); });
        }).catch(function (e) { console.warn('[Portal sync] submitPrForm', e); });
        return r;
      };
    }
    wrap('saveDraft', function () {
      return syncCollection('prDrafts', scrPrDrafts()).then(function () { afterSync('Draft saved to Google Sheets.'); });
    });
    wrap('deletePrDraft', function () {
      return syncCollection('prDrafts', scrPrDrafts()).then(function () { afterSync('Draft deleted.'); });
    });

    // ---- Enquiry ----
    wrap('saveEnqDraft', function () {
      return syncCollection('enqDrafts', scrEnqDrafts()).then(function () { afterSync('Quotation draft saved.'); });
    });
    wrap('deleteEnqDraft', function () {
      return syncCollection('enqDrafts', scrEnqDrafts()).then(function () { afterSync('Quotation draft deleted.'); });
    });
    var origSendEnquiry = window.sendEnquiry;
    if (typeof origSendEnquiry === 'function') {
      window.sendEnquiry = function () {
        var r = origSendEnquiry.apply(this, arguments);
        Promise.resolve(r).then(function () {
          // Respect the original function's validation gate: no PR chosen or
          // no items selected -> the original did not send, so do not sync.
          var prSel = $('enq-pr-select');
          if (!prSel || !prSel.value) return null;
          if (document.querySelectorAll('#panel-enq .item-check:checked').length === 0) return null;
          var items = Array.from(document.querySelectorAll('#panel-enq .item-check:checked')).map(function (cb) {
            var tr = cb.closest('tr');
            var group = cb.closest('.category-group');
            return { category: group ? (group.dataset.category || '') : '', text: tr ? tr.textContent.replace(/\s+/g, ' ').trim().slice(0, 200) : '' };
          });
          var byVendor = {}, grand = 0;
          document.querySelectorAll('#panel-enq .comp-option').forEach(function (opt) {
            var inp = opt.querySelector('input[type="radio"]');
            if (inp && inp.checked) {
              var vendor = opt.dataset.vendor || 'Vendor';
              var total = parseFloat(opt.dataset.total) || 0;
              if (!byVendor[vendor]) byVendor[vendor] = { count: 0, total: 0 };
              byVendor[vendor].count++; byVendor[vendor].total += total; grand += total;
            }
          });
          var prRef = (prSel && prSel.value) || '';
          if (!prRef) {
            var chip = document.querySelector('#panel-enq header .font-mono');
            if (chip) prRef = chip.textContent.trim();
          }
          // One enquiry per PR: reuse the existing record for this PR (if any)
          // instead of creating a new one on every Send Enquiry click, and
          // delete any older duplicates for the same PR.
          var existing = cacheRecords('enquiries').filter(function (r) {
            var ref = String(r.prRef || r.prNo || '').trim();
            return !!prRef && (ref === prRef || ref.indexOf(prRef + ' ·') === 0);
          });
          var record = {
            id: existing.length ? existing[0].id : 'ENQ/' + new Date().toISOString().replace(/\D/g, '').slice(2, 14),
            prRef: prRef, title: items.length + ' item(s) · ' + Object.keys(byVendor).length + ' vendor(s)',
            status: 'MD Approval',
            selectedItemsJson: JSON.stringify(items),
            awardsJson: JSON.stringify({ byVendor: byVendor, grandTotal: grand })
          };
          var chain = upsertOne('enquiries', record);
          existing.slice(1).forEach(function (dup) {
            chain = chain.then(function () {
              return apiCall('delete', { entity: 'enquiries', key: { id: dup.id } }).catch(function () {});
            }).then(function () {
              if (cache['enquiries']) delete cache['enquiries'][keyOf('enquiries', { id: dup.id })];
            });
          });
          return chain.then(function () {
            window.__portalEnqCount = cacheRecords('enquiries').length;
            renderInbox();
            afterSync(existing.length ? 'Enquiry already sent for this PR — existing enquiry updated (only one per PR).' : 'Enquiry saved to Google Sheets.');
          });
        }).catch(function (e) { console.warn('[Portal sync] sendEnquiry', e); });
        return r;
      };
    }

    // ---- PO ----
    wrap('savePoDraft', function () {
      return syncCollection('poDrafts', scrPoDrafts()).then(function () { afterSync('PO draft saved.'); });
    });
    wrap('deletePoDraft', function () {
      return syncCollection('poDrafts', scrPoDrafts()).then(function () { afterSync('PO draft deleted.'); });
    });
    wrap('issuePo', function () {
      return syncCollection('pos', scrPOs())
        .then(function () { return syncCollection('poDrafts', scrPoDrafts()); })
        .then(function () {
          // Mark linked PR + enquiry as PO Issued so Approval Inbox drops them.
          var chain = Promise.resolve();
          try {
            var issuedPos = cacheRecords('pos').filter(function (r) { return r.status && r.status !== 'Pending PO'; });
            var prRefs = {};
            issuedPos.forEach(function (r) { if (r.prRef) prRefs[String(r.prRef).trim()] = 1; });
            cacheRecords('prs').forEach(function (r) {
              if (prRefs[String(r.prNo || '').trim()]) {
                r.status = 'PO Issued';
                chain = chain.then(function () { return upsertOne('prs', r).catch(function () {}); });
              }
            });
            cacheRecords('enquiries').forEach(function (r) {
              var ref = String(r.prRef || '').trim();
              if (prRefs[ref] || prRefs[ref.split(' · ')[0].trim()]) {
                r.status = 'PO Issued';
                chain = chain.then(function () { return upsertOne('enquiries', r).catch(function () {}); });
              }
            });
          } catch (e) {}
          return chain;
        })
        .then(function () { return setSetting('poNumbering', cloneStore('poNumberingState')); })
        .then(function () { renderInbox(); afterSync('PO saved to Google Sheets.'); });
    });
    wrap('commitPoBulkImport', function () {
      return syncCollection('pos', scrPOs()).then(function () { afterSync('Imported POs saved to Google Sheets.'); });
    });

    // ---- Invoice / GRN ----
    wrap('saveInvDraft', function () {
      var editingId = $('inv-editing-draft-id') ? $('inv-editing-draft-id').value : '';
      return uploadSelectedInvoicePdf('invDrafts', editingId).then(function (meta) {
        if (meta) {
          try {
            var d = (invDraftsStore || []).find(function (x) { return x.id === editingId; }) ||
              (invDraftsStore || [])[(invDraftsStore || []).length - 1];
            if (d) { d.pdfName = meta.name; d.pdfFileId = meta.fileId; }
          } catch (e) {}
        }
        return syncCollection('invDrafts', scrInvDrafts());
      }).then(function () { afterSync('Invoice draft saved.'); });
    });
    wrap('deleteInvDraft', function () {
      return syncCollection('invDrafts', scrInvDrafts()).then(function () { afterSync('Invoice draft deleted.'); });
    });
    var origSubmitGrn = window.submitGrn;
    if (typeof origSubmitGrn === 'function') {
      window.submitGrn = function () {
        var r = origSubmitGrn.apply(this, arguments);
        Promise.resolve(r).then(function () {
          // Respect the original validation gate (PO + location + number + date).
          if (!$('grn-po') || !$('grn-po').value) return null;
          if (!$('grn-loc') || !$('grn-loc').value) return null;
          if (!$('inv-no') || !$('inv-no').value.trim()) return null;
          if (!$('inv-date') || !$('inv-date').value.trim()) return null;
          var invNo = $('inv-no').value.trim();
          var poRef = $('grn-po') ? $('grn-po').value : '';
          var poRec = cacheGet('pos', { poNo: poRef }) || {};
          var locLabel = '';
          var locSel = $('grn-loc');
          if (locSel && locSel.selectedOptions && locSel.selectedOptions[0]) locLabel = locSel.selectedOptions[0].textContent.trim();
          var qc = 'Pass';
          document.querySelectorAll('#grn-cat-totals-body .cat-qc-badge').forEach(function (b) {
            if (/^Short\s/.test(b.textContent.trim()) || /^-\s*[\d.]+\s*QC/.test(b.textContent.trim())) qc = 'QC Hold';
          });
          var catReceivedByCat = {};
          Array.from(document.querySelectorAll('#grn-cat-totals-body tr')).forEach(function (tr) {
            var inp = tr.querySelector('input[type="number"]');
            if (!inp) return;
            var catName = (inp.dataset.cat || '').trim();
            if (!catName) {
              var cell = tr.querySelector('td');
              catName = cell ? cell.textContent.replace(/^Total\s+/i, '').trim() : '';
            }
            catReceivedByCat[catName] = {
              recvQty: inp.value || '',
              unit: inp.dataset.unit || '',
              qc: (tr.querySelector('.cat-qc-badge') || {}).textContent ? tr.querySelector('.cat-qc-badge').textContent.trim() : ''
            };
          });
          var grnItems = Array.from(document.querySelectorAll('#grn-items-body tr')).map(function (tr) {
            var catName = (tr.dataset.cat || '').trim();
            var catInfo = catReceivedByCat[catName] || {};
            return {
              item: ((tr.querySelector('td:nth-child(1)') || {}).textContent || '').trim(),
              category: catName,
              poQty: tr.dataset.po || '',
              recvQty: catInfo.recvQty || '',
              unit: tr.dataset.unit || catInfo.unit || '',
              qc: catInfo.qc || ''
            };
          });
          var totalText = $('inv-amt') ? $('inv-amt').value : '';
          return uploadSelectedInvoicePdf('invoices', invNo).then(function (meta) {
            var record = {
              grnNo: 'GRN/' + String(cacheRecords('invoices').length + 1).padStart(4, '0'),
              invNo: invNo,
              recvDate: ($('inv-date') && $('inv-date').value.trim()) || fmtDmy(),
              invDate: $('inv-date') ? $('inv-date').value.trim() : '',
              poRef: poRef, vendor: poRec.vendor || '',
              locationLabel: locLabel,
              totalAmt: totalText, totalNum: parseNum(totalText),
              qcStatus: qc,
              pdfName: meta ? meta.name : (selectedInvoicePdf() ? selectedInvoicePdf().name : ''),
              pdfFileId: meta ? meta.fileId : '',
              eway: $('inv-eway') ? $('inv-eway').value : '',
              taxable: $('inv-taxable') ? $('inv-taxable').value : '',
              gstAmt: $('inv-gst-amt') ? $('inv-gst-amt').value : '',
              status: qc,
              itemsJson: JSON.stringify({ items: grnItems, location: locLabel, poRef: poRef })
            };
            return upsertOne('invoices', record).then(function () {
              window.__portalGrnCount = cacheRecords('invoices').length;
              try {
                window.__portalInvItems = window.__portalInvItems || {};
                window.__portalInvItems[invNo] = { items: grnItems, location: locLabel, poRef: poRef };
              } catch (e) {}
              renderInvoices(cacheRecords('invoices'));
              return syncCollection('invDrafts', scrInvDrafts())
                .then(function () { return syncCollection('pos', scrPOs()); });
            });
          }).then(function () { afterSync('Invoice saved to Google Sheets' + (selectedInvoicePdf() ? ' and Drive.' : '.')); });
        }).catch(function (e) { console.warn('[Portal sync] submitGrn', e); });
        return r;
      };
    }
    wrap('commitInvBulkImport', function () {
      // PDFs chosen during entry are uploaded only now, on Commit/Save.
      var files = Object.keys(pendingBulkPdfFiles).map(function (k) { return pendingBulkPdfFiles[k]; });
      pendingBulkPdfFiles = {};
      return Promise.all(files.map(function (f) {
        return uploadFile(f, 'invoices', 'invoices', '')
          .then(function (meta) { if (meta) pdfIdByName[meta.name] = meta.fileId; })
          .catch(function (e) { toast('PDF "' + f.name + '" upload failed: ' + e.message, true); });
      })).then(function () {
        return syncCollection('invoices', scrInvoices());
      }).then(function () { afterSync('Imported invoices saved to Google Sheets.'); });
    });
    wrap('attachRowPdf', function (args) {
      // Remember the file only — Drive upload happens on Commit (above).
      var input = args[1];
      var f = input && input.files && input.files[0];
      if (f) pendingBulkPdfFiles[f.name] = f;
      return Promise.resolve();
    });
    wrap('handleInvBulkPdfs', function (args) {
      // Remember the files only — Drive upload happens on Commit.
      var input = args[0];
      var files = input ? Array.from(input.files || []) : [];
      files.forEach(function (f) { pendingBulkPdfFiles[f.name] = f; });
      return Promise.resolve();
    });

    // ---- Payment ----
    var origSavePayment = window.savePaymentRecord;
    if (typeof origSavePayment === 'function') {
      window.savePaymentRecord = function () {
        var r = origSavePayment.apply(this, arguments);
        Promise.resolve(r).then(function () {
          var sel = $('pay-invoice-select');
          var label = (sel && sel.value && sel.selectedIndex >= 0) ? sel.options[sel.selectedIndex].text.split(' · ')[0].trim() : '';
          if (!label) return null;
          var optVendor = (sel && sel.selectedIndex >= 0) ? sel.options[sel.selectedIndex].text.split(' · ').slice(1).join(' · ').trim() : '';
          var invRec = (cacheRecords('invoices').filter(function (r) { return String(r.invNo || '').trim() === label && (!optVendor || String(r.vendor || '').trim() === optVendor); })[0]) || cacheGet('invoices', { invNo: label }) || {};
          if (invRec.qcStatus && invRec.qcStatus !== 'Pass') {
            toast('Invoice is on QC Hold — payment cannot be saved yet.', true);
            return null;
          }
          var _invTot = parseNum($('pay-inv-total') ? $('pay-inv-total').value : 0);
          var _adjSum = parseNum($('pay-advance') ? $('pay-advance').value : 0) + parseNum($('pay-credit') ? $('pay-credit').value : 0) + parseNum($('pay-debit') ? $('pay-debit').value : 0) + parseNum($('pay-pdc-val') ? $('pay-pdc-val').value : 0) + parseNum($('pay-amount-paid') ? $('pay-amount-paid').value : 0);
          if (_invTot > 0 && _adjSum > _invTot + 0.01) {
            toast('Advance + Credit + Debit + PDC + Amount Paid cannot exceed the invoice total.', true);
            return null;
          }
          var balanceText = $('pay-balance') ? $('pay-balance').value : '';
          var status = $('pay-status') ? $('pay-status').value : '';
          var pdcNo = $('pay-pdc-no') ? $('pay-pdc-no').value.trim() : '';
          var pdcVal = $('pay-pdc-val') ? parseNum($('pay-pdc-val').value) : 0;
          var record = {
            invoiceLabel: label, vendor: invRec.vendor || optVendor || '',
            invoiceTotal: _invTot,
            advance: parseNum($('pay-advance') ? $('pay-advance').value : 0),
            creditNote: parseNum($('pay-credit') ? $('pay-credit').value : 0),
            debitNote: parseNum($('pay-debit') ? $('pay-debit').value : 0),
            pdcNo: pdcNo, pdcVal: pdcVal,
            balanceText: balanceText, balanceNum: parseNum(balanceText),
            dueDate: $('pay-due-date') ? $('pay-due-date').value : '',
            aging: $('pay-aging') ? $('pay-aging').value : '',
            status: status,
            amountPaid: parseNum($('pay-amount-paid') ? $('pay-amount-paid').value : 0),
            payDate: $('pay-date') ? $('pay-date').value : ''
          };
          var jobs = [upsertOne('payments', record)];
          if (pdcNo) {
            var prevPdc = cacheGet('pdcs', { pdcNo: pdcNo, invoiceRef: label }) || {};
            jobs.push(upsertOne('pdcs', {
              pdcNo: pdcNo, invoiceRef: label, vendor: invRec.vendor || optVendor || '',
              poRef: invRec.poRef || '', dueDate: record.dueDate,
              amountText: fmtInr(pdcVal), amountNum: pdcVal,
              status: prevPdc.status || 'Issued'
            }));
          }
          return Promise.all(jobs).then(function () {
            window.__portalPayCount = cacheRecords('payments').length;
            renderPayments(cacheRecords('payments'));
            renderPDCs(cacheRecords('pdcs'));
            safeCall('refreshPaymentInvoiceDropdown');
            renderInbox();
            afterSync('Payment saved to Google Sheets.');
          });
        }).catch(function (e) { console.warn('[Portal sync] savePaymentRecord', e); });
        return r;
      };
    }

    // ---- Masters ----
    wrap('addProject', function () { return syncCollection('projects', scrProjects()).then(afterSync('Project saved.')); });
    wrap('deleteProject', function () { return syncCollection('projects', scrProjects()).then(afterSync('Project deleted.')); });
    wrap('saveLocationItem', function () { return syncCollection('locations', scrLocations()).then(afterSync('Location saved.')); });
    wrap('deleteLocationItem', function () { return syncCollection('locations', scrLocations()).then(afterSync('Location deleted.')); });
    wrap('saveMaterialItem', function () { return syncCollection('materials', scrMaterials()).then(afterSync('Material saved.')); });
    wrap('deleteMaterialItem', function () { return syncCollection('materials', scrMaterials()).then(afterSync('Material deleted.')); });
    wrap('saveVendorItem', function () {
      return syncCollection('vendors', scrVendors()).then(function () { safeCall('syncMasterVendorsToDropdowns'); afterSync('Vendor saved.'); });
    });
    wrap('deleteVendorItem', function () {
      return syncCollection('vendors', scrVendors()).then(function () { safeCall('syncMasterVendorsToDropdowns'); afterSync('Vendor deleted.'); });
    });

    // ---- Admin: users / permissions / settings ----
    wrap('saveAdminUser', function () {
      return syncCollection('users', scrUsers()).then(function () {
        renderUsers(cacheRecords('users')); // re-mask passwords + refresh Permissions roles
        return persistRoleLabelsIfChanged();
      }).then(function () {
        afterSync('User saved to Google Sheets (password stored hashed).');
      });
    });
    // Never keep plaintext passwords in browser localStorage in production:
    var origSaveUsersStorage = window.saveAdminUsersToStorage;
    if (typeof origSaveUsersStorage === 'function') {
      window.saveAdminUsersToStorage = function () {
        var r = origSaveUsersStorage.apply(this, arguments);
        try {
          var raw = localStorage.getItem('krishi_portal_users_v1');
          if (raw) {
            var list = JSON.parse(raw);
            list.forEach(function (u) { u.password = ''; });
            localStorage.setItem('krishi_portal_users_v1', JSON.stringify(list));
          }
        } catch (e) {}
        return r;
      };
    }
    wrap('saveAdminPermissions', function () {
      return Promise.all([
        setSetting('permissions', cloneStore('rolePermissionsStore')),
        persistRoleLabelsIfChanged()
      ]).then(function () { afterSync('Permissions saved to Google Sheets.'); });
    });
    wrap('saveReceiptSettings', function () {
      return syncReceiptSettings().then(function () { afterSync('Receipt settings saved.'); });
    });
    wrap('clearReceiptSignUpload', function () {
      pendingReceiptSignFile = null;
      return Promise.resolve();
    });
    wrap('clearReceiptLogoUpload', function () {
      pendingReceiptLogoFile = null;
      return Promise.resolve();
    });
    wrap('loadReceiptSection', function () {
      pendingReceiptLogoFile = null;
      pendingReceiptSignFile = null;
      return Promise.resolve();
    });
    wrap('saveMasterPoDefaults', function () {
      return setSetting('poNumbering', cloneStore('poNumberingState'))
        .then(function () { afterSync('PO numbering saved.'); });
    });
    wrap('saveProjectPrNumbering', function () {
      return setSetting('prNumbering', cloneStore('prProjectSiteNumberingStore'))
        .then(function () { afterSync('PR numbering saved.'); });
    });
    wrap('saveInvoiceDefaults', function () {
      var v; try { v = qcTolerancePct; } catch (e) { v = null; }
      return setSetting('qcTolerance', v).then(function () { afterSync('Invoice defaults saved.'); });
    });

    // Branding: the original page calls applyPortalBranding(false) on every
    // keystroke (live preview) and applyPortalBranding() from the
    // "Save Branding" button. Sync ONLY on the explicit save click.
    var origBranding = window.applyPortalBranding;
    if (typeof origBranding === 'function') {
      window.applyPortalBranding = function (showSavedMsg) {
        var r = origBranding.apply(this, arguments);
        if (!applyingRemote && showSavedMsg !== false) {
          syncBranding().then(function () { toast('Branding saved to Google Sheets.'); })
            .catch(function () {});
        }
        return r;
      };
      window.applyPortalBranding.__portalOrig = origBranding;
    }
    // Logo/signature file picks are only remembered here (your original
    // handlers still update the on-screen preview immediately). The actual
    // Drive upload + Sheets save happens on Save Branding / Save Receipt.
    wrap('handlePortalLogoUpload', function (args) {
      var input = args[0];
      var f = input && input.files && input.files[0];
      if (f) pendingPortalLogoFile = f;
      return Promise.resolve();
    });
    wrap('handleReceiptLogoUpload', function (args) {
      var input = args[0];
      var f = input && input.files && input.files[0];
      if (f) pendingReceiptLogoFile = f;
      return Promise.resolve();
    });
    wrap('handleReceiptSignUpload', function (args) {
      var input = args[0];
      var f = input && input.files && input.files[0];
      if (f) pendingReceiptSignFile = f;
      return Promise.resolve();
    });

    // Inbox: re-render instantly from cache. Audit panel: light fetch of the
    // last 500 audit rows only (throttled to once a minute) — no full reload.
    var origSwitch = window.switchModule;
    var lastAuditRefresh = 0;
    if (typeof origSwitch === 'function') {
      window.switchModule = function (modId) {
        var r = origSwitch.apply(this, arguments);
        if (session && session.token) {
          if (modId === 'inbox') {
            renderInbox();
          } else if (modId === 'admin-audit' && (Date.now() - lastAuditRefresh) > 60000) {
            lastAuditRefresh = Date.now();
            apiCall('auditLog', {}, { label: 'Refreshing audit logs…' }).then(function (res) {
              renderAudit(res.auditLog || []);
              safeCall('filterAuditLogs');
            }).catch(function () {});
          }
        }
        return r;
      };
    }
  }

  /* ============================ INIT ============================ */
  function init() {
    // Remove any plaintext passwords a previous demo session left behind.
    try { localStorage.removeItem('krishi_portal_users_v1'); } catch (e) {}

    registerWrappers();

    // PDC status dropdowns (rendered rows) → persist status change.
    var pdcTb = $('pdc-tracking-tbody');
    if (pdcTb) {
      pdcTb.addEventListener('change', function (ev) {
        var sel = ev.target;
        if (sel && sel.tagName === 'SELECT') {
          var tr = sel.closest('tr'); if (tr) tr.dataset.status = sel.value;
          safeCall('filterPdcRows');
          syncCollection('pdcs', scrPDCs()).then(function () { afterSync('PDC status saved.'); }).catch(function () {});
        }
      });
    }
    // Invoice PDF download buttons (rendered rows) → Drive download.
    document.addEventListener('click', function (ev) {
      var btn = ev.target.closest ? ev.target.closest('[data-pdf-file-id]') : null;
      if (btn) downloadDriveFile(btn.getAttribute('data-pdf-file-id'));
    });

    if (!session || !session.token) {
      if (typeof origLogout === 'function') origLogout(); // show existing login screen
      return;
    }
    enterPortalWithUser(session.user || {});
    startSessionTimer();
    bootstrapAndRender().then(function () {
      toast('Connected to Google Sheets — portal data loaded.');
    }).catch(function (err) {
      console.warn('[Portal] bootstrap failed:', err);
      toast('Connected user found, but loading data failed: ' + err.message, true);
      // Stay on the portal shell only if this was a transient network error;
      // for expired/inactive sessions send the user back to sign-in.
      if (/expired|inactive|sign in/i.test(err.message)) {
        session = null; saveSession();
        if (typeof origLogout === 'function') origLogout();
        var loginErr = $('login-error-msg');
        if (loginErr) { loginErr.textContent = err.message; loginErr.classList.remove('hidden'); }
      }
    });
  }

  // Pending PO created from Enquiry: refresh cache + Inbox rendering.
  window.__portalAfterPendingPo = function () {
    try {
      var records = scrPOs();
      cacheSet('pos', records);
      renderInbox();
    } catch (e) {}
  };
  // Persist the Pending PO row to Sheets (Approve & Generate PO).
  window.__portalSyncPendingPo = function () {
    return syncCollection('pos', scrPOs())
      .then(function () { return setSetting('poNumbering', cloneStore('poNumberingState')); })
      .catch(function () {});
  };
  // Delete hook used by the delete buttons in index.html (portalRemoveRow).
  // Deletes the record in Google Sheets first; the caller removes the DOM row
  // only after this resolves, so a failed delete leaves the row visible.
  // Cascade for PR deletion: related enquiries + quotation drafts go too.
  function collectPrCascade(prNo) {
    var deletedPr = cacheGet('prs', { prNo: prNo }) || {};
    var prItems = [];
    try { prItems = JSON.parse(deletedPr.itemsJson || '[]'); } catch (e) {}
    if (!prItems.length || !deletedPr.projectText) {
      try {
        var row = Array.from(document.querySelectorAll('#submitted-pr-tbody tr')).find(function (tr) {
          var tds = tr.querySelectorAll('td');
          return tds[1] && tds[1].textContent.trim() === prNo;
        });
        if (row && row.dataset.itemsJson) prItems = JSON.parse(row.dataset.itemsJson) || [];
        if (row && !deletedPr.projectText) {
          var _tds = row.querySelectorAll('td');
          deletedPr = { projectText: _tds[4] ? _tds[4].textContent.trim() : '' };
        }
      } catch (e) {}
    }
    var enqs = cacheRecords('enquiries');
    var related = enqs.filter(function (r) {
      var ref = String(r.prRef || r.prNo || '').trim();
      return ref === prNo || ref.indexOf(prNo + ' ·') === 0;
    });
    if (!related.length && deletedPr.projectText && prItems.length) {
      var projTxt = String(deletedPr.projectText).trim();
      related = enqs.filter(function (r) {
        if (String(r.prRef || '').trim() !== projTxt) return false;
        var sel = [];
        try { sel = JSON.parse(r.selectedItemsJson || '[]'); } catch (e) {}
        if (!sel.length) return false;
        return sel.every(function (s) {
          var txt = String(s.text || '').replace(/\s+/g, ' ').trim();
          return prItems.some(function (it) {
            var ty = String(it.type || it.cat || '').trim();
            var qu = String(it.qty || '').trim() + ' ' + String(it.unit || 'Nos').trim();
            return !!ty && txt.indexOf(ty) !== -1 && txt.indexOf(qu) !== -1;
          });
        });
      });
    }
    var draftIds = [];
    try {
      (enqDraftsStore || []).forEach(function (d) { if (String(d.prRef || '').trim() === prNo) draftIds.push(d.id); });
    } catch (e) {}
    return { prNo: prNo, enquiryIds: related.map(function (r) { return r.id; }), draftIds: draftIds };
  }
  function applyPrCascade(cascade) {
    var chain = Promise.resolve();
    (cascade.enquiryIds || []).forEach(function (id) {
      chain = chain.then(function () {
        return apiCall('delete', { entity: 'enquiries', key: { id: id } }).catch(function () {});
      }).then(function () {
        if (cache['enquiries']) delete cache['enquiries'][keyOf('enquiries', { id: id })];
      });
    });
    chain = chain.then(function () {
      if (!(cascade.draftIds || []).length) return null;
      try {
        var keep = (enqDraftsStore || []).filter(function (d) { return String(d.prRef || '').trim() !== cascade.prNo; });
        enqDraftsStore.length = 0;
        keep.forEach(function (d) { enqDraftsStore.push(d); });
      } catch (e) {}
      return syncCollection('enqDrafts', scrEnqDrafts()).catch(function () {});
    });
    return chain.then(function () {
      try { window.__portalEnqCount = cacheRecords('enquiries').length; } catch (e) {}
      try { if (window.__portalPrItems) delete window.__portalPrItems[cascade.prNo]; } catch (e) {}
      try {
        var prSelNow = $('enq-pr-select');
        if (prSelNow) {
          if (prSelNow.value === cascade.prNo) prSelNow.value = '';
          Array.from(prSelNow.options).forEach(function (o) { if (o.value === cascade.prNo) o.remove(); });
          if (prSelNow.value === '') safeCall('onEnquiryPrChange');
        }
      } catch (e) {}
    });
  }
  window.__portalApiSyncDelete = function (entity, keyObj) {
    if (!session || !session.token) return Promise.resolve();
    var cascade = null;
    try { if (entity === 'prs' && keyObj && keyObj.prNo) cascade = collectPrCascade(keyObj.prNo); } catch (e) {}
    return apiCall('delete', { entity: entity, key: keyObj }, { label: 'Deleting record…' })
      .then(function () {
        if (cache[entity]) delete cache[entity][keyOf(entity, keyObj)];
        if (cascade) return applyPrCascade(cascade);
        return null;
      })
      .then(function () {
        renderInbox();
        refreshTableFilters();
        toast('Record deleted from Google Sheets.');
      });
  };

  // Small public handle for troubleshooting (see README "Troubleshooting").
  window.PortalAPI = {
    bootstrap: bootstrapAndRender,
    syncAll: function () {
      return syncCollection('prs', scrPRs())
        .then(function () { return syncCollection('pos', scrPOs()); })
        .then(function () { return syncCollection('invoices', scrInvoices()); })
        .then(function () { return syncCollection('payments', scrPayments()); })
        .then(function () { return syncCollection('pdcs', scrPDCs()); })
        .then(function () { return syncCollection('projects', scrProjects()); })
        .then(function () { return syncCollection('locations', scrLocations()); })
        .then(function () { return syncCollection('materials', scrMaterials()); })
        .then(function () { return syncCollection('vendors', scrVendors()); })
        .then(function () { return syncCollection('users', scrUsers()); })
        .then(function () { toast('Full sync complete.'); });
    },
    session: function () { return session; }
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
