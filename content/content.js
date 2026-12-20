(function (global) {
  'use strict';

  const NS = (global.MeeshoSmartSort = global.MeeshoSmartSort || {});
  const { parser, storage, extractor, sorting, observer: observerFactory } = NS;

  // Prevent double injection
  if (document.getElementById(extractor.PANEL_ROOT_ID)) return;

  const SCAN_DELAY_MS = 1500; // Polite rate limit between same-origin PDP fetches
  const SCAN_TIMEOUT_MS = 12000;

  let prefs = Object.assign({}, storage.DEFAULT_PREFS);
  let photoCache = {};
  let currentContainer = null;
  let currentContainers = [];
  let currentProducts = [];
  let currentStats = {
    total: 0,
    matched: 0,
    displayed: 0,
    sortedCount: 0,
    reportedTotal: null,
    missingData: 0,
    missingRating: 0,
    missingReviews: 0,
    photoVerified: 0,
    photoPartial: 0,
    rowCount: 0,
  };
  let currentTotalResultsInfo = null;
  let containerInfo = { strategy: 'none', mode: 'none', rowCount: 0, cardCount: 0 };
  let lastLoggedSignature = '';
  let domObserver = null;
  let scanAbortController = null;
  let isScanning = false;
  let scanStatusMessage = 'Optional: fetches product pages one by one (1.5s delay) and caches verified counts.';
  let currentPdpInfo = null;
  let ui = {};

  function sleep(ms, signal) {
    return new Promise((resolve, reject) => {
      const id = setTimeout(resolve, ms);
      if (signal) {
        signal.addEventListener('abort', () => {
          clearTimeout(id);
          reject(new DOMException('Scan cancelled', 'AbortError'));
        }, { once: true });
      }
    });
  }

  function hasActiveAction() {
    return sorting.hasActiveSort(prefs) || sorting.hasActiveFilters(prefs);
  }

  function getCriterionDefaultDir(criterionId) {
    const meta = sorting.CRITERION_MAP && sorting.CRITERION_MAP[criterionId];
    return meta ? meta.defaultDir : 'desc';
  }

  function buildCriterionOptionsHtml() {
    return sorting.SORT_CRITERIA.map((c) => `<option value="${c.id}">${c.label}</option>`).join('');
  }

  function getDraftPriorities() {
    return storage.normalizeSortPriorities(prefs.sortPriorities);
  }

  function countPhotoStats(products) {
    let photoVerified = 0;
    let photoPartial = 0;
    for (const p of products) {
      if (p.photoReviewStatus === 'verified' && p.photoReviewCount !== null) photoVerified++;
      else if (p.photoReviewStatus === 'partial' && p.photoReviewSampleCount) photoPartial++;
    }
    return { photoVerified, photoPartial };
  }

  /**
   * Build the floating SmartSort UI panel inside `#meesho-smartsort-root`.
   */
  function buildUI() {
    const root = document.createElement('div');
    root.id = extractor.PANEL_ROOT_ID;

    root.innerHTML = `
      <button type="button" class="mss-fab mss-hidden" id="mss-fab" aria-label="Open Meesho SmartSort panel">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M3 6h18"></path>
          <path d="M6 12h12"></path>
          <path d="M10 18h4"></path>
        </svg>
        <span>SmartSort</span>
        <span class="mss-fab-badge" id="mss-fab-badge">0</span>
      </button>

      <aside class="mss-panel" id="mss-panel" role="region" aria-label="Meesho SmartSort controls">
        <div class="mss-header">
          <div class="mss-brand">
            <div class="mss-logo" aria-hidden="true">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#ffffff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
                <path d="M3 6h18"></path>
                <path d="M6 12h12"></path>
                <path d="M10 18h4"></path>
              </svg>
            </div>
            <div class="mss-title-wrap">
              <span class="mss-title">Meesho SmartSort</span>
              <span class="mss-status-line">
                <span class="mss-status-dot is-idle" id="mss-status-dot"></span>
                <span id="mss-status-text">Initializing…</span>
              </span>
            </div>
          </div>
          <button type="button" class="mss-icon-btn" id="mss-minimize-btn" title="Minimize SmartSort" aria-label="Minimize SmartSort">–</button>
        </div>

        <div class="mss-body">
          <div class="mss-stats" id="mss-stats">
            <div class="mss-stat-card" title="Total unique product cards detected across all rows">
              <span class="mss-stat-label">Detected</span>
              <span class="mss-stat-value" id="mss-stat-detected">0</span>
            </div>
            <div class="mss-stat-card" title="Products matching active filters across all rows">
              <span class="mss-stat-label">Matching</span>
              <span class="mss-stat-value" id="mss-stat-matched">0</span>
            </div>
            <div class="mss-stat-card" title="Products currently visible on the page">
              <span class="mss-stat-label">Displayed</span>
              <span class="mss-stat-value" id="mss-stat-displayed">0</span>
            </div>
            <div class="mss-stat-card" title="Products missing rating or review/rating count">
              <span class="mss-stat-label">Missing Data</span>
              <span class="mss-stat-value is-muted" id="mss-stat-missing">0</span>
            </div>
          </div>

          <div class="mss-loading-status" id="mss-loading-status">Checking loaded products…</div>

          <div class="mss-notice mss-hidden" id="mss-notice"></div>
          <div class="mss-pdp-box mss-hidden" id="mss-pdp-box"></div>

          <div class="mss-section" id="mss-sort-section">
            <div class="mss-section-header">
              <div class="mss-section-title">Multi-Level Sorting (Up to 3)</div>
              <button type="button" class="mss-mini-link" id="mss-reset-priorities-btn">Reset priorities</button>
            </div>

            <div class="mss-priority-list" id="mss-priority-list">
              ${[0, 1, 2].map((idx) => `
                <div class="mss-priority-row is-disabled" data-priority-index="${idx}" title="${idx === 2 ? 'Optional 3rd tie-breaker' : `Sorting priority ${idx + 1}`}">
                  <input type="checkbox" class="mss-priority-check" id="mss-p-enabled-${idx}" aria-label="Enable priority ${idx + 1}" />
                  <span class="mss-priority-badge">P${idx + 1}</span>
                  <select class="mss-select mss-priority-select" id="mss-p-criterion-${idx}" aria-label="Priority ${idx + 1} criterion">
                    ${buildCriterionOptionsHtml()}
                  </select>
                  <button type="button" class="mss-dir-btn mss-priority-dir" id="mss-p-dir-${idx}" title="Toggle ascending / descending" aria-label="Toggle priority ${idx + 1} direction">↓</button>
                  <div class="mss-move-col">
                    <button type="button" class="mss-move-btn" data-move="up" data-idx="${idx}" title="Move up" aria-label="Move priority ${idx + 1} up" ${idx === 0 ? 'disabled' : ''}>▲</button>
                    <button type="button" class="mss-move-btn" data-move="down" data-idx="${idx}" title="Move down" aria-label="Move priority ${idx + 1} down" ${idx === 2 ? 'disabled' : ''}>▼</button>
                  </div>
                </div>
              `).join('')}
            </div>

            <div class="mss-sort-summary" id="mss-sort-summary">Order: Default (Meesho Order)</div>

            <div class="mss-presets" aria-label="Quick combined sort presets">
              <button type="button" class="mss-chip" data-preset="rating-price-reviews">Rating ↓ · ₹ ↑ · Rev ↓</button>
              <button type="button" class="mss-chip" data-preset="top-rated-100">4★+ &amp; 100+ Rev</button>
              <button type="button" class="mss-chip" data-preset="best-value-500">Best Value ≤₹500</button>
            </div>
          </div>

          <div class="mss-section" id="mss-filter-section">
            <div class="mss-section-title">Filters</div>

            <div class="mss-grid-2">
              <div class="mss-field">
                <label class="mss-label" for="mss-min-rating">Min Rating</label>
                <select class="mss-select" id="mss-min-rating">
                  <option value="0">Any</option>
                  <option value="3">3.0+ ★</option>
                  <option value="3.5">3.5+ ★</option>
                  <option value="4">4.0+ ★</option>
                  <option value="4.2">4.2+ ★</option>
                  <option value="4.5">4.5+ ★</option>
                </select>
              </div>
              <div class="mss-field">
                <label class="mss-label" for="mss-min-reviews">Min Reviews</label>
                <input class="mss-input" id="mss-min-reviews" type="number" min="0" step="10" placeholder="e.g. 100" />
              </div>
            </div>

            <div class="mss-grid-2">
              <div class="mss-field">
                <label class="mss-label" for="mss-max-price">Max Price (₹)</label>
                <input class="mss-input" id="mss-max-price" type="number" min="0" step="50" placeholder="e.g. 500" />
              </div>
              <div class="mss-field">
                <label class="mss-label" for="mss-min-photos">Min Photo Rev.</label>
                <input class="mss-input" id="mss-min-photos" type="number" min="0" step="1" placeholder="e.g. 5" />
              </div>
            </div>

            <label class="mss-toggle-row" for="mss-only-photos">
              <span>Only products with photo reviews</span>
              <input type="checkbox" id="mss-only-photos" />
            </label>
          </div>

          <div class="mss-section" id="mss-photo-section">
            <div class="mss-section-header">
              <div class="mss-section-title">Customer Photo Reviews</div>
              <span class="mss-pill-count" id="mss-stat-photos">0 verified</span>
            </div>
            <div class="mss-photo-box">
              <div class="mss-row">
                <select class="mss-select" id="mss-batch-size" aria-label="Max products to scan" style="width: 96px; flex-shrink: 0;">
                  <option value="5">Scan 5</option>
                  <option value="8">Scan 8</option>
                  <option value="12">Scan 12</option>
                  <option value="20">Scan 20</option>
                </select>
                <button type="button" class="mss-btn mss-btn-secondary mss-btn-small" id="mss-scan-btn" style="flex: 1;">
                  Scan Photo Reviews
                </button>
                <button type="button" class="mss-btn mss-btn-danger mss-btn-small mss-hidden" id="mss-stop-scan-btn">
                  Stop
                </button>
              </div>
              <div class="mss-progress mss-hidden" id="mss-scan-progress-wrap">
                <div class="mss-progress-fill" id="mss-scan-progress-fill"></div>
              </div>
              <p class="mss-photo-note" id="mss-photo-note"></p>
            </div>
          </div>

          <div class="mss-footer-opts">
            <label class="mss-toggle-row" for="mss-auto-sort" style="font-size:11px; color: var(--mss-muted);">
              <span>Auto-sort new items</span>
              <input type="checkbox" id="mss-auto-sort" />
            </label>
            <label class="mss-toggle-row" for="mss-show-badges" style="font-size:11px; color: var(--mss-muted);">
              <span>Card badges</span>
              <input type="checkbox" id="mss-show-badges" />
            </label>
          </div>
        </div>

        <div class="mss-actions">
          <button type="button" class="mss-btn mss-btn-primary" id="mss-apply-btn">Apply Sort</button>
          <button type="button" class="mss-btn mss-btn-secondary" id="mss-reset-btn">Reset</button>
        </div>
      </aside>
    `;

    document.body.appendChild(root);

    ui = {
      root,
      fab: root.querySelector('#mss-fab'),
      fabBadge: root.querySelector('#mss-fab-badge'),
      panel: root.querySelector('#mss-panel'),
      statusDot: root.querySelector('#mss-status-dot'),
      statusText: root.querySelector('#mss-status-text'),
      minimizeBtn: root.querySelector('#mss-minimize-btn'),
      statDetected: root.querySelector('#mss-stat-detected'),
      statMatched: root.querySelector('#mss-stat-matched'),
      statDisplayed: root.querySelector('#mss-stat-displayed'),
      statMissing: root.querySelector('#mss-stat-missing'),
      statPhotos: root.querySelector('#mss-stat-photos'),
      loadingStatus: root.querySelector('#mss-loading-status'),
      notice: root.querySelector('#mss-notice'),
      pdpBox: root.querySelector('#mss-pdp-box'),
      resetPrioritiesBtn: root.querySelector('#mss-reset-priorities-btn'),
      sortSummary: root.querySelector('#mss-sort-summary'),
      priorityRows: [0, 1, 2].map((idx) => ({
        row: root.querySelector(`.mss-priority-row[data-priority-index="${idx}"]`),
        enabled: root.querySelector(`#mss-p-enabled-${idx}`),
        criterion: root.querySelector(`#mss-p-criterion-${idx}`),
        dir: root.querySelector(`#mss-p-dir-${idx}`),
        up: root.querySelector(`.mss-move-btn[data-move="up"][data-idx="${idx}"]`),
        down: root.querySelector(`.mss-move-btn[data-move="down"][data-idx="${idx}"]`),
      })),
      minRating: root.querySelector('#mss-min-rating'),
      minReviews: root.querySelector('#mss-min-reviews'),
      maxPrice: root.querySelector('#mss-max-price'),
      minPhotos: root.querySelector('#mss-min-photos'),
      onlyPhotos: root.querySelector('#mss-only-photos'),
      batchSize: root.querySelector('#mss-batch-size'),
      scanBtn: root.querySelector('#mss-scan-btn'),
      stopScanBtn: root.querySelector('#mss-stop-scan-btn'),
      progressWrap: root.querySelector('#mss-scan-progress-wrap'),
      progressFill: root.querySelector('#mss-scan-progress-fill'),
      photoNote: root.querySelector('#mss-photo-note'),
      autoSort: root.querySelector('#mss-auto-sort'),
      showBadges: root.querySelector('#mss-show-badges'),
      applyBtn: root.querySelector('#mss-apply-btn'),
      resetBtn: root.querySelector('#mss-reset-btn'),
      presets: Array.from(root.querySelectorAll('.mss-chip[data-preset]')),
    };

    bindUIEvents();
  }

  function syncControlsFromPrefs() {
    if (!ui.root) return;
    const normalized = storage.normalizeSortPriorities(prefs.sortPriorities);
    prefs.sortPriorities = normalized;

    // Collect criteria used by enabled rows to prevent duplicate selection
    const usedEnabled = new Set(normalized.filter((p) => p.enabled).map((p) => p.criterion));

    for (let i = 0; i < 3; i++) {
      const slot = normalized[i];
      const r = ui.priorityRows[i];
      r.enabled.checked = slot.enabled;
      r.criterion.value = slot.criterion;
      r.dir.textContent = slot.dir === 'asc' ? '↑' : '↓';
      r.dir.title = slot.dir === 'asc' ? 'Ascending (Low → High) — click to flip' : 'Descending (High → Low) — click to flip';
      r.row.classList.toggle('is-enabled', slot.enabled);
      r.row.classList.toggle('is-disabled', !slot.enabled);
      r.dir.disabled = !slot.enabled;

      // Disable options already active in another enabled row
      for (const opt of Array.from(r.criterion.options)) {
        opt.disabled = opt.value !== slot.criterion && usedEnabled.has(opt.value);
      }
    }

    if (ui.sortSummary) {
      ui.sortSummary.textContent = `Order: ${sorting.describeSortOrder(prefs)}`;
    }

    ui.minRating.value = String(prefs.minRating || 0);
    ui.minReviews.value = prefs.minReviews > 0 ? String(prefs.minReviews) : '';
    ui.maxPrice.value = prefs.maxPrice > 0 ? String(prefs.maxPrice) : '';
    ui.minPhotos.value = prefs.minPhotoReviews > 0 ? String(prefs.minPhotoReviews) : '';
    ui.onlyPhotos.checked = Boolean(prefs.onlyWithPhotoReviews);
    ui.batchSize.value = String(prefs.scanBatchSize || 8);
    ui.autoSort.checked = Boolean(prefs.autoSortOnLoad);
    ui.showBadges.checked = Boolean(prefs.showBadges);

    if (prefs.panelCollapsed) {
      ui.panel.classList.add('mss-hidden');
      ui.fab.classList.remove('mss-hidden');
    } else {
      ui.panel.classList.remove('mss-hidden');
      ui.fab.classList.add('mss-hidden');
    }
  }

  function readPrefsFromControls() {
    const sortPriorities = storage.normalizeSortPriorities(
      ui.priorityRows.map((r, idx) => ({
        enabled: Boolean(r.enabled.checked),
        criterion: r.criterion.value,
        dir: (prefs.sortPriorities && prefs.sortPriorities[idx] && prefs.sortPriorities[idx].dir) || getCriterionDefaultDir(r.criterion.value),
      }))
    );
    return {
      sortPriorities,
      minRating: Math.max(0, parseFloat(ui.minRating.value) || 0),
      minReviews: Math.max(0, parseInt(ui.minReviews.value, 10) || 0),
      maxPrice: Math.max(0, parseFloat(ui.maxPrice.value) || 0),
      minPhotoReviews: Math.max(0, parseInt(ui.minPhotos.value, 10) || 0),
      onlyWithPhotoReviews: Boolean(ui.onlyPhotos.checked),
      scanBatchSize: Math.max(1, Math.min(20, parseInt(ui.batchSize.value, 10) || 8)),
      autoSortOnLoad: Boolean(ui.autoSort.checked),
      showBadges: Boolean(ui.showBadges.checked),
    };
  }

  function setStatus(text, tone = 'ready') {
    if (!ui.statusText) return;
    ui.statusText.textContent = text;
    ui.statusDot.classList.remove('is-idle', 'is-warn', 'is-scanning');
    if (tone === 'idle') ui.statusDot.classList.add('is-idle');
    else if (tone === 'warn') ui.statusDot.classList.add('is-warn');
    else if (tone === 'scanning') ui.statusDot.classList.add('is-scanning');
  }

  function renderStatsAndNotice() {
    if (!ui.root) return;
    ui.statDetected.textContent = String(currentStats.total);
    ui.statMatched.textContent = String(currentStats.matched);
    ui.statDisplayed.textContent = String(currentStats.displayed);
    ui.statMissing.textContent = String(currentStats.missingData);
    ui.statMissing.title = `Missing rating: ${currentStats.missingRating} • Missing reviews/ratings count: ${currentStats.missingReviews}`;
    ui.statPhotos.textContent = `${currentStats.photoVerified} verified`;
    ui.fabBadge.textContent = currentStats.total > 0 ? `${currentStats.displayed}/${currentStats.total}` : '0';
    ui.photoNote.textContent = scanStatusMessage;

    const onPdp = extractor.isProductDetailPage();
    if (onPdp && currentPdpInfo) {
      ui.pdpBox.classList.remove('mss-hidden');
      const photoText = currentPdpInfo.status === 'verified' && currentPdpInfo.photoReviewCount !== null
        ? `${currentPdpInfo.photoReviewCount} verified customer photos`
        : currentPdpInfo.status === 'partial' && currentPdpInfo.photoReviewSampleCount
          ? `${currentPdpInfo.photoReviewSampleCount}+ visible (scroll reviews for total)`
          : 'Not detected yet (scroll to Ratings & Reviews)';
      ui.pdpBox.innerHTML = '';
      const heading = document.createElement('strong');
      heading.textContent = 'Product Page Detected';
      const line1 = document.createElement('span');
      line1.textContent = `Photo Reviews: ${photoText}`;
      const line2 = document.createElement('span');
      line2.style.color = '#665f6d';
      line2.style.fontSize = '11px';
      line2.textContent = `Cached under product ID ${currentPdpInfo.productId || '—'}`;
      ui.pdpBox.appendChild(heading);
      ui.pdpBox.appendChild(line1);
      ui.pdpBox.appendChild(line2);
    } else {
      ui.pdpBox.classList.add('mss-hidden');
    }

    if (ui.loadingStatus) {
      if (currentStats.total === 0) {
        ui.loadingStatus.textContent = 'No products loaded yet. Open a Meesho search or category page.';
      } else if (currentStats.reportedTotal && currentStats.reportedTotal > currentStats.total) {
        const totalFmt = currentStats.reportedTotal.toLocaleString('en-IN');
        const sortedPart = sorting.hasActiveSort(prefs) ? `Sorting ${currentStats.sortedCount}` : `Detected ${currentStats.total}`;
        ui.loadingStatus.textContent = `${sortedPart} of ${currentStats.total} loaded products (Meesho reports ${totalFmt} total). Scroll down to load more.`;
      } else if (currentStats.reportedTotal) {
        const totalFmt = currentStats.reportedTotal.toLocaleString('en-IN');
        ui.loadingStatus.textContent = `Detected ${currentStats.total} loaded products (Meesho reports ${totalFmt} total) • Sorted: ${currentStats.sortedCount}.`;
      } else {
        ui.loadingStatus.textContent = `Sorting ${currentStats.sortedCount} of ${currentStats.total} currently loaded products. Scroll down to load more.`;
      }
    }

    const activePriorities = sorting.getActivePriorities(prefs);
    const usesPhotos = activePriorities.some((p) => p.criterion === 'photoReviews' || p.criterion === 'photoReviewPct');

    // Notice banner for edge cases
    let noticeMsg = '';
    if (currentStats.total === 0 && !onPdp) {
      noticeMsg = 'No Meesho product grid detected on this page yet. Open a search or category page, or scroll to load listings.';
    } else if (
      (usesPhotos || prefs.onlyWithPhotoReviews || prefs.minPhotoReviews > 0) &&
      currentStats.photoVerified === 0 &&
      currentStats.total > 0
    ) {
      noticeMsg = 'No verified photo-review counts cached for these items yet. Click "Scan Photo Reviews" below to inspect them politely.';
    } else if (currentStats.total > 0 && currentStats.matched === 0 && sorting.hasActiveFilters(prefs)) {
      noticeMsg = '0 products match your current filters. Relax a filter or click Reset.';
    }

    if (noticeMsg) {
      ui.notice.textContent = noticeMsg;
      ui.notice.classList.remove('mss-hidden');
    } else {
      ui.notice.classList.add('mss-hidden');
    }
  }

  /**
   * Extract products from DOM and apply active sort/filters without triggering observer loops.
   */
  function refreshAndApply({ forceApply = false } = {}) {
    const run = () => {
      // If currently viewing a Meesho product detail page, inspect & cache its review data passively
      if (extractor.isProductDetailPage()) {
        const { productId } = parser.normalizeProductUrl(global.location.href, global.location.origin);
        if (productId) {
          const pdpResult = extractor.inspectProductDetailDocument(document);
          currentPdpInfo = Object.assign({ productId }, pdpResult);
          if (pdpResult.status === 'verified' || pdpResult.status === 'partial') {
            photoCache[productId] = Object.assign({}, pdpResult, { updatedAt: Date.now() });
            storage.setPhotoCacheEntries({ [productId]: pdpResult });
          }
        }
      } else {
        currentPdpInfo = null;
      }

      const extracted = extractor.extractAllProducts(photoCache, document);
      currentContainer = extracted.container;
      currentContainers = extracted.containers || (extracted.container ? [{ element: extracted.container, cards: extracted.products.map((p) => p.cardRoot), capacity: extracted.products.length, trailingAnchor: null }] : []);
      currentProducts = extracted.products;
      currentTotalResultsInfo = extracted.totalResultsInfo || null;
      containerInfo = extracted.containerInfo;

      const reportedTotal = currentTotalResultsInfo ? currentTotalResultsInfo.totalResults : null;
      const photoCounts = countPhotoStats(currentProducts);
      const missingCounts = sorting.countMissingData(currentProducts);
      const rowCount = currentContainers.length;
      const rowLabel = rowCount > 1 ? ` • ${rowCount} rows` : '';

      if (currentContainers.length === 0 || currentProducts.length === 0) {
        currentStats = {
          total: 0,
          matched: 0,
          displayed: 0,
          sortedCount: 0,
          reportedTotal,
          missingData: 0,
          missingRating: 0,
          missingReviews: 0,
          photoVerified: 0,
          photoPartial: 0,
          rowCount: 0,
        };
        if (extractor.isProductDetailPage()) setStatus('Product page', 'idle');
        else setStatus('No product list', 'idle');
        renderStatsAndNotice();
        return;
      }

      const diagSig = `${containerInfo.mode}|${rowCount}|${currentProducts.length}|${reportedTotal}|${missingCounts.missingEither}`;
      if (diagSig !== lastLoggedSignature) {
        lastLoggedSignature = diagSig;
        console.info(
          `[SmartSort] Loaded ${currentProducts.length} products across ${rowCount} container(s) (${containerInfo.mode}, reported total: ${reportedTotal ?? 'unavailable'}, missing rating/reviews: ${missingCounts.missingEither}).`
        );
      }

      if (forceApply || (prefs.autoSortOnLoad && hasActiveAction())) {
        const res = sorting.applyToDom(currentContainers, currentProducts, prefs);
        const sortedCount = sorting.hasActiveSort(prefs) ? res.matched : 0;
        currentStats = {
          total: res.total,
          matched: res.matched,
          displayed: res.displayed,
          sortedCount,
          reportedTotal,
          missingData: res.missingData,
          missingRating: res.missingRating,
          missingReviews: res.missingReviews,
          photoVerified: photoCounts.photoVerified,
          photoPartial: photoCounts.photoPartial,
          rowCount,
        };
        setStatus(
          hasActiveAction()
            ? `Active • ${res.displayed}/${res.total}${rowLabel}`
            : `Ready • ${res.total}${rowLabel}`,
          hasActiveAction() ? 'ready' : 'idle'
        );
      } else {
        sorting.computeBestValueScores(currentProducts);
        const matched = currentProducts.filter((p) => sorting.matchesFilters(p, prefs)).length;
        let displayed = 0;
        for (const p of currentProducts) {
          if (sorting.isCardDisplayed(p.cardRoot)) displayed++;
        }
        currentStats = {
          total: currentProducts.length,
          matched,
          displayed,
          sortedCount: 0,
          reportedTotal,
          missingData: missingCounts.missingEither,
          missingRating: missingCounts.missingRating,
          missingReviews: missingCounts.missingReviews,
          photoVerified: photoCounts.photoVerified,
          photoPartial: photoCounts.photoPartial,
          rowCount,
        };
        setStatus(`Ready • ${currentProducts.length}${rowLabel}`, 'idle');
      }

      renderStatsAndNotice();
    };

    if (domObserver) domObserver.runWithoutObserving(run);
    else run();
  }

  async function applyCurrentSettings() {
    prefs = await storage.savePrefs(readPrefsFromControls());
    syncControlsFromPrefs();
    refreshAndApply({ forceApply: true });
  }

  async function resetAll() {
    stopPhotoScan();
    prefs = await storage.resetPrefs();
    syncControlsFromPrefs();
    if (domObserver) {
      domObserver.runWithoutObserving(() => {
        if (currentContainers.length > 0 && currentProducts.length > 0) {
          sorting.restoreOriginalOrder(currentContainers, currentProducts);
        } else {
          sorting.clearBadges(document);
        }
      });
    } else if (currentContainers.length > 0 && currentProducts.length > 0) {
      sorting.restoreOriginalOrder(currentContainers, currentProducts);
    }
    refreshAndApply({ forceApply: false });
    setStatus('Reset to default', 'idle');
  }

  async function applyPreset(presetName) {
    let update = {};
    if (presetName === 'rating-price-reviews') {
      update = {
        sortPriorities: [
          { enabled: true, criterion: 'rating', dir: 'desc' },
          { enabled: true, criterion: 'price', dir: 'asc' },
          { enabled: true, criterion: 'reviews', dir: 'desc' },
        ],
      };
    } else if (presetName === 'top-rated-100') {
      update = {
        sortPriorities: [
          { enabled: true, criterion: 'rating', dir: 'desc' },
          { enabled: true, criterion: 'reviews', dir: 'desc' },
          { enabled: false, criterion: 'price', dir: 'asc' },
        ],
        minRating: 4,
        minReviews: 100,
      };
    } else if (presetName === 'best-value-500') {
      update = {
        sortPriorities: [
          { enabled: true, criterion: 'bestValue', dir: 'desc' },
          { enabled: true, criterion: 'reviews', dir: 'desc' },
          { enabled: false, criterion: 'price', dir: 'asc' },
        ],
        minRating: 0,
        maxPrice: 500,
      };
    }
    prefs = await storage.savePrefs(update);
    syncControlsFromPrefs();
    refreshAndApply({ forceApply: true });
  }

  function stopPhotoScan() {
    if (scanAbortController) {
      scanAbortController.abort();
      scanAbortController = null;
    }
    isScanning = false;
    if (ui.scanBtn) ui.scanBtn.classList.remove('mss-hidden');
    if (ui.stopScanBtn) ui.stopScanBtn.classList.add('mss-hidden');
    if (ui.progressWrap) ui.progressWrap.classList.add('mss-hidden');
  }

  /**
   * Fetch a single Meesho product page (same-origin) with timeout and polite headers.
   * Stops immediately on HTTP 403/429 or CAPTCHA indicators — never bypasses blocks!
   */
  async function fetchProductPhotoInfo(url, signal) {
    const timeoutController = new AbortController();
    const timer = setTimeout(() => timeoutController.abort(), SCAN_TIMEOUT_MS);

    const onParentAbort = () => timeoutController.abort();
    if (signal) signal.addEventListener('abort', onParentAbort, { once: true });

    try {
      const response = await fetch(url, {
        method: 'GET',
        credentials: 'same-origin',
        headers: { Accept: 'text/html,application/xhtml+xml' },
        signal: timeoutController.signal,
      });

      if (response.status === 403 || response.status === 429) {
        return { blocked: true, status: 'error', photoReviewCount: null, photoReviewSampleCount: null, source: `http-${response.status}` };
      }
      if (!response.ok) {
        return { status: 'error', photoReviewCount: null, photoReviewSampleCount: null, source: `http-${response.status}` };
      }

      const html = await response.text();
      if (/captcha|verify you are human|access denied|cf-challenge/i.test(html.slice(0, 6000))) {
        return { blocked: true, status: 'error', photoReviewCount: null, photoReviewSampleCount: null, source: 'challenge-detected' };
      }

      const doc = new DOMParser().parseFromString(html, 'text/html');
      return extractor.inspectProductDetailDocument(doc);
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onParentAbort);
    }
  }

  /**
   * Opt-in, rate-limited, cached batch scanner for customer photo reviews.
   */
  async function startPhotoScan() {
    if (isScanning) return;
    if (currentProducts.length === 0) {
      scanStatusMessage = 'No products detected on this page to scan.';
      renderStatsAndNotice();
      return;
    }

    const batchSize = Math.max(1, Math.min(20, parseInt(ui.batchSize.value, 10) || prefs.scanBatchSize || 8));
    prefs = await storage.savePrefs({ scanBatchSize: batchSize });

    const candidates = currentProducts.filter((p) => {
      if (!p.productId || !p.url) return false;
      const cached = photoCache[p.productId];
      return !cached || cached.status === 'error';
    }).slice(0, batchSize);

    if (candidates.length === 0) {
      scanStatusMessage = 'All visible products already have cached photo-review check results.';
      renderStatsAndNotice();
      return;
    }

    isScanning = true;
    scanAbortController = new AbortController();
    const signal = scanAbortController.signal;

    ui.scanBtn.classList.add('mss-hidden');
    ui.stopScanBtn.classList.remove('mss-hidden');
    ui.progressWrap.classList.remove('mss-hidden');
    ui.progressFill.style.width = '0%';
    setStatus(`Scanning 0/${candidates.length}…`, 'scanning');

    let verifiedFound = 0;
    let partialFound = 0;
    let unavailableFound = 0;
    let stoppedReason = null;

    try {
      for (let i = 0; i < candidates.length; i++) {
        if (signal.aborted) break;
        const item = candidates[i];
        scanStatusMessage = `Checking ${i + 1}/${candidates.length}: ${(item.name || item.productId).slice(0, 32)}…`;
        ui.photoNote.textContent = scanStatusMessage;
        setStatus(`Scanning ${i + 1}/${candidates.length}…`, 'scanning');

        let result;
        try {
          result = await fetchProductPhotoInfo(item.url, signal);
        } catch (err) {
          if (err && err.name === 'AbortError' && signal.aborted) {
            stoppedReason = 'cancelled';
            break;
          }
          result = { status: 'error', photoReviewCount: null, photoReviewSampleCount: null, source: 'network-error' };
        }

        if (result.blocked) {
          stoppedReason = `Stopped politely (${result.source}). Meesho rate-limited or challenged the request.`;
          break;
        }

        photoCache[item.productId] = Object.assign({}, result, { updatedAt: Date.now() });
        await storage.setPhotoCacheEntries({ [item.productId]: result });

        if (result.status === 'verified') verifiedFound++;
        else if (result.status === 'partial') partialFound++;
        else unavailableFound++;

        const pct = Math.round(((i + 1) / candidates.length) * 100);
        ui.progressFill.style.width = `${pct}%`;

        // Live-update sort/badges if photo sort or filter is active
        refreshAndApply({ forceApply: hasActiveAction() });

        if (i < candidates.length - 1) {
          await sleep(SCAN_DELAY_MS, signal);
        }
      }
    } catch (err) {
      if (err && err.name === 'AbortError') {
        stoppedReason = 'cancelled';
      } else {
        stoppedReason = 'Scan encountered an unexpected error.';
        console.warn('[SmartSort] Photo scan error:', err);
      }
    } finally {
      isScanning = false;
      scanAbortController = null;
      ui.scanBtn.classList.remove('mss-hidden');
      ui.stopScanBtn.classList.add('mss-hidden');
      ui.progressWrap.classList.add('mss-hidden');

      if (stoppedReason === 'cancelled') {
        scanStatusMessage = `Scan stopped. Saved ${verifiedFound} verified, ${partialFound} partial.`;
      } else if (stoppedReason) {
        scanStatusMessage = stoppedReason;
      } else {
        scanStatusMessage = `Done: ${verifiedFound} verified, ${partialFound} partial, ${unavailableFound} unavailable in SSR HTML.`;
      }

      refreshAndApply({ forceApply: hasActiveAction() });
      setStatus(stoppedReason ? 'Scan paused' : `Ready • ${currentStats.total}`, stoppedReason ? 'warn' : 'ready');
    }
  }

  function bindUIEvents() {
    ui.minimizeBtn.addEventListener('click', async () => {
      prefs = await storage.savePrefs({ panelCollapsed: true });
      syncControlsFromPrefs();
    });

    ui.fab.addEventListener('click', async () => {
      prefs = await storage.savePrefs({ panelCollapsed: false });
      syncControlsFromPrefs();
    });

    ui.resetPrioritiesBtn.addEventListener('click', async () => {
      prefs = await storage.savePrefs({ sortPriorities: storage.cloneDefaultPriorities() });
      syncControlsFromPrefs();
      refreshAndApply({ forceApply: true });
    });

    ui.priorityRows.forEach((r, idx) => {
      r.enabled.addEventListener('change', () => {
        const list = getDraftPriorities();
        list[idx].enabled = Boolean(r.enabled.checked);
        // Ensure uniqueness when enabling a row whose criterion matches another enabled row
        if (list[idx].enabled) {
          const used = new Set(list.filter((s, j) => j !== idx && s.enabled).map((s) => s.criterion));
          if (used.has(list[idx].criterion)) {
            const alt = sorting.SORT_CRITERIA.find((c) => !used.has(c.id));
            if (alt) {
              list[idx].criterion = alt.id;
              list[idx].dir = alt.defaultDir;
            }
          }
        }
        prefs.sortPriorities = storage.normalizeSortPriorities(list);
        syncControlsFromPrefs();
      });

      r.criterion.addEventListener('change', () => {
        const list = getDraftPriorities();
        const nextCrit = r.criterion.value;
        list[idx].criterion = nextCrit;
        list[idx].dir = getCriterionDefaultDir(nextCrit);
        list[idx].enabled = true; // Auto-enable when user picks a criterion
        prefs.sortPriorities = storage.normalizeSortPriorities(list);
        syncControlsFromPrefs();
      });

      r.dir.addEventListener('click', () => {
        const list = getDraftPriorities();
        if (!list[idx].enabled) return;
        list[idx].dir = list[idx].dir === 'asc' ? 'desc' : 'asc';
        prefs.sortPriorities = list;
        syncControlsFromPrefs();
      });

      r.up.addEventListener('click', () => {
        if (idx === 0) return;
        const list = getDraftPriorities();
        const tmp = list[idx - 1];
        list[idx - 1] = list[idx];
        list[idx] = tmp;
        prefs.sortPriorities = list;
        syncControlsFromPrefs();
      });

      r.down.addEventListener('click', () => {
        if (idx >= 2) return;
        const list = getDraftPriorities();
        const tmp = list[idx + 1];
        list[idx + 1] = list[idx];
        list[idx] = tmp;
        prefs.sortPriorities = list;
        syncControlsFromPrefs();
      });
    });

    ui.applyBtn.addEventListener('click', applyCurrentSettings);
    ui.resetBtn.addEventListener('click', resetAll);

    ui.autoSort.addEventListener('change', async () => {
      prefs = await storage.savePrefs({ autoSortOnLoad: ui.autoSort.checked });
    });

    ui.showBadges.addEventListener('change', async () => {
      prefs = await storage.savePrefs({ showBadges: ui.showBadges.checked });
      refreshAndApply({ forceApply: hasActiveAction() });
    });

    ui.scanBtn.addEventListener('click', startPhotoScan);
    ui.stopScanBtn.addEventListener('click', stopPhotoScan);

    for (const chip of ui.presets) {
      chip.addEventListener('click', () => applyPreset(chip.dataset.preset));
    }

    // Pressing Enter inside numeric filter inputs applies immediately
    for (const input of [ui.minReviews, ui.maxPrice, ui.minPhotos]) {
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') applyCurrentSettings();
      });
    }
  }

  /**
   * Message bridge for the extension popup to query live tab status & push updates.
   */
  function registerMessageListener() {
    if (typeof chrome === 'undefined' || !chrome.runtime || !chrome.runtime.onMessage) return;

    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if (!message || typeof message !== 'object') return false;

      if (message.type === 'MSS_GET_STATUS') {
        sendResponse({
          ok: true,
          url: global.location.href,
          isPdp: extractor.isProductDetailPage(),
          stats: currentStats,
          sortSummary: sorting.describeSortOrder(prefs),
          containerInfo,
          prefs,
          cacheCount: Object.keys(photoCache).length,
          isScanning,
        });
        return false;
      }

      if (message.type === 'MSS_APPLY_PREFS') {
        (async () => {
          prefs = await storage.savePrefs(message.prefs || {});
          syncControlsFromPrefs();
          refreshAndApply({ forceApply: true });
          sendResponse({ ok: true, stats: currentStats, prefs });
        })();
        return true;
      }

      if (message.type === 'MSS_TOGGLE_PANEL') {
        (async () => {
          const next = typeof message.collapsed === 'boolean' ? message.collapsed : !prefs.panelCollapsed;
          prefs = await storage.savePrefs({ panelCollapsed: next });
          syncControlsFromPrefs();
          sendResponse({ ok: true, panelCollapsed: next });
        })();
        return true;
      }

      if (message.type === 'MSS_RESET') {
        (async () => {
          await resetAll();
          sendResponse({ ok: true, stats: currentStats, prefs });
        })();
        return true;
      }

      if (message.type === 'MSS_CACHE_CLEARED') {
        photoCache = {};
        scanStatusMessage = 'Photo-review cache cleared.';
        refreshAndApply({ forceApply: hasActiveAction() });
        sendResponse({ ok: true });
        return false;
      }

      return false;
    });
  }

  async function init() {
    try {
      prefs = await storage.loadPrefs();
      photoCache = await storage.loadPhotoCache();
    } catch (err) {
      console.warn('[SmartSort] Init storage warning:', err);
    }

    buildUI();
    syncControlsFromPrefs();
    registerMessageListener();

    domObserver = observerFactory.createObserver({
      debounceMs: 420,
      maxWaitMs: 1500,
      onContentChange: () => {
        refreshAndApply({ forceApply: false });
      },
      onRouteChange: () => {
        stopPhotoScan();
        extractor.resetIndexing();
        // Give Next.js a moment to swap route DOM cleanly
        setTimeout(() => {
          refreshAndApply({ forceApply: false });
        }, 500);
        setTimeout(() => {
          refreshAndApply({ forceApply: false });
        }, 1200);
      },
    });

    domObserver.start();
    refreshAndApply({ forceApply: false });

    // Re-check once more shortly after load for client-hydrated Meesho grids
    setTimeout(() => {
      if (currentStats.total === 0) refreshAndApply({ forceApply: false });
    }, 1000);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})(window);
