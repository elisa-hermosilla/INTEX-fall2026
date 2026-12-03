// IndexedDB storage for the field app. Loaded by both the page and the
// service worker, so it uses plain scripts (no modules) and hangs everything
// on self.SRCA.
//
// Stores on the phone:
//   settings  small key/value items (signed-in user, language, last sync)
//   lookups   projects and other dropdown data, refreshed on every sync
//   entries   every entry on this phone, with its upload state
//   outbox    the upload queue: one item per entry, photo, change request or
//             setting change that the server has not yet confirmed
//   photos    full-size (already compressed) photos waiting to upload
//   thumbs    small thumbnails kept for "My entries" after upload
//   requests  change requests for entries that were already uploaded
//   drafts    unfinished entries (v0.6, database version 2): key "new" for the
//             new entry, "edit:<entryId>" for an entry being edited. A draft is
//             not "unsent work": it is not in the outbox, so it never locks
//             the phone for another worker or blocks sign-out (see sync.js).

(function (root) {
  'use strict';

  var SRCA = (root.SRCA = root.SRCA || {});
  var DB_NAME = 'srca-app';
  var DB_VERSION = 2;
  var dbPromise = null;

  function open() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise(function (resolve, reject) {
      var request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = function (event) {
        var db = request.result;
        // Each version only adds what it needs, so a phone that already holds
        // entries and photos (version 1) keeps all of them.
        if (event.oldVersion < 1) {
          db.createObjectStore('settings', { keyPath: 'key' });
          db.createObjectStore('lookups', { keyPath: 'key' });
          db.createObjectStore('entries', { keyPath: 'id' });
          db.createObjectStore('outbox', { keyPath: 'id' });
          db.createObjectStore('photos', { keyPath: 'id' }).createIndex('entryId', 'entryId');
          db.createObjectStore('thumbs', { keyPath: 'id' }).createIndex('entryId', 'entryId');
          db.createObjectStore('requests', { keyPath: 'id' }).createIndex('entryId', 'entryId');
        }
        if (event.oldVersion < 2) db.createObjectStore('drafts', { keyPath: 'key' });
      };
      request.onsuccess = function () {
        var opened = request.result;
        // The page and the service worker share this database. If one of them
        // is still on version 1 when the other upgrades, step aside instead of
        // blocking the upgrade; the next call opens the database again.
        opened.onversionchange = function () { opened.close(); dbPromise = null; };
        resolve(opened);
      };
      request.onerror = function () { dbPromise = null; reject(request.error); };
    });
    return dbPromise;
  }

  // Runs one request inside a transaction and resolves when the transaction
  // has committed, so a resolved put() really is on disk.
  function run(store, mode, work) {
    return open().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(store, mode);
        var request = work(tx.objectStore(store));
        var result;
        if (request) request.onsuccess = function () { result = request.result; };
        tx.oncomplete = function () { resolve(result); };
        tx.onerror = function () { reject(tx.error); };
        tx.onabort = function () { reject(tx.error || new Error('Storage is full or unavailable')); };
      });
    });
  }

  // Several writes to several stores that must all happen or none (v0.4):
  // saving an entry writes its photos, the entry and the queue items. If the
  // phone runs out of space part-way, IndexedDB undoes the whole transaction,
  // so no photo data is left behind without its entry (APP-07).
  //   db.transact(['photos', 'entries'], function (store) { store('photos').put(x); store('entries').put(y); })
  function transact(stores, work) {
    return open().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(stores, 'readwrite');
        tx.oncomplete = function () { resolve(); };
        tx.onerror = function () { reject(tx.error); };
        tx.onabort = function () { reject(tx.error || new Error('Storage is full or unavailable')); };
        try {
          work(function (name) { return tx.objectStore(name); });
        } catch (err) {
          try { tx.abort(); } catch (ignore) { /* already aborted */ }
          reject(err);
        }
      });
    });
  }

  SRCA.db = {
    transact: transact,
    get: function (store, key) { return run(store, 'readonly', function (s) { return s.get(key); }); },
    all: function (store) { return run(store, 'readonly', function (s) { return s.getAll(); }); },
    count: function (store) { return run(store, 'readonly', function (s) { return s.count(); }); },
    put: function (store, value) { return run(store, 'readwrite', function (s) { return s.put(value); }); },
    del: function (store, key) { return run(store, 'readwrite', function (s) { return s.delete(key); }); },
    clear: function (store) { return run(store, 'readwrite', function (s) { return s.clear(); }); },
    byIndex: function (store, index, value) { return run(store, 'readonly', function (s) { return s.index(index).getAll(value); }); },

    setting: function (key) {
      return SRCA.db.get('settings', key).then(function (row) { return row ? row.value : undefined; });
    },
    setSetting: function (key, value) { return SRCA.db.put('settings', { key: key, value: value }); },
    lookup: function (key) {
      return SRCA.db.get('lookups', key).then(function (row) { return row ? row.value : []; });
    },
  };

  // Ids are made on the phone so a retried upload can never create a duplicate.
  SRCA.uuid = function () {
    if (root.crypto && root.crypto.randomUUID) return root.crypto.randomUUID();
    var b = root.crypto.getRandomValues(new Uint8Array(16));
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    var h = Array.prototype.map.call(b, function (x) { return ('0' + x.toString(16)).slice(-2); }).join('');
    return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
  };
})(self);
