// -----------------------------------------------------------------------------
// Copyright (c) 2026 Kirubakaran
// SPDX-License-Identifier: MIT
// File        : cache.js
// Description : Frontend Cache & State — persists session UI state (tree,
//               layout) across reloads via IndexedDB. Never caches XREF
//               data: the backend is always live and always current, so
//               there is nothing to gain (and correctness to lose) by
//               caching symbol data client-side.
// -----------------------------------------------------------------------------

import { logit } from "./status.js";

const DB_NAME = 'kodex-cache';
const DB_VERSION = 1;
const TREE_STORE = 'tree-data';
const METADATA_STORE = 'metadata';

let __db = null;

async function initDB() {
  if (__db) return __db;

  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);

    req.onerror = () => {
      logit.warn('CACHE', "Cache: IndexedDB open failed");
      reject(new Error('IndexedDB open failed'));
    };

    req.onsuccess = (e) => {
      __db = e.target.result;
      logit.debug('CACHE', "Cache: IndexedDB initialized");
      resolve(__db);
    };

    req.onupgradeneeded = (e) => {
      const db = e.target.result;

      if (!db.objectStoreNames.contains(TREE_STORE)) {
        db.createObjectStore(TREE_STORE);
        logit.debug('CACHE', "Cache: Created tree-data store");
      }

      if (!db.objectStoreNames.contains(METADATA_STORE)) {
        db.createObjectStore(METADATA_STORE);
        logit.debug('CACHE', "Cache: Created metadata store");
      }
    };
  });
}

export async function getCachedTree() {
  try {
    const db = await initDB();

    return new Promise((resolve) => {
      const tx = db.transaction(TREE_STORE, 'readonly');
      const store = tx.objectStore(TREE_STORE);
      const req = store.get('tree');

      req.onsuccess = () => {
        const data = req.result;
        if (data) {
          logit.debug('CACHE', `Cache: Retrieved tree (${data.items?.length || 0} items)`);
        }
        resolve(data || null);
      };

      req.onerror = () => resolve(null);
    });
  } catch (e) {
    logit.warn('CACHE', `Cache: Error getting tree: ${e?.message}`);
    return null;
  }
}

export async function cacheTree(treeData) {
  try {
    const db = await initDB();

    return new Promise((resolve, reject) => {
      const tx = db.transaction(TREE_STORE, 'readwrite');
      const store = tx.objectStore(TREE_STORE);

      const data = {
        ...treeData,
        cachedAt: Date.now(),
        version: 1
      };

      const req = store.put(data, 'tree');

      req.onsuccess = () => {
        logit.debug('CACHE', `Cache: Stored tree (${treeData.items?.length || 0} items)`);
        resolve();
      };

      req.onerror = () => reject(new Error('Failed to cache tree'));
    });
  } catch (e) {
    logit.warn('CACHE', `Cache: Error storing tree: ${e?.message}`);
  }
}

export async function clearCachedTree() {
  try {
    const db = await initDB();

    return new Promise((resolve) => {
      const tx = db.transaction(TREE_STORE, 'readwrite');
      const store = tx.objectStore(TREE_STORE);
      const req = store.delete('tree');

      req.onsuccess = () => {
        logit.debug('CACHE', "Cache: Cleared tree cache");
        resolve();
      };

      req.onerror = () => resolve();
    });
  } catch (e) {
    logit.warn('CACHE', `Cache: Error clearing tree: ${e?.message}`);
  }
}

export async function getMetadata(key) {
  try {
    const db = await initDB();

    return new Promise((resolve) => {
      const tx = db.transaction(METADATA_STORE, 'readonly');
      const store = tx.objectStore(METADATA_STORE);
      const req = store.get(key);

      req.onsuccess = () => resolve(req.result?.value || null);
      req.onerror = () => resolve(null);
    });
  } catch (e) {
    return null;
  }
}

export async function setMetadata(key, value) {
  try {
    const db = await initDB();

    return new Promise((resolve) => {
      const tx = db.transaction(METADATA_STORE, 'readwrite');
      const store = tx.objectStore(METADATA_STORE);
      const req = store.put({ value }, key);

      req.onsuccess = () => {
        logit.debug('CACHE', `Cache: Set metadata ${key}`);
        resolve();
      };

      req.onerror = () => resolve();
    });
  } catch (e) {
    logit.warn('CACHE', `Cache: Error setting metadata: ${e?.message}`);
  }
}

export async function getCacheStats() {
  try {
    const treeData = await getCachedTree();
    return {
      treeSize: treeData?.items?.length || 0,
      cacheVersion: 1,
      timestamp: Date.now()
    };
  } catch (e) {
    logit.warn('CACHE', `Cache: Error getting stats: ${e?.message}`);
    return { error: true };
  }
}

export async function clearAllCaches() {
  try {
    logit.info('CACHE', "Cache: Clearing all caches...");
    await clearCachedTree();

    const db = await initDB();
    return new Promise((resolve) => {
      const tx = db.transaction(METADATA_STORE, 'readwrite');
      const store = tx.objectStore(METADATA_STORE);
      const req = store.clear();

      req.onsuccess = () => {
        logit.info('CACHE', "Cache: All caches cleared");
        resolve();
      };

      req.onerror = () => resolve();
    });
  } catch (e) {
    logit.warn('CACHE', `Cache: Error clearing all: ${e?.message}`);
  }
}

export async function isCacheValid(maxAge = 3600000) {
  try {
    const tree = await getCachedTree();
    if (!tree?.cachedAt) return false;

    const age = Date.now() - tree.cachedAt;
    const valid = age < maxAge;

    if (valid) {
      logit.debug('CACHE', `Cache: Tree cache valid (age: ${(age / 1000).toFixed(1)}s)`);
    } else {
      logit.debug('CACHE', `Cache: Tree cache expired (age: ${(age / 1000).toFixed(1)}s)`);
    }

    return valid;
  } catch (e) {
    return false;
  }
}
