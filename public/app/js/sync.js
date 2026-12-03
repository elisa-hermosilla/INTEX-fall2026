// Sync engine for the field app. Loaded by the page and by the service
// worker (for Background Sync), so it uses no DOM.
//
// How uploads stay safe:
//   - Everything waiting to upload is an item in the "outbox" store.
//   - An item leaves the outbox only after the server confirms it, or when
//     the worker discards an item the server will never accept.
//   - Every upload is keyed by an id made on the phone, so a repeat (after a
//     dropped connection, or two syncs at once) never creates a duplicate.
//   - Order: entry text first, then its photos one at a time, then change
//     requests and settings.
//   - If the session has expired the server answers 401: nothing is dropped,
//     and the app asks the worker to sign in.
//
// Whose data is on the phone (v0.4, APP-02 and SEC-11):
//   - The phone belongs to one worker at a time: the "user" setting (or the
//     "owner" setting, when only that worker's unsent work was kept).
//   - Uploads carry that worker's id, and the server refuses them when
//     someone else is signed in, so nothing is recorded under another name.
//   - When someone else signs in: with nothing waiting, the earlier worker's
//     data is cleared and the new worker's loaded; with unsent work, the
//     phone is locked for the new person and nothing is touched.
//   - When the session was ended from somewhere else (a lost phone), the
//     history is cleared and only unsent work is kept.

(function (root) {
  'use strict';

  var SRCA = (root.SRCA = root.SRCA || {});
  var db = SRCA.db;
  var HEADERS = { 'X-Requested-With': 'srca-app' };
  var DAY = 24 * 60 * 60 * 1000;
  var KEEP_DAYS = 30; // an uploaded entry stays this long after it UPLOADED (APP-06)
  var KEEP_UNSEEN_DAYS = 90; // and up to this long while its review result has not been seen
  var ORDER = { entry: 0, photo: 1, request: 2, settings: 3 };
  // Reasons a session ended that mean "clear this phone" (the server sends them).
  var CLEAR_REASONS = { revoked: true, password_reset: true, deactivated: true };
  // Settings that belong to the phone, not to a worker, and survive a clear.
  var DEVICE_SETTINGS = { installed: true, persistAsked: true, gpsExplained: true };
  var REQUEST_FIELDS = ['projectId', 'entryDate', 'peopleServed', 'hours', 'employees', 'monthlyRevenue', 'note'];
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
    // "Who is signed in?" must be answered for whoever holds the session, so
    // that request does not claim to be the phone's owner.
    if (options.anyUser) delete options.headers['X-SRCA-User'];
    return fetch(url, options).finally(function () { clearTimeout(timer); });
  }

  function sendJson(method, url, body) {
    return request(url, { method: method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, 30000);
  }

  function readJson(response) {
    return response.json().then(function (data) { return data && typeof data === 'object' ? data : {}; }, function () { return {}; });
  }

  // Turns a response into one of:
  //   ok         the server has it
  //   auth       sign in again (ended: why the session stopped, if someone ended it)
  //   wrongUser  someone else is signed in on this phone
  //   forbidden  the account cannot upload right now (no Field staff role)
  //   retry      a passing problem; try again later
  //   invalid    the server will never accept this item as it is (APP-03)
  function outcome(response) {
    var status = response.status;
    return readJson(response).then(function (data) {
      if (response.ok) return { kind: 'ok', data: data };
      if (status === 401) return data.error === 'wrong_user' ? { kind: 'wrongUser' } : { kind: 'auth', ended: data.ended || null };
      // 403 "not_field": this account does not hold the Field staff role (any
      // more). Keep everything queued; it uploads if an admin gives it back.
      if (status === 403 && data.error !== 'not_yours') return { kind: 'forbidden' };
      // Too many requests, a time-out, a server error, or two uploads of the
      // same thing crossing: all worth trying again later.
      if (status === 408 || status === 429 || status >= 500 || (status === 409 && data.error === 'conflict')) return { kind: 'retry', status: status };
      // Any other 4xx is permanent. Keep the server's reason as a code the
      // app can show in the worker's language, plus its English sentence.
      var codes = data.codes || {};
      var fields = data.fields || {};
      var field = Object.keys(codes)[0] || Object.keys(fields)[0] || null;
      return {
        kind: 'invalid',
        problem: {
          code: field ? codes[field] || null : data.error || 'refused',
          field: field,
          message: field ? fields[field] || null : null,
          max: data.max || null,
        },
      };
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
          return { id: p.id, name: p.name, is_child: Boolean(p.isChild), guardian_name: p.guardianName || null, consent_given_at: p.consentAt || null };
        }),
      })
        .then(outcome)
        .then(function (result) {
          if (result.kind !== 'ok') return result;
          e.state = 'sent';
          e.status = e.status || 'pending';
          e.syncedAt = new Date().toISOString();
          e.problem = null;
          // APP-01: the worker may have saved an edit while this upload was
          // on its way. The server now holds the values in `e`; the phone
          // holds newer ones. Writing `e` back would silently throw the edit
          // away, so it becomes a change request instead.
          var edited = null;
          // One transaction, so a save from the entry form cannot slip in
          // between the check and the write.
          return db.transact(['entries'], function (store) {
            var entries = store('entries');
            var read = entries.get(e.id);
            read.onsuccess = function () {
              var now = read.result;
              if (!now) return; // deleted on the phone meanwhile; the next sync brings the server's copy
              if ((now.rev || 0) !== (e.rev || 0)) {
                edited = now;
                // Lock it as uploaded at once, so the form can no longer save over it.
                entries.put(Object.assign({}, e, { photoIds: now.photoIds || [], rev: (now.rev || 0) + 1 }));
              } else entries.put(e);
            };
          }).then(function () {
            return edited ? editAfterUpload(e, edited) : null;
          }).then(function () { return result; });
        });
    });
  }

  function sendPhoto(item, outboxIds) {
    // The entry text always goes first.
    if (outboxIds[item.entryId]) return Promise.resolve({ kind: 'held' });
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
              // The entry was already approved, so this photo waits for a
              // reviewer before it can be public (SEC-02). Tell the worker.
              if (result.data && result.data.needs_review) e.photosInReview = (e.photosInReview || 0) + 1;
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
          r.problem = null;
          return db.put('requests', r).then(function () { return result; });
        });
    });
  }

  function sendSettings() {
    return db.setting('language').then(function (language) {
      return sendJson('POST', '/app/api/settings', { language: language === 'pis' ? 'pis' : 'en' })
        .then(outcome)
        // A refused language choice is not worth the worker's attention: the
        // phone already shows the language they picked.
        .then(function (result) { return result.kind === 'invalid' ? { kind: 'ok' } : result; });
    });
  }

  // ---------------------------------------------------------------- change requests
  /** Saves a change request on the phone and queues it for upload. */
  function queueRequest(entry, values, reason, id) {
    var now = new Date().toISOString();
    var req = {
      id: id || SRCA.uuid(),
      entryId: entry.id,
      baseVersion: entry.version || 1, // the version this phone last saw
      projectId: values.projectId,
      entryDate: values.entryDate,
      peopleServed: values.peopleServed,
      hours: values.hours,
      employees: values.employees,
      monthlyRevenue: values.monthlyRevenue,
      note: values.note || null,
      reason: reason,
      createdAt: now,
      state: 'saved',
      status: null,
      problem: null,
    };
    return db.transact(['requests', 'outbox'], function (store) {
      store('requests').put(req);
      store('outbox').put({ id: req.id, kind: 'request', entryId: entry.id, createdAt: now });
    }).then(function () { return req; });
  }

  function same(a, b) {
    var blank = function (x) { return x === undefined || x === '' ? null : x; };
    return blank(a) === blank(b);
  }

  function peopleKey(list) {
    return JSON.stringify((list || []).map(function (p) { return [p.id, p.name, Boolean(p.isChild), p.guardianName || '', Boolean(p.consentAt)]; }));
  }

  /**
   * APP-01. `uploaded` is the entry as the server has it; `edited` is the
   * same entry with values the worker saved after (or while) it uploaded.
   * An uploaded entry is locked, so the edit cannot simply be sent again
   * (the server would answer "already have it" and keep the old values).
   * Instead:
   *   - the phone's copy goes back to what the server has;
   *   - the changed values become a change request for a reviewer;
   *   - what a change request cannot carry (entry type, people, removed
   *     photos) is written into its reason, so the reviewer still sees it;
   *   - a new photo of a person who is not on the uploaded entry is kept on
   *     the phone and marked "needs attention" instead of being uploaded
   *     without that person's consent record.
   * Resolves with { request: the queued request or null, flagged: n }.
   */
  function editAfterUpload(uploaded, edited) {
    var values = {};
    var changed = false;
    REQUEST_FIELDS.forEach(function (f) {
      values[f] = edited[f] === undefined ? null : edited[f];
      // A number the uploaded entry's type needs, emptied because the worker
      // also changed the type: keep the uploaded number.
      if (values[f] === null && edited.entryType !== uploaded.entryType && uploaded[f] !== null && uploaded[f] !== undefined) values[f] = uploaded[f];
      if (!same(values[f], uploaded[f])) changed = true;
    });

    // The reason is read by a reviewer in the admin site, which is in English.
    var notes = [];
    if (edited.entryType !== uploaded.entryType) notes.push('The worker also changed the entry type to "' + edited.entryType + '", which a change request cannot do.');
    if (peopleKey(edited.people) !== peopleKey(uploaded.people)) {
      notes.push('The worker also changed the people on the phone. Now listed: ' + ((edited.people || []).map(function (p) { return p.name + (p.consentAt ? ' (agreed)' : ' (no consent recorded)'); }).join(', ') || 'nobody') + '.');
    }
    var oldPhotos = uploaded.photoIds || [];
    var newPhotos = edited.photoIds || [];
    var removed = oldPhotos.filter(function (id) { return newPhotos.indexOf(id) === -1; });
    var added = newPhotos.filter(function (id) { return oldPhotos.indexOf(id) === -1; });
    if (removed.length) notes.push('The worker removed ' + removed.length + (removed.length === 1 ? ' photo' : ' photos') + ' on the phone. Any that had already uploaded may need to be hidden.');

    var known = {};
    (uploaded.people || []).forEach(function (p) { known[p.id] = true; });
    var flagged = 0;

    var entry = Object.assign({}, uploaded, { photoIds: newPhotos, rev: (edited.rev || 0) + 1, state: 'sent', problem: null });
    return db.put('entries', entry)
      .then(function () {
        return Promise.all(added.map(function (id) {
          return db.get('photos', id).then(function (photo) {
            if (!photo || (photo.people || []).every(function (pid) { return known[pid]; })) return null;
            flagged += 1;
            return db.get('outbox', id).then(function (item) {
              item = item || { id: id, kind: 'photo', entryId: entry.id, createdAt: new Date().toISOString() };
              item.blocked = true;
              item.problem = { code: 'photo_new_person', field: null, message: null };
              return db.put('outbox', item);
            });
          });
        }));
      })
      .then(function () {
        if (!changed && !notes.length) return null;
        return queueRequest(entry, values, ['Edited on the phone after the entry had uploaded.'].concat(notes).join(' '));
      })
      .then(function (req) {
        var result = { request: req, flagged: flagged, added: added.length };
        announce('converted', { entryId: entry.id, request: Boolean(req), flagged: flagged });
        return result;
      });
  }

  // ---------------------------------------------------------------- whose phone
  function ownerId() {
    return Promise.all([db.setting('user'), db.setting('owner')]).then(function (r) {
      return r[0] ? r[0].id : r[1] ? r[1].id : null;
    });
  }

  /** Items the server has not confirmed. A queued language change is not work that could be lost. */
  function unsynced() {
    return db.all('outbox').then(function (items) { return items.filter(function (i) { return i.kind !== 'settings'; }); });
  }

  function clearSettings(keep) {
    return db.all('settings').then(function (rows) {
      return Promise.all(rows.filter(function (row) { return !DEVICE_SETTINGS[row.key] && !keep[row.key]; }).map(function (row) { return db.del('settings', row.key); }));
    });
  }

  /**
   * Clears a worker's data from the phone.
   *   keepUnsynced false: everything (the phone passes to another worker,
   *     who signed in while nothing was waiting).
   *   keepUnsynced true: everything except work that has not uploaded, and
   *     the entries that work belongs to (SEC-11: the session was ended
   *     from somewhere else, but unsent work must never be lost). The
   *     worker's name, history and project list go; only their id stays,
   *     so the kept work can never upload under someone else.
   *
   * Drafts (unfinished entries, v0.6) are NOT unsent work: they are not in the
   * outbox, so they do not lock the phone for another worker (lockedOut) and
   * do not block sign-out. A session that ended keeps the owner's drafts (the
   * stores below that are cleared leave "drafts" alone, and each draft carries
   * its ownerId). A full wipe deletes them. When another worker signs in and
   * nothing is unsent, the full wipe or dropForeignDrafts() removes the
   * earlier worker's drafts, and the form only ever opens a draft whose
   * ownerId is the signed-in user's id (SEC-11).
   */
  function clearUserData(keepUnsynced) {
    if (!keepUnsynced) {
      return Promise.all(['lookups', 'entries', 'outbox', 'photos', 'thumbs', 'requests', 'drafts'].map(db.clear)).then(function () { return clearSettings({}); });
    }
    return Promise.all([unsynced(), db.all('entries'), db.all('requests'), db.all('thumbs'), db.all('photos'), db.setting('user'), db.setting('owner')]).then(function (r) {
      var keepEntry = {};
      var keepRequest = {};
      r[0].forEach(function (i) {
        keepEntry[i.kind === 'entry' ? i.id : i.entryId] = true;
        if (i.kind === 'request') keepRequest[i.id] = true;
      });
      // Belt and braces: anything not marked as uploaded is kept too, even
      // if its queue item were somehow missing.
      r[1].forEach(function (e) { if (e.state !== 'sent') keepEntry[e.id] = true; });
      r[2].forEach(function (q) { if (q.state !== 'sent') { keepRequest[q.id] = true; keepEntry[q.entryId] = true; } });
      r[4].forEach(function (p) { keepEntry[p.entryId] = true; });
      var kept = Object.keys(keepEntry).length + Object.keys(keepRequest).length;
      var owner = r[5] ? { id: r[5].id } : r[6] || null;
      var work = [db.clear('lookups'), db.del('outbox', 'settings')];
      r[1].forEach(function (e) { if (!keepEntry[e.id]) work.push(db.del('entries', e.id)); });
      r[2].forEach(function (q) { if (!keepRequest[q.id]) work.push(db.del('requests', q.id)); });
      r[3].forEach(function (t) { if (!keepEntry[t.entryId]) work.push(db.del('thumbs', t.id)); });
      return Promise.all(work)
        // The language stays so the sign-in screen is in the worker's language.
        .then(function () { return clearSettings({ language: true }); })
        .then(function () { return kept && owner ? db.setSetting('owner', owner) : null; })
        .then(function () { return kept; });
    });
  }

  // Deletes every draft that does not belong to `userId`. A phone that changes
  // hands never shows one worker's unfinished entry to another.
  function dropForeignDrafts(userId) {
    return db.all('drafts').then(function (drafts) {
      return Promise.all(drafts.filter(function (d) { return d.ownerId !== userId; }).map(function (d) { return db.del('drafts', d.key); }));
    });
  }

  // The session was ended from somewhere else. Uploads were tried first (the
  // 401 that brought us here was the answer to one); they are refused once
  // the session is gone, so unsent work is kept and the rest is cleared.
  function sessionEnded(reason) {
    if (!CLEAR_REASONS[reason]) return Promise.resolve(false);
    return db.setting('user').then(function (user) {
      if (!user) return false; // already cleared on an earlier try
      return clearUserData(true)
        .then(function () { return db.setSetting('endedReason', reason); })
        .then(function () { announce('ended', { reason: reason }); return true; });
    });
  }

  // ---------------------------------------------------------------- bootstrap
  // Lookup data plus the server's view of this worker's recent entries
  // (review status, reviewer's note, change-request results). It is also how
  // the phone learns who is signed in.
  function fetchBootstrap() {
    return request('/app/api/bootstrap', { method: 'GET', anyUser: true }, 30000).then(function (response) {
      if (response.status === 401) return readJson(response).then(function (data) { return { kind: 'auth', ended: data.ended || null }; });
      if (response.status === 403) return { kind: 'forbidden' };
      if (!response.ok) return { kind: 'retry' };
      return response.json().then(function (data) {
        return applyBootstrap(data).then(function (kind) { return { kind: kind, data: data }; });
      });
    });
  }

  // APP-02: the signed-in person must be the one whose data is on the phone.
  function applyBootstrap(data) {
    return Promise.all([db.setting('user'), db.setting('owner'), unsynced()]).then(function (r) {
      var owner = r[0] || r[1];
      if (!owner || owner.id === data.user.id) {
        // No owner on record (only a draft was kept, which does not count as
        // unsent work): another worker's draft still must not stay.
        return storeBootstrap(data).then(function () { return dropForeignDrafts(data.user.id); }).then(function () { return 'ok'; });
      }
      if (r[2].length === 0) {
        // Someone else's phone now, and the earlier worker left nothing
        // unsent: clear their data, then load the new worker's.
        return clearUserData(false).then(function () { return storeBootstrap(data); }).then(function () { return 'ok'; });
      }
      // The earlier worker has unsent work. Nothing of theirs is deleted and
      // nothing uploads under the new name; the new person cannot work here.
      return db.setSetting('lockedOut', { signedIn: data.user.name, owner: r[0] ? r[0].name : null }).then(function () { return 'locked'; });
    });
  }

  function storeBootstrap(data) {
    var work = [
      db.setSetting('user', data.user),
      db.put('lookups', { key: 'projects', value: data.projects }),
      db.setSetting('lastSyncAt', data.serverTime),
      db.del('settings', 'owner'),
      db.del('settings', 'lockedOut'),
      db.del('settings', 'endedReason'),
    ];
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
            // Kept with the entry so it still has a name after the project
            // is deactivated and leaves the project list (APP-07).
            e.projectName = s.project_name;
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
            e.syncedAt = s.synced_at || e.syncedAt;
            e.version = s.version;
            e.status = s.status;
            e.reviewNote = s.review_note;
            e.photosReceived = s.photos_received;
            e.photosInReview = s.photos_in_review || 0;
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

  // What stays on the phone (APP-06). Unsynced items are never dropped. An
  // uploaded entry stays for 30 days after it UPLOADED (not after it was
  // recorded: an entry recorded 40 days ago and uploaded today must not
  // vanish at once), and then until the worker has seen whether it was
  // approved or rejected, up to 90 days.
  function prune() {
    var now = Date.now();
    return Promise.all([db.all('entries'), db.all('outbox')]).then(function (r) {
      var busy = {};
      r[1].forEach(function (i) { busy[i.kind === 'entry' ? i.id : i.entryId] = true; });
      var old = r[0].filter(function (e) {
        if (e.state !== 'sent' || busy[e.id]) return false;
        var uploaded = new Date(e.syncedAt || e.recordedAt).getTime();
        if (!(uploaded < now - KEEP_DAYS * DAY)) return false;
        var decided = e.status === 'approved' || e.status === 'rejected';
        var seen = decided && e.seenStatus === e.status;
        return seen || uploaded < now - KEEP_UNSEEN_DAYS * DAY;
      });
      return Promise.all(
        old.map(function (e) {
          return Promise.all([
            db.del('entries', e.id),
            db.byIndex('thumbs', 'entryId', e.id).then(function (rows) { return Promise.all(rows.map(function (t) { return db.del('thumbs', t.id); })); }),
            db.byIndex('requests', 'entryId', e.id).then(function (rows) { return Promise.all(rows.filter(function (q) { return q.state === 'sent'; }).map(function (q) { return db.del('requests', q.id); })); }),
          ]);
        })
      );
    });
  }

  // ---------------------------------------------------------------- the queue
  // Marks an item the server will never accept as it is (APP-03). It stays on
  // the phone (nothing is lost) with the server's reason, and the worker can
  // edit and resend it, or discard it.
  function block(item, problem) {
    item.blocked = true;
    item.problem = problem;
    return db.put('outbox', item).then(function () {
      var store = item.kind === 'entry' ? 'entries' : item.kind === 'request' ? 'requests' : null;
      if (!store) return null;
      return db.get(store, item.id).then(function (row) { if (row) { row.problem = problem; return db.put(store, row); } return null; });
    });
  }

  function processOutbox() {
    // sent: confirmed by the server now. failed: tried, and worth trying
    // again later (failStatus says what the server answered). refused: newly
    // marked "needs attention". blocked: every item now needing attention.
    var result = { sent: 0, failed: 0, failStatus: null, refused: 0, blocked: 0, offline: false, needSignIn: false, ended: null, wrongUser: false, forbidden: false };
    return db.all('outbox').then(function (items) {
      items.sort(function (a, b) { return ORDER[a.kind] - ORDER[b.kind] || (a.createdAt < b.createdAt ? -1 : 1); });
      // Entry ids still waiting, so their photos hold back.
      var waitingEntries = {};
      items.forEach(function (i) { if (i.kind === 'entry') waitingEntries[i.id] = true; });

      // One item at a time, in order (photos are never sent in parallel).
      return items.reduce(function (chain, item) {
        return chain.then(function () {
          // Once the server has said "not you" or "not now", every other item would get the same answer.
          if (result.offline || result.needSignIn || result.wrongUser || result.forbidden) return null;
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
              if (r.kind === 'auth') { result.needSignIn = true; result.ended = r.ended; return null; }
              if (r.kind === 'wrongUser') { result.wrongUser = true; return null; }
              if (r.kind === 'forbidden') { result.forbidden = true; return null; }
              if (r.kind === 'invalid') {
                result.refused += 1;
                result.blocked += 1;
                return block(item, r.problem).then(function () { announce('changed'); });
              }
              if (r.kind === 'retry') { result.failed += 1; result.failStatus = r.status; }
              return null; // retry later ("held": a photo waiting for its entry)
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
    return ownerId()
      .then(function (id) {
        if (id !== null) HEADERS['X-SRCA-User'] = String(id);
        else delete HEADERS['X-SRCA-User'];
        return processOutbox();
      })
      .then(function (result) {
        if (result.offline || result.needSignIn) return result;
        // Also when uploads were refused: the bootstrap answer says who is
        // signed in (APP-02) and whether this account may use the app.
        return fetchBootstrap().then(
          function (b) {
            if (b.kind === 'auth') { result.needSignIn = true; result.ended = b.ended; }
            if (b.kind === 'forbidden') result.forbidden = true;
            if (b.kind === 'locked') result.locked = true;
            if (b.kind === 'retry' && !result.failed) { result.failed = 1; result.failStatus = 500; result.bootstrapOnly = true; }
            return result;
          },
          function () { result.offline = true; return result; }
        );
      })
      .then(function (result) {
        // SEC-11: ended from somewhere else, so clear the worker's history.
        if (!result.needSignIn || !result.ended) return result;
        return sessionEnded(result.ended).then(function (cleared) { result.cleared = cleared; return result; });
      })
      .then(function (result) {
        if (result.cleared) return result; // the settings were just cleared with everything else
        return Promise.all([db.setSetting('needSignIn', result.needSignIn), db.setSetting('cantUpload', Boolean(result.forbidden))]).then(function () { return result; });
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
   * Resolves with { sent, failed, refused, blocked, offline, needSignIn,
   * forbidden, locked, ended, cleared } or { busy: true }.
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

  /**
   * Counts what is still waiting. Every screen uses these same numbers, so
   * Home, the badge, My entries and Settings can never disagree (APP-07):
   *   waiting   the ONE "waiting to upload" number: entries with anything
   *             still to send (their text or a photo) plus change requests
   *   entries, photos, requests   the parts, for the detail line in Settings
   *   blocked   items that need the worker's attention
   *   work      everything unsent except a queued language change
   *   entryIds / blockedEntryIds  which entries, for the lists
   */
  function waiting() {
    return db.all('outbox').then(function (items) {
      var entries = {};
      var blockedEntries = {};
      var count = { entries: 0, photos: 0, requests: 0, blocked: 0, work: 0, total: items.length };
      items.forEach(function (i) {
        if (i.kind === 'settings') return;
        count.work += 1;
        var entryId = i.kind === 'entry' ? i.id : i.entryId;
        if (i.blocked) { count.blocked += 1; blockedEntries[entryId] = true; }
        if (i.kind === 'entry') entries[i.id] = true;
        if (i.kind === 'photo') { count.photos += 1; entries[i.entryId] = true; }
        if (i.kind === 'request') count.requests += 1;
      });
      count.entries = Object.keys(entries).length;
      count.waiting = count.entries + count.requests;
      count.entryIds = entries;
      count.blockedEntryIds = blockedEntries;
      return count;
    });
  }

  SRCA.sync = {
    run: run,
    waiting: waiting,
    unsynced: unsynced,
    fetchBootstrap: fetchBootstrap,
    queueRequest: queueRequest,
    editAfterUpload: editAfterUpload,
    clearUserData: clearUserData,
    prune: prune,
    announce: announce,
    channel: channel,
  };
})(self);
