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
  // The server's limits (src/services/entries.js: LIMITS, DECIMALS, MIN_DATE,
  // MAX_PEOPLE, MAX_PHOTOS). The phone checks the same ones before saving, so
  // an entry is not accepted here and refused days later at upload (APP-07).
  // Change them together.
  var LIMITS = { peopleServed: 1000000, employees: 100000, hours: 99999.9, monthlyRevenue: 9999999999.99 };
  var DECIMALS = { peopleServed: 0, employees: 0, hours: 1, monthlyRevenue: 2 };
  var MIN_DATE = '2020-01-01';
  var MAX_PEOPLE = 50;
  var MAX_PHOTOS = 10;
  // The server names fields its own way; these are the app's labels for them.
  var SERVER_FIELD_LABEL = { people_served: 'form.peopleServed', employees: 'form.employees', hours: 'form.hours', monthly_revenue: 'form.revenue' };
  var SERVER_FIELD_LIMIT = { people_served: LIMITS.peopleServed, employees: LIMITS.employees, hours: LIMITS.hours, monthly_revenue: LIMITS.monthlyRevenue };
  // Refusals caused by a wrong clock on the phone. "Edit and resend" stamps
  // the entry with the (now corrected) time, or it could never upload.
  var CLOCK_CODES = { recorded_at: true, consent_future: true, consent_time: true };

  var screen = document.getElementById('screen');
  var state = { lang: 'en', user: null, locked: null, projects: [], syncing: false, installEvent: null, view: '', objectUrls: [], offlineReady: false, readyNote: false, syncNote: null };
  var gps = { watchId: null, best: null, timer: null, pendingEntryId: null, denied: false, onUpdate: null };

  // ---------------------------------------------------------------- small helpers
  function has(key) {
    var table = SRCA.strings[state.lang] || {};
    return table[key] !== undefined || SRCA.strings.en[key] !== undefined;
  }

  function t(key, vars) {
    var table = SRCA.strings[state.lang] || {};
    var text = table[key] !== undefined ? table[key] : SRCA.strings.en[key];
    if (text === undefined) return key;
    return text.replace(/\{(\w+)\}/g, function (match, name) {
      return vars && vars[name] !== undefined ? vars[name] : match;
    });
  }

  // Text with a count. "key.one" is used for exactly 1 ("1 entry"), "key"
  // for every other number ("0 entries", "2 entries").
  function tn(key, n, vars) {
    var all = Object.assign({ n: n }, vars || {});
    return t(n === 1 && has(key + '.one') ? key + '.one' : key, all);
  }

  function applyStrings(root) {
    root.querySelectorAll('[data-t]').forEach(function (el) { el.textContent = t(el.getAttribute('data-t')); });
    root.querySelectorAll('[data-t-label]').forEach(function (el) { el.setAttribute('aria-label', t(el.getAttribute('data-t-label'))); });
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

  function button(className, text, onClick) {
    var node = el('button', className, text);
    node.type = 'button';
    node.addEventListener('click', onClick);
    return node;
  }

  // Each screen has its own browser title (its heading), so the tab, the
  // task switcher and a screen reader all say where the worker is.
  function setTitle(root, isError) {
    var heading = root.querySelector('h1');
    var name = heading ? heading.textContent.trim() : '';
    document.title = (isError ? t('err.titlePrefix') + ' ' : '') + (name ? name + ' · ' : '') + t('app.name');
  }

  // Puts a screen on the page and moves focus to its heading, so screen
  // reader and keyboard users know the screen changed.
  function show(root, viewName) {
    state.objectUrls.forEach(function (url) { URL.revokeObjectURL(url); });
    state.objectUrls = [];
    // Redrawing the same screen after a sync must not pull the worker back
    // to the top or away from the control they were about to tap.
    var same = state.view === viewName && state.viewKey === location.hash;
    var scroll = window.scrollY;
    var hadFocus = screen.contains(document.activeElement);
    state.view = viewName;
    state.viewKey = location.hash;
    screen.replaceChildren(root);
    setTitle(root, false);
    var heading = root.querySelector('h1');
    if (same) {
      // The control that had focus was replaced; keep focus inside the screen.
      if (hadFocus && heading) heading.focus({ preventScroll: true });
      window.scrollTo(0, scroll);
    } else {
      if (heading) heading.focus();
      window.scrollTo(0, 0);
    }
    updateChrome();
  }

  function objectUrl(blob) {
    var url = URL.createObjectURL(blob);
    state.objectUrls.push(url);
    return url;
  }

  // A short message above the bottom bar. A passing confirmation ("Entry
  // saved") goes away by itself; anything the worker must not miss is
  // "sticky" and stays until they close it (APP-04).
  var toastTimer = null;
  function toast(message, sticky) {
    var node = document.getElementById('toast');
    var close = document.getElementById('toast-close');
    document.getElementById('toast-text').textContent = message;
    close.hidden = !sticky;
    close.setAttribute('aria-label', t('toast.close'));
    node.hidden = false;
    clearTimeout(toastTimer);
    if (!sticky) toastTimer = setTimeout(function () { node.hidden = true; }, 4000);
  }

  function pad(n) { return (n < 10 ? '0' : '') + n; }
  // Dates use the phone's own clock and time zone.
  function localDate(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }

  // Dates are day first ("1 Dec 2026"), the way they are written in the
  // Solomon Islands. Times use the 12-hour clock, like the rest of the site.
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
    return niceDate(localDate(d)) + ', ' + d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  }

  function niceNumber(n) { return Number(n).toLocaleString('en-US'); }

  function projectById(id) {
    for (var i = 0; i < state.projects.length; i += 1) if (state.projects[i].id === id) return state.projects[i];
    return null;
  }

  // The list on the phone has only active projects. An entry keeps its own
  // copy of the project's name, so it still has one after the project is
  // deactivated (APP-07).
  function projectName(id, entry) {
    var p = projectById(id);
    if (p) return p.name;
    if (entry && entry.projectName && String(entry.projectId) === String(id)) return entry.projectName;
    return '#' + id;
  }

  // Pillar and role names come from the server in English. The app has its
  // own words for the ones it knows, so they follow the chosen language.
  function pillarName(project) {
    return has('pillar.' + project.pillar) ? t('pillar.' + project.pillar) : project.pillar_name;
  }

  function roleNames(user) {
    var labels = user.roles || [];
    var codes = user.roleCodes || [];
    if (!codes.length) return labels.join(', ');
    return codes.map(function (code, i) { return has('role.' + code) ? t('role.' + code) : labels[i] || code; }).join(', ');
  }

  // Why the server refused an item, in the worker's language (APP-07). The
  // server sends a short code; its English sentence is the fallback for a
  // code this copy of the app does not know yet.
  function problemText(problem) {
    if (!problem) return '';
    if (typeof problem === 'string') return problem; // saved by an older copy of the app
    var key = 'srv.' + problem.code;
    if (problem.code && has(key)) {
      var max = problem.code === 'too_many_photos' ? problem.max || MAX_PHOTOS : SERVER_FIELD_LIMIT[problem.field];
      return t(key, {
        field: SERVER_FIELD_LABEL[problem.field] ? t(SERVER_FIELD_LABEL[problem.field]) : t('srv.aNumber'),
        max: max === undefined ? '' : niceNumber(max),
      });
    }
    return problem.message || t('srv.unknown');
  }

  // ---------------------------------------------------------------- header, tabs, status
  function updateChrome() {
    document.documentElement.lang = state.lang === 'pis' ? 'pis' : 'en';
    var pill = document.getElementById('net-pill');
    var mode = state.syncing ? 'syncing' : navigator.onLine ? 'online' : 'offline';
    pill.setAttribute('data-state', mode);
    pill.textContent = t('status.' + mode);

    var tabs = document.getElementById('tabs');
    tabs.hidden = !state.user || Boolean(state.locked);
    tabs.setAttribute('aria-label', t('nav.label'));
    applyStrings(tabs);
    var current = state.view === 'form' ? 'new' : state.view === 'detail' ? 'entries' : state.view === 'project' ? 'home' : state.view;
    tabs.querySelectorAll('a').forEach(function (a) {
      if (a.getAttribute('data-tab') === current) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    });

    sync.waiting().then(function (w) {
      var badge = document.getElementById('tab-badge');
      badge.hidden = w.waiting === 0;
      badge.textContent = w.waiting;
      badge.setAttribute('aria-label', tn('nav.waiting', w.waiting));
    });
  }

  // The banners shown on Home and My entries: offline, sign in again, the
  // account cannot upload, items that need attention, low storage.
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
    return Promise.all([db.setting('needSignIn'), lowOnSpace(), db.setting('cantUpload')]).then(function (r) {
      if (r[0] && w.waiting > 0 && navigator.onLine) {
        add('warn', tn('banner.signInTitle', w.waiting), t('banner.signInText'), t('banner.signIn'), '/sign-in?next=%2Fapp%2F');
      } else if (!navigator.onLine) {
        add('warn', t('banner.offlineTitle'), w.waiting ? tn('banner.offlineText', w.waiting) : t('banner.offlineNone'));
      } else if (r[2]) {
        // The Field staff role was taken away. The pill still says Online,
        // so say plainly why nothing is uploading (APP-04).
        add('warn', t('sync.forbidden'), w.waiting ? t('banner.forbiddenText') : '');
      } else if (state.syncing && w.waiting > 0) {
        add('info', t('banner.syncing'));
      }
      if (w.blocked > 0) add('danger', tn('banner.blocked', w.blocked));
      if (r[1] && w.work > 0) add('warn', t('banner.lowSpace'));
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

  // An iPhone or iPad. Used only to choose which install steps and notes to
  // show; it never blocks anyone (the browser check is a feature check). New
  // iPads report themselves as a Mac, so a touch screen on "MacIntel" counts.
  function isIos() {
    var ua = navigator.userAgent || '';
    return /iPhone|iPad|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  }

  // The install button and its pop-up of steps. Shown on Home, Settings and
  // the first-run screen until the app is installed.
  function installGuide(container) {
    if (isInstalled()) { container.replaceChildren(); return; }
    var guide = clone('tpl-install');
    var dialog = slot(guide, 'dialog');
    var installButton = slot(guide, 'installButton');
    var ios = isIos();
    guide.querySelector('[data-platform="android"]').hidden = ios;
    guide.querySelector('[data-platform="ios"]').hidden = !ios;
    if (ios) {
      // Say it where people will see it, not only inside the pop-up: on an
      // iPhone the app has to be on the Home Screen to work offline.
      slot(guide, 'open').after(el('p', 'hint', t('install.iosNote')));
    }
    if (state.installEvent) installButton.hidden = false;
    slot(guide, 'open').addEventListener('click', function () {
      // Very old browsers have no showModal; show the steps in the page instead.
      if (dialog.showModal) dialog.showModal(); else dialog.setAttribute('open', '');
    });
    slot(guide, 'close').addEventListener('click', function () {
      if (dialog.close) dialog.close(); else dialog.removeAttribute('open');
    });
    installButton.addEventListener('click', function () {
      if (!state.installEvent) return;
      state.installEvent.prompt();
      state.installEvent = null;
      installButton.hidden = true;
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
  // ready to work with no signal. Also the screen a worker lands on after
  // their session was ended from somewhere else (SEC-11), with the reason.
  function showSetup(notice) {
    var root = clone('tpl-setup');
    installGuide(slot(root, 'install'));
    show(root, 'setup');

    Promise.all([db.setting('endedReason'), sync.unsynced()]).then(function (r) {
      var text = notice || '';
      if (!text && r[0]) {
        text = t(has('ended.' + r[0]) ? 'ended.' + r[0] : 'ended.revoked');
        if (r[1].length) text += ' ' + t('ended.kept');
      }
      if (!text) return;
      var box = slot(root, 'notice');
      box.textContent = text;
      box.hidden = false;
    });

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
            state.readyNote = true; // "Ready to work offline", on Home
            location.hash = '#/home';
            route();
            requestSync(); // anything kept from before the sign-in uploads now
          });
        }
        // Someone else's unsent work is on this phone (APP-02).
        if (result.kind === 'locked') return loadState().then(route);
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

  // ---------------------------------------------------------------- shared phone
  // APP-02: someone signed in on a phone that still holds another worker's
  // unsent entries. They cannot work here: anything they recorded would be
  // mixed into the other worker's data. Nothing is deleted and nothing is
  // uploaded; the only thing to do is sign out.
  function showLocked() {
    var root = clone('tpl-locked');
    var owner = (state.user && state.user.name) || (state.locked && state.locked.owner) || '';
    slot(root, 'text').textContent = owner ? t('locked.text', { name: owner }) : t('locked.textUnknown');
    var message = slot(root, 'message');
    slot(root, 'signOut').addEventListener('click', function () {
      if (!navigator.onLine) { message.textContent = t('settings.signOutOffline'); message.hidden = false; return; }
      fetch('/app/api/sign-out', { method: 'POST', headers: { 'X-Requested-With': 'srca-app' }, credentials: 'same-origin' })
        .then(function (response) {
          // Signed out, or there was no session left to end.
          if (!response.ok && response.status !== 401) throw new Error('sign-out failed');
          return db.del('settings', 'lockedOut');
        })
        .then(function () {
          state.locked = null;
          showSetup(owner ? t('locked.signedOut', { name: owner }) : t('locked.signedOutUnknown'));
        })
        .catch(function () { message.textContent = t('settings.signOutOffline'); message.hidden = false; });
    });
    show(root, 'locked');
  }

  // ---------------------------------------------------------------- home
  function entryRow(entry, w) {
    var row = clone('tpl-entry-row');
    slot(row, 'link').href = '#/entry/' + entry.id;
    slot(row, 'title').textContent = projectName(entry.projectId, entry);
    var meta = t('type.' + entry.entryType);
    if (entry.entryType !== 'business_metrics' && entry.peopleServed !== null && entry.peopleServed !== undefined) meta = t('form.peopleServed') + ': ' + niceNumber(entry.peopleServed);
    slot(row, 'meta').textContent = meta + ' · ' + niceDate(entry.entryDate);
    paintPill(slot(row, 'pill'), entry, w);
    return row;
  }

  // One status pill per entry: waiting on the phone, or the reviewer's decision.
  function paintPill(pill, entry, w) {
    var text;
    var kind;
    if (entry.problem || w.blockedEntryIds[entry.id]) { text = t('entries.needsFix'); kind = 'danger'; }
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

  // APP-06: an entry stays on the phone until the worker has seen whether it
  // was approved or rejected. Showing that result is what counts as seen.
  function markSeen(entry) {
    var decided = entry.state === 'sent' && (entry.status === 'approved' || entry.status === 'rejected');
    if (!decided || entry.seenStatus === entry.status) return;
    entry.seenStatus = entry.status;
    db.get('entries', entry.id).then(function (now) {
      if (!now || now.status !== entry.status) return null;
      now.seenStatus = entry.status;
      return db.put('entries', now);
    }).catch(function () {});
  }

  function showHome() {
    return Promise.all([db.all('entries'), sync.waiting(), db.setting('lastSyncAt')]).then(function (r) {
      var entries = r[0];
      var w = r[1];
      var root = clone('tpl-home');
      slot(root, 'hello').textContent = t('home.hello', { name: state.user.firstName });

      var today = localDate(new Date());
      slot(root, 'today').textContent = entries.filter(function (e) { return e.recordedAt && localDate(new Date(e.recordedAt)) === today; }).length;
      slot(root, 'waiting').textContent = w.waiting;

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
      // "Return to Admin Site" (v0.5), beside the greeting: only for someone who holds an admin-site role as well
      // as Field staff (the server says so in the saved user), and only with
      // a connection, because the admin site does not work offline. The home
      // screen is redrawn when the connection comes or goes (refreshSoon), so
      // the button appears and disappears by itself.
      // Note: the field app's 30-day session is deliberately not accepted by
      // the admin site, which asks the person to sign in again.
      slot(root, 'adminSite').hidden = !(state.user.adminSite && navigator.onLine);
      slot(root, 'adminSite').setAttribute('title', t('home.adminSiteTip'));
      installGuide(slot(root, 'install'));

      return buildBanners(slot(root, 'banners'), w).then(function () {
        // "Ready to work offline": shown after the first setup and kept
        // until the worker closes it or leaves Home. It used to be drawn
        // once and wiped by the next redraw a moment later, so nobody ever
        // saw it (APP-05). It is only said once it is true: the service
        // worker has saved the app's files.
        if (state.readyNote) {
          var ready = el('div', 'banner ' + (state.offlineReady ? 'banner-ok' : 'banner-info'));
          ready.setAttribute('role', 'status');
          ready.setAttribute('data-ready', state.offlineReady ? 'yes' : 'no');
          ready.appendChild(el('strong', '', t(state.offlineReady ? 'setup.ready' : 'setup.gettingReady')));
          if (state.offlineReady) {
            var close = button('btn btn-small', t('toast.close'), function () { state.readyNote = false; ready.remove(); });
            ready.appendChild(close);
          }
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
      slot(root, 'pillar').textContent = pillarName(project);
      if (project.description) {
        var about = slot(root, 'about');
        about.textContent = project.description;
        about.hidden = false;
      }
      var mine = r[0].filter(function (e) { return String(e.projectId) === String(project.id); });
      mine.sort(function (a, b) { return a.recordedAt < b.recordedAt ? 1 : -1; });
      var list = slot(root, 'entries');
      mine.slice(0, 10).forEach(function (e) { list.appendChild(entryRow(e, r[1])); markSeen(e); });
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
  // has not uploaded yet) or 'change' (a change request for an uploaded
  // entry; with requestId, a request the server refused, to edit and resend).
  function showForm(mode, id, requestId) {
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
        request: null,
      };
      var ready = Promise.resolve();
      if (existing && mode === 'edit') {
        ready = Promise.all([db.byIndex('photos', 'entryId', existing.id), db.byIndex('thumbs', 'entryId', existing.id)]).then(function (r) {
          var thumbs = {};
          r[1].forEach(function (th) { thumbs[th.id] = th.blob; });
          form.photos = r[0].map(function (p) { return { id: p.id, blob: p.blob, thumb: thumbs[p.id] || p.blob, people: p.people || [], none: Boolean(p.none) }; });
        });
      }
      if (mode === 'change' && requestId) {
        ready = db.get('requests', requestId).then(function (request) {
          // Only a request that has not been accepted by the server can be edited.
          if (request && request.entryId === existing.id && request.state !== 'sent') form.request = request;
        });
      }
      return ready.then(function () { renderForm(mode, form, existing); });
    });
  }

  function renderForm(mode, form, existing) {
    var root = clone('tpl-form');
    var isChange = mode === 'change';
    var $ = function (id) { return root.querySelector('#' + id); };
    // What the fields start with: the entry, or the refused request being fixed.
    var start = form.request || existing;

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
      slot(root, 'saveHint').hidden = true;
      if (form.request) $('f-reason').value = form.request.reason || '';
    }

    // --- Project list: the worker's own projects first, then every other one.
    var select = $('f-project');
    var startProject = start ? start.projectId : form.projectId;
    select.appendChild(new Option(t('form.chooseProject'), ''));
    function group(label, items) {
      if (!items.length) return;
      var g = document.createElement('optgroup');
      g.label = label;
      items.forEach(function (p) { g.appendChild(new Option(p.name, p.id)); });
      select.appendChild(g);
    }
    // The entry's project was deactivated since: it is no longer in the
    // list, but the box must still show it (it used to be empty, APP-07).
    if (startProject && !projectById(startProject)) {
      select.appendChild(new Option(t('form.deactivated', { name: projectName(startProject, existing) }), startProject));
    }
    group(t('form.myProjects'), state.projects.filter(function (p) { return p.assigned; }));
    group(t('form.allProjects'), state.projects.filter(function (p) { return !p.assigned; }));
    if (startProject) select.value = String(startProject);

    var dateInput = $('f-date');
    dateInput.value = start ? start.entryDate : localDate(new Date());
    dateInput.min = MIN_DATE;
    dateInput.max = localDate(new Date());
    NUMBER_FIELDS.forEach(function (f) { $('f-' + f).max = LIMITS[f]; });
    if (start) {
      NUMBER_FIELDS.forEach(function (f) { if (start[f] !== null && start[f] !== undefined) $('f-' + f).value = start[f]; });
      $('f-note').value = start.note || '';
    }
    if (form.entryType) {
      var chosen = root.querySelector('input[name="f-type"][value="' + form.entryType + '"]');
      if (chosen) chosen.checked = true;
    }

    // --- Show the fields that fit the chosen project and entry type.
    function refreshFields() {
      var project = projectById(Number(select.value));
      slot(root, 'pillarLine').hidden = !project;
      if (project) slot(root, 'pillar').textContent = pillarName(project);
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
        // Screen readers are told which fields must be filled in.
        $('f-' + f).setAttribute('aria-required', rules.required.indexOf(f) !== -1 ? 'true' : 'false');
      });
      slot(root, 'peopleServedNote').textContent = '(' + t(rules.required.indexOf('peopleServed') !== -1 ? 'form.required' : 'form.optional') + ')';
      var isStory = form.entryType === 'story';
      var noteRequired = isStory || form.entryType === 'visit';
      slot(root, 'noteLabel').textContent = t(isStory ? 'form.story' : 'form.note');
      slot(root, 'noteNote').textContent = '(' + t(noteRequired ? 'form.required' : 'form.optional') + ')';
      $('f-note').setAttribute('aria-required', noteRequired ? 'true' : 'false');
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
        consent.id = 'p-consent-' + person.id;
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
        // The phone records the time the box was checked.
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
      // The server takes at most MAX_PEOPLE people with one entry.
      slot(root, 'addPerson').disabled = form.people.length >= MAX_PEOPLE;
    }
    slot(root, 'addPerson').addEventListener('click', function () {
      if (form.people.length >= MAX_PEOPLE) return;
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
        none.id = 'ph-none-' + photo.id;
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
      // At most MAX_PHOTOS photos per entry, the same limit as the server
      // (SEC-02). At the limit the button goes away and a line says why.
      var full = form.photos.length >= MAX_PHOTOS;
      slot(root, 'photoAdd').hidden = full;
      $('f-photos').disabled = full;
      $('f-photo-take').disabled = full;
      slot(root, 'photoFull').hidden = !full;
      slot(root, 'photoFull').textContent = t('form.photoMax', { max: MAX_PHOTOS });
    }
    // "Take Photo" (camera) and "Choose Photos" (gallery, several at once)
    // are two inputs feeding the same list, so the same limits apply to both:
    // MAX_PHOTOS, the image types and the size check inside compressPhoto.
    function addPhotos(event) {
      var files = Array.prototype.slice.call(event.target.files || []);
      event.target.value = '';
      var room = MAX_PHOTOS - form.photos.length;
      if (files.length > room) {
        // Take the first ones that fit and say plainly that the rest were left out.
        toast(t('form.photoMax', { max: MAX_PHOTOS }), true);
        files = files.slice(0, Math.max(room, 0));
      }
      files.reduce(function (chain, file) {
        return chain.then(function () {
          return compressPhoto(file).then(function (photo) {
            if (form.photos.length < MAX_PHOTOS) form.photos.push(photo);
            renderPhotos();
          }, function () { toast(t('err.photo'), true); });
        });
      }, Promise.resolve());
    }
    $('f-photos').addEventListener('change', addPhotos);
    $('f-photo-take').addEventListener('change', addPhotos);
    renderPeople();
    renderPhotos();

    // --- Save.
    var box = slot(root, 'errors');
    box.addEventListener('click', function (event) {
      // A link in the summary moves focus to its field. The href is only a
      // fallback: following it would change the address, which is how this
      // app moves between screens.
      var link = event.target.closest('a[data-field]');
      if (!link) return;
      event.preventDefault();
      var field = root.querySelector('#' + link.getAttribute('data-field'));
      if (field) field.focus();
    });

    slot(root, 'form').addEventListener('submit', function (event) {
      event.preventDefault();
      var values = {
        projectId: Number(select.value) || null,
        entryType: form.entryType,
        entryDate: dateInput.value,
        note: $('f-note').value.trim(),
        reason: $('f-reason').value.trim(),
      };
      // The shared error pattern (A11Y-07): each field with a problem is
      // marked aria-invalid, and a summary at the top takes focus and links
      // to each one.
      var errors = [];
      root.querySelectorAll('[aria-invalid="true"]').forEach(function (node) { node.removeAttribute('aria-invalid'); node.classList.remove('invalid'); });
      function fail(message, node) {
        errors.push({ message: message, node: node || null });
        if (node) { node.setAttribute('aria-invalid', 'true'); node.classList.add('invalid'); }
      }

      // The same rules the server applies (see src/services/entries.js).
      if (!values.projectId) fail(t('err.project'), select);
      if (!values.entryType) fail(t('err.type'), root.querySelector('input[name="f-type"]'));
      if (!/^\d{4}-\d{2}-\d{2}$/.test(values.entryDate) || values.entryDate > localDate(new Date())) fail(t('err.date'), dateInput);
      else if (values.entryDate < MIN_DATE) fail(t('srv.date_early'), dateInput);
      var rules = TYPE_RULES[values.entryType] || { show: [], required: [] };
      NUMBER_FIELDS.forEach(function (f) {
        var input = $('f-' + f);
        var raw = input.value.trim();
        var label = t(FIELD_LABEL[f]);
        values[f] = null;
        if (rules.show.indexOf(f) === -1) return;
        if (raw === '') {
          // A number box holding something that is not a number reports an empty value.
          if (input.validity && input.validity.badInput) fail(t(DECIMALS[f] ? 'err.number' : 'err.whole', { field: label }), input);
          else if (rules.required.indexOf(f) !== -1) fail(f === 'peopleServed' ? t('err.peopleServed') : t('err.required', { field: label }), input);
          return;
        }
        // Plain digits only, like the server: no "1e3", no minus sign.
        var pattern = DECIMALS[f] ? new RegExp('^[0-9]{1,15}(\\.[0-9]{1,' + DECIMALS[f] + '})?$') : /^[0-9]{1,15}$/;
        if (!pattern.test(raw)) fail(t(DECIMALS[f] === 0 ? 'srv.number_whole' : DECIMALS[f] === 1 ? 'srv.number_tenths' : 'srv.number_cents', { field: label }), input);
        else if (Number(raw) > LIMITS[f]) fail(t('srv.number_max', { field: label, max: niceNumber(LIMITS[f]) }), input);
        else values[f] = Number(raw);
      });
      if (values.entryType === 'visit' && !values.note) fail(t('err.visitNote'), $('f-note'));
      if (values.entryType === 'story' && !values.note) fail(t('err.story'), $('f-note'));
      if (Array.from(values.note).length > 5000) fail(t('srv.note_long'), $('f-note'));

      if (isChange) {
        if (!values.reason) fail(t('err.reason'), $('f-reason'));
        else if (Array.from(values.reason).length > 2000) fail(t('srv.reason_long'), $('f-reason'));
      } else {
        form.people.forEach(function (person, index) {
          var n = index + 1;
          person.name = (person.name || '').trim();
          person.guardianName = (person.guardianName || '').trim();
          if (!person.name) fail(t('err.personName', { n: n }), root.querySelector('#p-name-' + person.id));
          if (person.isChild && !person.guardianName) fail(t('err.guardian', { n: n }), root.querySelector('#p-guardian-' + person.id));
          if (values.entryType === 'story' && !person.consentAt) fail(t('err.storyConsent', { n: n }), root.querySelector('#p-consent-' + person.id));
        });
        form.photos.forEach(function (photo, index) {
          if (!photo.none && photo.people.length === 0) fail(t('err.photoWho', { n: index + 1 }), root.querySelector('#ph-none-' + photo.id));
        });
        if (form.photos.length > MAX_PHOTOS) fail(t('form.photoMax', { max: MAX_PHOTOS }));
      }

      if (errors.length) {
        showErrors(errors.length === 1 ? t('err.summary.one') : t('err.summary', { n: errors.length }), errors);
        return;
      }
      box.hidden = true;
      setTitle(root, false);

      var saving = isChange
        ? sync.queueRequest(existing, values, values.reason, form.request ? form.request.id : null).then(function () { return true; })
        : saveEntry(mode, form, existing, values, savedPosition);
      var saveButton = slot(root, 'save');
      saveButton.disabled = true; // no accidental second save
      saving.then(
        function (saved) {
          if (saved === false) { saveButton.disabled = false; return; }
          if (saved && saved.uploaded) {
            // APP-01: the entry uploaded while this form was open. What
            // happened to the edit is said by the "converted" message (see
            // onSyncMessage); it is never called "saved".
            stopGps();
            location.hash = '#/entry/' + form.id;
            requestSync();
            return;
          }
          toast(t(isChange ? 'form.changeSaved' : 'form.saved'));
          location.hash = isChange ? '#/entry/' + existing.id : '#/home';
          requestSync();
        },
        function () {
          saveButton.disabled = false;
          showErrors(t('err.storage'), []);
        }
      );
    });

    function showErrors(title, errors) {
      box.replaceChildren(el('h2', '', title));
      if (errors.length) {
        var list = el('ul');
        errors.forEach(function (error) {
          var item = el('li');
          if (error.node && error.node.id) {
            var link = el('a', '', error.message);
            link.href = '#' + error.node.id;
            link.setAttribute('data-field', error.node.id);
            item.appendChild(link);
          } else item.textContent = error.message;
          list.appendChild(item);
        });
        box.appendChild(list);
      }
      box.hidden = false;
      setTitle(root, true);
      box.focus();
      // scroll-margin in app.css keeps it clear of the app header.
      box.scrollIntoView({ block: 'start' });
    }

    show(root, 'form');
  }

  function saveEntry(mode, form, existing, values, savedPosition) {
    return Promise.all([db.all('entries'), mode === 'edit' ? db.byIndex('photos', 'entryId', form.id) : []]).then(function (loaded) {
      // Duplicate warning (works offline): same project, date and type on this phone.
      var twin = loaded[0].some(function (e) { return e.id !== form.id && e.projectId === values.projectId && e.entryDate === values.entryDate && e.entryType === values.entryType; });
      if (twin && !window.confirm(t('dup.confirm', { type: t('type.' + values.entryType), project: projectName(values.projectId, existing), date: niceDate(values.entryDate) }))) return false;

      var now = new Date().toISOString();
      // The server refused this entry because the phone's clock was wrong.
      // Saving it again (with the clock fixed) restamps the times, or it
      // would be refused for ever.
      var problemCode = existing && existing.problem && existing.problem.code;
      var restamp = Boolean(CLOCK_CODES[problemCode]);
      if (restamp) {
        form.people.forEach(function (p) {
          if (p.consentAt && (p.consentAt > now || p.consentAt < MIN_DATE)) p.consentAt = now;
        });
      }
      var position = gps.best || savedPosition;
      if (problemCode === 'location' || problemCode === 'location_pair') position = gps.best || null;
      var entry = {
        id: form.id,
        projectId: values.projectId,
        projectName: projectName(values.projectId, existing),
        entryType: values.entryType,
        entryDate: values.entryDate,
        peopleServed: values.peopleServed,
        hours: values.hours,
        employees: values.employees,
        monthlyRevenue: values.monthlyRevenue,
        note: values.note || null,
        latitude: position ? position.latitude : null,
        longitude: position ? position.longitude : null,
        recordedAt: existing && !restamp ? existing.recordedAt : now,
        people: form.people,
        photoIds: form.photos.map(function (p) { return p.id; }),
        photosSent: 0,
        state: 'saved',
        status: null,
        version: 1,
        problem: null,
        // Counts saves. The sync code compares it to notice an edit that was
        // saved while the entry was on its way to the server (APP-01).
        rev: ((existing && existing.rev) || 0) + 1,
      };

      var keep = {};
      form.photos.forEach(function (p) { keep[p.id] = true; });
      var uploaded = null;
      // One transaction for everything: the photos, the entry and the queue
      // items are all saved, or (if the phone runs out of space part-way)
      // none of them are. Nothing half-saved is left behind (APP-07).
      return db.transact(['entries', 'photos', 'thumbs', 'outbox'], function (store) {
        var entries = store('entries');
        var check = entries.get(form.id);
        check.onsuccess = function () {
          // APP-01: the entry uploaded while the form was open. Saving it as
          // "not uploaded yet" would be thrown away by the server without a
          // word, so stop here and turn the edit into a change request.
          if (check.result && check.result.state === 'sent') {
            uploaded = check.result;
            entries.transaction.abort();
            return;
          }
          // When editing, photos that were removed are deleted from the phone.
          loaded[1].forEach(function (p) {
            if (keep[p.id]) return;
            store('photos').delete(p.id);
            store('thumbs').delete(p.id);
            store('outbox').delete(p.id);
          });
          form.photos.forEach(function (p, i) {
            store('photos').put({ id: p.id, entryId: form.id, blob: p.blob, people: p.people, none: p.none });
            store('thumbs').put({ id: p.id, entryId: form.id, blob: p.thumb });
            store('outbox').put({ id: p.id, kind: 'photo', entryId: entry.id, createdAt: now + '-' + pad(i) });
          });
          entries.put(entry);
          store('outbox').put({ id: entry.id, kind: 'entry', createdAt: now });
        };
      }).then(
        function () {
          // No location yet: a fix in the next two minutes is added to this entry.
          if (!position) gps.pendingEntryId = entry.id;
          else stopGps();
          return true;
        },
        function (err) {
          if (!uploaded) throw err;
          return saveAfterUpload(form, uploaded, entry);
        }
      );
    });
  }

  // APP-01, continued. `uploaded` is the entry as it went to the server;
  // `edited` holds what the worker just tried to save. New photos are queued
  // for the uploaded entry, photos the worker removed that have not uploaded
  // yet are taken out of the queue, and sync.editAfterUpload() turns the
  // changed values into a change request.
  function saveAfterUpload(form, uploaded, edited) {
    var before = uploaded.photoIds || [];
    var keep = {};
    form.photos.forEach(function (p) { keep[p.id] = true; });
    var now = new Date().toISOString();
    return db.byIndex('photos', 'entryId', uploaded.id).then(function (waitingPhotos) {
      return db.transact(['photos', 'thumbs', 'outbox'], function (store) {
        waitingPhotos.forEach(function (p) {
          if (keep[p.id]) return;
          store('photos').delete(p.id);
          store('thumbs').delete(p.id);
          store('outbox').delete(p.id);
        });
        form.photos.forEach(function (p, i) {
          if (before.indexOf(p.id) !== -1) return;
          store('photos').put({ id: p.id, entryId: uploaded.id, blob: p.blob, people: p.people, none: p.none });
          store('thumbs').put({ id: p.id, entryId: uploaded.id, blob: p.thumb });
          store('outbox').put({ id: p.id, kind: 'photo', entryId: uploaded.id, createdAt: now + '-' + pad(i) });
        });
      });
    }).then(function () {
      edited.rev = uploaded.rev || 0;
      return sync.editAfterUpload(uploaded, edited);
    }).then(function (result) {
      return { uploaded: true, result: result };
    });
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
      var requests = r[2].filter(function (q) { return q.state !== 'sent'; });
      // The same number as on Home, the badge and Settings (sync.waiting).
      slot(root, 'waitingTitle').textContent = t('entries.waiting', { n: w.waiting });
      var waitingList = slot(root, 'waiting');
      waiting.forEach(function (e) { waitingList.appendChild(entryRow(e, w)); });
      // Change requests that have not been sent yet.
      requests.forEach(function (q) {
        var row = clone('tpl-entry-row');
        slot(row, 'link').href = '#/entry/' + q.entryId;
        slot(row, 'title').textContent = projectName(q.projectId);
        slot(row, 'meta').textContent = t('entries.changeWaiting');
        slot(row, 'pill').textContent = t(q.problem ? 'entries.needsFix' : 'entries.savedOnPhone');
        slot(row, 'pill').className = 'pill pill-' + (q.problem ? 'danger' : 'pending');
        waitingList.appendChild(row);
      });
      slot(root, 'waitingEmpty').hidden = waiting.length + requests.length > 0;

      var uploadedList = slot(root, 'uploaded');
      uploaded.forEach(function (e) { uploadedList.appendChild(entryRow(e, w)); markSeen(e); });
      slot(root, 'uploadedEmpty').hidden = uploaded.length > 0;

      wireSyncButton(root);
      return buildBanners(slot(root, 'banners'), w).then(function () { show(root, 'entries'); });
    });
  }

  // What "Sync now" really did (APP-04). It used to say "Everything is
  // uploaded" whatever the server answered.
  function syncResultText(result, w) {
    if (!result || result.offline) return { kind: 'warn', text: t('sync.offline') };
    if (result.busy) return { kind: 'info', text: t('sync.busy') };
    if (result.needSignIn) return { kind: 'warn', text: t('banner.signInText') };
    if (result.forbidden) return { kind: 'warn', text: t('sync.forbidden') };
    var parts = [];
    if (result.failed) {
      if (result.sent) parts.push(tn('sync.sentSome', result.sent));
      parts.push(result.bootstrapOnly ? t('sync.refreshFailed') : tn('sync.failed', result.failed, { reason: t(result.failStatus === 429 ? 'sync.reasonBusy' : 'sync.reasonServer') }));
      return { kind: 'danger', text: parts.join(' ') };
    }
    if (result.refused || result.blocked) {
      if (result.sent) parts.push(tn('sync.sentSome', result.sent));
      parts.push(tn('sync.attention', result.blocked));
      return { kind: 'danger', text: parts.join(' ') };
    }
    // Sent what could be sent, but something still waits (a photo whose turn comes next).
    if (w.work - w.blocked > 0) return { kind: 'info', text: t('sync.partly') };
    return { kind: 'ok', text: t('sync.done') };
  }

  // The message under a "Sync now" button. It is kept in memory and drawn
  // again whenever the screen is redrawn, so it stays until the worker
  // dismisses it or syncs again (it used to vanish after a fifth of a second).
  function paintSyncNote(root) {
    var box = slot(root, 'syncNote');
    if (!box) return;
    box.hidden = !state.syncNote;
    if (!state.syncNote) return;
    box.className = 'banner banner-' + state.syncNote.kind;
    slot(root, 'syncMessage').textContent = state.syncNote.text;
  }

  function wireSyncButton(root) {
    var syncButton = slot(root, 'sync');
    paintSyncNote(root);
    slot(root, 'syncDismiss').addEventListener('click', function () {
      state.syncNote = null;
      paintSyncNote(root);
      syncButton.focus();
    });
    function report(note) {
      state.syncNote = note;
      // The screen may have been redrawn while the sync ran: paint the one showing now.
      paintSyncNote(screen);
    }
    syncButton.addEventListener('click', function () {
      if (!navigator.onLine) { report({ kind: 'warn', text: t('sync.offline') }); return; }
      syncButton.disabled = true;
      report(null); // the last result no longer describes what is happening
      runSync().then(function (result) {
        return sync.waiting().then(function (w) {
          var live = slot(screen, 'sync');
          if (live) live.disabled = false;
          report(syncResultText(result, w));
        });
      });
    });
  }

  // ---------------------------------------------------------------- entry detail
  function showDetail(id) {
    return Promise.all([db.get('entries', id), sync.waiting(), db.byIndex('thumbs', 'entryId', id), db.byIndex('requests', 'entryId', id), db.all('outbox')]).then(function (r) {
      var entry = r[0];
      if (!entry) { location.hash = '#/entries'; return null; }
      var w = r[1];
      var root = clone('tpl-detail');
      var project = projectById(entry.projectId);
      slot(root, 'title').textContent = projectName(entry.projectId, entry);
      slot(root, 'meta').textContent = t('type.' + entry.entryType) + ' · ' + niceDate(entry.entryDate);
      paintPill(slot(root, 'pill'), entry, w);
      markSeen(entry);

      var notices = slot(root, 'notices');
      // A notice with a title, a line of text and, for things the worker
      // can act on, buttons.
      function notice(kind, title, text, actions) {
        var note = el('div', 'banner banner-stack banner-' + kind);
        var inner = el('div');
        inner.appendChild(el('strong', '', title));
        if (text) inner.appendChild(el('span', '', text));
        note.appendChild(inner);
        if (actions && actions.length) {
          var row = el('div', 'banner-actions');
          actions.forEach(function (a) { row.appendChild(a); });
          note.appendChild(row);
        }
        notices.appendChild(note);
        return note;
      }
      function redraw() { updateChrome(); showDetail(id); }

      // APP-03: the server refused this entry. Say why; the buttons below
      // let the worker fix and resend it, or discard it.
      if (entry.problem) notice('danger', t('detail.problem'), problemText(entry.problem)).setAttribute('data-problem', 'entry');
      if (entry.reviewNote) notice('info', t('detail.reviewNote'), entry.reviewNote);
      // SEC-02: a photo added after the entry was approved waits for a reviewer.
      if (entry.photosInReview > 0) notice('info', tn('detail.photosInReview', entry.photosInReview));

      // Photos the server refused (damaged, too many, ...).
      r[4].filter(function (i) { return i.kind === 'photo' && i.entryId === entry.id && i.blocked; }).forEach(function (item) {
        var actions = [];
        // A photo of a person who is not on the uploaded entry can never be
        // added to it, so there is nothing to try again.
        if (!item.problem || item.problem.code !== 'photo_new_person') {
          actions.push(button('btn btn-small', t('detail.retryPhoto'), function () {
            delete item.blocked;
            delete item.problem;
            db.put('outbox', item).then(function () { redraw(); requestSync(); });
          }));
        }
        actions.push(button('btn btn-small btn-danger', t('detail.discardPhoto'), function () {
          if (!window.confirm(t('detail.discardPhotoConfirm'))) return;
          discardPhoto(entry.id, item.id).then(redraw);
        }));
        notice('danger', t('detail.photoProblem'), problemText(item.problem), actions).setAttribute('data-problem', 'photo');
      });

      // The newest change request and its result.
      var requests = r[3].sort(function (a, b) { return a.createdAt < b.createdAt ? 1 : -1; });
      var latest = requests[0];
      var openRequest = requests.some(function (q) { return q.state !== 'sent' || q.status === 'pending' || q.status === 'conflict'; });
      requests.filter(function (q) { return q.state !== 'sent' && q.problem; }).forEach(function (q) {
        // APP-03: a change request the server refused. It used to sit here
        // for ever, said it "will be sent when signal returns", and blocked
        // sign-out.
        var edit = el('a', 'btn btn-small', t('detail.editResend'));
        edit.href = '#/change/' + entry.id + '/' + q.id;
        var discard = button('btn btn-small btn-danger', t('detail.discard'), function () {
          if (!window.confirm(t('detail.discardRequestConfirm'))) return;
          Promise.all([db.del('requests', q.id), db.del('outbox', q.id)]).then(redraw);
        });
        notice('danger', t('detail.requestProblem'), problemText(q.problem), [edit, discard]).setAttribute('data-problem', 'request');
      });
      if (latest && !(latest.state !== 'sent' && latest.problem)) {
        var key = latest.state !== 'sent' ? 'saved' : latest.status || 'pending';
        var kind = key === 'merged' ? 'ok' : key === 'rejected' ? 'danger' : 'info';
        notice(kind, t('detail.change.' + key), latest.resolutionNote);
      }

      var facts = slot(root, 'facts');
      function fact(label, value) {
        if (value === null || value === undefined || value === '') return;
        var row = el('div');
        row.appendChild(el('dt', '', label));
        row.appendChild(el('dd', '', String(value)));
        facts.appendChild(row);
      }
      var number = function (value) { return value === null || value === undefined ? null : niceNumber(value); };
      if (project) fact(t('form.pillar'), pillarName(project));
      fact(t('form.date'), niceDate(entry.entryDate));
      fact(t('form.peopleServed'), number(entry.peopleServed));
      fact(t('form.employees'), number(entry.employees));
      fact(t('form.hours'), number(entry.hours));
      fact(t('form.revenue'), number(entry.monthlyRevenue));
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
        if (entry.state === 'sent' && w.entryIds[entry.id]) slot(root, 'photoProgress').textContent = t('entries.photoProgress', { sent: entry.photosSent || 0, total: (entry.photoIds || []).length });
      }

      var actions = slot(root, 'actions');
      if (entry.state !== 'sent') {
        // Not uploaded yet: the worker can still change or remove it freely.
        // When the server refused it, the same two buttons are the way out:
        // "Edit and resend" or "Discard".
        var edit = el('a', 'btn btn-primary', t(entry.problem ? 'detail.editResend' : 'detail.edit'));
        edit.href = '#/edit/' + entry.id;
        actions.appendChild(edit);
        actions.appendChild(button('btn btn-danger', t(entry.problem ? 'detail.discard' : 'detail.delete'), function () {
          if (!window.confirm(t(entry.problem ? 'detail.discardConfirm' : 'detail.deleteConfirm'))) return;
          deleteLocalEntry(entry).then(function () { location.hash = '#/entries'; });
        }));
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
    // The queue is read too, so a photo is removed even if the entry's own
    // list of photos has lost track of it.
    return db.byIndex('photos', 'entryId', entry.id).then(function (photos) {
      var ids = (entry.photoIds || []).concat(photos.map(function (p) { return p.id; }));
      return db.transact(['entries', 'outbox', 'photos', 'thumbs'], function (store) {
        store('entries').delete(entry.id);
        store('outbox').delete(entry.id);
        ids.forEach(function (pid) {
          store('photos').delete(pid);
          store('thumbs').delete(pid);
          store('outbox').delete(pid);
        });
      });
    });
  }

  // Removes one photo that the server refused, and takes it off its entry.
  function discardPhoto(entryId, photoId) {
    return Promise.all([db.del('photos', photoId), db.del('thumbs', photoId), db.del('outbox', photoId)])
      .then(function () { return db.get('entries', entryId); })
      .then(function (entry) {
        if (!entry) return null;
        entry.photoIds = (entry.photoIds || []).filter(function (pid) { return pid !== photoId; });
        return db.put('entries', entry);
      });
  }

  // ---------------------------------------------------------------- settings
  function showSettings() {
    return Promise.all([sync.waiting(), db.setting('lastSyncAt'), lowOnSpace(), navigator.storage && navigator.storage.estimate ? navigator.storage.estimate().catch(function () { return null; }) : null]).then(function (r) {
      var w = r[0];
      var root = clone('tpl-settings');
      slot(root, 'initials').textContent = state.user.initials;
      slot(root, 'name').textContent = state.user.name;
      slot(root, 'role').textContent = t('settings.roleLine', { role: roleNames(state.user), projects: tn('count.projects', state.user.assignedCount || 0) });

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
      slot(root, 'storage').textContent = t('settings.storageDetail', { entries: tn('count.entries', w.entries), photos: tn('count.photos', w.photos) }) + used;
      slot(root, 'waiting').textContent = w.waiting;
      slot(root, 'lastSync').textContent = niceDateTime(r[1]);
      slot(root, 'lowSpace').hidden = !(r[2] && w.work > 0);
      // APP-05: always visible, so a worker can check before leaving signal.
      var offline = slot(root, 'offlineReady');
      offline.textContent = t(state.offlineReady ? 'settings.offlineReady' : 'settings.offlineNotReady');
      offline.setAttribute('data-ready', state.offlineReady ? 'yes' : 'no');

      wireSyncButton(root);
      installGuide(slot(root, 'install'));

      var message = slot(root, 'signOutMessage');
      slot(root, 'signOut').addEventListener('click', function () {
        sync.waiting().then(function (now) {
          // Signing out with unsynced work would strand it, so it is blocked.
          // Two things do not block it: a queued language change (nothing
          // would be lost), and items the server has refused, which can
          // never upload as they are. For those the worker is warned first,
          // because signing out deletes them from the phone (APP-03).
          if (now.work - now.blocked > 0) { message.textContent = t('settings.signOutBlocked'); message.hidden = false; return; }
          if (!navigator.onLine) { message.textContent = t('settings.signOutOffline'); message.hidden = false; return; }
          if (now.blocked > 0 && !window.confirm(tn('settings.signOutAttention', now.blocked))) return;
          fetch('/app/api/sign-out', { method: 'POST', headers: { 'X-Requested-With': 'srca-app' }, credentials: 'same-origin' })
            .catch(function () {})
            .then(function () { return sync.clearUserData(false); })
            .then(function () { state.user = null; state.projects = []; state.syncNote = null; location.hash = ''; showSetup(); });
        });
      });
      show(root, 'settings');
    });
  }

  // ---------------------------------------------------------------- sync wiring
  function loadState() {
    return Promise.all([db.setting('user'), db.setting('language'), db.lookup('projects'), db.setting('installed'), db.setting('lockedOut')]).then(function (r) {
      state.user = r[0] || null;
      state.lang = r[1] || (r[0] && r[0].language) || 'en';
      state.projects = r[2] || [];
      if (r[3]) state.installed = true;
      state.locked = r[4] || null;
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
    // A locked phone still syncs: that is how it notices that the owner has
    // signed in again.
    if (!navigator.onLine || !(state.user || state.locked)) return Promise.resolve(null);
    return sync.run().then(
      function (result) {
        return Promise.all([loadState(), sync.waiting()]).then(function (r) {
          var w = r[1];
          // Items still waiting that are not blocked and do not need a sign-in.
          if (result && !result.busy && !result.needSignIn && !result.locked && w.work - w.blocked > 0) scheduleRetry();
          else { clearTimeout(retryTimer); retryDelay = 15000; }
          return result;
        });
      },
      function () { scheduleRetry(); return null; }
    );
  }

  // Ask for an upload now, and also register Background Sync where the
  // browser supports it, so uploads continue if the app is closed. Background
  // Sync is only a bonus: Safari on an iPhone has none (registration.sync is
  // undefined), so runSync() below must always run by itself. It is called on
  // open (init), when the phone comes back online, and when the app becomes
  // visible again (see v05-sync-no-background.test.js).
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
    if (state.view === 'setup' || state.view === 'unsupported') return;
    if (state.view === 'form') {
      // The one thing that interrupts a form: the phone turned out to hold
      // someone else's unsent work (APP-02), so this person must not add to it.
      db.setting('lockedOut').then(function (locked) { if (locked) loadState().then(route); });
      return;
    }
    if (!state.user && !state.locked) return;
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(function () {
      // The worker may have opened the entry form in the meantime. Drawing
      // it again now would wipe what they have started to fill in.
      if (state.view === 'form' || /^#\/(new|edit|change)(\/|$)/.test(location.hash)) return;
      loadState().then(route);
    }, 150);
  }

  function onSyncMessage(message) {
    if (!message) return;
    if (message.type === 'syncing') { state.syncing = Boolean(message.detail); updateChrome(); }
    if (message.type === 'changed') refreshSoon();
    // SEC-11: the session was ended from somewhere else and the phone has
    // been cleared. Leave whatever screen is open and show the sign-in screen.
    if (message.type === 'ended') { stopGps(); loadState().then(function () { location.hash = ''; route(); }); }
    // APP-01: an edit met an entry that had already uploaded. Say what
    // became of it, and keep saying it until the worker closes the message.
    if (message.type === 'converted' && message.detail) {
      var d = message.detail;
      var text = t(d.request ? 'form.uploadedChange' : d.added ? 'form.uploadedPhotos' : 'form.uploadedSame');
      if (d.flagged) text += ' ' + tn('form.uploadedFlagged', d.flagged);
      toast(text, true);
      refreshSoon();
    }
  }

  // ---------------------------------------------------------------- routing
  function route() {
    if (state.locked) { showLocked(); return; }
    if (!state.user) { showSetup(); return; }
    var parts = location.hash.replace(/^#\/?/, '').split('/');
    var name = parts[0] || 'home';
    var id = parts[1] || '';
    if (name !== 'new' && name !== 'edit' && state.view === 'form' && !gps.pendingEntryId) stopGps();
    // "Ready to work offline" stays on Home until the worker goes elsewhere.
    if (name !== 'home' && state.view === 'home') state.readyNote = false;
    if (name === 'new') showForm('new', id);
    else if (name === 'edit') showForm('edit', id);
    else if (name === 'change') showForm('change', id, parts[2] || '');
    else if (name === 'entries') showEntries();
    else if (name === 'entry') showDetail(id);
    else if (name === 'project') showProject(id);
    else if (name === 'settings') showSettings();
    else showHome();
  }

  // Resolves when this registration has a working ("active") service worker.
  function whenActive(registration) {
    return new Promise(function (resolve) {
      if (registration.active) { resolve(); return; }
      var worker = registration.installing || registration.waiting;
      if (!worker) { resolve(); return; }
      worker.addEventListener('statechange', function () { if (worker.state === 'activated') resolve(); });
    });
  }

  // The service worker's scope is "/app" (no slash at the end), so the
  // address /app opens offline as well as /app/ (APP-07). Phones set up
  // before v0.4 have a worker with the old scope "/app/"; it is removed only
  // after the new one is working, so there is never a moment without one.
  function registerWorker() {
    navigator.serviceWorker.register('/app/sw.js', { scope: '/app' }).then(
      function (registration) {
        whenActive(registration).then(function () {
          return navigator.serviceWorker.getRegistrations();
        }).then(function (all) {
          all.forEach(function (other) {
            if (other !== registration && /\/app\/$/.test(other.scope)) other.unregister();
          });
        }).catch(function () {});
      },
      // The wider scope was refused (for example an old copy of the worker
      // file without the header that allows it): use the old scope.
      function () { navigator.serviceWorker.register('/app/sw.js', { scope: '/app/' }).catch(function () {}); }
    );
    // "Ready to work offline" is true once a worker is active: it only
    // becomes active after it has saved every file the app needs.
    navigator.serviceWorker.ready.then(function () {
      state.offlineReady = true;
      refreshSoon();
    }).catch(function () {});
  }

  function init() {
    // Without a service worker and IndexedDB the app cannot work offline.
    if (!('serviceWorker' in navigator) || !window.indexedDB) { showUnsupported(); return; }
    registerWorker();

    document.getElementById('toast-close').addEventListener('click', function () { document.getElementById('toast').hidden = true; });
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
        // Sync every time the app is opened. This is also the check that the
        // signed-in person is the one whose data is on the phone (APP-02).
        if (state.user || state.locked) requestSync();
      })
      .catch(showUnsupported);
  }

  init();
})();
