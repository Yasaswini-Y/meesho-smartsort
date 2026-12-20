(function () {
  'use strict';

  const storage = window.MeeshoSmartSort.storage;

  const statusLine = document.getElementById('status-line');
  const statDetected = document.getElementById('stat-detected');
  const statMatched = document.getElementById('stat-matched');
  const statDisplayed = document.getElementById('stat-displayed');
  const statMissing = document.getElementById('stat-missing');
  const banner = document.getElementById('banner');
  const sortSummary = document.getElementById('sort-summary');
  const primarySort = document.getElementById('primary-sort');
  const minRating = document.getElementById('min-rating');
  const maxPrice = document.getElementById('max-price');
  const applyBtn = document.getElementById('apply-btn');
  const resetBtn = document.getElementById('reset-btn');
  const togglePanelBtn = document.getElementById('toggle-panel-btn');
  const clearCacheBtn = document.getElementById('clear-cache-btn');

  let activeTabId = null;
  let onMeesho = false;

  const PRESET_TO_PRIORITY = {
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

  const CRITERION_LABELS = {
    rating: 'Rating',
    reviews: 'Reviews',
    price: 'Price',
    photoReviews: 'Photo Rev.',
    photoReviewPct: 'Photo %',
    bestValue: 'Best Value',
  };

  function formatPrioritiesSummary(list) {
    const enabled = (Array.isArray(list) ? list : []).filter((p) => p && p.enabled).slice(0, 3);
    if (enabled.length === 0) return 'Order: Default (Meesho Order)';
    return 'Order: ' + enabled.map((p) => `${CRITERION_LABELS[p.criterion] || p.criterion} ${p.dir === 'asc' ? '↑' : '↓'}`).join(' → ');
  }

  function priorityToSelectValue(p1) {
    if (!p1 || !p1.enabled) return 'default';
    for (const [key, spec] of Object.entries(PRESET_TO_PRIORITY)) {
      if (spec.criterion === p1.criterion && spec.dir === p1.dir) return key;
    }
    return 'default';
  }

  function getActiveTab() {
    return new Promise((resolve) => {
      if (!chrome || !chrome.tabs) {
        resolve(null);
        return;
      }
      chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
        resolve(tabs && tabs[0] ? tabs[0] : null);
      });
    });
  }

  function sendTabMessage(tabId, msg) {
    return new Promise((resolve) => {
      if (!tabId) {
        resolve(null);
        return;
      }
      chrome.tabs.sendMessage(tabId, msg, (response) => {
        if (chrome.runtime && chrome.runtime.lastError) {
          resolve(null);
          return;
        }
        resolve(response || null);
      });
    });
  }

  function showBanner(text) {
    banner.textContent = text;
    banner.classList.remove('hidden');
  }

  function hideBanner() {
    banner.classList.add('hidden');
  }

  function syncForm(prefs) {
    const list = storage.normalizeSortPriorities(prefs.sortPriorities);
    primarySort.value = priorityToSelectValue(list[0]);
    minRating.value = String(prefs.minRating || 0);
    maxPrice.value = prefs.maxPrice > 0 ? String(prefs.maxPrice) : '';
    sortSummary.textContent = formatPrioritiesSummary(list);
  }

  function setPageControlsEnabled(enabled) {
    applyBtn.disabled = !enabled;
    resetBtn.disabled = !enabled;
    togglePanelBtn.disabled = !enabled;
  }

  function updateStats(stats) {
    if (!stats) return;
    statDetected.textContent = String(stats.total ?? 0);
    statMatched.textContent = String(stats.matched ?? 0);
    statDisplayed.textContent = String(stats.displayed ?? stats.matched ?? 0);
    statMissing.textContent = String(stats.missingData ?? 0);
  }

  async function init() {
    const prefs = await storage.loadPrefs();
    const cache = await storage.loadPhotoCache();
    syncForm(prefs);
    clearCacheBtn.textContent = `Clear photo cache (${Object.keys(cache).length})`;

    const tab = await getActiveTab();
    if (!tab || !tab.url) {
      statusLine.textContent = 'No active tab';
      setPageControlsEnabled(false);
      return;
    }

    activeTabId = tab.id;
    onMeesho = /^https:\/\/(www\.)?meesho\.com\//i.test(tab.url);

    if (!onMeesho) {
      statusLine.textContent = 'Not on Meesho';
      setPageControlsEnabled(false);
      showBanner('Open meesho.com search or category results to sort products directly on the page. Saved preferences will apply automatically.');
      return;
    }

    const res = await sendTabMessage(activeTabId, { type: 'MSS_GET_STATUS' });
    if (!res || !res.ok) {
      statusLine.textContent = 'Reload Meesho tab to activate';
      setPageControlsEnabled(false);
      showBanner('This Meesho tab was open before the extension was installed or reloaded. Refresh the page to inject SmartSort.');
      return;
    }

    hideBanner();
    setPageControlsEnabled(true);
    syncForm(res.prefs || prefs);
    updateStats(res.stats);
    const cachedCount = res.cacheCount !== undefined ? res.cacheCount : Object.keys(cache).length;
    clearCacheBtn.textContent = `Clear photo cache (${cachedCount})`;
    if (res.sortSummary) sortSummary.textContent = `Order: ${res.sortSummary}`;
    const rowNote = res.stats && res.stats.rowCount > 1 ? ` • ${res.stats.rowCount} rows` : '';
    const totalNote = res.stats && res.stats.reportedTotal ? ` / ${res.stats.reportedTotal.toLocaleString('en-IN')} reported` : '';
    statusLine.textContent = res.isPdp
      ? 'Active on product detail page'
      : res.stats.total > 0
        ? `Loaded ${res.stats.total}${totalNote}${rowNote}`
        : 'Connected • Waiting for product list';
  }

  applyBtn.addEventListener('click', async () => {
    const selectedSort = primarySort.value;
    const current = await storage.loadPrefs();
    const list = storage.normalizeSortPriorities(current.sortPriorities);
    if (selectedSort === 'default') {
      list[0].enabled = false;
    } else if (PRESET_TO_PRIORITY[selectedSort]) {
      const spec = PRESET_TO_PRIORITY[selectedSort];
      list[0] = { enabled: true, criterion: spec.criterion, dir: spec.dir };
      // If P2 or P3 already held this criterion, disable the duplicate slot
      for (let i = 1; i < 3; i++) {
        if (list[i].enabled && list[i].criterion === spec.criterion) {
          list[i].enabled = false;
        }
      }
    }
    const update = {
      sortPriorities: storage.normalizeSortPriorities(list),
      minRating: Math.max(0, parseFloat(minRating.value) || 0),
      maxPrice: Math.max(0, parseFloat(maxPrice.value) || 0),
    };
    const saved = await storage.savePrefs(update);
    syncForm(saved);

    if (onMeesho && activeTabId) {
      const res = await sendTabMessage(activeTabId, { type: 'MSS_APPLY_PREFS', prefs: update });
      if (res && res.ok) {
        updateStats(res.stats);
        if (res.prefs) sortSummary.textContent = formatPrioritiesSummary(res.prefs.sortPriorities);
        statusLine.textContent = `Applied • ${res.stats.displayed ?? res.stats.matched}/${res.stats.total} shown`;
      }
    }
  });

  resetBtn.addEventListener('click', async () => {
    const reset = await storage.resetPrefs();
    syncForm(reset);
    if (onMeesho && activeTabId) {
      const res = await sendTabMessage(activeTabId, { type: 'MSS_RESET' });
      if (res && res.ok) {
        updateStats(res.stats);
        statusLine.textContent = 'Reset to Meesho order';
      }
    }
  });

  togglePanelBtn.addEventListener('click', async () => {
    if (!onMeesho || !activeTabId) return;
    await sendTabMessage(activeTabId, { type: 'MSS_TOGGLE_PANEL' });
  });

  clearCacheBtn.addEventListener('click', async () => {
    await storage.clearPhotoCache();
    clearCacheBtn.textContent = 'Clear photo cache (0)';
    if (onMeesho && activeTabId) {
      await sendTabMessage(activeTabId, { type: 'MSS_CACHE_CLEARED' });
    }
    showBanner('Cached photo-review data cleared.');
  });

  init();
})();
