(function (global) {
  'use strict';

  const NS = (global.MeeshoSmartSort = global.MeeshoSmartSort || {});

  const PREFS_KEY = 'mss_preferences_v1';
  const PHOTO_CACHE_KEY = 'mss_photo_cache_v1';
  const PHOTO_CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
  const PHOTO_CACHE_MAX_ENTRIES = 500;

  const VALID_CRITERIA = new Set([
    'rating',
    'reviews',
    'price',
    'photoReviews',
    'photoReviewPct',
    'bestValue',
  ]);

  const DEFAULT_CRITERIA_ORDER = ['rating', 'price', 'reviews'];

  const DEFAULT_SORT_PRIORITIES = Object.freeze([
    { enabled: false, criterion: 'rating', dir: 'desc' },
    { enabled: false, criterion: 'price', dir: 'asc' },
    { enabled: false, criterion: 'reviews', dir: 'desc' },
  ]);

  const DEFAULT_PREFS = Object.freeze({
    sortPriorities: DEFAULT_SORT_PRIORITIES,
    // Legacy keys kept synced on save for backward compatibility
    primarySort: 'default',
    primaryDir: 'desc',
    secondarySort: 'none',
    secondaryDir: 'desc',
    minRating: 0,
    minReviews: 0,
    maxPrice: 0,
    minPhotoReviews: 0,
    onlyWithPhotoReviews: false,
    autoSortOnLoad: true,
    showBadges: true,
    panelCollapsed: false,
    scanBatchSize: 8,
  });

  function legacyPresetToPriority(sortId, dirOverride) {
    if (!sortId || sortId === 'default' || sortId === 'none') return null;
    const map = {
      'reviews-desc': { criterion: 'reviews', dir: 'desc' },
      'reviews-asc': { criterion: 'reviews', dir: 'asc' },
      'rating-desc': { criterion: 'rating', dir: 'desc' },
      'rating-asc': { criterion: 'rating', dir: 'asc' },
      'price-asc': { criterion: 'price', dir: 'asc' },
      'price-desc': { criterion: 'price', dir: 'desc' },
      'photo-reviews-desc': { criterion: 'photoReviews', dir: 'desc' },
      'photo-review-pct-desc': { criterion: 'photoReviewPct', dir: 'desc' },
      'best-value': { criterion: 'bestValue', dir: 'desc' },
    };
    const base = map[sortId];
    if (!base) return null;
    const dir = dirOverride === 'asc' || dirOverride === 'desc' ? dirOverride : base.dir;
    return { enabled: true, criterion: base.criterion, dir };
  }

  /**
   * Normalize sortPriorities into exactly 3 valid, duplicate-free slots.
   * Ensures enabled priorities never repeat the same criterion.
   */
  function normalizeSortPriorities(list) {
    const out = [];
    const raw = Array.isArray(list) ? list : [];

    for (let i = 0; i < 3; i++) {
      const item = raw[i];
      const fallbackCriterion = DEFAULT_CRITERIA_ORDER[i];
      const fallbackDir = DEFAULT_SORT_PRIORITIES[i].dir;
      if (item && typeof item === 'object') {
        const criterion = VALID_CRITERIA.has(item.criterion) ? item.criterion : fallbackCriterion;
        const dir = item.dir === 'asc' || item.dir === 'desc' ? item.dir : fallbackDir;
        out.push({ enabled: Boolean(item.enabled), criterion, dir });
      } else {
        out.push({ enabled: false, criterion: fallbackCriterion, dir: fallbackDir });
      }
    }

    // Prevent duplicate criteria among enabled rows first; then keep disabled slots clean
    const usedEnabled = new Set();
    for (const slot of out) {
      if (!slot.enabled) continue;
      if (usedEnabled.has(slot.criterion)) {
        slot.enabled = false;
      } else {
        usedEnabled.add(slot.criterion);
      }
    }

    const usedAll = new Set(usedEnabled);
    const allCriteria = ['rating', 'price', 'reviews', 'photoReviews', 'photoReviewPct', 'bestValue'];
    for (const slot of out) {
      if (slot.enabled) continue;
      if (usedAll.has(slot.criterion)) {
        const replacement = allCriteria.find((c) => !usedAll.has(c));
        if (replacement) slot.criterion = replacement;
      }
      usedAll.add(slot.criterion);
    }

    return out;
  }

  function cloneDefaultPriorities() {
    return DEFAULT_SORT_PRIORITIES.map((p) => Object.assign({}, p));
  }

  function hasChromeStorage() {
    return typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local;
  }

  function storageGet(key) {
    return new Promise((resolve) => {
      if (!hasChromeStorage()) {
        try {
          const raw = global.localStorage && global.localStorage.getItem(key);
          resolve(raw ? JSON.parse(raw) : null);
        } catch {
          resolve(null);
        }
        return;
      }
      try {
        chrome.storage.local.get([key], (result) => {
          if (chrome.runtime && chrome.runtime.lastError) {
            console.warn('[SmartSort] storage.get error:', chrome.runtime.lastError.message);
            resolve(null);
            return;
          }
          resolve(result && result[key] !== undefined ? result[key] : null);
        });
      } catch (err) {
        console.warn('[SmartSort] storage.get failed:', err);
        resolve(null);
      }
    });
  }

  function storageSet(key, value) {
    return new Promise((resolve) => {
      if (!hasChromeStorage()) {
        try {
          if (global.localStorage) global.localStorage.setItem(key, JSON.stringify(value));
        } catch {
          // ignore quota errors in fallback
        }
        resolve(true);
        return;
      }
      try {
        chrome.storage.local.set({ [key]: value }, () => {
          if (chrome.runtime && chrome.runtime.lastError) {
            console.warn('[SmartSort] storage.set error:', chrome.runtime.lastError.message);
            resolve(false);
            return;
          }
          resolve(true);
        });
      } catch (err) {
        console.warn('[SmartSort] storage.set failed:', err);
        resolve(false);
      }
    });
  }

  async function loadPrefs() {
    const saved = await storageGet(PREFS_KEY);
    const merged = Object.assign({}, DEFAULT_PREFS, saved && typeof saved === 'object' ? saved : {});
    if (saved && Array.isArray(saved.sortPriorities)) {
      merged.sortPriorities = normalizeSortPriorities(saved.sortPriorities);
    } else if (saved && (saved.primarySort && saved.primarySort !== 'default')) {
      // Seamless migration from legacy primarySort/secondarySort prefs
      const migrated = [];
      const p1 = legacyPresetToPriority(saved.primarySort, saved.primaryDir);
      if (p1) migrated.push(p1);
      const p2 = legacyPresetToPriority(saved.secondarySort, saved.secondaryDir);
      if (p2) migrated.push(p2);
      merged.sortPriorities = normalizeSortPriorities(migrated);
    } else {
      merged.sortPriorities = cloneDefaultPriorities();
    }
    return merged;
  }

  async function savePrefs(partialOrFull) {
    const current = await loadPrefs();
    const merged = Object.assign({}, current, partialOrFull);
    if (partialOrFull && Array.isArray(partialOrFull.sortPriorities)) {
      merged.sortPriorities = normalizeSortPriorities(partialOrFull.sortPriorities);
    } else {
      merged.sortPriorities = normalizeSortPriorities(current.sortPriorities);
    }
    await storageSet(PREFS_KEY, merged);
    return merged;
  }

  async function resetPrefs() {
    const current = await loadPrefs();
    const reset = Object.assign({}, DEFAULT_PREFS, {
      sortPriorities: cloneDefaultPriorities(),
      panelCollapsed: current.panelCollapsed,
      scanBatchSize: current.scanBatchSize,
    });
    await storageSet(PREFS_KEY, reset);
    return reset;
  }

  /**
   * Load photo-review cache, pruning expired entries automatically.
   * Shape per productId:
   * {
   *   photoReviewCount: number|null,       // Exact verified count (or null if unavailable)
   *   photoReviewSampleCount: number|null, // Count of unique images in initial sample reviews (not total)
   *   status: 'verified' | 'partial' | 'unavailable' | 'error',
   *   source: string,
   *   updatedAt: number,
   *   note?: string
   * }
   */
  async function loadPhotoCache() {
    const raw = await storageGet(PHOTO_CACHE_KEY);
    if (!raw || typeof raw !== 'object') return {};
    const now = Date.now();
    const cleaned = {};
    for (const [id, entry] of Object.entries(raw)) {
      if (entry && typeof entry.updatedAt === 'number' && now - entry.updatedAt < PHOTO_CACHE_TTL_MS) {
        cleaned[id] = entry;
      }
    }
    return cleaned;
  }

  async function setPhotoCacheEntries(updates) {
    const cache = await loadPhotoCache();
    const now = Date.now();
    for (const [id, entry] of Object.entries(updates || {})) {
      if (!id || !entry) continue;
      cache[id] = Object.assign({}, entry, { updatedAt: now });
    }

    // Cap cache size by keeping the most recently updated entries
    const entries = Object.entries(cache);
    if (entries.length > PHOTO_CACHE_MAX_ENTRIES) {
      entries.sort((a, b) => (b[1].updatedAt || 0) - (a[1].updatedAt || 0));
      const trimmed = {};
      for (let i = 0; i < PHOTO_CACHE_MAX_ENTRIES; i++) {
        trimmed[entries[i][0]] = entries[i][1];
      }
      await storageSet(PHOTO_CACHE_KEY, trimmed);
      return trimmed;
    }

    await storageSet(PHOTO_CACHE_KEY, cache);
    return cache;
  }

  async function clearPhotoCache() {
    await storageSet(PHOTO_CACHE_KEY, {});
    return {};
  }

  NS.storage = {
    PREFS_KEY,
    PHOTO_CACHE_KEY,
    DEFAULT_PREFS,
    DEFAULT_SORT_PRIORITIES,
    VALID_CRITERIA,
    normalizeSortPriorities,
    cloneDefaultPriorities,
    loadPrefs,
    savePrefs,
    resetPrefs,
    loadPhotoCache,
    setPhotoCacheEntries,
    clearPhotoCache,
  };
})(typeof window !== 'undefined' ? window : globalThis);
