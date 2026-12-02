// The field app's screens. Everything shown is read from the phone's own
// database (IndexedDB), so each screen works the same online and offline.
// The network is only used by sync.js.
//
// Screens are <template> blocks in the shell; this file copies one into
// <main>, fills its data-slot elements, and moves focus to its heading.

(function () {
  'use strict';

  var SRCA = window.SRCA;
  var db = SRCA.db;
  var sync = SRCA.sync;

  var MB = 1024 * 1024;
  var PHOTO_EDGE = 1600; // long edge of an uploaded photo, in pixels
  var PHOTO_QUALITY = 0.7;
  var THUMB_EDGE = 160; // small copy kept on the phone after upload
  var GPS_WINDOW_MS = 2 * 60 * 1000; // keep trying for a location for about 2 minutes
  var NUMBER_FIELDS = ['peopleServed', 'employees', 'hours', 'monthlyRevenue'];
  // Which numbers each entry type shows, and which of them are required.
  var TYPE_RULES = {
    visit: { show: ['peopleServed'], required: [] },
    people_served: { show: ['peopleServed'], required: ['peopleServed'] },
    business_metrics: { show: ['employees', 'hours', 'monthlyRevenue'], required: ['employees', 'hours', 'monthlyRevenue'] },
    story: { show: [], required: [] },
  };
  var FIELD_LABEL = { peopleServed: 'form.peopleServed', employees: 'form.employees', hours: 'form.hours', monthlyRevenue: 'form.revenue' };
  var WHOLE = { peopleServed: true, employees: true };

  var screen = document.getElementById('screen');
  var state = { lang: 'en', user: null, projects: [], syncing: false, installEvent: null, view: '', objectUrls: [] };
  var gps = { watchId: null, best: null, timer: null, pendingEntryId: null, denied: false, onUpdate: null };

  // ---------------------------------------------------------------- small helpers
  function t(key, vars) {
    var table = SRCA.strings[state.lang] || {};
    var text = table[key] !== undefined ? table[key] : SRCA.strings.en[key];
    if (text === undefined) return key;
    return text.replace(/\{(\w+)\}/g, function (match, name) {
      return vars && vars[name] !== undefined ? vars[name] : match;
    });
  }

  function applyStrings(root) {
    root.querySelectorAll('[data-t]').forEach(function (el) { el.textContent = t(el.getAttribute('data-t')); });
  }

  function clone(id) {
    var fragment = document.getElementById(id).content.cloneNode(true);
    applyStrings(fragment);
    return fragment.firstElementChild;
  }

  function slot(root, name) { return root.querySelector('[data-slot="' + name + '"]'); }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  // Puts a screen on the page and moves focus to its heading, so screen
  // reader and keyboard users know the screen changed.
  function show(root, viewName) {
    state.objectUrls.forEach(function (url) { URL.revokeObjectURL(url); });
    state.objectUrls = [];
    state.view = viewName;
    screen.replaceChildren(root);
    var heading = root.querySelector('h1');
    if (heading) heading.focus();
    window.scrollTo(0, 0);
    updateChrome();
  }

  function objectUrl(blob) {
    var url = URL.createObjectURL(blob);
    state.objectUrls.push(url);
    return url;
  }

  var toastTimer = null;
  function toast(message) {
    var node = document.getElementById('toast');
    node.textContent = message;
    node.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { node.hidden = true; }, 4000);
  }

  function pad(n) { return (n < 10 ? '0' : '') + n; }
  // Dates use the phone's own clock and time zone.
  function localDate(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }

  function niceDate(isoDate) {
    if (!isoDate) return '';
    var today = new Date();
    if (isoDate === localDate(today)) return t('time.today');
    if (isoDate === localDate(new Date(today.getTime() - 86400000))) return t('time.yesterday');
    var parts = isoDate.split('-');
    return new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2])).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  }

  function niceDateTime(iso) {
    if (!iso) return t('time.never');
    var d = new Date(iso);
    return niceDate(localDate(d)) + ', ' + d.toLocaleTimeString('en-GB', { hour: 'numeric', minute: '2-digit' });
  }

  function projectById(id) {
    for (var i = 0; i < state.projects.length; i += 1) if (state.projects[i].id === id) return state.projects[i];
    return null;
  }

  function projectName(id) {
    var p = projectById(id);
    return p ? p.name : '#' + id;
  }

  // ---------------------------------------------------------------- header, tabs, status
  function updateChrome() {
    document.documentElement.lang = state.lang === 'pis' ? 'pis' : 'en';
    var pill = document.getElementById('net-pill');
    var mode = state.syncing ? 'syncing' : navigator.onLine ? 'online' : 'offline';
    pill.setAttribute('data-state', mode);
    pill.textContent = t('status.' + mode);

    var tabs = document.getElementById('tabs');
    tabs.hidden = !state.user;
    tabs.setAttribute('aria-label', t('nav.label'));
    applyStrings(tabs);
    var current = state.view === 'form' ? 'new' : state.view === 'detail' ? 'entries' : state.view === 'project' ? 'home' : state.view;
    tabs.querySelectorAll('a').forEach(function (a) {
      if (a.getAttribute('data-tab') === current) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    });

    sync.waiting().then(function (w) {
      var badge = document.getElementById('tab-badge');
      var n = w.entries + w.requests;
      badge.hidden = n === 0;
      badge.textContent = n;
      badge.setAttribute('aria-label', t('nav.waiting', { n: n }));
    });
  }

  // The banners shown on Home and My entries: offline, sign in again, items
  // that need attention, low storage.
  function buildBanners(container, w) {
    container.replaceChildren();
    function add(kind, title, text, actionText, actionHref) {
      var b = clone('tpl-banner');
      b.classList.add('banner-' + kind);
      slot(b, 'title').textContent = title;
      slot(b, 'text').textContent = text || '';
      var action = slot(b, 'action');
      if (actionText) {
        action.hidden = false;
        action.textContent = actionText;
        action.href = actionHref;
      }
      container.appendChild(b);
    }
    var waitingCount = w.entries + w.requests;
    return Promise.all([db.setting('needSignIn'), lowOnSpace()]).then(function (r) {
      if (r[0] && waitingCount > 0 && navigator.onLine) {
        add('warn', t('banner.signInTitle', { n: waitingCount }), t('banner.signInText'), t('banner.signIn'), '/sign-in?next=%2Fapp%2F');
      } else if (!navigator.onLine) {
        add('warn', t('banner.offlineTitle'), waitingCount ? t('banner.offlineText', { n: waitingCount }) : t('banner.offlineNone'));
      } else if (state.syncing && waitingCount > 0) {
        add('info', t('banner.syncing'));
      }
      if (w.blocked > 0) add('danger', t('banner.blocked', { n: w.blocked }));
      if (r[1] && w.total > 0) add('warn', t('banner.lowSpace'));
    });
  }

  function lowOnSpace() {
    if (!navigator.storage || !navigator.storage.estimate) return Promise.resolve(false);
    return navigator.storage.estimate().then(
      function (e) { return e.quota > 0 && (e.quota - e.usage < 20 * MB || e.usage / e.quota > 0.9); },
      function () { return false; }
    );
  }

  // ---------------------------------------------------------------- install
  // True once the app runs from the home screen, or the browser has told us
  // it was installed. The "Put the app on your phone" button is then hidden.
  function isInstalled() {
    return state.installed || navigator.standalone === true ||
      (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);
  }

  // The install button and its pop-up of steps. Shown on Home, Settings and
  // the first-run screen until the app is installed.
  function installGuide(container) {
    if (isInstalled()) { container.replaceChildren(); return; }
    var guide = clone('tpl-install');
    var dialog = slot(guide, 'dialog');
    var button = slot(guide, 'installButton');
    if (state.installEvent) button.hidden = false;
    slot(guide, 'open').addEventListener('click', function () {
      // Very old browsers have no showModal; show the steps in the page instead.
      if (dialog.showModal) dialog.showModal(); else dialog.setAttribute('open', '');
    });
    slot(guide, 'close').addEventListener('click', function () {
      if (dialog.close) dialog.close(); else dialog.removeAttribute('open');
    });
    button.addEventListener('click', function () {
      if (!state.installEvent) return;
      state.installEvent.prompt();
      state.installEvent = null;
      button.hidden = true;
    });
    container.replaceChildren(guide);
  }

  // ---------------------------------------------------------------- first run
  function showUnsupported() {
    var root = clone('tpl-unsupported');
    slot(root, 'link').textContent = location.origin + '/app/';
    slot(root, 'copy').addEventListener('click', function () {
      var done = function () { slot(root, 'copied').textContent = 'Link copied / Link hem kopi finis'; };
      if (navigator.clipboard) navigator.clipboard.writeText(location.origin + '/app/').then(done, function () {});
    });
    show(root, 'unsupported');
  }

  // First setup is done online: sign in, download lookups, then the app is
  // ready to work with no signal.
  function showSetup() {
    var root = clone('tpl-setup');
    installGuide(slot(root, 'install'));
    show(root, 'setup');

    function attempt() {
      slot(root, 'offline').hidden = true;
      slot(root, 'retry').hidden = true;
      slot(root, 'signIn').hidden = true;
      slot(root, 'forgot').hidden = true;
      slot(root, 'notField').hidden = true;
      if (!navigator.onLine) return failed();
      slot(root, 'loading').hidden = false;
      return sync.fetchBootstrap().then(function (result) {
        slot(root, 'loading').hidden = true;
        if (result.kind === 'ok') {
          return loadState().then(function () {
            state.justReady = true;
            location.hash = '#/home';
            route();
          });
        }
        if (result.kind === 'auth') { slot(root, 'signIn').hidden = false; slot(root, 'forgot').hidden = false; return null; }
        // Signed in, but without the Field staff role: explain, do not loop.
        if (result.kind === 'forbidden') { slot(root, 'notField').hidden = false; return null; }
        return failed();
      }, failed);
    }
    function failed() {
      slot(root, 'loading').hidden = true;
      slot(root, 'offline').hidden = false;
      slot(root, 'retry').hidden = false;
    }
    slot(root, 'retry').addEventListener('click', attempt);
    attempt();
  }

  // ---------------------------------------------------------------- home
  function entryRow(entry, w) {
    var row = clone('tpl-entry-row');
    slot(row, 'link').href = '#/entry/' + entry.id;
    slot(row, 'title').textContent = projectName(entry.projectId);
    var meta = t('type.' + entry.entryType);
    if (entry.entryType !== 'business_metrics' && entry.peopleServed !== null && entry.peopleServed !== undefined) meta = t('form.peopleServed') + ': ' + entry.peopleServed;
    slot(row, 'meta').textContent = meta + ' · ' + niceDate(entry.entryDate);
    paintPill(slot(row, 'pill'), entry, w);
    return row;
  }

  // One status pill per entry: waiting on the phone, or the reviewer's decision.
  function paintPill(pill, entry, w) {
    var text;
    var kind;
    if (entry.problem) { text = t('entries.needsFix'); kind = 'danger'; }
    else if (entry.state !== 'sent') { text = t('entries.savedOnPhone'); kind = 'pending'; }
    else if (w.entryIds[entry.id]) { text = t('entries.photoProgress', { sent: entry.photosSent || 0, total: (entry.photoIds || []).length }); kind = 'pending'; }
    else {
      var status = entry.status || 'pending';
      text = t('review.' + status);
      kind = status === 'approved' ? 'success' : status === 'pending' ? 'new' : 'danger';
    }
    pill.textContent = text;
    pill.className = 'pill pill-' + kind;
  }

  function showHome() {
    return Promise.all([db.all('entries'), sync.waiting(), db.setting('lastSyncAt')]).then(function (r) {
      var entries = r[0];
      var w = r[1];
      var root = clone('tpl-home');
      slot(root, 'hello').textContent = t('home.hello', { name: state.user.firstName });

      var today = localDate(new Date());
      slot(root, 'today').textContent = entries.filter(function (e) { return e.recordedAt && localDate(new Date(e.recordedAt)) === today; }).length;
      slot(root, 'waiting').textContent = w.entries + w.requests;

      var mine = state.projects.filter(function (p) { return p.assigned; });
      var list = slot(root, 'projects');
      mine.forEach(function (p) {
        var row = clone('tpl-project-row');
        var link = slot(row, 'link');
        // The name opens the project's page; the bordered plus goes straight
        // to the entry form with this project already chosen.
        link.href = '#/project/' + p.id;
        link.setAttribute('aria-label', t('home.openProject', { project: p.name }));
        var record = slot(row, 'record');
        record.href = '#/new/' + p.id;
        record.setAttribute('aria-label', t('home.recordFor', { project: p.name }));
        slot(row, 'title').textContent = p.name;
        slot(row, 'meta').textContent = p.village + ', ' + p.province;
        list.appendChild(row);
      });
      slot(root, 'projectsEmpty').hidden = mine.length > 0;

      slot(root, 'lastSync').textContent = r[2] ? t('home.lastSync', { when: niceDateTime(r[2]) }) : t('home.neverSynced');
      // "Admin site": only for someone who holds an admin-site role as well
      // as Field staff (the server says so in the saved user), and only with
      // a connection, because the admin site does not work offline. The home
      // screen is redrawn when the connection comes or goes (refreshSoon), so
      // the button appears and disappears by itself.
      // Note: the field app's 30-day session is deliberately not accepted by
      // the admin site, which asks the person to sign in again.
      slot(root, 'adminSite').hidden = !(state.user.adminSite && navigator.onLine);
      installGuide(slot(root, 'install'));

      return buildBanners(slot(root, 'banners'), w).then(function () {
        if (state.justReady) {
          state.justReady = false;
          var ready = el('p', 'banner banner-ok', t('setup.ready'));
          slot(root, 'banners').prepend(ready);
        }
        show(root, 'home');
      });
    });
  }

  // ---------------------------------------------------------------- project info
  // Everything shown here is already on the phone (the project list from the
  // last sync and this worker's own entries), so it works with no signal.
  function showProject(id) {
    var project = projectById(Number(id));
    if (!project) { location.hash = '#/home'; return null; }
    return Promise.all([db.all('entries'), sync.waiting()]).then(function (r) {
      var root = clone('tpl-project');
      slot(root, 'name').textContent = project.name;
      slot(root, 'place').textContent = project.village + ', ' + project.province;
      slot(root, 'record').href = '#/new/' + project.id;
      slot(root, 'kind').textContent = t('project.kind.' + (project.type === 'business' ? 'business' : 'project'));
      slot(root, 'pillar').textContent = project.pillar_name;
      if (project.description) {
        var about = slot(root, 'about');
        about.textContent = project.description;
        about.hidden = false;
      }
      var mine = r[0].filter(function (e) { return String(e.projectId) === String(project.id); });
      mine.sort(function (a, b) { return a.recordedAt < b.recordedAt ? 1 : -1; });
      var list = slot(root, 'entries');
      mine.slice(0, 10).forEach(function (e) { list.appendChild(entryRow(e, r[1])); });
      slot(root, 'entriesEmpty').hidden = mine.length > 0;
      show(root, 'project');
      return null;
    });
  }

  // ---------------------------------------------------------------- GPS
  // Starts reading as soon as the entry form opens and keeps the most
  // accurate position. Never blocks saving.
  function startGps(onUpdate) {
    stopGps();
    gps.best = null;
    gps.denied = false;
    gps.onUpdate = onUpdate;
    gps.pendingEntryId = null;
    if (!navigator.geolocation) { onUpdate(); return; }
    gps.watchId = navigator.geolocation.watchPosition(
      function (position) {
        var c = position.coords;
        if (!gps.best || c.accuracy <= gps.best.accuracy) {
          gps.best = { latitude: Number(c.latitude.toFixed(6)), longitude: Number(c.longitude.toFixed(6)), accuracy: c.accuracy };
        }
        if (gps.onUpdate) gps.onUpdate();
        // A fix that arrives shortly after saving is added to that entry,
        // as long as it has not uploaded yet.
        if (gps.pendingEntryId) {
          var id = gps.pendingEntryId;
          gps.pendingEntryId = null;
          db.get('entries', id).then(function (e) {
            if (!e || e.state === 'sent' || e.latitude !== null) return null;
            e.latitude = gps.best.latitude;
            e.longitude = gps.best.longitude;
            return db.put('entries', e);
          });
        }
      },
      function (error) {
        if (error.code === error.PERMISSION_DENIED) gps.denied = true;
        if (gps.onUpdate) gps.onUpdate();
      },
      { enableHighAccuracy: true, maximumAge: 60000, timeout: GPS_WINDOW_MS }
    );
    // Give up quietly after about two minutes to save battery.
    gps.timer = setTimeout(stopGps, GPS_WINDOW_MS);
  }

  function stopGps() {
    if (gps.watchId !== null && navigator.geolocation) navigator.geolocation.clearWatch(gps.watchId);
    clearTimeout(gps.timer);
    gps.watchId = null;
    gps.onUpdate = null;
  }

  // ---------------------------------------------------------------- photos
  function loadBitmap(file) {
    if (window.createImageBitmap) {
      return createImageBitmap(file, { imageOrientation: 'from-image' }).catch(function () { return loadImageElement(file); });
    }
    return loadImageElement(file);
  }

  function loadImageElement(file) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file);
      var img = new Image();
      img.onload = function () { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('unreadable image')); };
      img.src = url;
    });
  }

  function drawJpeg(source, maxEdge, quality) {
    var width = source.width;
    var height = source.height;
    var scale = Math.min(1, maxEdge / Math.max(width, height));
    var canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    canvas.getContext('2d').drawImage(source, 0, 0, canvas.width, canvas.height);
    return new Promise(function (resolve, reject) {
      canvas.toBlob(function (blob) { return blob ? resolve(blob) : reject(new Error('could not compress')); }, 'image/jpeg', quality);
    });
  }

  // Makes the photo smaller on the phone before it is saved: about 1600 px
  // on the long edge at JPEG quality 0.7, plus a tiny thumbnail.
  function compressPhoto(file) {
    return loadBitmap(file).then(function (bitmap) {
      return Promise.all([drawJpeg(bitmap, PHOTO_EDGE, PHOTO_QUALITY), drawJpeg(bitmap, THUMB_EDGE, 0.6)]).then(function (blobs) {
        if (bitmap.close) bitmap.close();
        return { id: SRCA.uuid(), blob: blobs[0], thumb: blobs[1], people: [], none: false };
      });
    });
  }

  // ---------------------------------------------------------------- entry form
  // mode: 'new' (optionally with a project chosen), 'edit' (an entry that
  // has not uploaded yet) or 'change' (a change request for an uploaded entry).
  function showForm(mode, id) {
    var load = mode === 'new' ? Promise.resolve(null) : db.get('entries', id);
    return load.then(function (existing) {
      if (mode !== 'new' && !existing) { location.hash = '#/entries'; return null; }
      // An uploaded entry is locked: it can only be changed through a request.
      if (mode === 'edit' && existing.state === 'sent') { location.hash = '#/entry/' + id; return null; }

      var assigned = state.projects.filter(function (p) { return p.assigned; });
      var form = {
        id: existing ? existing.id : SRCA.uuid(),
        projectId: existing ? existing.projectId : mode === 'new' && id ? Number(id) : assigned.length === 1 ? assigned[0].id : null,
        entryType: existing ? existing.entryType : null,
        people: existing && mode === 'edit' ? JSON.parse(JSON.stringify(existing.people || [])) : [],
        photos: [],
      };
      var ready = Promise.resolve();
      if (existing && mode === 'edit') {
        ready = Promise.all([db.byIndex('photos', 'entryId', existing.id), db.byIndex('thumbs', 'entryId', existing.id)]).then(function (r) {
          var thumbs = {};
          r[1].forEach(function (th) { thumbs[th.id] = th.blob; });
          form.photos = r[0].map(function (p) { return { id: p.id, blob: p.blob, thumb: thumbs[p.id] || p.blob, people: p.people || [], none: Boolean(p.none) }; });
        });
      }
      return ready.then(function () { renderForm(mode, form, existing); });
    });
  }

  function renderForm(mode, form, existing) {
    var root = clone('tpl-form');
    var isChange = mode === 'change';
    var $ = function (id) { return root.querySelector('#' + id); };

    slot(root, 'title').textContent = t(isChange ? 'form.changeTitle' : mode === 'edit' ? 'form.editTitle' : 'form.newTitle');
    slot(root, 'saveText').textContent = t(isChange ? 'form.sendChange' : 'form.save');
    if (mode !== 'new') slot(root, 'back').href = '#/entry/' + form.id;
    if (isChange) {
      slot(root, 'intro').hidden = false;
      slot(root, 'intro').textContent = t('form.changeIntro');
      slot(root, 'reasonField').hidden = false;
      slot(root, 'peopleSection').hidden = true;
      slot(root, 'photoSection').hidden = true;
      slot(root, 'typeField').hidden = true;
      slot(root, 'typeLine').hidden = false;
      slot(root, 'typeText').textContent = t('type.' + form.entryType);
    }

    // --- Project list: the worker's own projects first, then every other one.
    var select = $('f-project');
    select.appendChild(new Option(t('form.chooseProject'), ''));
    function group(label, items) {
      if (!items.length) return;
      var g = document.createElement('optgroup');
      g.label = label;
      items.forEach(function (p) { g.appendChild(new Option(p.name, p.id)); });
      select.appendChild(g);
    }
    group(t('form.myProjects'), state.projects.filter(function (p) { return p.assigned; }));
    group(t('form.allProjects'), state.projects.filter(function (p) { return !p.assigned; }));
    if (form.projectId) select.value = String(form.projectId);

    $('f-date').value = existing ? existing.entryDate : localDate(new Date());
    $('f-date').max = localDate(new Date());
    if (existing) {
      NUMBER_FIELDS.forEach(function (f) { if (existing[f] !== null && existing[f] !== undefined) $('f-' + f).value = existing[f]; });
      $('f-note').value = existing.note || '';
    }
    if (form.entryType) {
      var chosen = root.querySelector('input[name="f-type"][value="' + form.entryType + '"]');
      if (chosen) chosen.checked = true;
    }

    // --- Show the fields that fit the chosen project and entry type.
    function refreshFields() {
      var project = projectById(Number(select.value));
      slot(root, 'pillarLine').hidden = !project;
      if (project) slot(root, 'pillar').textContent = project.pillar_name;
      // Business metrics is only offered for a business.
      var businessCard = root.querySelector('[data-type="business_metrics"]');
      var isBusiness = project && project.type === 'business';
      businessCard.hidden = !isBusiness;
      if (!isBusiness && form.entryType === 'business_metrics' && !isChange) {
        form.entryType = null;
        businessCard.querySelector('input').checked = false;
      }
      var rules = TYPE_RULES[form.entryType] || { show: [], required: [] };
      NUMBER_FIELDS.forEach(function (f) {
        root.querySelector('[data-number="' + f + '"]').hidden = rules.show.indexOf(f) === -1;
      });
      slot(root, 'peopleServedNote').textContent = '(' + t(rules.required.indexOf('peopleServed') !== -1 ? 'form.required' : 'form.optional') + ')';
      var isStory = form.entryType === 'story';
      slot(root, 'noteLabel').textContent = t(isStory ? 'form.story' : 'form.note');
      slot(root, 'noteNote').textContent = '(' + t(isStory || form.entryType === 'visit' ? 'form.required' : 'form.optional') + ')';
    }
    select.addEventListener('change', refreshFields);
    root.querySelectorAll('input[name="f-type"]').forEach(function (radio) {
      radio.addEventListener('change', function () { form.entryType = radio.value; refreshFields(); });
    });
    refreshFields();

    // --- Location (not on change requests).
    var gpsBox = slot(root, 'gps');
    var savedPosition = existing && existing.latitude !== null && existing.latitude !== undefined ? { latitude: existing.latitude, longitude: existing.longitude } : null;
    function paintGps() {
      var position = gps.best || savedPosition;
      var stateName = position ? 'saved' : gps.denied ? 'denied' : gps.watchId !== null ? 'finding' : 'none';
      gpsBox.setAttribute('data-state', stateName);
      slot(gpsBox, 'gpsTitle').textContent = t('gps.' + stateName);
      slot(gpsBox, 'gpsText').textContent = position ? t('gps.detail', { lat: position.latitude.toFixed(4), lng: position.longitude.toFixed(4) }) : '';
      if (stateName === 'denied') {
        // Explain once why location helps and how to turn it on. Do not nag.
        db.setting('gpsExplained').then(function (explained) {
          if (explained) { slot(gpsBox, 'gpsTitle').textContent = t('gps.none'); gpsBox.setAttribute('data-state', 'none'); return; }
          slot(gpsBox, 'gpsText').textContent = t('gps.deniedText');
          db.setSetting('gpsExplained', true);
        });
      }
    }
    if (!isChange) {
      gpsBox.hidden = false;
      startGps(paintGps);
      paintGps();
    }

    // --- People and consent.
    var peopleBox = slot(root, 'people');
    function renderPeople() {
      peopleBox.replaceChildren();
      form.people.forEach(function (person, index) {
        var card = clone('tpl-person');
        var n = index + 1;
        slot(card, 'title').textContent = t('form.personTitle', { n: n });
        var name = slot(card, 'name');
        var guardian = slot(card, 'guardian');
        var child = slot(card, 'child');
        var consent = slot(card, 'consent');
        name.id = 'p-name-' + person.id;
        slot(card, 'nameLabel').htmlFor = name.id;
        guardian.id = 'p-guardian-' + person.id;
        slot(card, 'guardianLabel').htmlFor = guardian.id;
        name.value = person.name || '';
        guardian.value = person.guardianName || '';
        child.checked = Boolean(person.isChild);
        consent.checked = Boolean(person.consentAt);
        slot(card, 'remove').setAttribute('aria-label', t('form.removePerson', { n: n }));

        function paint() {
          slot(card, 'guardianField').hidden = !person.isChild;
          slot(card, 'statement').textContent = t(person.isChild ? 'form.consentStatementGuardian' : 'form.consentStatement');
          slot(card, 'consentLabel').textContent = t(person.isChild ? 'form.consentCheckGuardian' : 'form.consentCheck');
        }
        name.addEventListener('input', function () { person.name = name.value; });
        name.addEventListener('change', renderPhotos); // names label the "who is in this photo" boxes
        guardian.addEventListener('input', function () { person.guardianName = guardian.value; });
        child.addEventListener('change', function () { person.isChild = child.checked; paint(); });
        // The phone records the time the box was ticked.
        consent.addEventListener('change', function () { person.consentAt = consent.checked ? new Date().toISOString() : null; });
        slot(card, 'remove').addEventListener('click', function () {
          form.people.splice(index, 1);
          form.photos.forEach(function (p) { p.people = p.people.filter(function (pid) { return pid !== person.id; }); });
          renderPeople();
          renderPhotos();
          slot(root, 'addPerson').focus();
        });
        paint();
        peopleBox.appendChild(card);
      });
    }
    slot(root, 'addPerson').addEventListener('click', function () {
      var person = { id: SRCA.uuid(), name: '', isChild: false, guardianName: '', consentAt: null };
      form.people.push(person);
      renderPeople();
      renderPhotos();
      root.querySelector('#p-name-' + person.id).focus();
    });

    // --- Photos: the worker says who is in each one.
    var photoBox = slot(root, 'photos');
    function renderPhotos() {
      photoBox.replaceChildren();
      form.photos.forEach(function (photo, index) {
        var card = clone('tpl-photo');
        var n = index + 1;
        var image = slot(card, 'image');
        image.src = objectUrl(photo.thumb);
        image.alt = t('form.photoAlt', { n: n });
        slot(card, 'who').textContent = t('form.photoWho', { n: n });
        var none = slot(card, 'none');
        none.checked = photo.none;
        var boxes = [];
        form.people.forEach(function (person, pIndex) {
          var label = el('label', 'check');
          var box = document.createElement('input');
          box.type = 'checkbox';
          box.checked = photo.people.indexOf(person.id) !== -1;
          box.addEventListener('change', function () {
            photo.people = photo.people.filter(function (pid) { return pid !== person.id; });
            if (box.checked) { photo.people.push(person.id); photo.none = false; none.checked = false; }
          });
          boxes.push(box);
          label.appendChild(box);
          label.appendChild(el('span', '', person.name || t('form.personTitle', { n: pIndex + 1 })));
          slot(card, 'people').appendChild(label);
        });
        none.addEventListener('change', function () {
          photo.none = none.checked;
          if (none.checked) { photo.people = []; boxes.forEach(function (b) { b.checked = false; }); }
        });
        var remove = slot(card, 'remove');
        remove.textContent = t('form.removePhoto', { n: n });
        remove.addEventListener('click', function () { form.photos.splice(index, 1); renderPhotos(); });
        photoBox.appendChild(card);
      });
    }
    $('f-photos').addEventListener('change', function (event) {
      var files = Array.prototype.slice.call(event.target.files || []);
      event.target.value = '';
      files.reduce(function (chain, file) {
        return chain.then(function () {
          return compressPhoto(file).then(function (photo) { form.photos.push(photo); renderPhotos(); }, function () { toast(t('err.photo')); });
        });
      }, Promise.resolve());
    });
    renderPeople();
    renderPhotos();

    // --- Save.
    slot(root, 'form').addEventListener('submit', function (event) {
      event.preventDefault();
      var values = {
        projectId: Number(select.value) || null,
        entryType: form.entryType,
        entryDate: $('f-date').value,
        note: $('f-note').value.trim(),
        reason: $('f-reason').value.trim(),
      };
      var errors = [];
      root.querySelectorAll('.invalid').forEach(function (node) { node.classList.remove('invalid'); });
      function fail(message, node) { errors.push(message); if (node) node.classList.add('invalid'); }

      // The same rules the server applies (see src/services/entries.js).
      if (!values.projectId) fail(t('err.project'), select);
      if (!values.entryType) fail(t('err.type'));
      if (!/^\d{4}-\d{2}-\d{2}$/.test(values.entryDate) || values.entryDate > localDate(new Date())) fail(t('err.date'), $('f-date'));
      var rules = TYPE_RULES[values.entryType] || { show: [], required: [] };
      NUMBER_FIELDS.forEach(function (f) {
        var input = $('f-' + f);
        var raw = input.value.trim();
        values[f] = null;
        if (rules.show.indexOf(f) === -1) return;
        if (raw === '') {
          if (rules.required.indexOf(f) !== -1) fail(f === 'peopleServed' ? t('err.peopleServed') : t('err.required', { field: t(FIELD_LABEL[f]) }), input);
          return;
        }
        var n = Number(raw);
        if (!isFinite(n) || n < 0 || (WHOLE[f] && Math.floor(n) !== n)) fail(t(WHOLE[f] ? 'err.whole' : 'err.number', { field: t(FIELD_LABEL[f]) }), input);
        else values[f] = n;
      });
      if (values.entryType === 'visit' && !values.note) fail(t('err.visitNote'), $('f-note'));
      if (values.entryType === 'story' && !values.note) fail(t('err.story'), $('f-note'));

      if (isChange) {
        if (!values.reason) fail(t('err.reason'), $('f-reason'));
      } else {
        form.people.forEach(function (person, index) {
          var n = index + 1;
          person.name = (person.name || '').trim();
          person.guardianName = (person.guardianName || '').trim();
          if (!person.name) fail(t('err.personName', { n: n }), root.querySelector('#p-name-' + person.id));
          if (person.isChild && !person.guardianName) fail(t('err.guardian', { n: n }), root.querySelector('#p-guardian-' + person.id));
          if (values.entryType === 'story' && !person.consentAt) fail(t('err.storyConsent', { n: n }));
        });
        form.photos.forEach(function (photo, index) {
          if (!photo.none && photo.people.length === 0) fail(t('err.photoWho', { n: index + 1 }));
        });
      }

      var box = slot(root, 'errors');
      if (errors.length) {
        box.replaceChildren(el('strong', '', t('err.summary')));
        var list = el('ul');
        errors.forEach(function (message) { list.appendChild(el('li', '', message)); });
        box.appendChild(list);
        box.hidden = false;
        box.focus();
        box.scrollIntoView();
        return;
      }
      box.hidden = true;

      var saving = isChange ? saveChangeRequest(existing, values) : saveEntry(mode, form, existing, values, savedPosition);
      var button = slot(root, 'save');
      button.disabled = true; // no accidental second save
      saving.then(
        function (saved) {
          if (saved === false) { button.disabled = false; return; }
          toast(t(isChange ? 'form.changeSaved' : 'form.saved'));
          location.hash = isChange ? '#/entry/' + existing.id : '#/home';
          requestSync();
        },
        function () {
          button.disabled = false;
          box.replaceChildren(el('strong', '', t('err.storage')));
          box.hidden = false;
          box.focus();
        }
      );
    });

    show(root, 'form');
  }

  function saveEntry(mode, form, existing, values, savedPosition) {
    return db.all('entries').then(function (all) {
      // Duplicate warning (works offline): same project, date and type on this phone.
      var twin = all.some(function (e) { return e.id !== form.id && e.projectId === values.projectId && e.entryDate === values.entryDate && e.entryType === values.entryType; });
      if (twin && !window.confirm(t('dup.confirm', { type: t('type.' + values.entryType), project: projectName(values.projectId), date: niceDate(values.entryDate) }))) return false;

      var position = gps.best || savedPosition;
      var now = new Date().toISOString();
      var entry = {
        id: form.id,
        projectId: values.projectId,
        entryType: values.entryType,
        entryDate: values.entryDate,
        peopleServed: values.peopleServed,
        hours: values.hours,
        employees: values.employees,
        monthlyRevenue: values.monthlyRevenue,
        note: values.note || null,
        latitude: position ? position.latitude : null,
        longitude: position ? position.longitude : null,
        recordedAt: existing ? existing.recordedAt : now,
        people: form.people,
        photoIds: form.photos.map(function (p) { return p.id; }),
        photosSent: 0,
        state: 'saved',
        status: null,
        version: 1,
        problem: null,
      };

      var keep = {};
      form.photos.forEach(function (p) { keep[p.id] = true; });
      // When editing, photos that were removed are deleted from the phone.
      var removeOld = mode === 'edit'
        ? db.byIndex('photos', 'entryId', form.id).then(function (old) {
            return Promise.all(old.filter(function (p) { return !keep[p.id]; }).map(function (p) {
              return Promise.all([db.del('photos', p.id), db.del('thumbs', p.id), db.del('outbox', p.id)]);
            }));
          })
        : Promise.resolve();

      return removeOld
        .then(function () {
          // Photos first, then the entry, then the queue items: if the phone
          // runs out of space part-way, nothing half-saved is queued.
          return Promise.all(form.photos.map(function (p) {
            return Promise.all([
              db.put('photos', { id: p.id, entryId: form.id, blob: p.blob, people: p.people, none: p.none }),
              db.put('thumbs', { id: p.id, entryId: form.id, blob: p.thumb }),
            ]);
          }));
        })
        .then(function () { return db.put('entries', entry); })
        .then(function () {
          var items = [{ id: entry.id, kind: 'entry', createdAt: now }];
          form.photos.forEach(function (p, i) { items.push({ id: p.id, kind: 'photo', entryId: entry.id, createdAt: now + '-' + pad(i) }); });
          return Promise.all(items.map(function (item) { return db.put('outbox', item); }));
        })
        .then(function () {
          // No location yet: a fix in the next two minutes is added to this entry.
          if (!position) gps.pendingEntryId = entry.id;
          else stopGps();
          return true;
        });
    });
  }

  function saveChangeRequest(entry, values) {
    var now = new Date().toISOString();
    var request = {
      id: SRCA.uuid(),
      entryId: entry.id,
      baseVersion: entry.version || 1, // the version this phone last saw
      projectId: values.projectId,
      entryDate: values.entryDate,
      peopleServed: values.peopleServed,
      hours: values.hours,
      employees: values.employees,
      monthlyRevenue: values.monthlyRevenue,
      note: values.note || null,
      reason: values.reason,
      createdAt: now,
      state: 'saved',
      status: null,
    };
    return db
      .put('requests', request)
      .then(function () { return db.put('outbox', { id: request.id, kind: 'request', entryId: entry.id, createdAt: now }); })
      .then(function () { return true; });
  }

  // ---------------------------------------------------------------- my entries
  function showEntries() {
    return Promise.all([db.all('entries'), sync.waiting(), db.all('requests')]).then(function (r) {
      var entries = r[0];
      var w = r[1];
      var root = clone('tpl-entries');
      entries.sort(function (a, b) { return a.recordedAt < b.recordedAt ? 1 : -1; });

      var waiting = entries.filter(function (e) { return e.state !== 'sent' || w.entryIds[e.id]; });
      var uploaded = entries.filter(function (e) { return e.state === 'sent' && !w.entryIds[e.id]; });
      slot(root, 'waitingTitle').textContent = t('entries.waiting', { n: waiting.length + w.requests });
      var waitingList = slot(root, 'waiting');
      waiting.forEach(function (e) { waitingList.appendChild(entryRow(e, w)); });
      // Change requests that have not been sent yet.
      r[2].filter(function (q) { return q.state !== 'sent'; }).forEach(function (q) {
        var row = clone('tpl-entry-row');
        slot(row, 'link').href = '#/entry/' + q.entryId;
        slot(row, 'title').textContent = projectName(q.projectId);
        slot(row, 'meta').textContent = t('entries.changeWaiting');
        slot(row, 'pill').textContent = t('entries.savedOnPhone');
        slot(row, 'pill').className = 'pill pill-pending';
        waitingList.appendChild(row);
      });
      slot(root, 'waitingEmpty').hidden = waiting.length + w.requests > 0;

      var uploadedList = slot(root, 'uploaded');
      uploaded.forEach(function (e) { uploadedList.appendChild(entryRow(e, w)); });
      slot(root, 'uploadedEmpty').hidden = uploaded.length > 0;

      wireSyncButton(slot(root, 'sync'), slot(root, 'syncMessage'));
      return buildBanners(slot(root, 'banners'), w).then(function () { show(root, 'entries'); });
    });
  }

  function wireSyncButton(button, message) {
    button.addEventListener('click', function () {
      if (!navigator.onLine) { message.textContent = t('sync.offline'); return; }
      button.disabled = true;
      runSync().then(function (result) {
        button.disabled = false;
        var node = document.querySelector('[data-slot="syncMessage"]');
        if (node && result) node.textContent = result.offline ? t('sync.offline') : result.needSignIn ? t('banner.signInText') : t('sync.done');
      });
    });
  }

  // ---------------------------------------------------------------- entry detail
  function showDetail(id) {
    return Promise.all([db.get('entries', id), sync.waiting(), db.byIndex('thumbs', 'entryId', id), db.byIndex('requests', 'entryId', id)]).then(function (r) {
      var entry = r[0];
      if (!entry) { location.hash = '#/entries'; return null; }
      var w = r[1];
      var root = clone('tpl-detail');
      var project = projectById(entry.projectId);
      slot(root, 'title').textContent = projectName(entry.projectId);
      slot(root, 'meta').textContent = t('type.' + entry.entryType) + ' · ' + niceDate(entry.entryDate);
      paintPill(slot(root, 'pill'), entry, w);

      var notices = slot(root, 'notices');
      if (entry.problem) notices.appendChild(el('p', 'banner banner-danger', t('detail.problem', { message: entry.problem })));
      if (entry.reviewNote) {
        var note = el('div', 'banner banner-info');
        var inner = el('div');
        inner.appendChild(el('strong', '', t('detail.reviewNote')));
        inner.appendChild(el('span', '', entry.reviewNote));
        note.appendChild(inner);
        notices.appendChild(note);
      }
      // The newest change request and its result.
      var requests = r[3].sort(function (a, b) { return a.createdAt < b.createdAt ? 1 : -1; });
      var latest = requests[0];
      var openRequest = requests.some(function (q) { return q.state !== 'sent' || q.status === 'pending' || q.status === 'conflict'; });
      if (latest) {
        var key = latest.state !== 'sent' ? 'saved' : latest.status || 'pending';
        var kind = key === 'merged' ? 'ok' : key === 'rejected' ? 'danger' : 'info';
        var box = el('div', 'banner banner-' + kind);
        var body = el('div');
        body.appendChild(el('strong', '', t('detail.change.' + key)));
        if (latest.resolutionNote) body.appendChild(el('span', '', latest.resolutionNote));
        box.appendChild(body);
        notices.appendChild(box);
      }

      var facts = slot(root, 'facts');
      function fact(label, value) {
        if (value === null || value === undefined || value === '') return;
        var row = el('div');
        row.appendChild(el('dt', '', label));
        row.appendChild(el('dd', '', String(value)));
        facts.appendChild(row);
      }
      if (project) fact(t('form.pillar'), project.pillar_name);
      fact(t('form.date'), niceDate(entry.entryDate));
      fact(t('form.peopleServed'), entry.peopleServed);
      fact(t('form.employees'), entry.employees);
      fact(t('form.hours'), entry.hours);
      fact(t('form.revenue'), entry.monthlyRevenue);
      fact(t(entry.entryType === 'story' ? 'form.story' : 'form.note'), entry.note);
      fact(t('detail.location'), entry.latitude !== null && entry.latitude !== undefined ? Number(entry.latitude).toFixed(4) + ', ' + Number(entry.longitude).toFixed(4) : t('detail.noGps'));

      if ((entry.people || []).length) {
        slot(root, 'peopleCard').hidden = false;
        entry.people.forEach(function (p) {
          var li = el('li');
          li.appendChild(el('strong', '', p.name));
          li.appendChild(el('span', 'row-meta', (p.consentAt ? t('detail.consentYes') : t('detail.consentNo')) + (p.isChild ? ' · ' + t('detail.child', { name: p.guardianName || '' }) : '')));
          slot(root, 'people').appendChild(li);
        });
      }
      if (r[2].length) {
        slot(root, 'photosCard').hidden = false;
        r[2].forEach(function (thumb, i) {
          var img = document.createElement('img');
          img.src = objectUrl(thumb.blob);
          img.alt = t('form.photoAlt', { n: i + 1 });
          img.width = 88;
          img.height = 88;
          slot(root, 'photos').appendChild(img);
        });
        if (entry.state === 'sent' && w.entryIds[entry.id]) slot(root, 'photoProgress').textContent = t('entries.photoProgress', { sent: entry.photosSent || 0, total: entry.photoIds.length });
      }

      var actions = slot(root, 'actions');
      if (entry.state !== 'sent') {
        // Not uploaded yet: the worker can still change or remove it freely.
        var edit = el('a', 'btn btn-primary', t('detail.edit'));
        edit.href = '#/edit/' + entry.id;
        actions.appendChild(edit);
        var remove = el('button', 'btn btn-danger', t('detail.delete'));
        remove.type = 'button';
        remove.addEventListener('click', function () {
          if (!window.confirm(t('detail.deleteConfirm'))) return;
          deleteLocalEntry(entry).then(function () { location.hash = '#/entries'; });
        });
        actions.appendChild(remove);
      } else if (!entry.fromServer || state.projects.length) {
        actions.appendChild(el('p', 'hint', t('detail.locked')));
        if (openRequest) {
          var waitingButton = el('button', 'btn', t('detail.changeRequested'));
          waitingButton.type = 'button';
          waitingButton.disabled = true;
          actions.appendChild(waitingButton);
        } else {
          var change = el('a', 'btn btn-primary', t('detail.requestChange'));
          change.href = '#/change/' + entry.id;
          actions.appendChild(change);
        }
      }
      show(root, 'detail');
      return null;
    });
  }

  function deleteLocalEntry(entry) {
    var ids = entry.photoIds || [];
    var work = [db.del('entries', entry.id), db.del('outbox', entry.id)];
    ids.forEach(function (pid) { work.push(db.del('photos', pid), db.del('thumbs', pid), db.del('outbox', pid)); });
    return Promise.all(work);
  }

  // ---------------------------------------------------------------- settings
  function showSettings() {
    return Promise.all([sync.waiting(), db.setting('lastSyncAt'), lowOnSpace(), navigator.storage && navigator.storage.estimate ? navigator.storage.estimate().catch(function () { return null; }) : null]).then(function (r) {
      var w = r[0];
      var root = clone('tpl-settings');
      slot(root, 'initials').textContent = state.user.initials;
      slot(root, 'name').textContent = state.user.name;
      slot(root, 'role').textContent = t('settings.roleLine', { role: (state.user.roles || []).join(', '), n: state.user.assignedCount });

      var language = root.querySelector('#s-language');
      language.value = state.lang;
      // Changes at once, works offline, and is saved to the server on the next sync.
      language.addEventListener('change', function () {
        state.lang = language.value === 'pis' ? 'pis' : 'en';
        db.setSetting('language', state.lang)
          .then(function () { return db.put('outbox', { id: 'settings', kind: 'settings', createdAt: new Date().toISOString() }); })
          .then(function () { showSettings(); requestSync(); });
      });

      var used = r[3] && r[3].usage ? ' · ' + (r[3].usage / MB).toFixed(1) + ' MB' : '';
      slot(root, 'storage').textContent = t('settings.storageDetail', { entries: w.entries, photos: w.photos }) + used;
      slot(root, 'waiting').textContent = w.total;
      slot(root, 'lastSync').textContent = niceDateTime(r[1]);
      slot(root, 'lowSpace').hidden = !(r[2] && w.total > 0);

      wireSyncButton(slot(root, 'sync'), slot(root, 'syncMessage'));
      installGuide(slot(root, 'install'));

      var message = slot(root, 'signOutMessage');
      slot(root, 'signOut').addEventListener('click', function () {
        sync.waiting().then(function (now) {
          // Signing out with unsynced work would strand it, so it is blocked.
          if (now.total > 0) { message.textContent = t('settings.signOutBlocked'); message.hidden = false; return; }
          if (!navigator.onLine) { message.textContent = t('settings.signOutOffline'); message.hidden = false; return; }
          fetch('/app/api/sign-out', { method: 'POST', headers: { 'X-Requested-With': 'srca-app' }, credentials: 'same-origin' })
            .catch(function () {})
            .then(function () { return Promise.all(['settings', 'lookups', 'entries', 'outbox', 'photos', 'thumbs', 'requests'].map(db.clear)); })
            .then(function () { state.user = null; state.projects = []; location.hash = ''; showSetup(); });
        });
      });
      show(root, 'settings');
    });
  }

  // ---------------------------------------------------------------- sync wiring
  function loadState() {
    return Promise.all([db.setting('user'), db.setting('language'), db.lookup('projects'), db.setting('installed')]).then(function (r) {
      state.user = r[0] || null;
      state.lang = r[1] || (r[0] && r[0].language) || 'en';
      state.projects = r[2] || [];
      if (r[3]) state.installed = true;
    });
  }

  // If the server could not take something (busy, or a brief error), try again
  // by ourselves a little later, waiting longer each time up to five minutes.
  var retryTimer = null;
  var retryDelay = 15000;
  function scheduleRetry() {
    clearTimeout(retryTimer);
    retryTimer = setTimeout(function () {
      retryDelay = Math.min(retryDelay * 2, 5 * 60 * 1000);
      runSync();
    }, retryDelay);
  }

  function runSync() {
    if (!navigator.onLine || !state.user) return Promise.resolve(null);
    return sync.run().then(
      function (result) {
        return Promise.all([loadState(), sync.waiting()]).then(function (r) {
          var w = r[1];
          // Items still waiting that are not blocked and do not need a sign-in.
          if (result && !result.busy && !result.needSignIn && w.total - w.blocked > 0) scheduleRetry();
          else { clearTimeout(retryTimer); retryDelay = 15000; }
          return result;
        });
      },
      function () { scheduleRetry(); return null; }
    );
  }

  // Ask for an upload now, and also register Background Sync where the
  // browser supports it, so uploads continue if the app is closed.
  function requestSync() {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.ready
        .then(function (registration) { return registration.sync ? registration.sync.register('srca-sync') : null; })
        .catch(function () {});
    }
    runSync();
  }

  // Redraw the current screen after data changed, but never while the worker
  // is typing in a form.
  var refreshTimer = null;
  function refreshSoon() {
    updateChrome();
    if (state.view === 'form' || state.view === 'setup' || state.view === 'unsupported' || !state.user) return;
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(function () { loadState().then(route); }, 150);
  }

  function onSyncMessage(message) {
    if (!message) return;
    if (message.type === 'syncing') { state.syncing = Boolean(message.detail); updateChrome(); }
    if (message.type === 'changed') refreshSoon();
  }

  // ---------------------------------------------------------------- routing
  function route() {
    if (!state.user) { showSetup(); return; }
    var parts = location.hash.replace(/^#\/?/, '').split('/');
    var name = parts[0] || 'home';
    var id = parts[1] || '';
    if (name !== 'new' && name !== 'edit' && state.view === 'form' && !gps.pendingEntryId) stopGps();
    if (name === 'new') showForm('new', id);
    else if (name === 'edit') showForm('edit', id);
    else if (name === 'change') showForm('change', id);
    else if (name === 'entries') showEntries();
    else if (name === 'entry') showDetail(id);
    else if (name === 'project') showProject(id);
    else if (name === 'settings') showSettings();
    else showHome();
  }

  function init() {
    // Without a service worker and IndexedDB the app cannot work offline.
    if (!('serviceWorker' in navigator) || !window.indexedDB) { showUnsupported(); return; }
    navigator.serviceWorker.register('/app/sw.js', { scope: '/app/' }).catch(function () {});

    window.addEventListener('hashchange', route);
    window.addEventListener('online', function () { updateChrome(); refreshSoon(); requestSync(); });
    window.addEventListener('offline', function () { updateChrome(); refreshSoon(); });
    window.addEventListener('srca', function (event) { onSyncMessage(event.detail); });
    if (sync.channel) sync.channel.addEventListener('message', function (event) { onSyncMessage(event.data); });
    window.addEventListener('beforeinstallprompt', function (event) {
      event.preventDefault();
      state.installEvent = event;
      refreshSoon();
    });
    // The browser reports a finished install: remember it on this phone and
    // take the install button away.
    window.addEventListener('appinstalled', function () {
      state.installed = true;
      state.installEvent = null;
      db.setSetting('installed', true).catch(function () {});
      refreshSoon();
    });
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible') requestSync();
    });

    loadState()
      .then(function () {
        // Ask the browser not to clear our data when the phone runs low on space.
        return db.setting('persistAsked').then(function (asked) {
          if (asked || !navigator.storage || !navigator.storage.persist) return null;
          navigator.storage.persist().catch(function () {});
          return db.setSetting('persistAsked', true);
        });
      })
      .then(function () {
        updateChrome();
        route();
        // Sync every time the app is opened.
        if (state.user) requestSync();
      })
      .catch(showUnsupported);
  }

  init();
})();
