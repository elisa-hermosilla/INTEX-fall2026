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
  var gps = { watchId: null, best: null, timer: null, pendingEntryId: null, denied: false, onUpdate: null, expired: false };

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

  // "Village, Province" for a project. A project may have no village (v0.7:
  // joining the two by hand printed "null, Guadalcanal"); only the parts
  // that exist are shown.
  function placeName(project) {
    return [project.village, project.province].filter(function (part) { return part !== null && part !== undefined && String(part).trim() !== ''; }).join(', ');
  }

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
        record.href = '#/start/' + p.id;
        record.setAttribute('aria-label', t('home.recordFor', { project: p.name }));
        slot(row, 'title').textContent = p.name;
        slot(row, 'meta').textContent = placeName(p);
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
      slot(root, 'place').textContent = placeName(project);
      slot(root, 'record').href = '#/start/' + project.id;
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
  // `seed` is the best fix an earlier visit to the form already had (it is part of the draft).
  function startGps(onUpdate, seed) {
    stopGps();
    gps.best = seed || null;
    gps.expired = false;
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
    gps.timer = setTimeout(function () { stopGps(); gps.expired = true; }, GPS_WINDOW_MS);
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

  // ---------------------------------------------------------------- form errors (v0.6)
  // No boxed list of problems. One short line at the top of the form (red,
  // with an icon, role="alert"), and on each field with a problem a red
  // border, a red label, aria-invalid, and a very short red message tied to
  // the field with aria-describedby. Focus goes to the first problem. A
  // field's red state clears as soon as the worker changes it, and the top
  // line goes when no problems are left.
  //
  // A problem is { id, long, short, required }: the id of the field, the full
  // sentence (the top line when it is the only problem), the very short
  // message under the field, and whether the field is simply missing.
  function problem(id, long, short, required) { return { id: id, long: long, short: short, required: Boolean(required) }; }

  // `root` holds a [data-slot="formError"] line. `withTitle` also puts
  // "Error:" in front of the browser title, so the tab and a screen reader
  // say so (A11Y-07); the Add Person pop-up has no title of its own.
  function errorUi(root, withTitle) {
    var line = slot(root, 'formError');
    var lineText = slot(root, 'formErrorText');

    function holderOf(node) { return node.closest('[data-error-holder], .field, fieldset') || node.parentNode; }

    function clearField(node) {
      var group = node.type === 'radio' ? Array.prototype.slice.call(root.querySelectorAll('input[type="radio"][name="' + node.name + '"]')) : [node];
      group.forEach(function (n) {
        n.removeAttribute('aria-invalid');
        n.removeAttribute('aria-describedby');
        n.classList.remove('invalid');
      });
      var holder = holderOf(node);
      holder.classList.remove('has-error');
      holder.querySelectorAll('.field-error').forEach(function (m) { m.remove(); });
    }

    function leftover() { return root.querySelector('[aria-invalid="true"]') !== null; }

    function clearAll() {
      root.querySelectorAll('[aria-invalid="true"]').forEach(clearField);
      line.hidden = true;
      if (withTitle) setTitle(root, false);
    }

    // The red state of a field goes as soon as it is changed.
    function onEdit(event) {
      var node = event.target;
      if (!node || !node.getAttribute) return;
      // Any radio of a group clears the group (only its first one is marked).
      if (node.type === 'radio') node = root.querySelector('input[type="radio"][name="' + node.name + '"][aria-invalid="true"]') || node;
      if (node.getAttribute('aria-invalid') !== 'true') return;
      clearField(node);
      if (!leftover()) {
        line.hidden = true;
        if (withTitle) setTitle(root, false);
      }
    }
    root.addEventListener('input', onEdit);
    root.addEventListener('change', onEdit);

    return {
      clear: clearAll,
      // A line with no field behind it (for example "could not save").
      message: function (text) {
        clearAll();
        lineText.textContent = text;
        line.hidden = false;
        if (withTitle) setTitle(root, true);
      },
      show: function (problems) {
        clearAll();
        if (!problems.length) return;
        // Exactly one problem: say it. Otherwise, if every one is a missing
        // field, say that; otherwise point at the red fields.
        lineText.textContent = problems.length === 1 ? problems[0].long
          : problems.every(function (p) { return p.required; }) ? t('err.top.required') : t('err.top.many');
        line.hidden = false;
        var first = null;
        problems.forEach(function (p) {
          var node = root.querySelector('#' + p.id);
          if (!node) return;
          if (!first) first = node;
          node.setAttribute('aria-invalid', 'true');
          node.classList.add('invalid');
          var holder = holderOf(node);
          holder.classList.add('has-error');
          if (!holder.querySelector('.field-error')) {
            var note = el('p', 'field-error', p.short);
            note.id = p.id + '-err';
            holder.appendChild(note);
          }
          node.setAttribute('aria-describedby', p.id + '-err');
        });
        if (withTitle) setTitle(root, true);
        if (first) first.focus();
        else line.scrollIntoView({ block: 'start' });
      },
    };
  }

  // ---------------------------------------------------------------- checks
  // The same rules the server applies (see src/services/entries.js). Both
  // return the problems found; validateDetails also returns the cleaned
  // values ready to save. `box` is the details markup when it is on screen:
  // a number box holding letters reports an empty value, and only the box
  // knows (validity.badInput).
  function validateDetails(d, isChange, box) {
    var problems = [];
    var values = {
      projectId: Number(d.projectId) || null,
      entryType: d.entryType || null,
      entryDate: d.entryDate || '',
      note: (d.note || '').trim(),
      reason: (d.reason || '').trim(),
    };
    var today = localDate(new Date());
    if (!values.projectId) problems.push(problem('f-project', t('err.project'), t('err.short.required'), true));
    if (!values.entryType) problems.push(problem('f-type-visit', t('err.type'), t('err.short.required'), true));
    if (!values.entryDate) problems.push(problem('f-date', t('err.date'), t('err.short.required'), true));
    else if (!/^\d{4}-\d{2}-\d{2}$/.test(values.entryDate) || values.entryDate > today) problems.push(problem('f-date', t('err.date'), t('err.short.date')));
    else if (values.entryDate < MIN_DATE) problems.push(problem('f-date', t('srv.date_early'), t('err.short.date')));
    var rules = TYPE_RULES[values.entryType] || { show: [], required: [] };
    NUMBER_FIELDS.forEach(function (f) {
      var raw = String(d[f] === null || d[f] === undefined ? '' : d[f]).trim();
      var label = t(FIELD_LABEL[f]);
      var id = 'f-' + f;
      values[f] = null;
      if (rules.show.indexOf(f) === -1) return;
      if (raw === '') {
        var input = box && box.querySelector('#' + id);
        if (input && input.validity && input.validity.badInput) problems.push(problem(id, t(DECIMALS[f] ? 'err.number' : 'err.whole', { field: label }), t('err.short.number')));
        else if (rules.required.indexOf(f) !== -1) problems.push(problem(id, f === 'peopleServed' ? t('err.peopleServed') : t('err.required', { field: label }), t('err.short.required'), true));
        return;
      }
      // Plain digits only, like the server: no "1e3", no minus sign.
      var pattern = DECIMALS[f] ? new RegExp('^[0-9]{1,15}(\\.[0-9]{1,' + DECIMALS[f] + '})?$') : /^[0-9]{1,15}$/;
      if (!pattern.test(raw)) problems.push(problem(id, t(DECIMALS[f] === 0 ? 'srv.number_whole' : DECIMALS[f] === 1 ? 'srv.number_tenths' : 'srv.number_cents', { field: label }), t('err.short.number')));
      else if (Number(raw) > LIMITS[f]) problems.push(problem(id, t('srv.number_max', { field: label, max: niceNumber(LIMITS[f]) }), t('err.short.big')));
      else values[f] = Number(raw);
    });
    if (values.entryType === 'visit' && !values.note) problems.push(problem('f-note', t('err.visitNote'), t('err.short.required'), true));
    if (values.entryType === 'story' && !values.note) problems.push(problem('f-note', t('err.story'), t('err.short.required'), true));
    if (Array.from(values.note).length > 5000) problems.push(problem('f-note', t('srv.note_long'), t('err.short.long')));
    if (isChange) {
      if (!values.reason) problems.push(problem('f-reason', t('err.reason'), t('err.short.required'), true));
      else if (Array.from(values.reason).length > 2000) problems.push(problem('f-reason', t('srv.reason_long'), t('err.short.long')));
    }
    return { problems: problems, values: values };
  }

  // Step 2. Names and guardians are checked in the Add Person pop-up; this
  // is the rule the pop-up cannot enforce because the type can change later:
  // in a story everyone named must have agreed (err.storyConsent).
  function validatePeople(d) {
    var problems = [];
    d.people.forEach(function (person, index) {
      var n = index + 1;
      var id = 'pr-' + person.id;
      if (!(person.name || '').trim()) problems.push(problem(id, t('err.personName', { n: n }), t('err.short.required'), true));
      else if (person.isChild && !(person.guardianName || '').trim()) problems.push(problem(id, t('err.guardian', { n: n }), t('err.short.required'), true));
      else if (d.entryType === 'story' && !person.consentAt) problems.push(problem(id, t('err.storyConsent', { n: n }), t('err.short.agree')));
    });
    return problems;
  }

  // Step 3. Every photo needs at least one person, or "No people in this
  // photo" (err.photoWho). Returns the first photo that does not, with its
  // problem, so the screen can show that photo.
  function validatePhotos(d) {
    for (var i = 0; i < d.photos.length; i += 1) {
      var photo = d.photos[i];
      if (!photo.none && photo.people.length === 0) return { index: i, problems: [problem('ph-search', t('err.photoWho', { n: i + 1 }), t('err.short.photoWho'))] };
    }
    if (d.photos.length > MAX_PHOTOS) return { index: 0, problems: [problem('ph-search', t('form.photoMax', { max: MAX_PHOTOS }), t('err.short.long'))] };
    return null;
  }

  // Everything, in step order, for the Save button. Returns the first step
  // with a problem, or null.
  function firstProblem(d) {
    if (validateDetails(d, false, null).problems.length) return { step: 1 };
    if (validatePeople(d).length) return { step: 2 };
    var photoProblem = validatePhotos(d);
    if (photoProblem) return { step: 3, photoIndex: photoProblem.index };
    return null;
  }

  // ---------------------------------------------------------------- details fields
  // Shows and edits the fields of step 1 (and of the change request). The
  // values live in `d` (strings, as typed); every edit calls onChange().
  // Returns { afterShow } which the caller runs once the markup is in the
  // page.
  function bindDetails(box, d, opts) {
    var isChange = opts.isChange;
    var $ = function (id) { return box.querySelector('#' + id); };
    var select = $('f-project');
    var dateInput = $('f-date');
    var changed = opts.onChange || function () {};

    // --- Project list: the worker's own projects first, then every other one.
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
    if (d.projectId && !projectById(d.projectId)) {
      select.appendChild(new Option(t('form.deactivated', { name: d.projectName || '#' + d.projectId }), d.projectId));
    }
    group(t('form.myProjects'), state.projects.filter(function (p) { return p.assigned; }));
    group(t('form.allProjects'), state.projects.filter(function (p) { return !p.assigned; }));
    if (d.projectId) select.value = String(d.projectId);

    // The browser must know the limits before it is given a value. The value
    // is set again by afterShow(), once the box is in the page: the first
    // phone test showed an empty date on Android Chrome, where a date box
    // that is still inside the template's inert copy can ignore its value.
    var today = localDate(new Date());
    dateInput.min = MIN_DATE;
    dateInput.max = today;
    dateInput.value = d.entryDate || '';
    NUMBER_FIELDS.forEach(function (f) { $('f-' + f).max = LIMITS[f]; $('f-' + f).value = d[f] === null || d[f] === undefined ? '' : d[f]; });
    $('f-note').value = d.note || '';
    if (isChange) $('f-reason').value = d.reason || '';
    if (d.entryType) {
      var chosen = box.querySelector('input[name="f-type"][value="' + d.entryType + '"]');
      if (chosen) chosen.checked = true;
    }

    // --- Show the fields that fit the chosen project and entry type.
    function refreshFields() {
      var project = projectById(Number(select.value));
      slot(box, 'pillarLine').hidden = !project;
      if (project) slot(box, 'pillar').textContent = pillarName(project);
      // Business metrics is only offered for a business.
      var businessCard = box.querySelector('[data-type="business_metrics"]');
      var isBusiness = project && project.type === 'business';
      businessCard.hidden = !isBusiness;
      if (!isBusiness && d.entryType === 'business_metrics' && !isChange) {
        d.entryType = null;
        businessCard.querySelector('input').checked = false;
      }
      var rules = TYPE_RULES[d.entryType] || { show: [], required: [] };
      NUMBER_FIELDS.forEach(function (f) {
        box.querySelector('[data-number="' + f + '"]').hidden = rules.show.indexOf(f) === -1;
        // Screen readers are told which fields must be filled in.
        $('f-' + f).setAttribute('aria-required', rules.required.indexOf(f) !== -1 ? 'true' : 'false');
      });
      slot(box, 'peopleServedNote').textContent = '(' + t(rules.required.indexOf('peopleServed') !== -1 ? 'form.required' : 'form.optional') + ')';
      var isStory = d.entryType === 'story';
      var noteRequired = isStory || d.entryType === 'visit';
      slot(box, 'noteLabel').textContent = t(isStory ? 'form.story' : 'form.note');
      slot(box, 'noteNote').textContent = '(' + t(noteRequired ? 'form.required' : 'form.optional') + ')';
      $('f-note').setAttribute('aria-required', noteRequired ? 'true' : 'false');
    }
    select.addEventListener('change', function () { d.projectId = Number(select.value) || null; refreshFields(); changed(); });
    box.querySelectorAll('input[name="f-type"]').forEach(function (radio) {
      radio.addEventListener('change', function () { d.entryType = radio.value; refreshFields(); changed(); });
    });
    dateInput.addEventListener('input', function () { d.entryDate = dateInput.value; changed(); });
    dateInput.addEventListener('change', function () { d.entryDate = dateInput.value; changed(); });
    NUMBER_FIELDS.forEach(function (f) { $('f-' + f).addEventListener('input', function () { d[f] = $('f-' + f).value; changed(); }); });
    $('f-note').addEventListener('input', function () { d.note = $('f-note').value; changed(); });
    $('f-reason').addEventListener('input', function () { d.reason = $('f-reason').value; changed(); });
    refreshFields();

    return {
      afterShow: function () {
        // Set again now that the box is part of the page (see above). A new
        // entry never shows an empty date: it falls back to today.
        if (!d.entryDate && !isChange) d.entryDate = today;
        if (dateInput.value !== (d.entryDate || '')) dateInput.value = d.entryDate || '';
      },
    };
  }

  // ---------------------------------------------------------------- drafts (v0.6)
  // An unfinished entry is kept on the phone, one draft per new entry
  // (key "new") and one per entry being edited (key "edit:<entryId>"). A
  // draft holds the whole form: fields as typed, people, photos with their
  // blobs and thumbnails, who is in each photo, the GPS fix so far, and the
  // step. It is saved on every change, so leaving through the bottom tabs, the
  // back button or closing the app loses nothing.
  //
  // `wiz` is the draft being worked on, plain data only (it is saved as it
  // is). It stays in memory while the worker moves between steps and
  // screens; opening Record again after a reload reads it from the database.
  // SEC-11: a draft belongs to `ownerId` and is never opened for anyone else.
  var wiz = null;
  var draftUi = { timer: null, chain: Promise.resolve(), photoIndex: 0, revalidate: false };

  function draftKeyOf(mode, entryId) { return mode === 'new' ? 'new' : 'edit:' + entryId; }

  function blankDraft(mode, entryId) {
    var assigned = state.projects.filter(function (p) { return p.assigned; });
    return {
      key: draftKeyOf(mode, entryId),
      mode: mode,
      entryId: mode === 'new' ? SRCA.uuid() : entryId,
      ownerId: state.user.id,
      step: mode === 'edit' ? 4 : 1,
      touched: false,
      projectId: assigned.length === 1 ? assigned[0].id : null,
      projectName: '',
      entryType: null,
      entryDate: localDate(new Date()),
      peopleServed: '', employees: '', hours: '', monthlyRevenue: '',
      note: '',
      people: [],
      photos: [],
      gps: null,
      savedPosition: null,
      reading: false,
      updatedAt: null,
    };
  }

  function draftFromEntry(entry, photos) {
    var d = blankDraft('edit', entry.id);
    d.projectId = entry.projectId;
    d.projectName = entry.projectName || '';
    d.entryType = entry.entryType;
    d.entryDate = entry.entryDate;
    NUMBER_FIELDS.forEach(function (f) { d[f] = entry[f] === null || entry[f] === undefined ? '' : String(entry[f]); });
    d.note = entry.note || '';
    d.people = JSON.parse(JSON.stringify(entry.people || []));
    d.savedPosition = entry.latitude !== null && entry.latitude !== undefined ? { latitude: entry.latitude, longitude: entry.longitude } : null;
    d.photos = photos;
    return d;
  }

  // Resolves with the draft for this address, or null when the worker was
  // sent elsewhere (the entry is gone or has uploaded).
  function loadDraft(mode, entryId) {
    var key = draftKeyOf(mode, entryId);
    if (wiz && wiz.key === key && wiz.ownerId === state.user.id) return Promise.resolve(wiz);
    wiz = null;
    draftUi.photoIndex = 0;
    return db.get('drafts', key).then(function (stored) {
      // Someone else's draft is never opened (and is overwritten by the
      // next save under this key). sync.js removes it when the phone changes
      // hands, so this is the second guard.
      var mine = stored && stored.ownerId === state.user.id ? stored : null;
      if (mode === 'new') {
        wiz = mine || blankDraft('new');
        return normalize(wiz);
      }
      return db.get('entries', entryId).then(function (entry) {
        if (!entry) { if (mine) db.del('drafts', key); location.replace('#/entries'); return null; }
        // An uploaded entry is locked: it can only be changed through a request.
        if (entry.state === 'sent') { if (mine) db.del('drafts', key); location.replace('#/entry/' + entryId); return null; }
        if (mine) { wiz = mine; return normalize(wiz); }
        return Promise.all([db.byIndex('photos', 'entryId', entry.id), db.byIndex('thumbs', 'entryId', entry.id)]).then(function (r) {
          var thumbs = {};
          r[1].forEach(function (th) { thumbs[th.id] = th.blob; });
          wiz = draftFromEntry(entry, r[0].map(function (p) { return { id: p.id, blob: p.blob, thumb: thumbs[p.id] || p.blob, people: p.people || [], none: Boolean(p.none) }; }));
          return normalize(wiz);
        });
      });
    });
  }

  // A draft written by this code always has every field; this also protects
  // against a half-written one. A new entry never has an empty date.
  function normalize(d) {
    if (!Array.isArray(d.people)) d.people = [];
    if (!Array.isArray(d.photos)) d.photos = [];
    d.photos.forEach(function (p) { if (!Array.isArray(p.people)) p.people = []; p.none = Boolean(p.none); if (!p.thumb) p.thumb = p.blob; });
    if (d.mode === 'new' && !d.entryDate) d.entryDate = localDate(new Date());
    return d;
  }

  function writeDraft() {
    var d = wiz;
    if (!d) return Promise.resolve();
    d.updatedAt = new Date().toISOString();
    // The stored copy never holds an empty date for a new entry.
    var copy = Object.assign({}, d);
    if (d.mode === 'new' && !copy.entryDate) copy.entryDate = localDate(new Date());
    // Saves run one after another so an older save can never land after a newer one.
    draftUi.chain = draftUi.chain.then(function () { return db.put('drafts', copy); }).then(
      function () { paintDraftHint(true); },
      function () { paintDraftHint(false); }
    );
    return draftUi.chain;
  }

  function paintDraftHint(ok) {
    var hint = slot(screen, 'draftHint');
    if (hint) hint.textContent = t(ok ? 'draft.saved' : 'draft.failed');
  }

  // Typing is saved about 400 ms after the last key; everything else at once.
  function touchDraft(immediate) {
    if (!wiz) return Promise.resolve();
    wiz.touched = true;
    clearTimeout(draftUi.timer);
    if (immediate) return writeDraft();
    draftUi.timer = setTimeout(writeDraft, 400);
    return Promise.resolve();
  }

  // Saves a waiting (typed but not yet written) change at once. Called
  // before the worker leaves a step.
  function flushDraft() {
    if (draftUi.timer) { clearTimeout(draftUi.timer); draftUi.timer = null; return writeDraft(); }
    return Promise.resolve();
  }

  // Forgets the draft: in memory and on the phone.
  function dropDraft() {
    clearTimeout(draftUi.timer);
    draftUi.timer = null;
    var key = wiz ? wiz.key : null;
    wiz = null;
    return key ? draftUi.chain.then(function () { return db.del('drafts', key); }) : Promise.resolve();
  }

  // ---------------------------------------------------------------- the steps
  var STEP_COUNT = 4;

  function wizBase(d) { return d.mode === 'new' ? '#/new/' : '#/edit/' + d.entryId + '/'; }

  // The step before/after this one. Step 3 is skipped when there are no photos.
  function stepAfter(d, step) { return step === 2 && !d.photos.length ? 4 : step + 1; }
  function stepBefore(d, step) { return step === 4 && !d.photos.length ? 2 : step - 1; }

  function goStep(step) {
    flushDraft().then(function () { location.hash = wizBase(wiz) + step; });
  }

  // "New entry for this project" (#/start/<id>): puts the project on the new
  // entry and opens step 1. It starts a fresh entry only when there is none
  // under way. An entry the worker has already started is kept and opened as
  // it is, even for another project: nothing they typed is replaced.
  function startEntry(id) {
    return loadDraft('new').then(function (d) {
      if (!d.touched) {
        var p = projectById(Number(id));
        if (p) d.projectId = p.id;
        d.step = 1;
      }
      location.replace('#/new/' + (d.touched ? d.step : 1));
    });
  }

  function showWizard(mode, id, stepText) {
    return loadDraft(mode, id).then(function (d) {
      if (!d) return null;
      var step = /^[1-4]$/.test(stepText || '') ? Number(stepText) : 0;
      // "#/new" alone goes to the step the draft was left on; "#/edit/<id>"
      // alone opens on Review.
      if (!step) { location.replace(wizBase(d) + (mode === 'edit' ? 4 : d.step || 1)); return null; }
      if (step === 3 && !d.photos.length) { location.replace(wizBase(d) + 4); return null; }
      d.step = step;
      if (d.touched) touchDraft(false);
      renderStep(d, step);
      return null;
    });
  }

  function renderStep(d, step) {
    var root = clone('tpl-wizard');
    var mode = d.mode;
    var errors = errorUi(root, true);
    var body = slot(root, 'body');
    slot(root, 'title').textContent = t(mode === 'edit' ? 'form.editTitle' : 'form.newTitle');
    slot(root, 'stepText').textContent = t('step.indicator', { n: step, name: t('step.' + step) });
    root.querySelectorAll('.step-bar li').forEach(function (li, i) { if (i < step) li.className = 'done'; });
    if (d.updatedAt && d.touched) slot(root, 'draftHint').textContent = t('draft.saved');

    // Cancel is on every step.
    slot(root, 'cancel').addEventListener('click', function () {
      if (!window.confirm(t(mode === 'edit' ? 'form.discardEditConfirm' : 'form.discardConfirm'))) return;
      stopGps();
      dropDraft().then(function () { location.hash = mode === 'edit' ? '#/entry/' + d.entryId : '#/home'; });
    });

    var prev = slot(root, 'prev');
    var next = slot(root, 'next');
    var saveButton = slot(root, 'save');
    prev.hidden = step === 1;
    slot(root, 'nav').classList.toggle('step-nav-single', step === 1);
    slot(root, 'nav').classList.toggle('step-nav-stack', step === STEP_COUNT);
    prev.addEventListener('click', function () { goStep(stepBefore(d, step)); });
    if (step === STEP_COUNT) {
      next.hidden = true;
      saveButton.hidden = false;
      slot(root, 'saveText').textContent = t('form.save');
    }

    var after = function () {};
    var check = function () { return []; };
    if (step === 1) {
      var details = clone('tpl-details');
      body.appendChild(details);
      var bound = bindDetails(details, d, { isChange: false, onChange: function () { touchDraft(false); } });
      var photoUi = wirePhotos(details, d);
      var gpsUi = wireGps(details, d);
      check = function () { return validateDetails(d, false, details).problems; };
      after = function () { bound.afterShow(); gpsUi.start(); photoUi.render(); };
    } else if (step === 2) {
      var people = buildPeopleStep(root, body, d);
      check = function () { return validatePeople(d); };
      after = people.afterShow;
    } else if (step === 3) {
      var who = buildPhotoStep(root, body, d, errors);
      check = who.check;
      after = who.afterShow;
    } else {
      // Built after the screen is on the page: showing a screen revokes the
      // photo addresses made before it, which would leave the thumbnails blank.
      after = function () { buildReview(body, d); };
    }
    // The location is read on every step, not only the one that shows it.
    if (step !== 1) {
      var firstAfter = after;
      after = function () { firstAfter(); ensureGps(d, null); };
    }

    slot(root, 'form').addEventListener('submit', function (event) {
      event.preventDefault();
      if (step === STEP_COUNT) { doSave(d, root, saveButton, errors); return; }
      var problems = check();
      if (problems.length) { errors.show(problems); return; }
      goStep(stepAfter(d, step));
    });

    show(root, 'form');
    after();
    // Arrived from Save with something wrong on this step: show it.
    if (draftUi.revalidate) {
      draftUi.revalidate = false;
      errors.show(check());
    }
  }

  // ---------------------------------------------------------------- step 1: location and photos
  function wireGps(box, d) {
    var gpsBox = slot(box, 'gps');
    function paint() {
      if (!gpsBox.isConnected) return;
      var position = gps.best || d.gps || d.savedPosition;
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
    gpsBox.hidden = false;
    return { start: function () { ensureGps(d, paint); paint(); } };
  }

  // The location is read from the moment the worker is on any step of the
  // form, not only on step 1, and the best fix so far is part of the draft.
  function ensureGps(d, paint) {
    var onUpdate = function () {
      if (gps.best && (!d.gps || gps.best.accuracy <= d.gps.accuracy)) { d.gps = gps.best; if (d.touched) touchDraft(false); }
      if (paint) paint();
    };
    if (gps.watchId !== null) { gps.onUpdate = onUpdate; return; }
    // After the two minutes are up, moving between steps must not start another watch.
    if (!gps.expired) startGps(onUpdate, d.gps);
  }

  function wirePhotos(box, d) {
    var list = slot(box, 'photos');
    function render() {
      if (!list.isConnected) return;
      list.replaceChildren();
      d.photos.forEach(function (photo, index) {
        var n = index + 1;
        var li = el('li', 'thumb-tile');
        var image = el('img');
        image.src = objectUrl(photo.thumb);
        image.alt = t('form.photoAlt', { n: n });
        image.width = 88;
        image.height = 88;
        li.appendChild(image);
        var remove = button('icon-btn thumb-remove', '', function () {
          d.photos.splice(index, 1);
          touchDraft(true);
          render();
          // The keyboard focus would be lost with the tile: put it on the add buttons.
          box.querySelector('label[for="f-photos"]').focus();
        });
        remove.setAttribute('aria-label', t('form.removePhoto', { n: n }));
        remove.innerHTML = '<svg class="icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" focusable="false"><path d="M6 6l12 12M18 6L6 18"/></svg>';
        li.appendChild(remove);
        list.appendChild(li);
      });
      // At most MAX_PHOTOS photos per entry, the same limit as the server
      // (SEC-02). At the limit the buttons go away and a line says why.
      var full = d.photos.length >= MAX_PHOTOS;
      slot(box, 'photoAdd').hidden = full;
      box.querySelector('#f-photos').disabled = full;
      box.querySelector('#f-photo-take').disabled = full;
      slot(box, 'photoFull').hidden = !full;
      slot(box, 'photoFull').textContent = t('form.photoMax', { max: MAX_PHOTOS });
    }
    // "Take Photo" (camera) and "Choose Photos" (gallery, several at once)
    // are two inputs feeding the same list, so the same limits apply to both:
    // MAX_PHOTOS, the image types and the size check inside compressPhoto.
    function addPhotos(event) {
      var files = Array.prototype.slice.call(event.target.files || []);
      event.target.value = '';
      var room = MAX_PHOTOS - d.photos.length;
      if (files.length > room) {
        // Take the first ones that fit and say plainly that the rest were left out.
        toast(t('form.photoMax', { max: MAX_PHOTOS }), true);
        files = files.slice(0, Math.max(room, 0));
      }
      files.reduce(function (chain, file) {
        return chain.then(function () {
          return compressPhoto(file).then(function (photo) {
            if (d.photos.length < MAX_PHOTOS) d.photos.push(photo);
            touchDraft(true);
            render();
          }, function () { toast(t('err.photo'), true); });
        });
      }, Promise.resolve());
    }
    box.querySelector('#f-photos').addEventListener('change', addPhotos);
    box.querySelector('#f-photo-take').addEventListener('change', addPhotos);
    return { render: render };
  }

  // ---------------------------------------------------------------- step 2: people and consent
  function personRowLabel(person, index) { return person.name || t('form.personTitle', { n: index + 1 }); }

  function buildPeopleStep(root, body, d) {
    var box = clone('tpl-step2');
    body.appendChild(box);
    var statement = slot(box, 'statement');
    var reading = slot(box, 'reading');
    var list = slot(box, 'people');
    var addButton = slot(box, 'addPerson');

    // Adult statement, or the child's version when reading to a guardian.
    function paintStatement() {
      reading.checked = Boolean(d.reading);
      statement.textContent = t(d.reading ? 'form.consentStatementGuardian' : 'form.consentStatement');
    }
    reading.addEventListener('change', function () { d.reading = reading.checked; paintStatement(); touchDraft(true); });
    paintStatement();

    function renderList() {
      list.replaceChildren();
      d.people.forEach(function (person, index) {
        var li = el('li', 'person-row');
        li.setAttribute('data-error-holder', '');
        var nameButton = button('person-name', '', function () { openDialog(person); });
        nameButton.appendChild(el('span', 'person-text', personRowLabel(person, index)));
        if (person.isChild) nameButton.appendChild(el('span', 'tag', t('form.childTag')));
        li.appendChild(nameButton);
        // A large check (agreed) or X (said no). The shapes differ, so it is
        // never color alone. Tapping it changes the answer and records the
        // time of agreement, as the old check box did.
        // Only this button is redrawn when it is tapped, so the other rows
        // keep their red marks (if any) and the focus stays where it is.
        var toggle = button('consent-toggle', '', function () {
          person.consentAt = person.consentAt ? null : new Date().toISOString();
          touchDraft(true);
          paintToggle();
          // Tells the error code this field changed (it clears its red state).
          toggle.dispatchEvent(new Event('change', { bubbles: true }));
        });
        function paintToggle() {
          var agreed = Boolean(person.consentAt);
          toggle.className = 'consent-toggle ' + (agreed ? 'is-agreed' : 'is-no');
          toggle.setAttribute('aria-label', t(agreed ? 'form.agreedState' : 'form.saidNoState', { name: personRowLabel(person, index) }));
          toggle.innerHTML = agreed
            ? '<svg class="icon" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>'
            : '<svg class="icon" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" aria-hidden="true" focusable="false"><path d="M6 6l12 12M18 6L6 18"/></svg>';
        }
        toggle.id = 'pr-' + person.id;
        paintToggle();
        li.appendChild(toggle);
        list.appendChild(li);
      });
      slot(box, 'peopleEmpty').hidden = d.people.length > 0;
      // The server takes at most MAX_PEOPLE people with one entry.
      addButton.disabled = d.people.length >= MAX_PEOPLE;
    }

    // The Add Person / Edit Person pop-up. Saving puts the person in the list.
    function openDialog(existing) {
      var dialog = clone('tpl-person-dialog');
      root.appendChild(dialog);
      var form = slot(dialog, 'form');
      var errors = errorUi(dialog, false);
      var nameInput = dialog.querySelector('#pd-name');
      var childInput = dialog.querySelector('#pd-child');
      var guardianInput = dialog.querySelector('#pd-guardian');
      var agreedInput = dialog.querySelector('#pd-agreed');
      var index = existing ? d.people.indexOf(existing) : d.people.length;
      slot(dialog, 'title').textContent = t(existing ? 'form.personEdit' : 'form.personAdd');
      // "Agreed" starts OFF for a new person: the worker turns it on after
      // reading the statement and hearing yes. A person who said no is one
      // whose switch is off (consentAt empty).
      nameInput.value = existing ? existing.name || '' : '';
      childInput.checked = existing ? Boolean(existing.isChild) : false;
      guardianInput.value = existing ? existing.guardianName || '' : '';
      agreedInput.checked = existing ? Boolean(existing.consentAt) : false;
      function paintGuardian() { slot(dialog, 'guardianField').hidden = !childInput.checked; }
      childInput.addEventListener('change', paintGuardian);
      paintGuardian();
      if (existing) slot(dialog, 'remove').hidden = false;

      function close() {
        if (dialog.close) dialog.close(); else dialog.removeAttribute('open');
        dialog.remove();
        // The browser puts focus back on the button that opened the pop-up,
        // but not when the list was redrawn in the meantime.
        addButton.focus();
      }
      slot(dialog, 'close').addEventListener('click', close);
      dialog.addEventListener('cancel', function (event) { event.preventDefault(); close(); }); // Escape
      slot(dialog, 'remove').addEventListener('click', function () {
        if (!existing) return;
        d.people.splice(d.people.indexOf(existing), 1);
        d.photos.forEach(function (p) { p.people = p.people.filter(function (pid) { return pid !== existing.id; }); });
        touchDraft(true);
        renderList();
        close();
      });
      form.addEventListener('submit', function (event) {
        event.preventDefault();
        var n = index + 1;
        var name = nameInput.value.trim();
        var guardianName = guardianInput.value.trim();
        var problems = [];
        if (!name) problems.push(problem('pd-name', t('err.personName', { n: n }), t('err.short.required'), true));
        if (childInput.checked && !guardianName) problems.push(problem('pd-guardian', t('err.guardian', { n: n }), t('err.short.required'), true));
        if (problems.length) { errors.show(problems); return; }
        var person = existing || { id: SRCA.uuid() };
        person.name = name;
        person.isChild = childInput.checked;
        person.guardianName = childInput.checked ? guardianName : '';
        // Turning Agreed on records the time; turning it off clears it. An
        // answer that did not change keeps its original time.
        if (agreedInput.checked) person.consentAt = person.consentAt || new Date().toISOString();
        else person.consentAt = null;
        if (!existing) d.people.push(person);
        touchDraft(true);
        renderList();
        close();
      });
      if (dialog.showModal) dialog.showModal(); else dialog.setAttribute('open', '');
      nameInput.focus();
    }
    addButton.addEventListener('click', function () {
      if (d.people.length >= MAX_PEOPLE) return;
      openDialog(null);
    });

    return {
      afterShow: function () { renderList(); },
    };
  }

  // ---------------------------------------------------------------- step 3: who is in each photo
  function buildPhotoStep(root, body, d, errors) {
    var box = clone('tpl-step3');
    body.appendChild(box);
    var search = box.querySelector('#ph-search');
    var none = box.querySelector('#ph-none');
    var chips = slot(box, 'chips');
    var suggest = slot(box, 'suggest');
    slot(box, 'addInStep2').href = wizBase(d) + '2';

    function current() {
      if (draftUi.photoIndex >= d.photos.length) draftUi.photoIndex = d.photos.length - 1;
      if (draftUi.photoIndex < 0) draftUi.photoIndex = 0;
      return d.photos[draftUi.photoIndex];
    }
    function personName(person) { return personRowLabel(person, d.people.indexOf(person)); }

    // Adding or taking off a person must not change whether the search box
    // is active (v0.7). Before, both moved the cursor into the search box,
    // which opens the on-screen keyboard on a phone after every tap.
    //   - A tap does not move the focus at all (holdFocus), so the box stays
    //     active if it was and stays inactive if it was not.
    //   - Someone using the keyboard had the focus on the button that has now
    //     gone; it moves to the button that took its place (focusNear), never
    //     to the search box.
    function holdFocus(control) {
      control.addEventListener('mousedown', function (event) { event.preventDefault(); });
    }
    function focusNear(list, index) {
      var buttons = list.querySelectorAll('button');
      var next = buttons[Math.min(index, buttons.length - 1)] || chips.querySelector('button') || suggest.querySelector('button');
      if (next) next.focus();
    }

    function paint(keepSearch) {
      var photo = current();
      var n = draftUi.photoIndex + 1;
      slot(box, 'count').textContent = t('form.photoOf', { n: n, total: d.photos.length });
      var image = slot(box, 'image');
      image.src = objectUrl(photo.blob);
      image.alt = t('form.photoAlt', { n: n });
      slot(box, 'prevPhoto').disabled = draftUi.photoIndex === 0;
      slot(box, 'nextPhoto').disabled = draftUi.photoIndex >= d.photos.length - 1;
      none.checked = photo.none;
      if (!keepSearch) search.value = '';

      // Chips: the people in this photo, each with its check or X and a button to take it off.
      chips.replaceChildren();
      var someoneSaidNo = false;
      photo.people.forEach(function (pid) {
        var person = d.people.filter(function (p) { return p.id === pid; })[0];
        if (!person) return;
        if (!person.consentAt) someoneSaidNo = true;
        var chip = el('li', 'chip');
        chip.appendChild(el('span', 'chip-mark ' + (person.consentAt ? 'is-agreed' : 'is-no'), person.consentAt ? '✓' : '✗'));
        chip.lastChild.setAttribute('aria-hidden', 'true');
        chip.appendChild(el('span', 'chip-name', personName(person)));
        chip.appendChild(el('span', 'visually-hidden', ', ' + t(person.consentAt ? 'form.chipAgreed' : 'form.chipSaidNo')));
        var remove = button('chip-remove', '', function () {
          var hadFocus = document.activeElement === remove;
          var index = Array.prototype.indexOf.call(chips.querySelectorAll('button'), remove);
          photo.people = photo.people.filter(function (x) { return x !== pid; });
          touchDraft(true);
          paint(true);
          if (hadFocus) focusNear(chips, index);
        });
        holdFocus(remove);
        remove.setAttribute('aria-label', t('form.removeFromPhoto', { name: personName(person) }));
        remove.innerHTML = '<svg class="icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" aria-hidden="true" focusable="false"><path d="M6 6l12 12M18 6L6 18"/></svg>';
        chip.appendChild(remove);
        chips.appendChild(chip);
      });
      // A photo of someone who said no is never published; saving is not blocked.
      slot(box, 'noConsent').hidden = !someoneSaidNo;
      paintSuggestions();
    }

    // Suggestions: people from step 2 who are not yet in this photo and
    // match what is typed. Only people on the step 2 list can be added.
    function paintSuggestions() {
      var photo = current();
      var q = search.value.trim().toLowerCase();
      var open = d.people.filter(function (p) { return photo.people.indexOf(p.id) === -1; });
      var matches = open.filter(function (p) { return !q || (p.name || '').toLowerCase().indexOf(q) !== -1; });
      suggest.replaceChildren();
      matches.forEach(function (person) {
        var item = el('li');
        var pick = button('btn btn-outline suggest-item', personName(person), function () {
          var hadFocus = document.activeElement === pick;
          var index = Array.prototype.indexOf.call(suggest.querySelectorAll('button'), pick);
          addPerson(person);
          if (hadFocus) focusNear(suggest, index);
        });
        holdFocus(pick);
        item.appendChild(pick);
        suggest.appendChild(item);
      });
      var note = slot(box, 'suggestNote');
      if (!d.people.length) note.textContent = t('form.photoNoPeople');
      else if (!open.length) note.textContent = t('form.photoAllAdded');
      else if (!matches.length) note.textContent = t('form.photoNoMatch');
      else note.textContent = '';
    }

    // Buttons do not fire input events, so tell the error code the answer changed.
    function answered() { search.dispatchEvent(new Event('input', { bubbles: true })); }

    function addPerson(person) {
      var photo = current();
      if (photo.people.indexOf(person.id) === -1) photo.people.push(person.id);
      photo.none = false;
      touchDraft(true);
      search.value = '';
      paint();
      answered();
    }

    search.addEventListener('input', paintSuggestions);

    // On a phone the on-screen keyboard covers the lower half of the screen,
    // and with it the names to pick from (v0.7). When the search box is
    // tapped, the page scrolls so the box sits just under the app's top bar,
    // which leaves the first names visible above the keyboard.
    //   - Only on touch screens: on a computer nothing covers the page, and a
    //     page that jumps when a box is clicked is a nuisance.
    //   - The keyboard takes a moment to open, and it does not always change
    //     the page's size, so the scroll is done at once, again when the
    //     visible area changes (the keyboard arriving), and once more shortly
    //     after for phones that report nothing.
    //   - While the box is active the page gets extra room at the bottom
    //     (the kbd-room class), or a short page could not scroll that far.
    var touchScreen = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
    var searchField = search.closest('.field') || search;
    function showSearch() {
      if (document.activeElement !== search) return;
      // The top bar is sticky; html's scroll-padding-top keeps the box clear of it.
      searchField.scrollIntoView({ block: 'start', behavior: 'smooth' });
    }
    function onViewportChange() {
      // This screen has been replaced: stop listening.
      if (!search.isConnected) { window.visualViewport.removeEventListener('resize', onViewportChange); return; }
      showSearch();
    }
    if (touchScreen) {
      search.addEventListener('focus', function () {
        document.body.classList.add('kbd-room');
        showSearch();
        setTimeout(showSearch, 400);
      });
      search.addEventListener('blur', function () { document.body.classList.remove('kbd-room'); });
      if (window.visualViewport) window.visualViewport.addEventListener('resize', onViewportChange);
    }
    // Enter picks the first match instead of submitting the form (that would be Next).
    search.addEventListener('keydown', function (event) {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      var first = suggest.querySelector('button');
      if (first) first.click();
    });
    none.addEventListener('change', function () {
      var photo = current();
      photo.none = none.checked;
      if (none.checked) photo.people = [];
      touchDraft(true);
      paint(true);
      answered();
    });
    slot(box, 'prevPhoto').addEventListener('click', function () { draftUi.photoIndex -= 1; paint(); });
    slot(box, 'nextPhoto').addEventListener('click', function () { draftUi.photoIndex += 1; paint(); });

    return {
      afterShow: function () { paint(); },
      // Next: every photo needs someone, or "No people". Shows the first one that does not.
      check: function () {
        var found = validatePhotos(d);
        if (!found) return [];
        draftUi.photoIndex = found.index;
        paint();
        return found.problems;
      },
    };
  }

  // ---------------------------------------------------------------- step 4: review
  function markIcon(agreed) {
    var mark = el('span', 'chip-mark ' + (agreed ? 'is-agreed' : 'is-no'), agreed ? '✓' : '✗');
    mark.setAttribute('aria-hidden', 'true');
    return mark;
  }

  function buildReview(body, d) {
    var box = clone('tpl-step4');
    body.appendChild(box);
    var base = wizBase(d);
    slot(box, 'editDetails').href = base + '1';
    slot(box, 'editPhotos').href = base + (d.photos.length ? 3 : 1);
    slot(box, 'editPeople').href = base + '2';
    ['editDetails', 'editPhotos', 'editPeople'].forEach(function (name, i) {
      var label = t(['review.details', 'review.photos', 'review.people'][i]);
      slot(box, name).setAttribute('aria-label', t('review.editSection', { section: label }));
    });

    var facts = slot(box, 'facts');
    function fact(label, value) {
      if (value === null || value === undefined || value === '') return;
      var row = el('div');
      row.appendChild(el('dt', '', label));
      row.appendChild(el('dd', '', String(value)));
      facts.appendChild(row);
    }
    var project = projectById(d.projectId);
    var values = validateDetails(d, false, null).values;
    var number = function (value) { return value === null || value === undefined ? null : niceNumber(value); };
    fact(t('form.project'), project ? project.name : d.projectName || '');
    fact(t('form.type'), d.entryType ? t('type.' + d.entryType) : '');
    fact(t('form.date'), niceDate(d.entryDate));
    fact(t('form.peopleServed'), number(values.peopleServed));
    fact(t('form.employees'), number(values.employees));
    fact(t('form.hours'), number(values.hours));
    fact(t('form.revenue'), number(values.monthlyRevenue));
    fact(t(d.entryType === 'story' ? 'form.story' : 'form.note'), values.note);
    var position = gps.best || d.gps || d.savedPosition;
    fact(t('detail.location'), position ? Number(position.latitude).toFixed(4) + ', ' + Number(position.longitude).toFixed(4) : t('detail.noGps'));

    function nameLine(person) {
      var line = el('span', 'review-person');
      line.appendChild(markIcon(Boolean(person.consentAt)));
      line.appendChild(el('span', '', personRowLabel(person, d.people.indexOf(person))));
      line.appendChild(el('span', 'visually-hidden', ', ' + t(person.consentAt ? 'form.chipAgreed' : 'form.chipSaidNo')));
      return line;
    }

    var inPhoto = {};
    var photoList = slot(box, 'photos');
    d.photos.forEach(function (photo, index) {
      var li = el('li', 'review-photo');
      var image = el('img');
      image.src = objectUrl(photo.thumb);
      image.alt = t('form.photoAlt', { n: index + 1 });
      image.width = 64;
      image.height = 64;
      li.appendChild(image);
      var text = el('div', 'review-photo-text');
      text.appendChild(el('strong', '', t('form.photoAlt', { n: index + 1 })));
      var names = el('div', 'review-names');
      photo.people.forEach(function (pid) {
        var person = d.people.filter(function (p) { return p.id === pid; })[0];
        if (!person) return;
        inPhoto[pid] = true;
        names.appendChild(nameLine(person));
      });
      if (photo.none) names.appendChild(el('span', 'hint', t('form.noPeople')));
      text.appendChild(names);
      li.appendChild(text);
      photoList.appendChild(li);
    });
    slot(box, 'photosEmpty').hidden = d.photos.length > 0;

    // People from step 2 who are in no photo (for example the people in a story).
    var others = d.people.filter(function (p) { return !inPhoto[p.id]; });
    var othersList = slot(box, 'others');
    others.forEach(function (person) { var li = el('li'); li.appendChild(nameLine(person)); othersList.appendChild(li); });
    slot(box, 'othersEmpty').hidden = others.length > 0 ? true : false;
    slot(box, 'othersEmpty').textContent = t(d.people.length ? 'review.allInPhoto' : 'review.noPeopleAdded');
  }

  // ---------------------------------------------------------------- save
  function doSave(d, root, saveButton, errors) {
    // Check every step, not only the one on screen: the address of any step
    // can be opened directly. Go to the first step with a problem and show it.
    var bad = firstProblem(d);
    if (bad) {
      draftUi.revalidate = true;
      if (bad.photoIndex !== undefined) draftUi.photoIndex = bad.photoIndex;
      goStep(bad.step);
      return;
    }
    var values = validateDetails(d, false, null).values;
    var form = { id: d.entryId, people: d.people, photos: d.photos };
    saveButton.disabled = true; // no accidental second save
    clearTimeout(draftUi.timer);
    draftUi.timer = null;
    // A draft write still on its way must land before the draft is deleted.
    var existing = draftUi.chain.then(function () { return d.mode === 'edit' ? db.get('entries', d.entryId) : null; });
    existing.then(function (entry) {
      return saveEntry(d.mode, form, entry, values, d.gps || d.savedPosition, d.key);
    }).then(
      function (saved) {
        if (saved === false) { saveButton.disabled = false; return null; }
        // The entry is saved: its draft goes (inside the same transaction when
        // it could, see saveEntry), and so does the copy in memory.
        wiz = null;
        if (saved && saved.uploaded) {
          // APP-01: the entry uploaded while this form was open. What
          // happened to the edit is said by the "converted" message (see
          // onSyncMessage); it is never called "saved".
          stopGps();
          location.hash = '#/entry/' + d.entryId;
          requestSync();
          return null;
        }
        toast(t('form.saved'));
        location.hash = '#/home';
        requestSync();
        return null;
      },
      function () {
        saveButton.disabled = false;
        errors.message(t('err.storage'));
      }
    );
  }

  // ---------------------------------------------------------------- change request (one page)
  // 'change': a change request for an uploaded entry; with requestId, a
  // request the server refused, to edit and resend. It has no people and no
  // photos, so it stays one page (it only uses the new error style).
  function showChangeForm(id, requestId) {
    return db.get('entries', id).then(function (existing) {
      if (!existing) { location.hash = '#/entries'; return null; }
      var load = requestId ? db.get('requests', requestId) : Promise.resolve(null);
      return load.then(function (request) {
        // Only a request that has not been accepted by the server can be edited.
        if (!(request && request.entryId === existing.id && request.state !== 'sent')) request = null;
        var start = request || existing;
        var d = {
          projectId: start.projectId,
          projectName: existing.projectName || '',
          entryType: existing.entryType,
          entryDate: start.entryDate,
          note: start.note || '',
          reason: request ? request.reason || '' : '',
        };
        NUMBER_FIELDS.forEach(function (f) { d[f] = start[f] === null || start[f] === undefined ? '' : String(start[f]); });

        var root = clone('tpl-form');
        var errors = errorUi(root, true);
        slot(root, 'title').textContent = t('form.changeTitle');
        slot(root, 'saveText').textContent = t('form.sendChange');
        slot(root, 'back').href = '#/entry/' + existing.id;
        slot(root, 'intro').hidden = false;
        slot(root, 'intro').textContent = t('form.changeIntro');
        var details = clone('tpl-details');
        slot(root, 'body').appendChild(details);
        slot(details, 'reasonField').hidden = false;
        slot(details, 'photoSection').hidden = true;
        slot(details, 'typeField').hidden = true;
        slot(details, 'typeLine').hidden = false;
        slot(details, 'typeText').textContent = t('type.' + existing.entryType);
        var bound = bindDetails(details, d, { isChange: true });

        slot(root, 'form').addEventListener('submit', function (event) {
          event.preventDefault();
          var result = validateDetails(d, true, details);
          if (result.problems.length) { errors.show(result.problems); return; }
          var saveButton = slot(root, 'save');
          saveButton.disabled = true; // no accidental second save
          sync.queueRequest(existing, result.values, result.values.reason, request ? request.id : null).then(
            function () {
              toast(t('form.changeSaved'));
              location.hash = '#/entry/' + existing.id;
              requestSync();
            },
            function () { saveButton.disabled = false; errors.message(t('err.storage')); }
          );
        });
        show(root, 'form');
        bound.afterShow();
        return null;
      });
    });
  }

  // draftKey: the draft of this entry, deleted in the same transaction that saves
  // the entry, so there is never a saved entry whose draft would reopen it.
  function saveEntry(mode, form, existing, values, savedPosition, draftKey) {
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
      return db.transact(['entries', 'photos', 'thumbs', 'outbox', 'drafts'], function (store) {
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
          if (draftKey) store('drafts').delete(draftKey);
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
          return saveAfterUpload(form, uploaded, entry).then(function (result) {
            return (draftKey ? db.del('drafts', draftKey) : Promise.resolve()).then(function () { return result; });
          });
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
      if (state.view === 'form' || /^#\/(new|start|edit|change)(\/|$)/.test(location.hash)) return;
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
    // Nobody is signed in here (or the phone is locked): no draft is open.
    if (state.locked || !state.user) wiz = null;
    if (state.locked) { showLocked(); return; }
    if (!state.user) { showSetup(); return; }
    var parts = location.hash.replace(/^#\/?/, '').split('/');
    var name = parts[0] || 'home';
    var id = parts[1] || '';
    var inWizard = name === 'new' || name === 'edit' || name === 'start';
    // Leaving the form: save a change still waiting to be written, and let a
    // later visit read the location again.
    if (!inWizard && wiz) flushDraft();
    if (!inWizard && state.view === 'form' && !gps.pendingEntryId) { stopGps(); gps.expired = false; }
    // "Ready to work offline" stays on Home until the worker goes elsewhere.
    if (name !== 'home' && state.view === 'home') state.readyNote = false;
    if (name === 'start') startEntry(id);
    else if (name === 'new') showWizard('new', '', id);
    else if (name === 'edit') showWizard('edit', id, parts[2] || '');
    else if (name === 'change') showChangeForm(id, parts[2] || '');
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
      // Closing the app or switching away: write a change still waiting.
      else if (wiz) flushDraft();
    });
    window.addEventListener('pagehide', function () { if (wiz) flushDraft(); });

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
