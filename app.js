/* دفتر النقوط — gift-money ledger. Data lives on the device (localStorage). */
(function () {
  'use strict';

  var LS_KEY = 'nuqoot.v1';
  var CURRENCIES = [
    { code: 'ILS', symbol: '₪', label: 'شيكل (₪)' },
    { code: 'JOD', symbol: 'د.أ', label: 'دينار أردني' },
    { code: 'USD', symbol: '$', label: 'دولار ($)' },
    { code: 'EUR', symbol: '€', label: 'يورو (€)' }
  ];
  var state = blank();
  var idb = null;
  var lastBackupAt = 0;
  var bannerSnoozeUntil = 0;
  var storagePersisted = null;

  function blank() {
    return { version: 1, settings: { defaultCurrency: 'ILS' }, events: [], entries: [] };
  }
  function validData(s) {
    return !!(s && Array.isArray(s.events) && Array.isArray(s.entries));
  }
  function normalize(s) {
    if (!s.settings) s.settings = { defaultCurrency: 'ILS' };
    return s;
  }

  /* ---------- IndexedDB storage (durable) with localStorage mirror ---------- */
  function openDB() {
    return new Promise(function (res, rej) {
      var rq = indexedDB.open('nuqoot-db', 1);
      rq.onupgradeneeded = function () { rq.result.createObjectStore('kv'); };
      rq.onsuccess = function () { res(rq.result); };
      rq.onerror = function () { rej(rq.error); };
    });
  }
  function idbGet(key) {
    return new Promise(function (res, rej) {
      var rq = idb.transaction('kv', 'readonly').objectStore('kv').get(key);
      rq.onsuccess = function () { res(rq.result); };
      rq.onerror = function () { rej(rq.error); };
    });
  }
  function idbSet(key, val) {
    return new Promise(function (res, rej) {
      var rq = idb.transaction('kv', 'readwrite').objectStore('kv').put(val, key);
      rq.onsuccess = function () { res(); };
      rq.onerror = function () { rej(rq.error); };
    });
  }
  function save() {
    try { localStorage.setItem(LS_KEY, JSON.stringify(state)); } catch (e) {}
    if (!idb) return;
    var snapshot = JSON.parse(JSON.stringify(state));
    idbGet('data').then(function (prev) {
      var ops = [];
      if (validData(prev)) ops.push(idbSet('backup', prev));
      ops.push(idbSet('data', snapshot));
      ops.push(idbSet('meta', { lastBackupAt: lastBackupAt, savedAt: Date.now() }));
      return Promise.all(ops);
    }).catch(function () {});
  }
  function markBackup() {
    lastBackupAt = Date.now();
    save();
  }
  function boot() {
    function legacyLoad() {
      try {
        var raw = localStorage.getItem(LS_KEY);
        if (raw) { var s = JSON.parse(raw); if (validData(s)) return s; }
      } catch (e) {}
      return null;
    }
    function finish() {
      try { bannerSnoozeUntil = +(localStorage.getItem('nuqoot.snooze') || 0) || 0; } catch (e) {}
      if (navigator.storage && navigator.storage.persist) {
        navigator.storage.persist().then(function (g) {
          storagePersisted = g;
          if (route().view === 'settings') render();
        }).catch(function () {});
      }
      render();
      save();
    }
    openDB().then(function (db) {
      idb = db;
      return Promise.all([idbGet('data'), idbGet('meta')]).then(function (vals) {
        var data = vals[0], meta = vals[1];
        if (validData(data)) state = normalize(data);
        else { var legacy = legacyLoad(); if (legacy) state = normalize(legacy); }
        if (meta && meta.lastBackupAt) lastBackupAt = meta.lastBackupAt;
        finish();
      });
    }).catch(function () {
      var legacy = legacyLoad();
      if (legacy) state = normalize(legacy);
      finish();
    });
  }
  function uid() {
    return 'id-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function curSym(code) {
    for (var i = 0; i < CURRENCIES.length; i++) if (CURRENCIES[i].code === code) return CURRENCIES[i].symbol;
    return code || '₪';
  }
  function fmt(amount, code) {
    var n = Math.round((Number(amount) || 0) * 100) / 100;
    return n.toLocaleString('en-US') + ' ' + curSym(code);
  }
  function fmtDate(iso) {
    if (!iso) return '';
    var parts = iso.split('-');
    if (parts.length !== 3) return iso;
    return parts[2] + '/' + parts[1] + '/' + parts[0];
  }

  /* ---------- derived data ---------- */
  function eventById(id) {
    for (var i = 0; i < state.events.length; i++) if (state.events[i].id === id) return state.events[i];
    return null;
  }
  function entriesForEvent(eventId) {
    return state.entries.filter(function (e) { return e.eventId === eventId; });
  }
  function sumByCurrency(list, direction) {
    var out = {};
    list.forEach(function (e) {
      if (direction && e.direction !== direction) return;
      var c = e.currency || state.settings.defaultCurrency;
      out[c] = (out[c] || 0) + (Number(e.amount) || 0);
    });
    return out;
  }
  function sumText(sums) {
    var codes = Object.keys(sums);
    if (!codes.length) return '0 ' + curSym(state.settings.defaultCurrency);
    return codes.map(function (c) { return fmt(sums[c], c); }).join(' + ');
  }
  function allPersons() {
    var map = {};
    state.entries.forEach(function (e) {
      var name = (e.person || '').trim();
      if (!name) return;
      if (!map[name]) map[name] = { name: name, received: {}, given: {}, count: 0 };
      var c = e.currency || state.settings.defaultCurrency;
      var bucket = e.direction === 'given' ? map[name].given : map[name].received;
      bucket[c] = (bucket[c] || 0) + (Number(e.amount) || 0);
      map[name].count++;
    });
    return Object.keys(map).map(function (k) { return map[k]; })
      .sort(function (a, b) { return a.name.localeCompare(b.name, 'ar'); });
  }
  function balanceLine(p) {
    var codes = {};
    Object.keys(p.received).forEach(function (c) { codes[c] = 1; });
    Object.keys(p.given).forEach(function (c) { codes[c] = 1; });
    var parts = [];
    Object.keys(codes).forEach(function (c) {
      var diff = (p.received[c] || 0) - (p.given[c] || 0);
      if (diff > 0.001) parts.push({ text: 'باقي عليك ترجعله ' + fmt(diff, c), cls: 'warn' });
      else if (diff < -0.001) parts.push({ text: 'رجّعتله أكثر بـ' + fmt(-diff, c), cls: '' });
      else parts.push({ text: 'متوازن', cls: '' });
    });
    return parts.length ? parts : [{ text: 'متوازن', cls: '' }];
  }

  /* ---------- routing ---------- */
  function route() {
    var h = location.hash || '#/events';
    var m;
    if ((m = h.match(/^#\/event\/(.+)$/))) return { view: 'event', id: decodeURIComponent(m[1]) };
    if ((m = h.match(/^#\/person\/(.+)$/))) return { view: 'person', id: decodeURIComponent(m[1]) };
    if (h.indexOf('#/persons') === 0) return { view: 'persons' };
    if (h.indexOf('#/search') === 0) return { view: 'search' };
    if (h.indexOf('#/settings') === 0) return { view: 'settings' };
    return { view: 'events' };
  }

  var lastSearch = '';

  function render() {
    var r = route();
    var view = document.getElementById('view');
    var title = document.getElementById('topbar-title');
    document.querySelectorAll('.tab').forEach(function (t) {
      t.classList.toggle('active', t.getAttribute('data-tab') === (r.view === 'event' ? 'events' : r.view === 'person' ? 'persons' : r.view));
    });
    if (r.view === 'events') { title.textContent = 'دفتر النقوط'; view.innerHTML = vEvents(); }
    else if (r.view === 'event') { view.innerHTML = vEvent(r.id); }
    else if (r.view === 'persons') { title.textContent = 'الأشخاص'; view.innerHTML = vPersons(); }
    else if (r.view === 'person') { view.innerHTML = vPerson(r.id); }
    else if (r.view === 'search') { title.textContent = 'بحث'; view.innerHTML = vSearch(); bindSearch(); }
    else if (r.view === 'settings') { title.textContent = 'الإعدادات'; view.innerHTML = vSettings(); bindSettings(); }
  }

  /* ---------- backup reminder banner ---------- */
  function backupBanner() {
    if (!state.entries.length) return '';
    var due = !lastBackupAt || (Date.now() - lastBackupAt) > 7 * 864e5;
    if (!due || Date.now() < bannerSnoozeUntil) return '';
    return '<div class="card" style="border-color:var(--gold);background:#fdf6e3">'
      + '<div class="row-title">تذكير بالنسخة الاحتياطية</div>'
      + '<div class="muted" style="margin:4px 0">' + (lastBackupAt ? 'مرّ أكثر من أسبوع على آخر نسخة احتياطية.' : 'ما أخذت نسخة احتياطية لهلأ.') + ' البيانات محفوظة على هالجهاز بس.</div>'
      + '<button class="btn small" id="go-backup">افتح النسخة الاحتياطية</button> '
      + '<button class="btn-link" id="snooze-backup">ذكّرني بكرا</button></div>';
  }

  /* ---------- views ---------- */
  function vEvents() {
    var html = backupBanner() + '<button class="btn" id="add-event">+ مناسبة جديدة</button>';
    if (!state.events.length) {
      html += '<div class="empty">لسّا ما في مناسبات.<br>أضف أول مناسبة وابدأ سجّل النقوط.</div>';
      return html;
    }
    var evs = state.events.slice().sort(function (a, b) { return (b.date || '').localeCompare(a.date || ''); });
    evs.forEach(function (ev) {
      var list = entriesForEvent(ev.id);
      var received = sumByCurrency(list, 'received');
      var persons = {};
      list.forEach(function (e) { persons[(e.person || '').trim()] = 1; });
      html += '<div class="card row-card" data-goto="#/event/' + encodeURIComponent(ev.id) + '">'
        + '<div class="row-main"><div class="row-title">' + esc(ev.name) + '</div>'
        + '<div class="row-sub">' + esc(fmtDate(ev.date)) + (ev.type ? ' · ' + esc(ev.type) : '') + ' · ' + Object.keys(persons).length + ' شخص</div>'
        + '<div class="row-sub">استلمت: <b>' + esc(sumText(received)) + '</b></div></div>'
        + '<div>‹</div></div>';
    });
    return html;
  }

  function vEvent(id) {
    var ev = eventById(id);
    if (!ev) return '<div class="empty">المناسبة مش موجودة.</div>';
    document.getElementById('topbar-title').textContent = ev.name;
    var list = entriesForEvent(id).slice().sort(function (a, b) { return (a.person || '').localeCompare(b.person || '', 'ar'); });
    var received = sumByCurrency(list, 'received');
    var given = sumByCurrency(list, 'given');
    var persons = {};
    list.forEach(function (e) { persons[(e.person || '').trim()] = 1; });

    var html = '<div class="muted">' + esc(fmtDate(ev.date)) + (ev.type ? ' · ' + esc(ev.type) : '') + '</div>'
      + '<div class="chips">'
      + '<span class="chip">استلمت: <b>' + esc(sumText(received)) + '</b></span>'
      + '<span class="chip">أعطيت: <b>' + esc(sumText(given)) + '</b></span>'
      + '<span class="chip">' + Object.keys(persons).length + ' شخص</span>'
      + '</div>'
      + '<button class="btn" id="add-entry" data-event="' + esc(id) + '">+ إضافة نقوط</button>';
    if (!list.length) html += '<div class="empty">ما في سجلات لهالمناسبة.<br>أضف اسم ومبلغ لكل شخص.</div>';
    list.forEach(function (e) {
      var dirIn = e.direction !== 'given';
      html += '<div class="card row-card">'
        + '<div class="row-main"><div class="row-title">' + esc(e.person) + '</div>'
        + (e.note ? '<div class="row-sub">' + esc(e.note) + '</div>' : '')
        + '<span class="badge ' + (dirIn ? 'in' : 'out') + '">' + (dirIn ? 'استلمت' : 'أعطيت') + '</span></div>'
        + '<div style="text-align:left">'
        + '<div class="row-amount ' + (dirIn ? 'in' : 'out') + '">' + esc(fmt(e.amount, e.currency)) + '</div>'
        + '<button class="btn-link" data-edit-entry="' + esc(e.id) + '">تعديل</button>'
        + '<button class="btn-link danger" data-del-entry="' + esc(e.id) + '">حذف</button>'
        + '</div></div>';
    });
    html += '<hr class="sep"><button class="btn secondary small" id="edit-event" data-event="' + esc(id) + '">تعديل المناسبة</button> '
      + '<button class="btn danger small" id="del-event" data-event="' + esc(id) + '">حذف المناسبة</button>';
    return html;
  }

  function vPersons() {
    var persons = allPersons();
    if (!persons.length) return backupBanner() + '<div class="empty">ما في أشخاص بعد.<br>أضف نقوط من صفحة المناسبة وبيطلعوا هون.</div>';
    var html = backupBanner();
    persons.forEach(function (p) {
      var bal = balanceLine(p);
      html += '<div class="card row-card" data-goto="#/person/' + encodeURIComponent(p.name) + '">'
        + '<div class="row-main"><div class="row-title">' + esc(p.name) + '</div>'
        + '<div class="row-sub">استلمت منه: ' + esc(sumText(p.received)) + ' · أعطيته: ' + esc(sumText(p.given)) + '</div>'
        + '<div class="row-sub">' + bal.map(function (b) { return '<b' + (b.cls === 'warn' ? ' style="color:var(--red)"' : '') + '>' + esc(b.text) + '</b>'; }).join(' · ') + '</div></div>'
        + '<div>‹</div></div>';
    });
    return html;
  }

  function vPerson(name) {
    name = decodeURIComponent(name);
    document.getElementById('topbar-title').textContent = name;
    var list = state.entries.filter(function (e) { return (e.person || '').trim() === name; });
    if (!list.length) return '<div class="empty">ما في سجلات لهالشخص.</div>';
    var received = sumByCurrency(list, 'received');
    var given = sumByCurrency(list, 'given');
    var p = { received: received, given: given };
    var bal = balanceLine(p);
    var html = '<div class="chips">'
      + '<span class="chip">استلمت منه: <b>' + esc(sumText(received)) + '</b></span>'
      + '<span class="chip">أعطيته: <b>' + esc(sumText(given)) + '</b></span>'
      + '</div>'
      + '<div class="chips">' + bal.map(function (b) {
        return '<span class="chip ' + (b.cls === 'warn' ? 'warn' : '') + '"><b>' + esc(b.text) + '</b></span>';
      }).join('') + '</div>';
    list.slice().sort(function (a, b) {
      var ea = eventById(a.eventId), eb = eventById(b.eventId);
      return ((eb && eb.date) || '').localeCompare((ea && ea.date) || '');
    }).forEach(function (e) {
      var ev = eventById(e.eventId);
      var dirIn = e.direction !== 'given';
      html += '<div class="card row-card">'
        + '<div class="row-main"><div class="row-title">' + esc(ev ? ev.name : 'مناسبة محذوفة') + '</div>'
        + '<div class="row-sub">' + esc(ev ? fmtDate(ev.date) : '') + '</div>'
        + '<span class="badge ' + (dirIn ? 'in' : 'out') + '">' + (dirIn ? 'استلمت منه' : 'أعطيته') + '</span></div>'
        + '<div class="row-amount ' + (dirIn ? 'in' : 'out') + '">' + esc(fmt(e.amount, e.currency)) + '</div>'
        + '</div>';
    });
    return html;
  }

  function vSearch() {
    return backupBanner() + '<div class="field"><input type="search" id="search-input" placeholder="ابحث عن اسم أو مناسبة" value="' + esc(lastSearch) + '"></div>'
      + '<div id="search-results">' + searchResults(lastSearch) + '</div>';
  }
  function searchResults(q) {
    q = (q || '').trim();
    if (!q) return '<div class="empty">اكتب اسم شخص أو مناسبة.</div>';
    var ql = q.toLowerCase();
    var html = '';
    var evs = state.events.filter(function (ev) { return (ev.name || '').toLowerCase().indexOf(ql) >= 0; });
    evs.forEach(function (ev) {
      html += '<div class="card row-card" data-goto="#/event/' + encodeURIComponent(ev.id) + '">'
        + '<div class="row-main"><div class="row-title">🎉 ' + esc(ev.name) + '</div>'
        + '<div class="row-sub">' + esc(fmtDate(ev.date)) + '</div></div><div>‹</div></div>';
    });
    allPersons().forEach(function (p) {
      if (p.name.toLowerCase().indexOf(ql) < 0) return;
      var bal = balanceLine(p);
      html += '<div class="card row-card" data-goto="#/person/' + encodeURIComponent(p.name) + '">'
        + '<div class="row-main"><div class="row-title">👤 ' + esc(p.name) + '</div>'
        + '<div class="row-sub">' + bal.map(function (b) { return esc(b.text); }).join(' · ') + '</div></div><div>‹</div></div>';
    });
    if (!html) html = '<div class="empty">ما في نتائج لـ"' + esc(q) + '".</div>';
    return html;
  }

  function vSettings() {
    var opts = CURRENCIES.map(function (c) {
      return '<option value="' + c.code + '"' + (state.settings.defaultCurrency === c.code ? ' selected' : '') + '>' + esc(c.label) + '</option>';
    }).join('');
    var entryCount = state.entries.length;
    var backupInfo = lastBackupAt ? 'آخر نسخة احتياطية: ' + new Date(lastBackupAt).toLocaleDateString('en-GB') : 'ما في نسخة احتياطية بعد.';
    return '<div class="card"><div class="field"><label>العملة الافتراضية</label>'
      + '<select id="set-currency">' + opts + '</select></div></div>'
      + '<div class="card"><div class="row-title">نسخة احتياطية</div>'
      + '<div class="muted" style="margin:6px 0">البيانات محفوظة على هالجهاز بس (' + entryCount + ' سجل، ' + state.events.length + ' مناسبة). ' + esc(backupInfo) + '</div>'
      + '<div class="muted" id="persist-line" style="margin-bottom:8px"></div>'
      + '<button class="btn" id="share-btn">مشاركة النسخة الاحتياطية</button>'
      + '<div class="muted" style="margin:2px 0 8px">بتفتح قائمة المشاركة — احفظها بالملفات أو iCloud أو ابعثها لحالك بواتساب.</div>'
      + '<button class="btn" id="email-btn">إرسال النسخة بالإيميل</button>'
      + '<div class="muted" style="margin:2px 0 8px">بجهّز الملف للإرسال لإيميلك. إذا انفتح الإيميل بدون مرفق: أرفق الملف اللي نزّل بنفسك قبل الإرسال.</div>'
      + '<button class="btn secondary" id="export-btn">تنزيل نسخة احتياطية</button>'
      + '<button class="btn secondary" id="copy-btn">نسخ النسخة الاحتياطية</button>'
      + '<div class="muted" id="export-msg" style="margin-top:6px"></div></div>'
      + '<div class="card"><div class="row-title">استرجاع نسخة</div>'
      + '<div class="muted" style="margin:6px 0">اختار ملف نسخة احتياطية (JSON). بعرضلك التفاصيل وبتأكد قبل ما يستبدل البيانات الحالية.</div>'
      + '<div class="muted" style="margin:6px 0"><b>ترجّعها من الإيميل؟</b> ١) افتح الرسالة بالبريد. ٢) احفظ المرفق بتطبيق الملفات (Files). ٣) ارجع لهون واختار الملف من الصندوق تحت.</div>'
      + '<input type="file" id="import-file" accept=".json,application/json">'
      + '<div class="muted" id="import-msg" style="margin-top:6px"></div></div>'
      + '<div class="card"><button class="btn danger" id="wipe-btn">مسح كل البيانات</button></div>';
  }

  function backupFileName() {
    return 'nuqoot-backup-' + new Date().toISOString().slice(0, 10) + '.json';
  }

  /* ---------- modals ---------- */
  function openModal(html) {
    document.getElementById('modal-root').innerHTML =
      '<div class="modal-bg"><div class="modal">' + html + '</div></div>';
  }
  function closeModal() {
    document.getElementById('modal-root').innerHTML = '';
  }
  function confirmModal(title, body, okLabel, onOk) {
    openModal('<h2>' + esc(title) + '</h2><div>' + esc(body) + '</div>'
      + '<div class="modal-actions"><button class="btn danger" id="m-ok">' + esc(okLabel) + '</button>'
      + '<button class="btn secondary" id="m-cancel">إلغاء</button></div>');
    document.getElementById('m-cancel').onclick = closeModal;
    document.getElementById('m-ok').onclick = function () { closeModal(); onOk(); };
  }

  function eventModal(ev) {
    var types = ['فرح', 'خطوبة', 'عقيقة', 'تخرج', 'عزاء', 'أخرى'];
    var typeOpts = '<option value="">—</option>' + types.map(function (t) {
      return '<option' + (ev && ev.type === t ? ' selected' : '') + '>' + t + '</option>';
    }).join('');
    openModal('<h2>' + (ev ? 'تعديل المناسبة' : 'مناسبة جديدة') + '</h2>'
      + '<div class="field"><label>اسم المناسبة</label><input id="f-name" placeholder="مثال: فرح أحمد" value="' + esc(ev ? ev.name : '') + '"></div>'
      + '<div class="field"><label>التاريخ</label><input id="f-date" type="date" value="' + esc(ev ? (ev.date || '') : new Date().toISOString().slice(0, 10)) + '"></div>'
      + '<div class="field"><label>نوع المناسبة (اختياري)</label><select id="f-type">' + typeOpts + '</select></div>'
      + '<div class="modal-actions"><button class="btn" id="m-save">حفظ</button>'
      + '<button class="btn secondary" id="m-cancel">إلغاء</button></div>');
    document.getElementById('m-cancel').onclick = closeModal;
    document.getElementById('m-save').onclick = function () {
      var name = document.getElementById('f-name').value.trim();
      if (!name) { document.getElementById('f-name').focus(); return; }
      var date = document.getElementById('f-date').value;
      var type = document.getElementById('f-type').value;
      if (ev) { ev.name = name; ev.date = date; ev.type = type; }
      else {
        var id = uid();
        state.events.push({ id: id, name: name, date: date, type: type });
        save(); closeModal();
        location.hash = '#/event/' + encodeURIComponent(id);
        return;
      }
      save(); closeModal(); render();
    };
  }

  function entryModal(eventId, entry) {
    var ev = eventById(eventId);
    if (!ev) return;
    var persons = allPersons().map(function (p) { return p.name; });
    var dl = '<datalist id="person-list">' + persons.map(function (n) { return '<option value="' + esc(n) + '">'; }).join('') + '</datalist>';
    var curOpts = CURRENCIES.map(function (c) {
      var sel = entry ? (entry.currency === c.code) : (state.settings.defaultCurrency === c.code);
      return '<option value="' + c.code + '"' + (sel ? ' selected' : '') + '>' + esc(c.label) + '</option>';
    }).join('');
    var dir = entry ? entry.direction : 'received';
    openModal('<h2>' + (entry ? 'تعديل النقوط' : 'إضافة نقوط — ' + esc(ev.name)) + '</h2>'
      + '<div class="field"><label>الاسم</label><input id="f-person" list="person-list" placeholder="اسم الشخص" value="' + esc(entry ? entry.person : '') + '">' + dl + '</div>'
      + '<div class="field"><label>المبلغ</label><input id="f-amount" type="number" inputmode="decimal" min="0" step="any" placeholder="0" value="' + (entry ? esc(entry.amount) : '') + '"></div>'
      + '<div class="field"><label>العملة</label><select id="f-currency">' + curOpts + '</select></div>'
      + '<div class="field"><label>الاتجاه</label><div class="seg">'
      + '<button type="button" id="dir-in" class="' + (dir !== 'given' ? 'on' : '') + '">استلمت منه</button>'
      + '<button type="button" id="dir-out" class="' + (dir === 'given' ? 'on' : '') + '">أعطيته</button>'
      + '</div></div>'
      + '<div class="field"><label>ملاحظة (اختياري)</label><input id="f-note" value="' + esc(entry ? (entry.note || '') : '') + '"></div>'
      + '<div class="modal-actions"><button class="btn" id="m-save">حفظ</button>'
      + '<button class="btn secondary" id="m-cancel">إلغاء</button></div>');
    var curDir = dir;
    document.getElementById('dir-in').onclick = function () {
      curDir = 'received';
      this.classList.add('on'); document.getElementById('dir-out').classList.remove('on');
    };
    document.getElementById('dir-out').onclick = function () {
      curDir = 'given';
      this.classList.add('on'); document.getElementById('dir-in').classList.remove('on');
    };
    document.getElementById('m-cancel').onclick = closeModal;
    document.getElementById('m-save').onclick = function () {
      var person = document.getElementById('f-person').value.trim();
      var amount = parseFloat(document.getElementById('f-amount').value);
      if (!person) { document.getElementById('f-person').focus(); return; }
      if (!(amount > 0)) { document.getElementById('f-amount').focus(); return; }
      var currency = document.getElementById('f-currency').value;
      var note = document.getElementById('f-note').value.trim();
      if (entry) {
        entry.person = person; entry.amount = amount; entry.currency = currency;
        entry.direction = curDir; entry.note = note;
      } else {
        state.entries.push({ id: uid(), eventId: eventId, person: person, amount: amount, currency: currency, direction: curDir, note: note, createdAt: Date.now() });
      }
      save(); closeModal(); render();
    };
  }

  /* ---------- settings actions ---------- */
  function exportJson() {
    return JSON.stringify(state, null, 2);
  }
  function bindSettings() {
    document.getElementById('set-currency').onchange = function () {
      state.settings.defaultCurrency = this.value; save();
    };
    var persistLine = document.getElementById('persist-line');
    if (navigator.storage && navigator.storage.persisted) {
      navigator.storage.persisted().then(function (p) {
        persistLine.textContent = p
          ? 'التخزين الدائم مفعّل: المتصفح ما بيمسح البيانات لحاله.'
          : 'التخزين الدائم مش مفعّل. ثبّت التطبيق على الشاشة الرئيسية وأخذ نسخة احتياطية من وقت لوقت عشان تضمن.';
      }).catch(function () {});
    } else {
      persistLine.textContent = 'ثبّت التطبيق على الشاشة الرئيسية وأخذ نسخة احتياطية من وقت لوقت عشان تضمن بياناتك.';
    }
    document.getElementById('share-btn').onclick = function () {
      var msg = document.getElementById('export-msg');
      var json = exportJson();
      var file = null;
      try { file = new File([json], backupFileName(), { type: 'application/json' }); } catch (e) {}
      if (file && navigator.canShare && navigator.canShare({ files: [file] })) {
        navigator.share({ files: [file], title: 'نسخة احتياطية — دفتر النقوط' }).then(function () {
          markBackup();
          msg.textContent = 'تمت المشاركة. هيك صار عندك نسخة محفوظة برا الجهاز.';
        }, function (err) {
          if (err && err.name === 'AbortError') { msg.textContent = 'ألغيت المشاركة.'; return; }
          downloadBackup(msg);
        });
      } else {
        downloadBackup(msg);
      }
    };
    document.getElementById('email-btn').onclick = function () {
      var msg = document.getElementById('export-msg');
      var json = exportJson();
      var file = null;
      try { file = new File([json], backupFileName(), { type: 'application/json' }); } catch (e) {}
      if (file && navigator.canShare && navigator.canShare({ files: [file] })) {
        navigator.share({ files: [file], title: 'نسخة احتياطية — دفتر النقوط' }).then(function () {
          markBackup();
          msg.textContent = 'اختار البريد من القائمة وأرسل النسخة لإيميلك.';
        }, function (err) {
          if (err && err.name === 'AbortError') { msg.textContent = 'ألغيت الإرسال.'; return; }
          emailFallback(msg);
        });
      } else {
        emailFallback(msg);
      }
    };
    document.getElementById('export-btn').onclick = function () {
      downloadBackup(document.getElementById('export-msg'));
    };
    document.getElementById('copy-btn').onclick = function () {
      var msg = document.getElementById('export-msg');
      var text = exportJson();
      function done(ok) {
        if (ok) { markBackup(); msg.textContent = 'اننسخت النسخة — احفظها برسالة أو ملاحظة.'; }
        else msg.textContent = 'ما قدرت أنسخ. جرّب زر التنزيل أو المشاركة.';
      }
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(function () { done(true); }, function () { legacyCopy(text, done); });
      } else legacyCopy(text, done);
    };
    document.getElementById('import-file').onchange = function () {
      var f = this.files && this.files[0];
      var msg = document.getElementById('import-msg');
      if (!f) return;
      var reader = new FileReader();
      reader.onload = function () {
        var cleaned;
        try {
          var s = JSON.parse(reader.result);
          if (!validData(s)) throw new Error('bad');
          cleaned = blank();
          cleaned.settings = s.settings && s.settings.defaultCurrency ? s.settings : cleaned.settings;
          cleaned.events = s.events.filter(function (e) { return e && e.id && e.name; });
          cleaned.entries = s.entries.filter(function (e) { return e && e.id && e.eventId && e.person; });
        } catch (err) {
          msg.textContent = 'الملف مش نسخة احتياطية صالحة.';
          return;
        }
        openModal('<h2>تأكيد الاسترجاع</h2>'
          + '<div>النسخة اللي اخترتها فيها: <b>' + cleaned.entries.length + ' سجل</b> و<b>' + cleaned.events.length + ' مناسبة</b>.</div>'
          + '<div style="margin-top:6px">البيانات الحالية (' + state.entries.length + ' سجل، ' + state.events.length + ' مناسبة) <b>بتنمسح</b> وتنحط مكانها النسخة.</div>'
          + '<div class="modal-actions"><button class="btn danger" id="m-restore">استرجع النسخة</button>'
          + '<button class="btn secondary" id="m-cancel">إلغاء</button></div>');
        document.getElementById('m-cancel').onclick = function () { closeModal(); render(); };
        document.getElementById('m-restore').onclick = function () {
          state = cleaned;
          markBackup();
          closeModal();
          render();
          var m2 = document.getElementById('import-msg');
          if (m2) m2.textContent = 'تم الاسترجاع: ' + cleaned.entries.length + ' سجل، ' + cleaned.events.length + ' مناسبة.';
        };
      };
      reader.readAsText(f);
    };
    document.getElementById('wipe-btn').onclick = function () {
      confirmModal('مسح كل البيانات', 'بيمسح كل المناسبات والسجلات من الجهاز. ما في تراجع. متأكد؟', 'امسح كل شي', function () {
        state = blank(); save(); render();
      });
    };
  }
  function emailFallback(msg) {
    downloadBackup(null);
    var subject = encodeURIComponent('نسخة احتياطية — دفتر النقوط');
    var body = encodeURIComponent('أرفق ملف النسخة الاحتياطية اللي نزّلته للتو (' + backupFileName() + ') قبل الإرسال.');
    var a = document.createElement('a');
    a.href = 'mailto:?subject=' + subject + '&body=' + body;
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    if (msg) msg.textContent = 'الإيميل ما بيرفق الملف لحاله: نزّلت لك النسخة وانفتحت رسالة جديدة — أرفق الملف فيها وأرسلها لإيميلك.';
  }
  function downloadBackup(msg) {
    var blob = new Blob([exportJson()], { type: 'application/json' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = backupFileName();
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 4000);
    markBackup();
    if (msg) msg.textContent = 'نزّلت النسخة. احتفظ فيها بمكان آمن (ملفات أو iCloud).';
  }
  function legacyCopy(text, done) {
    var ta = document.createElement('textarea');
    ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    var ok = false;
    try { ok = document.execCommand('copy'); } catch (e) {}
    document.body.removeChild(ta); done(ok);
  }

  function bindSearch() {
    var inp = document.getElementById('search-input');
    inp.oninput = function () {
      lastSearch = inp.value;
      document.getElementById('search-results').innerHTML = searchResults(lastSearch);
    };
    if (lastSearch) inp.focus();
  }

  /* ---------- global clicks ---------- */
  document.addEventListener('click', function (ev) {
    var t = ev.target;
    var go = t.closest && t.closest('[data-goto]');
    if (go) { location.hash = go.getAttribute('data-goto'); return; }
    if (t.closest && t.closest('.modal-bg') === t.closest('.modal-bg') && t.classList && t.classList.contains('modal-bg')) { closeModal(); return; }

    var goBk = t.closest && t.closest('#go-backup');
    if (goBk) { location.hash = '#/settings'; return; }
    var snz = t.closest && t.closest('#snooze-backup');
    if (snz) {
      bannerSnoozeUntil = Date.now() + 864e5;
      try { localStorage.setItem('nuqoot.snooze', String(bannerSnoozeUntil)); } catch (e) {}
      render();
      return;
    }
    var addEv = t.closest && t.closest('#add-event');
    if (addEv) { eventModal(null); return; }
    var editEv = t.closest && t.closest('#edit-event');
    if (editEv) { eventModal(eventById(editEv.getAttribute('data-event'))); return; }
    var delEv = t.closest && t.closest('#del-event');
    if (delEv) {
      var eid = delEv.getAttribute('data-event');
      var e = eventById(eid);
      confirmModal('حذف المناسبة', 'بتحذف "' + (e ? e.name : '') + '" وكل سجلاتها. متأكد؟', 'احذف', function () {
        state.events = state.events.filter(function (x) { return x.id !== eid; });
        state.entries = state.entries.filter(function (x) { return x.eventId !== eid; });
        save(); location.hash = '#/events';
      });
      return;
    }
    var addEn = t.closest && t.closest('#add-entry');
    if (addEn) { entryModal(addEn.getAttribute('data-event'), null); return; }
    var ed = t.closest && t.closest('[data-edit-entry]');
    if (ed) {
      var id = ed.getAttribute('data-edit-entry');
      var entry = null;
      state.entries.forEach(function (x) { if (x.id === id) entry = x; });
      if (entry) entryModal(entry.eventId, entry);
      return;
    }
    var del = t.closest && t.closest('[data-del-entry]');
    if (del) {
      var did = del.getAttribute('data-del-entry');
      confirmModal('حذف السجل', 'بتحذف هالسجل. متأكد؟', 'احذف', function () {
        state.entries = state.entries.filter(function (x) { return x.id !== did; });
        save(); render();
      });
      return;
    }
  });

  window.addEventListener('hashchange', render);

  /* ---------- service worker ---------- */
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('sw.js').catch(function () {});
    });
  }

  render();
  function start() { boot(); }
  start();
})();
