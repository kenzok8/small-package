(function () {
  'use strict';

  if (window.__iconhubThemeHookInstalled) return;
  window.__iconhubThemeHookInstalled = true;

  var MANIFEST_URL = '/luci-static/iconhub/usericons/manifest.json';
  var USERICONS_BASE = '/luci-static/iconhub/usericons/';
  var manifestData = { version: 0, icons: {}, names: {}, ips: {} };
  var macByIp = Object.create(null);
  var macByName = Object.create(null);
  var origSvgByBox = typeof WeakMap === 'function' ? new WeakMap() : null;
  var scanScheduled = false;
  var isMutating = false;

  function shouldSkipPage() {
    var path = window.location.pathname || '';
    if (path.indexOf('/admin/services/iconhub') !== -1) return true;
    if (path.indexOf('/admin/quickstart') !== -1) return true;
    if (document.querySelector('input[name="luci_username"]')) return true;
    return false;
  }

  function normMac(raw) {
    var s = String(raw || '').replace(/[^0-9A-Fa-f]/g, '').toUpperCase();
    return s.length === 12 ? s : '';
  }

  function extractMacFromAttr(raw) {
    if (!raw) return '';
    var s = String(raw).trim().replace(/(?:^|[^0-9A-Fa-f])mac:/ig, ':');
    var m = s.match(/(?:^|[^0-9A-Fa-f])((?:[0-9A-Fa-f]{2}[:-]){5}[0-9A-Fa-f]{2})(?=$|[^0-9A-Fa-f])/);
    if (m) return normMac(m[1]);
    return normMac(s);
  }

  function rebuildLookups() {
    macByIp = Object.create(null);
    macByName = Object.create(null);
    var ips = manifestData.ips || {};
    for (var ip in ips) {
      if (Object.prototype.hasOwnProperty.call(ips, ip)) {
        var m = normMac(ips[ip]);
        if (m) macByIp[String(ip).trim().toLowerCase()] = m;
      }
    }
    var names = manifestData.names || {};
    for (var mac in names) {
      if (Object.prototype.hasOwnProperty.call(names, mac)) {
        var nm = String(names[mac] || '').trim();
        var mm = normMac(mac);
        if (mm && nm) macByName[nm] = mm;
      }
    }
  }

  function loadManifest() {
    if (shouldSkipPage()) return Promise.resolve();
    return fetch(MANIFEST_URL + '?_t=' + Date.now(), {
      cache: 'no-store',
      credentials: 'same-origin'
    })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (data) {
        if (data && typeof data === 'object') {
          manifestData = {
            version: data.version || 0,
            icons: data.icons || {},
            names: data.names || {},
            ips: data.ips || {}
          };
          rebuildLookups();
          scheduleScan();
        }
      })
      .catch(function () {});
  }

  function findMacFromText(text) {
    if (!text) return '';
    var s = String(text);
    var macMatch = s.match(/\b([0-9A-Fa-f]{2}[:-]){5}[0-9A-Fa-f]{2}\b/);
    if (macMatch) return normMac(macMatch[0]);
    var ipv4Match = s.match(/\b(?:\d{1,3}\.){3}\d{1,3}\b/);
    if (ipv4Match && macByIp[ipv4Match[0]]) return macByIp[ipv4Match[0]];
    var ipv6Candidates = s.match(/[0-9a-fA-F]{0,4}(?::[0-9a-fA-F]{0,4}){2,7}/g);
    if (ipv6Candidates) {
      for (var i = 0; i < ipv6Candidates.length; i++) {
        var cand = ipv6Candidates[i].toLowerCase();
        if (/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(cand)) continue;
        if (macByIp[cand]) return macByIp[cand];
      }
    }
    return '';
  }

  function applyBoxIcon(box, mac, imgClass, radiusCss) {
    var entry = mac && manifestData.icons ? manifestData.icons[mac] : null;
    var existingImg = box.querySelector('img.' + imgClass);

    if (!entry || !entry.file) {
      if (existingImg && origSvgByBox && origSvgByBox.has(box)) {
        box.replaceChildren(origSvgByBox.get(box).cloneNode(true));
        delete box.dataset.iconhubSig;
      }
      delete box.dataset.iconhubMac;
      return;
    }

    var targetSrc = USERICONS_BASE + entry.file + '?v=' + (entry.v || manifestData.version || 1);
    var sig = mac + '|' + targetSrc;
    if (existingImg && box.dataset.iconhubSig === sig) return;

    if (!existingImg && box.firstElementChild && box.firstElementChild.tagName && box.firstElementChild.tagName.toLowerCase() === 'svg') {
      if (origSvgByBox && !origSvgByBox.has(box)) {
        origSvgByBox.set(box, box.firstElementChild.cloneNode(true));
      }
    }

    var img = document.createElement('img');
    img.className = imgClass;
    img.alt = '';
    img.src = targetSrc;
    img.style.cssText = 'width:100%;height:100%;object-fit:contain;display:block;border-radius:' + radiusCss + ';background:#f3f3f5;';
    img.addEventListener('error', function () {
      if (origSvgByBox && origSvgByBox.has(box)) {
        isMutating = true;
        try {
          box.replaceChildren(origSvgByBox.get(box).cloneNode(true));
          delete box.dataset.iconhubSig;
        } finally {
          isMutating = false;
        }
      }
    });

    box.dataset.iconhubSig = sig;
    box.dataset.iconhubMac = mac;
    box.dataset.iconhubImgCls = imgClass;
    box.dataset.iconhubRadius = radiusCss;
    box.replaceChildren(img);
  }

  function applyAlias(nameEl, mac) {
    if (!nameEl || !mac) return;
    nameEl.dataset.iconhubMac = mac;
    var alias = manifestData.names ? String(manifestData.names[mac] || '').trim() : '';
    if (!alias) return;
    if (nameEl.textContent !== alias) {
      nameEl.textContent = alias;
    }
  }

  function resolveMacForMaofanEl(el) {
    if (!el) return '';
    var drawer = el.closest ? el.closest('aside.mf-drawer') : null;
    if (drawer) {
      var dm = findMacFromText(drawer.textContent || '');
      if (dm) return dm;
      var dName = drawer.querySelector('.mf-dr-name');
      if (dName) {
        var dText = String(dName.textContent || '').trim();
        if (dText && macByName[dText]) return macByName[dText];
      }
      return '';
    }
    var cell = el.closest ? el.closest('.mf-dev-cell') : null;
    if (cell) {
      var noteEl = cell.querySelector('.mf-note');
      var m = findMacFromText(noteEl ? noteEl.textContent : '');
      if (m) return m;
      var nameEl = cell.querySelector('.mf-dev-name');
      if (nameEl) {
        var nText = String(nameEl.textContent || '').trim();
        if (nText && macByName[nText]) return macByName[nText];
      }
    }
    if (el.dataset && el.dataset.iconhubMac) return el.dataset.iconhubMac;
    return '';
  }

  function isMaofanNative() {
    if (window.__MAOFAN_NATIVE_ICONHUB__ === true) return true;
    var root = document.documentElement;
    return !!(root && root.getAttribute && root.getAttribute('data-iconhub-native') === '1');
  }

  function isInsideMaofanUi(el) {
    return !!(el && el.closest && el.closest('.mf-dashboard, .mf-table, .mf-dev-cell, aside.mf-drawer, .mf-modal, #mf-root'));
  }

  function syncRepairMutations(mutations) {
    if (!mutations || !mutations.length) return false;
    var maofanNative = isMaofanNative();
    var needFullScan = false;
    isMutating = true;
    try {
      for (var i = 0; i < mutations.length; i++) {
        var m = mutations[i];
        var el = m.target && m.target.nodeType === 1 ? m.target : (m.target ? m.target.parentElement : null);
        if (!el || !el.classList) {
          needFullScan = true;
          continue;
        }
        if (maofanNative && isInsideMaofanUi(el)) continue;
        if (el.classList.contains('mf-dev-name') || el.classList.contains('mf-dr-name')) {
          if (maofanNative) continue;
          var mac = resolveMacForMaofanEl(el);
          if (mac) applyAlias(el, mac);
          else needFullScan = true;
        } else if (el.classList.contains('mf-dev-ico-box')) {
          if (maofanNative) continue;
          var bMac = resolveMacForMaofanEl(el);
          if (bMac) applyBoxIcon(el, bMac, el.dataset.iconhubImgCls || 'iconhub-mf-img', el.dataset.iconhubRadius || '8px');
          else needFullScan = true;
        } else if (el.classList.contains('mf-dr-big-ico')) {
          if (maofanNative) continue;
          var dMac = resolveMacForMaofanEl(el);
          if (dMac) applyBoxIcon(el, dMac, 'iconhub-mf-drawer-img', '12px');
          else needFullScan = true;
        } else {
          needFullScan = true;
        }
      }
    } finally {
      isMutating = false;
    }
    return needFullScan;
  }

  // Layer 1A: MaoFan theme dashboard rows & device drawer
  function scanMaofanDashboard() {
    if (isMaofanNative()) return;
    var cells = document.querySelectorAll('.mf-dev-cell');
    for (var i = 0; i < cells.length; i++) {
      var cell = cells[i];
      var icoBox = cell.querySelector('.mf-dev-ico-box');
      if (!icoBox) continue;
      var noteEl = cell.querySelector('.mf-note');
      var nameEl = cell.querySelector('.mf-dev-name');

      var mac = findMacFromText(noteEl ? noteEl.textContent : '');
      if (!mac && nameEl) {
        var nText = String(nameEl.textContent || '').trim();
        if (nText && macByName[nText]) mac = macByName[nText];
      }
      if (!mac) continue;

      applyBoxIcon(icoBox, mac, 'iconhub-mf-img', '8px');
      applyAlias(nameEl, mac);
    }

    var drawers = document.querySelectorAll('aside.mf-drawer');
    for (var j = 0; j < drawers.length; j++) {
      var drawer = drawers[j];
      if (drawer.offsetParent === null) continue;
      var dMac = findMacFromText(drawer.textContent || '');
      if (!dMac) {
        var dName = drawer.querySelector('.mf-dr-name');
        var dText = dName ? String(dName.textContent || '').trim() : '';
        if (dText && macByName[dText]) dMac = macByName[dText];
      }
      if (!dMac) continue;

      var bigIco = drawer.querySelector('.mf-dr-big-ico');
      if (bigIco) applyBoxIcon(bigIco, dMac, 'iconhub-mf-drawer-img', '12px');

      applyAlias(drawer.querySelector('.mf-dr-name'), dMac);

      var topBar = drawer.querySelector('.mf-drawer-top');
      if (topBar) {
        var href = '/cgi-bin/luci/admin/services/iconhub?mac=' + encodeURIComponent(dMac);
        var btn = topBar.querySelector('.iconhub-mf-jump');
        if (!btn) {
          btn = document.createElement('a');
          btn.className = 'iconhub-mf-jump';
          btn.textContent = 'IconHub 换图标';
          btn.title = '在 IconHub 中修改设备图标、备注与 DHCP 静态绑定';
          btn.style.cssText = 'display:inline-flex;align-items:center;padding:4px 10px;margin-left:auto;margin-right:8px;border-radius:6px;font-size:12px;font-weight:500;text-decoration:none;color:inherit;background:transparent;border:1px solid rgba(148,163,184,0.35);white-space:nowrap;flex-shrink:0;';
          var closeBtn = topBar.querySelector('.mf-icon-btn');
          if (closeBtn) topBar.insertBefore(btn, closeBtn);
          else topBar.appendChild(btn);
        }
        if (btn.getAttribute('href') !== href) btn.setAttribute('href', href);
      }
    }
  }

  // Layer 1B: Generic third-party theme cards/drawers carrying data-mac / data-device-mac
  function scanDataMacContainers() {
    var maofanNative = isMaofanNative();
    var containers = document.querySelectorAll('[data-mac], [data-device-mac]');
    for (var i = 0; i < containers.length; i++) {
      var el = containers[i];
      if (el.tagName === 'TR' || el.closest('.ih_wrap')) continue;
      if (maofanNative && (el.closest('.mf-dev-cell') || el.closest('aside.mf-drawer') || el.querySelector('.mf-dev-cell'))) continue;
      var mac = extractMacFromAttr(el.getAttribute('data-mac') || el.getAttribute('data-device-mac'));
      if (!mac) continue;
      var entry = manifestData.icons ? manifestData.icons[mac] : null;
      if (!entry || !entry.file) continue;

      var img = el.querySelector('.device-icon img, .client-icon img, .dev-icon img');
      if (!img) continue;
      var targetSrc = USERICONS_BASE + entry.file + '?v=' + (entry.v || manifestData.version || 1);
      if (img.getAttribute('src') === targetSrc && img.dataset.iconhubMac === mac) continue;
      if (!img.dataset.iconhubOrigSrc) img.dataset.iconhubOrigSrc = img.getAttribute('src') || '';
      img.dataset.iconhubMac = mac;
      img.style.objectFit = 'contain';
      img.style.borderRadius = '22%';
      img.style.background = '#f3f3f5';
      img.src = targetSrc;
    }
  }

  // Layer 2: Generic LuCI client / lease / wifi / traffic tables across all themes
  function insertBadgeIntoCell(cell, mac) {
    var iconEntry = manifestData.icons ? manifestData.icons[mac] : null;
    var aliasName = manifestData.names ? manifestData.names[mac] : '';
    var badge = cell.querySelector('.iconhub-theme-badge');

    if (!iconEntry && !aliasName) {
      if (badge && badge.parentNode) badge.parentNode.removeChild(badge);
      return;
    }

    if (!badge) {
      badge = document.createElement('a');
      badge.className = 'iconhub-theme-badge';
      badge.title = '点击跳转到 IconHub 修改设备图标与备注';
      badge.style.cssText = 'display:inline-flex;align-items:center;gap:6px;margin-right:6px;vertical-align:middle;text-decoration:none;color:inherit;';
      cell.insertBefore(badge, cell.firstChild);
    }

    var href = '/cgi-bin/luci/admin/services/iconhub?mac=' + encodeURIComponent(mac);
    if (badge.getAttribute('href') !== href) badge.setAttribute('href', href);

    var sig = (iconEntry ? (iconEntry.file + ':' + iconEntry.v) : '') + '|' + (aliasName || '');
    if (badge.getAttribute('data-ih-sig') === sig) return;
    badge.setAttribute('data-ih-sig', sig);

    while (badge.firstChild) badge.removeChild(badge.firstChild);

    if (iconEntry && iconEntry.file) {
      var img = document.createElement('img');
      img.src = USERICONS_BASE + iconEntry.file + '?v=' + (iconEntry.v || 1);
      img.alt = '';
      img.style.cssText = 'width:22px;height:22px;border-radius:6px;object-fit:contain;background:#f3f3f5;border:1px solid rgba(148,163,184,0.35);vertical-align:middle;flex-shrink:0;';
      badge.appendChild(img);
    }

    if (aliasName) {
      var lbl = document.createElement('span');
      lbl.textContent = aliasName;
      lbl.style.cssText = 'font-weight:600;padding:1px 6px;border-radius:4px;background:rgba(2,132,199,0.12);color:#0284c7;font-size:12px;';
      badge.appendChild(lbl);
    }
  }

  function isClientTable(table) {
    if (!table || table.closest('.ih_wrap')) return false;
    var id = table.id || '';
    if (id === 'status_leases' || id === 'status_leases6' || id === 'wifi_assoclist_table') return true;
    var headerRow = table.querySelector('tr.table-titles, thead tr, tr:first-child');
    if (!headerRow) return false;
    var hdrText = (headerRow.textContent || '').toUpperCase();
    return hdrText.indexOf('MAC') !== -1 || hdrText.indexOf('物理地址') !== -1;
  }

  function scanGenericTables() {
    var maofanNative = isMaofanNative();
    var tables = document.querySelectorAll('table, .table');
    for (var t = 0; t < tables.length; t++) {
      var table = tables[t];
      if (table.parentElement && table.parentElement.closest('table, .table')) continue;
      if (maofanNative && (table.classList.contains('mf-table') || table.closest('.mf-dashboard, .mf-modal, aside.mf-drawer, #mf-root'))) continue;
      if (!isClientTable(table)) continue;
      if (table.querySelector('.mf-dev-cell')) continue;

      var rows = table.querySelectorAll('tbody tr, tr.tr:not(.table-titles), .tr:not(.table-titles)');
      for (var i = 0; i < rows.length; i++) {
        var row = rows[i];
        if (row.classList.contains('table-titles') || row.querySelector('th, .th')) continue;
        if (row.querySelector('input, select, textarea')) continue;

        var mac = findMacFromText(row.textContent || '');
        if (!mac) continue;

        var targetCell = (table.id === 'wifi_assoclist_table')
          ? row.querySelector('td:nth-child(3), .td:nth-child(3)')
          : row.querySelector('td:first-child, .td:first-child');
        if (!targetCell) continue;
        insertBadgeIntoCell(targetCell, mac);
      }
    }
  }

  function scanDom() {
    scanScheduled = false;
    if (shouldSkipPage()) return;
    isMutating = true;
    try {
      scanMaofanDashboard();
      scanDataMacContainers();
      scanGenericTables();
    } finally {
      isMutating = false;
    }
  }

  function scheduleScan() {
    if (scanScheduled || shouldSkipPage()) return;
    scanScheduled = true;
    setTimeout(scanDom, 90);
  }

  function boot() {
    if (shouldSkipPage()) return;
    loadManifest();

    if (typeof MutationObserver === 'function' && document.body) {
      var observer = new MutationObserver(function (mutations) {
        if (isMutating) return;
        if (syncRepairMutations(mutations)) {
          scheduleScan();
        }
      });
      observer.observe(document.body, {
        childList: true,
        subtree: true,
        characterData: true
      });
    }

    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) loadManifest();
    });

    setInterval(loadManifest, 15000);
    scheduleScan();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
