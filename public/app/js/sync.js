// Sync engine for the field app. Loaded by the page and by the service
// worker (for Background Sync), so it uses no DOM.
//
// How uploads stay safe:
//   - Everything waiting to upload is an item in the "outbox" store.
//   - An item leaves the outbox only after the server confirms it.
//   - Every upload is keyed by an id made on the phone, so a repeat (after a
//     dropped connection, or two syncs at once) never creates a duplicate.
//   - Order: entry text first, then its photos one at a time, then change
//     requests and settings.
//   - If the session has expired the server answers 401: nothing is dropped,
//     and the app asks the worker to sign in.

(function (root) {
  'use strict';

  var SRCA = (root.SRCA = root.SRCA || {});
  var db = SRCA.db;
  var HEADERS = { 'X-Requested-With': 'srca-app' };
  var DAY = 24 * 60 * 60 * 1000;
  var KEEP_DAYS = 30; // synced history kept on the phone
  var ORDER = { entry: 0, photo: 1, request: 2, settings: 3 };
  var running = null;

  // Tells every open copy of the app (and the page, from the service worker)
  // that something changed, so screens can refresh.
  var channel = 'BroadcastChannel' in root ? new BroadcastChannel('srca-app') : null;
  function announce(type, detail) {
    var message = { type: type, detail: detail || null };
    if (channel) channel.postMessage(message);
    if (root.dispatchEvent && root.CustomEvent) root.dispatchEvent(new CustomEvent('srca', { detail: message }));
  }

  // fetch() with a time limit, so a stalled connection does not hang the queue.
  function request(url, options, timeoutMs) {
    var controller = new AbortController();
    var timer = setTimeout(function () { controller.abort(); }, timeoutMs);
    options.signal = controller.signal;
    options.credentials = 'same-origin';
    options.headers = Object.assign({}, HEADERS, options.headers || {});
    return fetch(url, options).finally(function () { clearTimeout(timer); });
  }

  function sendJson(method, url, body) {
    return request(url, { method: method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, 30000);
  }

  // Turns a response into one of: ok, auth, retry, invalid.
  function outcome(response) {
    if (response.ok) return Promise.resolve({ kind: 'ok' });
    if (response.status === 401) return Promise.resolve({ kind: 'auth' });
    // 409 "entry_missing" (the entry text has not arrived yet), rate limits
    // and server errors are all worth trying again later.
    if (response.status === 409 || response.status === 429 || response.status >= 500) return Promise.resolve({ kind: 'retry' });
    // 403: this account does not hold the Field staff role (any more). Keep
    // everything queued; it uploads if an admin gives the role back.
    if (response.status === 403) return Promise.resolve({ kind: 'retry' });
    return response
      .json()
      .catch(function () { return {}; })
      .then(function (data) {
        var fields = data.fields || {};
        var first = Object.keys(fields)[0];
        return { kind: 'invalid', message: first ? fields[first] : data.error || 'The server did not accept this.' };
      });
  }

  // ---------------------------------------------------------------- senders
  function sendEntry(item) {
    return db.get('entries', item.id).then(function (e) {
      if (!e) return { kind: 'ok' }; // deleted on the phone before it uploaded
      return sendJson('PUT', '/app/api/entries/' + e.id, {
        project_id: e.projectId,
        entry_type: e.entryType,
        entry_date: e.entryDate,
        people_served: e.peopleServed,
        hours: e.hours,
        employees: e.employees,
        monthly_revenue: e.monthlyRevenue,
        note: e.note,
        latitude: e.latitude,
        longitude: e.longitude,
        recorded_at: e.recordedAt,
        expected_photos: (e.photoIds || []).length,
        people: (e.people || []).map(function (p) {
          return { id: p.id, name: p.name, is_child: p.isChild, guardian_name: p.guardianName, consent_given_at: p.consentAt };
        }),
      })
        .then(outcome)
        .then(function (result) {
          if (result.kind !== 'ok') return result;
          e.state = 'sent';
          e.status = e.status || 'pending';
          e.syncedAt = new Date().toISOString();
          e.problem = null;
          return db.put('entries', e).then(function () { return result; });
        });
    });
  }

  function sendPhoto(item, outboxIds) {
    // The entry text always goes first.
    if (outboxIds[item.entryId]) return Promise.resolve({ kind: 'retry' });
    return db.get('photos', item.id).then(function (photo) {
      if (!photo) return { kind: 'ok' };
      // none=1: the worker chose "No identifiable people" for this photo (the server records it).
      var url = '/app/api/photos/' + photo.id + '?entry=' + photo.entryId + '&people=' + (photo.people || []).join(',') + (photo.none && !(photo.people || []).length ? '&none=1' : '');
      return request(url, { method: 'PUT', headers: { 'Content-Type': 'image/jpeg' }, body: photo.blob }, 180000)
        .then(outcome)
        .then(function (result) {
          if (result.kind !== 'ok') return result;
          // Confirmed: free the space. The small thumbnail stays for My entries.
          return db
            .del('photos', photo.id)
            .then(function () { return db.get('entries', photo.entryId); })
            .then(function (e) {
              if (!e) return null;
              e.photosSent = (e.photosSent || 0) + 1;
              return db.put('entries', e);
            })
            .then(function () { return result; });
        });
    });
  }

  function sendRequest(item) {
    return db.get('requests', item.id).then(function (r) {
      if (!r) return { kind: 'ok' };
      return sendJson('PUT', '/app/api/edit-requests/' + r.id, {
        entry_id: r.entryId,
        base_version: r.baseVersion,
        project_id: r.projectId,
        entry_date: r.entryDate,
        people_served: r.peopleServed,
        hours: r.hours,
        employees: r.employees,
        monthly_revenue: r.monthlyRevenue,
        note: r.note,
        reason: r.reason,
      })
        .then(outcome)
        .then(function (result) {
          if (result.kind !== 'ok') return result;
          r.state = 'sent';
          r.status = r.status || 'pending';
          return db.put('requests', r).then(function () { return result; });
        });
    });
  }

  function sendSettings() {
    return db.setting('language').then(function (language) {
      return sendJson('POST', '/app/api/settings', { language: language || 'en' }).then(outcome);
    });
  }

  // ---------------------------------------------------------------- bootstrap
  // Lookup data plus the server's view of this worker's recent entries
  // (review status, reviewer's note, change-request results).
  function fetchBootstrap() {
    return request('/app/api/bootstrap', { method: 'GET' }, 30000).then(function (response) {
      if (response.status === 401) return { kind: 'auth' };
      if (response.status === 403) return { kind: 'forbidden' };
      if (!response.ok) return { kind: 'retry' };
      return response.json().then(function (data) { return applyBootstrap(data).then(function () { return { kind: 'ok', data: data }; }); });
    });
  }

  function applyBootstrap(data) {
    var work = [db.setSetting('user', data.user), db.put('lookups', { key: 'projects', value: data.projects }), db.setSetting('lastSyncAt', data.serverTime)];
    // The server's saved language is used only until the worker picks one here.
    work.push(db.setting('language').then(function (language) { return language ? null : db.setSetting('language', data.user.language || 'en'); }));

    work.push(
      db.all('entries').then(function (local) {
        var byId = {};
        local.forEach(function (e) { byId[e.id] = e; });
        return Promise.all(
          data.entries.map(function (s) {
            var e = byId[s.id] || { id: s.id, people: [], photoIds: [], photosSent: s.photos_received, fromServer: true };
            // Unsent local edits always win; the server copy only updates sent entries.
            if (byId[s.id] && e.state !== 'sent') return null;
            e.state = 'sent';
            e.projectId = s.project_id;
            e.entryType = s.entry_type;
            e.entryDate = s.entry_date;
            e.peopleServed = s.people_served;
            e.hours = s.hours;
            e.employees = s.employees;
            e.monthlyRevenue = s.monthly_revenue;
            e.note = s.note;
            e.latitude = s.latitude;
            e.longitude = s.longitude;
            e.recordedAt = s.recorded_at;
            e.version = s.version;
            e.status = s.status;
            e.reviewNote = s.review_note;
            e.photosReceived = s.photos_received;
            e.expectedPhotos = s.expected_photos;
            return db.put('entries', e);
          })
        );
      })
    );

    work.push(
      db.all('requests').then(function (local) {
        var byId = {};
        local.forEach(function (r) { byId[r.id] = r; });
        return Promise.all(
          data.requests.map(function (s) {
            var r = byId[s.id] || { id: s.id, entryId: s.entry_id, createdAt: s.requested_at };
            r.state = 'sent';
            r.status = s.status;
            r.resolutionNote = s.resolution_note;
            return db.put('requests', r);
          })
        );
      })
    );
    return Promise.all(work).then(prune);
  }

  // Keep about 30 days of synced history. Unsynced items are never dropped.
  function prune() {
    var cutoff = Date.now() - KEEP_DAYS * DAY;
    return db.all('entries').then(function (all) {
      var old = all.filter(function (e) { return e.state === 'sent' && new Date(e.recordedAt).getTime() < cutoff && (e.photosSent || 0) >= (e.photoIds || []).length; });
      return Promise.all(
        old.map(function (e) {
          return Promise.all([
            db.del('entries', e.id),
            db.byIndex('thumbs', 'entryId', e.id).then(function (rows) { return Promise.all(rows.map(function (t) { return db.del('thumbs', t.id); })); }),
            db.byIndex('requests', 'entryId', e.id).then(function (rows) { return Promise.all(rows.filter(function (r) { return r.state === 'sent'; }).map(function (r) { return db.del('requests', r.id); })); }),
          ]);
        })
      );
    });
  }

  // ---------------------------------------------------------------- the queue
  function processOutbox() {
    var result = { sent: 0, offline: false, needSignIn: false, blocked: 0 };
    return db.all('outbox').then(function (items) {
      items.sort(function (a, b) { return ORDER[a.kind] - ORDER[b.kind] || (a.createdAt < b.createdAt ? -1 : 1); });
      // Entry ids still waiting, so their photos hold back.
      var waitingEntries = {};
      items.forEach(function (i) { if (i.kind === 'entry') waitingEntries[i.id] = true; });

      // One item at a time, in order (photos are never sent in parallel).
      return items.reduce(function (chain, item) {
        return chain.then(function () {
          if (result.offline || result.needSignIn) return null;
          if (item.blocked) { result.blocked += 1; return null; }
          announce('progress', { id: item.id, kind: item.kind, entryId: item.entryId || item.id });
          var send = item.kind === 'entry' ? sendEntry(item) : item.kind === 'photo' ? sendPhoto(item, waitingEntries) : item.kind === 'request' ? sendRequest(item) : sendSettings(item);
          return send.then(
            function (r) {
              if (r.kind === 'ok') {
                result.sent += 1;
                delete waitingEntries[item.id];
                return db.del('outbox', item.id).then(function () { announce('changed'); });
              }
              if (r.kind === 'auth') { result.needSignIn = true; return null; }
              if (r.kind === 'invalid') {
                // The server will never accept this as it is. Keep it (nothing
                // is lost), stop retrying, and show the worker what is wrong.
                item.blocked = true;
                item.problem = r.message;
                result.blocked += 1;
                return db.put('outbox', item).then(function () {
                  if (item.kind !== 'entry') return null;
                  return db.get('entries', item.id).then(function (e) { if (e) { e.problem = r.message; return db.put('entries', e); } return null; });
                });
              }
              return null; // retry later
            },
            function () {
              // fetch() failed: no connection (or it dropped part-way).
              result.offline = true;
            }
          );
        });
      }, Promise.resolve()).then(function () { return result; });
    });
  }

  function doSync() {
    announce('syncing', true);
    // Tell the server whose queue this is. If someone else has signed in on
    // this phone, the server answers 401 and nothing uploads under their name.
    return db
      .setting('user')
      .then(function (user) {
        if (user) HEADERS['X-SRCA-User'] = String(user.id);
        return processOutbox();
      })
      .then(function (result) {
        if (result.offline || result.needSignIn) return result;
        return fetchBootstrap().then(
          function (b) {
            if (b.kind === 'auth') result.needSignIn = true;
            return result;
          },
          function () { result.offline = true; return result; }
        );
      })
      .then(function (result) {
        return db.setSetting('needSignIn', result.needSignIn).then(function () { return result; });
      })
      .finally(function () {
        announce('syncing', false);
        announce('changed');
      });
  }

  /**
   * Uploads everything waiting, then refreshes lookups and statuses.
   * Safe to call at any time and from several places at once: only one sync
   * runs per browser (Web Locks), and repeats are harmless anyway.
   * Resolves with { sent, offline, needSignIn, blocked }.
   */
  function run() {
    if (running) return running;
    var start = function () {
      if (root.navigator && root.navigator.locks) {
        return root.navigator.locks.request('srca-sync', { ifAvailable: true }, function (lock) {
          return lock ? doSync() : { sent: 0, busy: true };
        });
      }
      return doSync();
    };
    running = Promise.resolve()
      .then(start)
      .finally(function () { running = null; });
    return running;
  }

  /** Counts what is still waiting, for badges and the sign-out check. */
  function waiting() {
    return db.all('outbox').then(function (items) {
      var entries = {};
      var count = { entries: 0, photos: 0, requests: 0, blocked: 0, total: items.length };
      items.forEach(function (i) {
        if (i.blocked) count.blocked += 1;
        if (i.kind === 'entry') entries[i.id] = true;
        if (i.kind === 'photo') { count.photos += 1; entries[i.entryId] = true; }
        if (i.kind === 'request') count.requests += 1;
      });
      count.entries = Object.keys(entries).length;
      count.entryIds = entries;
      return count;
    });
  }

  SRCA.sync = { run: run, waiting: waiting, fetchBootstrap: fetchBootstrap, announce: announce, channel: channel };
})(self);
