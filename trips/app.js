/* יומן נסיעות לעבודה. Data lives on this device: IndexedDB + localStorage mirror, plus file backup. */
(function () {
  var LS_KEY = 'triplog.data.v1';
  var LS_META = 'triplog.meta.v1';
  var SHIFTS = ['בוקר', 'ערב', 'לילה'];
  var DEFAULT_PEOPLE = [];

  var state = { people: DEFAULT_PEOPLE.slice(), trips: [], savedAt: 0 };
  var meta = { lastBackupAt: 0 };
  var idb = null, persisted = null, loadNote = '';
  var tab = 'trips';
  var form = null, formErr = '', confirmDel = null, confirmRm = null, newPerson = '';
  var msg = { backup: '', backupOk: true, imp: '', impOk: true };
  var pending = null, snooze = 0;

  function $(id) { return document.getElementById(id); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }
  function todayIso() { var d = new Date(); return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2); }
  function fmtDate(iso) { var d = new Date(iso + 'T00:00:00'); return isNaN(d.getTime()) ? iso : d.toLocaleDateString('he-IL', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }); }

  function validTrip(t) {
    return t && typeof t.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(t.date) && SHIFTS.indexOf(t.shift) >= 0 &&
      typeof t.driver === 'string' && t.driver && Array.isArray(t.passengers) && t.passengers.every(function (p) { return typeof p === 'string'; });
  }
  function cleanTrip(t) { return { id: typeof t.id === 'string' && t.id ? t.id : uid(), date: t.date, shift: t.shift, driver: t.driver, passengers: t.passengers.slice(), createdAt: +t.createdAt || Date.now() }; }
  function validState(s) { return s && Array.isArray(s.people) && Array.isArray(s.trips) && s.trips.every(validTrip); }
  function sameTrip(a, b) { return a.date === b.date && a.shift === b.shift && a.driver === b.driver && a.passengers.slice().sort().join('|') === b.passengers.slice().sort().join('|'); }

  /* ---------- storage ---------- */
  function openDB() {
    return new Promise(function (res, rej) {
      if (!window.indexedDB) return rej(new Error('no idb'));
      var rq = indexedDB.open('triplog-db', 1);
      rq.onupgradeneeded = function () { rq.result.createObjectStore('kv'); };
      rq.onsuccess = function () { res(rq.result); };
      rq.onerror = function () { rej(rq.error); };
    });
  }
  function idbGet(k) { return new Promise(function (res, rej) { var r = idb.transaction('kv', 'readonly').objectStore('kv').get(k); r.onsuccess = function () { res(r.result); }; r.onerror = function () { rej(r.error); }; }); }
  function idbSet(k, v) { return new Promise(function (res, rej) { var r = idb.transaction('kv', 'readwrite').objectStore('kv').put(v, k); r.onsuccess = function () { res(); }; r.onerror = function () { rej(r.error); }; }); }

  function save() {
    state.savedAt = Date.now();
    var snap = JSON.parse(JSON.stringify(state));
    try { localStorage.setItem(LS_KEY, JSON.stringify(snap)); localStorage.setItem(LS_META, JSON.stringify(meta)); } catch (e) {}
    if (!idb) return;
    idbGet('data').then(function (prev) {
      var ops = [];
      if (validState(prev) && prev.trips.length >= snap.trips.length - 1) ops.push(idbSet('backup', prev));
      ops.push(idbSet('data', snap));
      ops.push(idbSet('meta', meta));
      return Promise.all(ops);
    }).catch(function () {});
  }

  function boot() {
    var ls = null;
    try { ls = JSON.parse(localStorage.getItem(LS_KEY) || 'null'); } catch (e) {}
    try { var m = JSON.parse(localStorage.getItem(LS_META) || 'null'); if (m && m.lastBackupAt) meta = m; } catch (e) {}
    try { snooze = +(localStorage.getItem('triplog.snooze') || 0) || 0; } catch (e) {}
    function pick(a, b) {
      var cands = [a, b].filter(validState);
      if (!cands.length) return null;
      cands.sort(function (x, y) { return (y.savedAt || 0) - (x.savedAt || 0); });
      return cands[0];
    }
    function finish(best) {
      if (best) {
        state = { people: best.people.slice(), trips: best.trips.map(cleanTrip), savedAt: best.savedAt || 0 };
      }
      if (navigator.storage && navigator.storage.persist) {
        navigator.storage.persist().then(function (g) { persisted = g; if (tab === 'backup') render(); }).catch(function () {});
      }
      if (best) save();
      render();
    }
    openDB().then(function (db) {
      idb = db;
      return Promise.all([idbGet('data'), idbGet('meta'), idbGet('backup')]).then(function (v) {
        if (v[1] && v[1].lastBackupAt > meta.lastBackupAt) meta = v[1];
        var best = pick(v[0], ls);
        if (!best) best = pick(v[2], null);
        finish(best);
      });
    }).catch(function () { finish(pick(ls, null)); });
  }

  /* ---------- backup format ---------- */
  function makeBackup() {
    return JSON.stringify({ app: 'trip-log', version: 1, exportedAt: new Date().toISOString(), people: state.people, trips: state.trips.map(function (t) { return { id: t.id, date: t.date, shift: t.shift, driver: t.driver, passengers: t.passengers }; }) }, null, 1);
  }
  function parseBackup(text) {
    var o;
    var a = String(text).indexOf('{'), z = String(text).lastIndexOf('}');
    try { o = JSON.parse(a >= 0 && z > a ? String(text).slice(a, z + 1) : text); } catch (e) { return { error: 'הטקסט לא נראה כמו קובץ גיבוי של היומן.' }; }
    if (!o || !Array.isArray(o.trips) || !Array.isArray(o.people)) return { error: 'זה לא קובץ גיבוי של יומן הנסיעות.' };
    var bad = o.trips.filter(function (t) { return !validTrip(t); }).length;
    if (bad) return { error: 'בגיבוי יש ' + bad + ' נסיעות עם נתונים לא תקינים. לא ייבאתי כלום.' };
    return { people: o.people.filter(function (p) { return typeof p === 'string' && p; }), trips: o.trips.map(cleanTrip) };
  }
  function backupName() { return 'trip-log-backup-' + todayIso() + '.txt'; }
  function markBackup() { meta.lastBackupAt = Date.now(); save(); }

  function doDownloadOrShare() {
    var text = makeBackup();
    var file = null;
    try { file = new File([text], backupName(), { type: 'text/plain' }); } catch (e) {}
    if (file && navigator.canShare && navigator.canShare({ files: [file] }) && navigator.share) {
      navigator.share({ files: [file], title: 'גיבוי יומן נסיעות', text: 'גיבוי יומן נסיעות ' + todayIso() }).then(function () {
        markBackup(); msg.backup = 'הגיבוי נשלח. שמור אותו בקבצים, ב-iCloud או שלח לעצמך במייל.'; msg.backupOk = true; render();
      }).catch(function (e) {
        if (e && e.name === 'AbortError') return;
        fallbackDownload(text);
      });
      return;
    }
    fallbackDownload(text);
  }
  function fallbackDownload(text) {
    try {
      var blob = new Blob([text], { type: 'text/plain' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob); a.download = backupName();
      document.body.appendChild(a); a.click(); document.body.removeChild(a);
      markBackup(); msg.backup = 'קובץ הגיבוי ירד למכשיר.'; msg.backupOk = true;
    } catch (e) { msg.backup = 'ההורדה נכשלה. השתמש ב"העתק כטקסט".'; msg.backupOk = false; }
    render();
  }
  function canShareFile(file) { return !!(file && navigator.canShare && navigator.share && navigator.canShare({ files: [file] })); }
  function doEmail() {
    var text = makeBackup();
    var file = null;
    try { file = new File([text], backupName(), { type: 'text/plain' }); } catch (e) {}
    var subject = 'גיבוי יומן נסיעות ' + todayIso();
    if (canShareFile(file)) {
      navigator.share({ files: [file], title: subject, text: subject }).then(function () {
        markBackup(); msg.backup = 'נפתח חלון השיתוף. בחר "Mail" כדי לשלוח את הקובץ למייל שלך. אם סגרת בלי לשלוח, לא נשלח כלום.'; msg.backupOk = true; render();
      }).catch(function (e) {
        if (e && e.name === 'AbortError') return;
        mailtoFallback(text, subject);
      });
      return;
    }
    mailtoFallback(text, subject);
  }
  function mailtoFallback(text, subject) {
    /* mailto cannot attach files. Put the backup in the body when short, otherwise copy it and ask to paste. */
    var body = text.length < 1500 ? text : 'הדבק כאן את הגיבוי (הוא הועתק ללוח).';
    var copied = text.length >= 1500 ? legacyCopy(text) : true;
    if (text.length >= 1500 && !copied && navigator.clipboard && navigator.clipboard.writeText) { navigator.clipboard.writeText(text).catch(function () {}); }
    msg.backup = text.length < 1500
      ? 'המכשיר לא תומך בשיתוף קובץ. נפתח מייל עם הגיבוי כטקסט בגוף ההודעה. אי אפשר לצרף קובץ דרך mailto.'
      : 'המכשיר לא תומך בשיתוף קובץ, ו-mailto לא יכול לצרף קבצים. נפתח מייל ריק והגיבוי הועתק: הדבק אותו בגוף ההודעה ושלח. אם ההדבקה לא עבדה, חזור ללחוץ "העתק כטקסט".';
    msg.backupOk = true;
    render();
    window.location.href = 'mailto:?subject=' + encodeURIComponent(subject) + '&body=' + encodeURIComponent(body);
  }
  function doDrive() {
    var text = makeBackup();
    var file = null;
    try { file = new File([text], backupName(), { type: 'text/plain' }); } catch (e) {}
    if (canShareFile(file)) {
      navigator.share({ files: [file], title: 'גיבוי יומן נסיעות' }).then(function () {
        markBackup(); msg.backup = 'חלון השיתוף נסגר. אם בחרת Drive, הקובץ עלה ל-Drive. האפליקציה לא יכולה לבדוק את זה, תבדוק ב-Drive שהקובץ ' + backupName() + ' שם.'; msg.backupOk = true; render();
      }).catch(function (e) {
        if (e && e.name === 'AbortError') return;
        fallbackDownload(text);
      });
      return;
    }
    msg.backup = 'המכשיר הזה לא מאפשר לשתף קובץ. הורדתי את הקובץ: פתח אותו והעלה ל-Drive ידנית.'; msg.backupOk = false;
    fallbackDownload(text);
  }
  function doCopy() {
    var text = makeBackup();
    function done(ok) { if (ok) markBackup(); msg.backup = ok ? 'הגיבוי הועתק. הדבק אותו בהודעה או במייל לעצמך.' : 'ההעתקה נחסמה. סמן את הטקסט למטה והעתק ידנית.'; msg.backupOk = ok; render(); }
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(function () { done(true); }, function () { done(legacyCopy(text)); });
    else done(legacyCopy(text));
  }
  function legacyCopy(text) {
    try { var t = document.createElement('textarea'); t.value = text; t.style.position = 'fixed'; t.style.opacity = '0'; document.body.appendChild(t); t.select(); var ok = document.execCommand('copy'); document.body.removeChild(t); return ok; } catch (e) { return false; }
  }

  function applyImport(parsed, mode) {
    if (mode === 'replace') {
      state.people = parsed.people.length ? parsed.people : state.people;
      state.trips = parsed.trips;
    } else {
      var added = 0;
      parsed.people.forEach(function (p) { if (state.people.indexOf(p) < 0) state.people.push(p); });
      parsed.trips.forEach(function (t) {
        var dup = state.trips.some(function (x) { return x.id === t.id || sameTrip(x, t); });
        if (!dup) { state.trips.push(t); added++; }
      });
      parsed._added = added;
    }
    // make sure every name used in a trip is in the people list
    state.trips.forEach(function (t) { [t.driver].concat(t.passengers).forEach(function (p) { if (state.people.indexOf(p) < 0) state.people.push(p); }); });
    save();
    msg.imp = mode === 'replace' ? 'שוחזרו ' + state.trips.length + ' נסיעות.' : 'נוספו ' + parsed._added + ' נסיעות חדשות (כפילויות דולגו). בסך הכול ' + state.trips.length + '.';
    msg.impOk = true; pending = null;
  }

  /* ---------- views ---------- */
  function hue(name) { var h = 0; for (var i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) % 360; return h; }
  function pill(name) { return '<span class="pill" style="--h:' + hue(name) + '">' + esc(name) + '</span>'; }
  function chips(list, isOn, attr, disabledFn) {
    return '<div class="chips">' + list.map(function (p) {
      return '<button type="button" class="chip' + (isOn(p) ? ' on' : '') + '" style="--h:' + hue(p) + '" ' + attr + '="' + esc(p) + '"' + (disabledFn && disabledFn(p) ? ' disabled' : '') + '>' + esc(p) + '</button>';
    }).join('') + '</div>';
  }
  function newForm() { return { id: null, date: todayIso(), shift: '', driver: '', passengers: [] }; }

  function backupBanner() {
    if (!state.trips.length) return '';
    var due = !meta.lastBackupAt || Date.now() - meta.lastBackupAt > 7 * 864e5;
    if (!due || Date.now() < snooze) return '';
    return '<div class="banner"><b>כדאי לגבות.</b> ' + (meta.lastBackupAt ? 'עברו יותר משבעה ימים מהגיבוי האחרון.' : 'עוד לא עשית גיבוי.') +
      '<div class="row"><button type="button" class="btn sm" id="go-backup">לגיבוי</button><button type="button" class="btn sm ghost" id="snooze">תזכיר מחר</button></div></div>';
  }

  function vTrips() {
    var f = form;
    var html = backupBanner();
    html += '<div class="card" id="formcard"><h2>' + (f.id ? 'עריכת נסיעה' : 'נסיעה חדשה') + '</h2>' +
      '<label class="lbl" for="f-date">תאריך</label><input type="date" id="f-date" value="' + esc(f.date) + '">' +
      '<span class="lbl">משמרת</span>' + chips(SHIFTS, function (s) { return f.shift === s; }, 'data-shift') +
      (state.people.length ? '' : '<div class="banner" id="nop"><b>עוד אין אנשים ברשימה.</b> כדי לתעד נסיעה צריך קודם להוסיף את מי שנוסע איתך.<div class="row"><button type="button" class="btn" id="go-people">הוסף אנשים</button></div></div>') +
      '<span class="lbl">נהג</span>' + chips(state.people, function (p) { return f.driver === p; }, 'data-driver') +
      '<span class="lbl">נוסעים</span>' + chips(state.people, function (p) { return f.passengers.indexOf(p) >= 0; }, 'data-pass', function (p) { return p === f.driver; }) +
      '<div class="muted" style="margin-top:6px">אפשר לבחור כמה נוסעים. הנהג לא יכול להיות גם נוסע.</div>' +
      (formErr ? '<div class="err" role="alert">' + esc(formErr) + '</div>' : '') +
      '<div class="row"><button type="button" class="btn" id="save-trip">' + (f.id ? 'שמור שינויים' : 'הוסף נסיעה') + '</button>' +
      (f.id ? '<button type="button" class="btn ghost" id="cancel-edit">בטל עריכה</button>' : '') + '</div></div>';
    var sorted = state.trips.slice().sort(function (a, b) { return a.date < b.date ? 1 : a.date > b.date ? -1 : b.createdAt - a.createdAt; });
    html += '<div class="card"><h2>הנסיעות (' + sorted.length + ')</h2>';
    if (!sorted.length) html += '<div class="muted">עוד אין נסיעות. הוסף את הראשונה למעלה.</div>';
    sorted.forEach(function (t) {
      html += '<div class="trip" data-shift="' + esc(t.shift) + '"><div><span class="d">' + esc(fmtDate(t.date)) + '</span><span class="s">' + esc(t.shift) + '</span></div>' +
        '<div class="tl"><span class="k">🚗 נהג</span> <span class="pill drv" style="--h:' + hue(t.driver) + '">' + esc(t.driver) + '</span></div>' +
        '<div class="tl"><span class="k">👥 נוסעים</span> ' + (t.passengers.length ? t.passengers.map(pill).join(' ') : '<span class="muted">בלי נוסעים</span>') + '</div><div class="row">' +
        (confirmDel === t.id ? '<button type="button" class="btn sm danger" data-del-ok="' + esc(t.id) + '">אישור מחיקה</button><button type="button" class="btn sm ghost" data-del-no="1">בטל</button>'
          : '<button type="button" class="btn sm sec" data-edit="' + esc(t.id) + '">ערוך</button><button type="button" class="btn sm ghost" data-del="' + esc(t.id) + '">מחק</button>') +
        '</div></div>';
    });
    return html + '</div>';
  }

  var personMsg = '';
  function usedCount(p) { var n = state.trips.filter(function (t) { return t.driver === p || t.passengers.indexOf(p) >= 0; }).length; return n ? ' (מופיע ב-' + n + ' נסיעות, הן יישארו)' : ''; }
  function vPeople() {
    var html = '<div class="card"><h2>מי יכול לנהוג או לנסוע (' + state.people.length + ')</h2>';
    if (!state.people.length) html += '<div class="banner"><b>הרשימה ריקה.</b> הקלד שם בשורה למטה ולחץ "הוסף". הרשימה נשמרת רק במכשיר הזה.</div>';
    state.people.forEach(function (p) {
      html += '<div class="person">' + pill(p) + (confirmRm === p
        ? '<span class="row" style="margin:0"><span class="muted">למחוק את ' + esc(p) + '?' + usedCount(p) + '</span><button type="button" class="btn sm danger" data-rm-ok="' + esc(p) + '">כן, מחק</button><button type="button" class="btn sm ghost" data-rm-no="1">בטל</button></span>'
        : '<button type="button" class="btn sm ghost" data-rm="' + esc(p) + '">מחק</button>') + '</div>';
    });
    html += '<div class="pad" style="margin-top:12px"><input type="text" id="np" placeholder="שם חדש" aria-label="שם חדש" value="' + esc(newPerson) + '"><button type="button" class="btn" id="add-person">הוסף שם</button></div>' +
      (personMsg ? '<div class="err" role="alert">' + esc(personMsg) + '</div>' : '') +
      '<div class="muted" style="margin-top:8px">מחיקה מהרשימה לא משנה נסיעות שכבר תועדו.</div></div>';
    return html;
  }

  function usageText() {
    var s = JSON.stringify(state).length;
    return Math.max(1, Math.round(s / 1024)) + ' KB';
  }
  function vBackup() {
    var last = meta.lastBackupAt ? new Date(meta.lastBackupAt).toLocaleDateString('he-IL', { day: 'numeric', month: 'long', year: 'numeric' }) + ' ' + new Date(meta.lastBackupAt).toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' }) : 'עוד לא היה גיבוי';
    var p = persisted === true ? 'האחסון מסומן כקבוע: הדפדפן לא אמור למחוק אותו.' : persisted === false ? 'הדפדפן לא אישר אחסון קבוע. לכן חשוב לגבות לקובץ.' : '';
    var html = '<div class="card"><h2>גיבוי</h2><div class="muted">' + state.trips.length + ' נסיעות, ' + state.people.length + ' אנשים, ' + usageText() + '. גיבוי אחרון: ' + esc(last) + '.</div>' +
      (p ? '<div class="muted" style="margin-top:4px">' + p + '</div>' : '') +
      '<div class="row"><button type="button" class="btn" id="b-email">שלח גיבוי למייל</button><button type="button" class="btn sec" id="b-drive">שמור ב-Google Drive</button><button type="button" class="btn sec" id="b-share">שמור בקבצים</button><button type="button" class="btn sec" id="b-copy">העתק כטקסט</button></div>' +
      '<div class="muted" style="margin-top:8px">"שלח גיבוי למייל" פותח את חלון השיתוף של האייפון עם קובץ גיבוי מצורף (.txt). בחר Mail ושלח לעצמך. "שמור בקבצים" שומר אותו ב-Files או ב-iCloud. "שמור ב-Google Drive" פותח את אותו חלון: בחר את האייקון של Drive (צריך את אפליקציית Google Drive מותקנת ומחוברת; אם הוא לא מופיע, לחץ \"עוד\" ובחר אותו). כדי לשחזר: שמור את הקובץ מהמייל ל-Files, ואז בחר אותו בכפתור "בחר קובץ" למטה.</div>' +
      (msg.backup ? '<div class="' + (msg.backupOk ? 'ok' : 'err') + '" role="status">' + esc(msg.backup) + '</div>' : '') + '</div>';
    html += '<div class="card"><h2>שחזור</h2><div class="muted">בחר קובץ גיבוי, או הדבק את הטקסט שהעתקת.</div>' +
      '<div class="row"><input type="file" id="i-file"></div>' +
      '<label class="lbl" for="i-text">או הדבק כאן</label><textarea id="i-text" placeholder="הדבק גיבוי"></textarea>' +
      '<div class="row"><button type="button" class="btn sec" id="i-check">בדוק את הגיבוי</button></div>';
    if (pending) {
      html += '<div class="banner" style="margin-top:12px">בגיבוי: <b>' + pending.trips.length + '</b> נסיעות. ביומן עכשיו: <b>' + state.trips.length + '</b>.' +
        '<div class="row"><button type="button" class="btn sm" id="i-merge">הוסף ליומן (בלי למחוק)</button>' +
        (confirmReplace ? '<button type="button" class="btn sm danger" id="i-replace-ok">אישור: להחליף הכול</button><button type="button" class="btn sm ghost" id="i-replace-no">בטל</button>' : '<button type="button" class="btn sm ghost" id="i-replace">להחליף את כל היומן</button>') + '</div></div>';
    }
    html += (msg.imp ? '<div class="' + (msg.impOk ? 'ok' : 'err') + '" role="status">' + esc(msg.imp) + '</div>' : '') + '</div>';
    return html;
  }
  var confirmReplace = false;

  function render() {
    if (!form) form = newForm();
    $('count').textContent = state.trips.length + ' נסיעות';
    document.querySelectorAll('.tab').forEach(function (t) { t.classList.toggle('on', t.getAttribute('data-tab') === tab); });
    $('view').innerHTML = tab === 'trips' ? vTrips() : tab === 'people' ? vPeople() : vBackup();
    bind();
  }
  function on(id, fn) { var e = $(id); if (e) e.onclick = fn; }
  function each(sel, attr, fn) { document.querySelectorAll(sel).forEach(function (b) { b.onclick = function () { fn(b.getAttribute(attr)); }; }); }

  function bind() {
    var d = $('f-date'); if (d) d.onchange = function () { form.date = d.value; formErr = ''; };
    each('[data-shift]', 'data-shift', function (s) { form.shift = s; formErr = ''; render(); });
    each('[data-driver]', 'data-driver', function (p) { form.driver = p; form.passengers = form.passengers.filter(function (x) { return x !== p; }); formErr = ''; render(); });
    each('[data-pass]', 'data-pass', function (p) { var i = form.passengers.indexOf(p); if (i >= 0) form.passengers.splice(i, 1); else form.passengers.push(p); render(); });
    on('save-trip', function () {
      if (!form.date || !form.shift || !form.driver) { formErr = 'בחר תאריך, משמרת ונהג.'; render(); return; }
      if (form.id) {
        state.trips = state.trips.map(function (t) { return t.id === form.id ? { id: t.id, date: form.date, shift: form.shift, driver: form.driver, passengers: form.passengers.slice(), createdAt: t.createdAt } : t; });
      } else {
        state.trips.push({ id: uid(), date: form.date, shift: form.shift, driver: form.driver, passengers: form.passengers.slice(), createdAt: Date.now() });
      }
      save(); form = newForm(); formErr = ''; render();
    });
    on('cancel-edit', function () { form = newForm(); formErr = ''; render(); });
    each('[data-edit]', 'data-edit', function (id) {
      var t = state.trips.filter(function (x) { return x.id === id; })[0]; if (!t) return;
      form = { id: t.id, date: t.date, shift: t.shift, driver: t.driver, passengers: t.passengers.slice() }; confirmDel = null; render();
      window.scrollTo(0, 0);
    });
    each('[data-del]', 'data-del', function (id) { confirmDel = id; render(); });
    each('[data-del-no]', 'data-del-no', function () { confirmDel = null; render(); });
    each('[data-del-ok]', 'data-del-ok', function (id) { state.trips = state.trips.filter(function (t) { return t.id !== id; }); if (form.id === id) form = newForm(); confirmDel = null; save(); render(); });

    var np = $('np');
    function addPerson() {
      var n = (np.value || '').trim().replace(/\s+/g, ' ');
      if (!n) { personMsg = 'הקלד שם קודם.'; render(); return; }
      if (state.people.indexOf(n) >= 0) { personMsg = 'השם כבר קיים ברשימה.'; render(); return; }
      state.people.push(n); save(); personMsg = ''; newPerson = ''; render();
    }
    if (np) { np.oninput = function () { newPerson = np.value; }; np.onkeydown = function (e) { if (e.key === 'Enter') { e.preventDefault(); addPerson(); } }; }
    on('add-person', addPerson);
    each('[data-rm]', 'data-rm', function (p) { confirmRm = p; personMsg = ''; render(); });
    each('[data-rm-no]', 'data-rm-no', function () { confirmRm = null; render(); });
    each('[data-rm-ok]', 'data-rm-ok', function (p) { state.people = state.people.filter(function (x) { return x !== p; }); if (form.driver === p) form.driver = ''; form.passengers = form.passengers.filter(function (x) { return x !== p; }); confirmRm = null; save(); render(); });

    on('go-people', function () { tab = 'people'; render(); });
    on('go-backup', function () { tab = 'backup'; render(); });
    on('snooze', function () { snooze = Date.now() + 864e5; try { localStorage.setItem('triplog.snooze', String(snooze)); } catch (e) {} render(); });
    on('b-share', doDownloadOrShare);
    on('b-email', doEmail);
    on('b-drive', doDrive);
    on('b-copy', doCopy);
    var fi = $('i-file');
    if (fi) fi.onchange = function () {
      var f = fi.files && fi.files[0]; if (!f) return;
      var r = new FileReader();
      r.onload = function () { checkImport(String(r.result)); };
      r.onerror = function () { msg.imp = 'לא הצלחתי לקרוא את הקובץ.'; msg.impOk = false; render(); };
      r.readAsText(f);
    };
    on('i-check', function () { checkImport($('i-text').value); });
    on('i-merge', function () { applyImport(pending, 'merge'); confirmReplace = false; render(); });
    on('i-replace', function () { confirmReplace = true; render(); });
    on('i-replace-no', function () { confirmReplace = false; render(); });
    on('i-replace-ok', function () { applyImport(pending, 'replace'); confirmReplace = false; render(); });
  }
  function checkImport(text) {
    var r = parseBackup(text); confirmReplace = false;
    if (r.error) { pending = null; msg.imp = r.error; msg.impOk = false; }
    else { pending = r; msg.imp = ''; }
    render();
  }

  document.querySelectorAll('.tab').forEach(function (t) {
    t.onclick = function () { tab = t.getAttribute('data-tab'); confirmDel = null; confirmRm = null; render(); window.scrollTo(0, 0); };
  });
  window.__triplog = { get state() { return state; }, parseBackup: parseBackup, makeBackup: makeBackup, doEmail: doEmail };
  if ('serviceWorker' in navigator && location.protocol.indexOf('http') === 0) navigator.serviceWorker.register('sw.js').catch(function () {});
  boot();
})();
