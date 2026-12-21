(function () {
  'use strict';

  if (window.__iconhubQuickstartHookInstalled) return;
  window.__iconhubQuickstartHookInstalled = true;

  var MANIFEST_URL = '/luci-static/iconhub/usericons/manifest.json';
  var USERICONS_BASE = '/luci-static/iconhub/usericons/';
  var manifestData = { version: 0, icons: {}, names: {} };
  var macByIp = Object.create(null);
  var macByName = Object.create(null);
  var deviceByMac = Object.create(null);
  var scanScheduled = false;

  function normMac(raw) {
    var s = String(raw || '').replace(/[^0-9A-Fa-f]/g, '').toUpperCase();
    return s.length === 12 ? s : '';
  }

  function formatColonMac(mac12) {
    return mac12.replace(/(.{2})(?=.)/g, '$1:').toLowerCase();
  }

  function loadManifest() {
    var url = MANIFEST_URL + '?_t=' + Date.now();
    return fetch(url, { cache: 'no-store', credentials: 'same-origin' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (data) {
        if (data && typeof data === 'object') {
          manifestData = {
            version: data.version || 0,
            icons: data.icons || {},
            names: data.names || {},
            ips: data.ips || {}
          };
          for (var ip in manifestData.ips) {
            if (Object.prototype.hasOwnProperty.call(manifestData.ips, ip)) {
              var k = String(ip).trim().toLowerCase();
              var m = normMac(manifestData.ips[ip]);
              if (k && m && !macByIp[k]) macByIp[k] = m;
            }
          }
          scheduleScan();
        }
      })
      .catch(function () {});
  }

  function ingestDeviceList(list) {
    if (!Array.isArray(list)) return;
    for (var i = 0; i < list.length; i++) {
      var d = list[i];
      if (!d || typeof d !== 'object') continue;
      var mac = normMac(d.deviceId ? String(d.deviceId).replace(/^mac:/i, '') : d.mac);
      if (!mac) continue;
      deviceByMac[mac] = d;
      if (d.displayName) macByName[String(d.displayName).trim()] = mac;
      if (d.hostname) macByName[String(d.hostname).trim()] = mac;
      var addrs = [];
      if (d.addresses) {
        if (Array.isArray(d.addresses.current)) addrs = addrs.concat(d.addresses.current);
        if (Array.isArray(d.addresses.historical)) addrs = addrs.concat(d.addresses.historical);
      }
      for (var j = 0; j < addrs.length; j++) {
        if (addrs[j] && addrs[j].address) {
          macByIp[String(addrs[j].address).trim().toLowerCase()] = mac;
        }
      }
    }
    scheduleScan();
  }

  function installFetchHook() {
    if (typeof window.fetch !== 'function') return;
    var origFetch = window.fetch;
    window.fetch = function (input, init) {
      var url = typeof input === 'string' ? input : (input && input.url ? input.url : '');
      var promise = origFetch.apply(this, arguments);
      if (url.indexOf('/lanctrl/v2/devices') !== -1) {
        promise.then(function (resp) {
          if (!resp || !resp.ok) return;
          resp.clone().json().then(function (json) {
            var res = (json && json.result) || (json && json.data && json.data.result) || json;
            if (res && Array.isArray(res.devices)) {
              ingestDeviceList(res.devices);
            } else if (Array.isArray(res)) {
              ingestDeviceList(res);
            }
          }).catch(function () {});
        }).catch(function () {});
      } else if (url.indexOf('/lanctrl/v2/device-profile') !== -1 && init && init.method === 'POST') {
        promise.then(function () {
          setTimeout(loadManifest, 300);
        }).catch(function () {});
      }
      return promise;
    };
  }

  function extractMacFromAttr(raw) {
    if (!raw) return '';
    var s = String(raw).trim().replace(/(?:^|[^0-9A-Fa-f])mac:/ig, ':');
    var m = s.match(/(?:^|[^0-9A-Fa-f])((?:[0-9A-Fa-f]{2}[:-]){5}[0-9A-Fa-f]{2})(?=$|[^0-9A-Fa-f])/);
    if (m) return normMac(m[1]);
    return normMac(s);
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

  function resolveMacFromContainer(el) {
    if (!el) return '';
    var canvasEl = el.closest('[data-canvas-device]');
    if (canvasEl) {
      var m = extractMacFromAttr(canvasEl.getAttribute('data-canvas-device'));
      if (m) return m;
    }

    var devEl = el.closest('[data-device-id]');
    if (devEl) {
      var dm = extractMacFromAttr(devEl.getAttribute('data-device-id'));
      if (dm) return dm;
    }

    var rowEl = el.closest('tr, [role="row"], .device-card, .device-item, li');
    if (rowEl) {
      var rowMac = findMacFromText(rowEl.textContent || '');
      if (rowMac) return rowMac;
      var strongEl = rowEl.querySelector('strong, h3, h4');
      if (strongEl) {
        var nameKey = (strongEl.textContent || '').trim();
        if (nameKey && macByName[nameKey]) return macByName[nameKey];
      }
    }

    var drawerEl = el.closest('[role="dialog"], aside, .drawer, .detail-panel, .device-detail');
    if (drawerEl) {
      var dMac = findMacFromText(drawerEl.textContent || '');
      if (dMac) return dMac;
      var dStrong = drawerEl.querySelector('h2, h3, strong');
      if (dStrong) {
        var dName = (dStrong.textContent || '').trim();
        if (dName && macByName[dName]) return macByName[dName];
      }
      var qsParam = new URLSearchParams(window.location.search).get('device') || '';
      var pMac = extractMacFromAttr(qsParam);
      if (pMac) return pMac;
    }

    return '';
  }

  function resolveMacForIcon(img) {
    return resolveMacFromContainer(img);
  }

  function applyIconToImg(img, mac) {
    var entry = mac && manifestData.icons ? manifestData.icons[mac] : null;
    if (!entry || !entry.file) {
      if (img.dataset.iconhubOrigSrc) {
        img.src = img.dataset.iconhubOrigSrc;
        delete img.dataset.iconhubOrigSrc;
        delete img.dataset.iconhubMac;
      }
      return;
    }

    var targetSrc = USERICONS_BASE + entry.file + '?v=' + (entry.v || manifestData.version || 1);
    if (img.getAttribute('src') === targetSrc && img.dataset.iconhubMac === mac) return;

    if (!img.dataset.iconhubOrigSrc) {
      img.dataset.iconhubOrigSrc = img.getAttribute('src') || '';
    }
    img.dataset.iconhubMac = mac;
    img.style.objectFit = 'contain';
    img.style.borderRadius = '22%';
    img.style.background = '#f3f3f5';

    if (!img.dataset.iconhubErrBound) {
      img.dataset.iconhubErrBound = '1';
      img.addEventListener('error', function () {
        if (img.dataset.iconhubOrigSrc) {
          img.src = img.dataset.iconhubOrigSrc;
        }
      });
    }
    img.src = targetSrc;
  }

  function syncRowBtnStyle(link, detailBtn) {
    var cs = window.getComputedStyle ? window.getComputedStyle(detailBtn) : null;
    var rect = detailBtn.getBoundingClientRect ? detailBtn.getBoundingClientRect() : null;
    link.style.display = 'inline-flex';
    link.style.alignItems = 'center';
    link.style.justifyContent = 'center';
    link.style.boxSizing = 'border-box';
    link.style.marginLeft = 'auto';
    link.style.marginRight = '6px';
    link.style.textDecoration = 'none';
    link.style.whiteSpace = 'nowrap';
    link.style.flexShrink = '0';
    link.style.cursor = 'pointer';
    if (cs) {
      link.style.height = (rect && rect.height > 0) ? (rect.height + 'px') : cs.height;
      link.style.minHeight = cs.minHeight;
      link.style.paddingTop = cs.paddingTop;
      link.style.paddingBottom = cs.paddingBottom;
      link.style.paddingLeft = cs.paddingLeft;
      link.style.paddingRight = cs.paddingRight;
      link.style.fontSize = cs.fontSize;
      link.style.fontWeight = cs.fontWeight;
      link.style.lineHeight = cs.lineHeight;
      link.style.fontFamily = cs.fontFamily;
      link.style.borderRadius = cs.borderRadius;
      link.style.border = cs.border;
      link.style.backgroundColor = cs.backgroundColor;
      link.style.color = cs.color;
      link.dataset.origBorderColor = cs.borderColor || 'rgba(148,163,184,0.35)';
      link.dataset.origBg = cs.backgroundColor || 'transparent';
    } else {
      link.style.padding = '6px 12px';
      link.style.borderRadius = '8px';
      link.style.fontSize = '13px';
      link.style.fontWeight = '500';
      link.style.color = 'inherit';
      link.style.backgroundColor = 'transparent';
      link.style.border = '1px solid rgba(148,163,184,0.35)';
      link.dataset.origBorderColor = 'rgba(148,163,184,0.35)';
      link.dataset.origBg = 'transparent';
    }
  }

  function injectRowShortcuts() {
    if (window.location.pathname.indexOf('/devicemanagement') === -1) return;
    var rows = document.querySelectorAll('tbody tr');
    for (var i = 0; i < rows.length; i++) {
      var tr = rows[i];
      var mac = resolveMacFromContainer(tr);
      if (!mac) continue;

      var lastTd = tr.querySelector('td:last-child');
      if (!lastTd) continue;
      var detailBtn = lastTd.querySelector('button');
      if (!detailBtn || !detailBtn.parentElement) continue;

      var href = '/cgi-bin/luci/admin/services/iconhub?mac=' + encodeURIComponent(mac);
      var existing = detailBtn.parentElement.querySelector('.iconhub-qs-row-btn');
      if (existing) {
        if (existing.getAttribute('href') !== href) existing.setAttribute('href', href);
        var dRect = detailBtn.getBoundingClientRect ? detailBtn.getBoundingClientRect() : null;
        var lRect = existing.getBoundingClientRect ? existing.getBoundingClientRect() : null;
        if (dRect && lRect && dRect.height > 0 && (lRect.height === 0 || Math.abs(lRect.height - dRect.height) > 1)) {
          syncRowBtnStyle(existing, detailBtn);
        }
        continue;
      }

      var link = document.createElement('a');
      link.className = 'iconhub-qs-row-btn';
      link.href = href;
      link.textContent = 'IconHub 换图标';
      link.title = '在 IconHub 中修改设备图标、备注与 DHCP 静态绑定';
      syncRowBtnStyle(link, detailBtn);
      link.addEventListener('click', function (ev) {
        ev.stopPropagation();
      });
      link.addEventListener('mouseenter', function () {
        this.style.borderColor = 'rgba(56,189,248,0.75)';
        this.style.backgroundColor = 'rgba(56,189,248,0.1)';
      });
      link.addEventListener('mouseleave', function () {
        this.style.borderColor = this.dataset.origBorderColor || 'rgba(148,163,184,0.35)';
        this.style.backgroundColor = this.dataset.origBg || 'transparent';
      });
      detailBtn.parentElement.insertBefore(link, detailBtn);
    }
  }

  function injectDrawerShortcut() {
    if (window.location.pathname.indexOf('/devicemanagement') === -1) return;
    var qsParam = new URLSearchParams(window.location.search).get('device') || '';
    var mac = /^mac:/i.test(qsParam) ? normMac(qsParam.replace(/^mac:/i, '')) : '';

    var headers = document.querySelectorAll('.device-scene-icon');
    for (var i = 0; i < headers.length; i++) {
      var iconBox = headers[i];
      if (iconBox.closest('tr, table, [data-canvas-device], .device-card')) continue;
      var panel = iconBox.closest('[role="dialog"], aside, .drawer');
      if (!panel) continue;
      var panelMac = mac || findMacFromText(panel.textContent || '');
      if (!panelMac) continue;

      var existing = panel.querySelector('.iconhub-qs-jump');
      var href = '/cgi-bin/luci/admin/services/iconhub?mac=' + encodeURIComponent(panelMac);
      if (existing) {
        if (existing.getAttribute('href') !== href) existing.setAttribute('href', href);
        continue;
      }

      var headerWrap = iconBox.parentElement;
      if (!headerWrap) continue;
      var btn = document.createElement('a');
      btn.className = 'iconhub-qs-jump';
      btn.href = href;
      btn.title = '在 IconHub 中修改设备图标、备注与 DHCP 静态绑定';
      btn.textContent = 'IconHub 换图标';
      btn.style.cssText = 'display:inline-flex;align-items:center;padding:4px 10px;margin-left:auto;border-radius:6px;font-size:12px;font-weight:500;text-decoration:none;color:inherit;background:transparent;border:1px solid rgba(148,163,184,0.35);white-space:nowrap;flex-shrink:0;';
      headerWrap.appendChild(btn);
    }
  }

  function scanDom() {
    scanScheduled = false;
    var imgs = document.querySelectorAll('.device-scene-icon img');
    for (var i = 0; i < imgs.length; i++) {
      var img = imgs[i];
      var mac = resolveMacForIcon(img);
      if (mac) {
        applyIconToImg(img, mac);
      }
    }
    injectRowShortcuts();
    injectDrawerShortcut();
  }

  function scheduleScan() {
    if (scanScheduled) return;
    scanScheduled = true;
    setTimeout(scanDom, 80);
  }

  function boot() {
    installFetchHook();
    loadManifest();

    if (typeof MutationObserver === 'function' && document.body) {
      var observer = new MutationObserver(function () {
        scheduleScan();
      });
      observer.observe(document.body, { childList: true, subtree: true });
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
