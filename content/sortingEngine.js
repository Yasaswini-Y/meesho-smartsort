(function (global) {
  'use strict';

  const NS = (global.MeeshoSmartSort = global.MeeshoSmartSort || {});

  const HIDDEN_CLASS = 'mss-card-hidden';
  const BADGE_ATTR = 'data-smartsort-badge';

  const SORT_CRITERIA = [
    { id: 'rating', label: 'Rating', shortLabel: 'Rating', field: 'rating', defaultDir: 'desc' },
    { id: 'reviews', label: 'Number of Reviews', shortLabel: 'Reviews', field: 'effectiveReviewCount', defaultDir: 'desc' },
    { id: 'price', label: 'Price', shortLabel: 'Price', field: 'price', defaultDir: 'asc' },
    { id: 'photoReviews', label: 'Number of Photo Reviews', shortLabel: 'Photo Rev.', field: 'photoReviewCount', defaultDir: 'desc' },
    { id: 'photoReviewPct', label: 'Photo Review Percentage', shortLabel: 'Photo %', field: 'photoReviewPercentage', defaultDir: 'desc' },
    { id: 'bestValue', label: 'Best Value Score', shortLabel: 'Best Value', field: 'bestValueScore', defaultDir: 'desc' },
  ];

  const CRITERION_MAP = Object.fromEntries(SORT_CRITERIA.map((c) => [c.id, c]));

  const SORT_OPTIONS = [
    { id: 'default', label: 'Default (Meesho Order)', field: 'default', defaultDir: 'asc' },
    ...SORT_CRITERIA,
  ];

  // Legacy preset map kept for backward compatibility with older callers/tests/popup
  const SORT_PRESET_MAP = {
    default: { field: 'default', dir: 'asc' },
    'reviews-desc': { field: 'effectiveReviewCount', dir: 'desc', criterion: 'reviews' },
    'reviews-asc': { field: 'effectiveReviewCount', dir: 'asc', criterion: 'reviews' },
    'rating-desc': { field: 'rating', dir: 'desc', criterion: 'rating' },
    'rating-asc': { field: 'rating', dir: 'asc', criterion: 'rating' },
    'price-asc': { field: 'price', dir: 'asc', criterion: 'price' },
    'price-desc': { field: 'price', dir: 'desc', criterion: 'price' },
    'photo-reviews-desc': { field: 'photoReviewCount', dir: 'desc', criterion: 'photoReviews' },
    'photo-review-pct-desc': { field: 'photoReviewPercentage', dir: 'desc', criterion: 'photoReviewPct' },
    'best-value': { field: 'bestValueScore', dir: 'desc', criterion: 'bestValue' },
    none: { field: 'none', dir: 'desc' },
  };

  function resolveSortSpec(sortId, dirOverride) {
    const base = SORT_PRESET_MAP[sortId] || SORT_PRESET_MAP.default;
    if (base.field === 'default' || base.field === 'none') {
      return { field: base.field, dir: base.dir };
    }
    const dir = dirOverride === 'asc' || dirOverride === 'desc' ? dirOverride : base.dir;
    return { field: base.field, dir };
  }

  /**
   * Resolve up to 3 enabled, unique, lexicographically ordered sorting priorities from `prefs`.
   * Seamlessly supports both the new `prefs.sortPriorities` array and legacy `primarySort`/`secondarySort`.
   */
  function getActivePriorities(prefs) {
    if (!prefs || typeof prefs !== 'object') return [];
    const seenCriteria = new Set();
    const result = [];

    if (Array.isArray(prefs.sortPriorities)) {
      for (const entry of prefs.sortPriorities) {
        if (result.length >= 3) break;
        if (!entry || !entry.enabled) continue;
        const meta = CRITERION_MAP[entry.criterion];
        if (!meta) continue;
        if (seenCriteria.has(meta.id)) continue;
        seenCriteria.add(meta.id);
        const dir = entry.dir === 'asc' || entry.dir === 'desc' ? entry.dir : meta.defaultDir;
        result.push({
          criterion: meta.id,
          field: meta.field,
          label: meta.label,
          shortLabel: meta.shortLabel,
          dir,
        });
      }
      return result;
    }

    // Legacy fallback (primarySort / secondarySort)
    const p1 = resolveSortSpec(prefs.primarySort, prefs.primaryDir);
    if (p1.field !== 'default' && p1.field !== 'none') {
      const meta1 = SORT_CRITERIA.find((c) => c.field === p1.field);
      if (meta1) {
        seenCriteria.add(meta1.id);
        result.push({
          criterion: meta1.id,
          field: meta1.field,
          label: meta1.label,
          shortLabel: meta1.shortLabel,
          dir: p1.dir,
        });
      }
    }
    const p2 = resolveSortSpec(prefs.secondarySort, prefs.secondaryDir);
    if (p2.field !== 'default' && p2.field !== 'none') {
      const meta2 = SORT_CRITERIA.find((c) => c.field === p2.field);
      if (meta2 && !seenCriteria.has(meta2.id)) {
        seenCriteria.add(meta2.id);
        result.push({
          criterion: meta2.id,
          field: meta2.field,
          label: meta2.label,
          shortLabel: meta2.shortLabel,
          dir: p2.dir,
        });
      }
    }
    return result;
  }

  function hasActiveSort(prefs) {
    return getActivePriorities(prefs).length > 0;
  }

  /**
   * Format a crisp human-readable summary of the active multi-level sort order.
   */
  function describeSortOrder(prefs) {
    const active = getActivePriorities(prefs);
    if (active.length === 0) return 'Default (Meesho Order)';
    return active.map((p) => `${p.shortLabel} ${p.dir === 'asc' ? '↑' : '↓'}`).join(' → ');
  }

  function clamp(num, min, max) {
    return Math.min(max, Math.max(min, num));
  }

  /**
   * Compute a transparent, deterministic Best Value score (0–100) for every product.
   *
   * Formula:
   * - Bayesian-adjusted rating (prevents a 5.0★ item with 1 review from beating a 4.4★ item with 5,000)
   *   adjRating = (r * v + C * m) / (v + m), with smoothing m = 50
   * - Log-scaled review popularity (normalized 0..1 across current listing)
   * - Log-scaled price affordability (lower price = higher score, normalized 0..1)
   * - Score = round(100 * (0.50 * ratingScore + 0.25 * reviewScore + 0.25 * priceScore))
   *
   * Products without a valid price receive `bestValueScore = null` so missing data is placed last.
   */
  function computeBestValueScores(products) {
    if (!Array.isArray(products) || products.length === 0) return;

    const rated = products.filter((p) => typeof p.rating === 'number' && Number.isFinite(p.rating));
    const meanRating = rated.length > 0
      ? rated.reduce((sum, p) => sum + p.rating, 0) / rated.length
      : 3.8;

    const maxReviews = products.reduce((m, p) => {
      const v = typeof p.effectiveReviewCount === 'number' ? p.effectiveReviewCount : 0;
      return Math.max(m, v);
    }, 0);
    const maxLogReviews = maxReviews > 0 ? Math.log1p(maxReviews) : 0;

    const priced = products
      .filter((p) => typeof p.price === 'number' && Number.isFinite(p.price) && p.price > 0)
      .map((p) => Math.log1p(p.price));

    const minLogPrice = priced.length > 0 ? Math.min(...priced) : 0;
    const maxLogPrice = priced.length > 0 ? Math.max(...priced) : 0;
    const priceRange = maxLogPrice - minLogPrice;

    const smoothingM = 50;

    for (const p of products) {
      if (typeof p.price !== 'number' || !Number.isFinite(p.price) || p.price <= 0) {
        p.bestValueScore = null;
        continue;
      }

      const hasRating = typeof p.rating === 'number' && Number.isFinite(p.rating);
      const v = typeof p.effectiveReviewCount === 'number' && p.effectiveReviewCount > 0
        ? p.effectiveReviewCount
        : 0;
      const rawR = hasRating ? p.rating : Math.max(1, meanRating - 0.5);

      const adjRating = (rawR * v + meanRating * smoothingM) / (v + smoothingM);
      const ratingScore = clamp((adjRating - 1) / 4, 0, 1);

      const reviewScore = maxLogReviews > 0 ? Math.log1p(v) / maxLogReviews : 0;
      const priceScore = priceRange > 0
        ? clamp(1 - (Math.log1p(p.price) - minLogPrice) / priceRange, 0, 1)
        : 0.5;

      // Penalize completely unrated products gently when rated alternatives exist
      const unratedPenalty = hasRating ? 1 : 0.78;
      const weighted = (0.50 * ratingScore + 0.25 * reviewScore + 0.25 * priceScore) * unratedPenalty;
      p.bestValueScore = Math.round(clamp(weighted * 100, 0, 100));
    }
  }

  /**
   * Compare two product records on a single numeric field.
   * Missing/null/NaN values ALWAYS sort to the end regardless of direction.
   */
  function compareField(a, b, field, dir) {
    if (field === 'default') {
      return (a.origIndex ?? 0) - (b.origIndex ?? 0);
    }
    if (field === 'none') {
      return 0;
    }

    const va = a[field];
    const vb = b[field];
    const aValid = typeof va === 'number' && Number.isFinite(va);
    const bValid = typeof vb === 'number' && Number.isFinite(vb);

    if (!aValid && !bValid) return 0;
    if (!aValid) return 1;  // a goes after b
    if (!bValid) return -1; // b goes after a

    if (va === vb) return 0;
    return dir === 'asc' ? va - vb : vb - va;
  }

  /**
   * Stable lexicographical multi-level sorting across up to 3 active priorities.
   * 1. Compare Priority 1
   * 2. If equal, compare Priority 2
   * 3. If equal, compare Priority 3
   * 4. If all active priorities tie, preserve original Meesho order (`origIndex`)
   *
   * Missing/null/NaN values ALWAYS sort last regardless of direction.
   */
  function sortProducts(products, prefs) {
    computeBestValueScores(products);
    const active = getActivePriorities(prefs);

    const sorted = products.slice();
    sorted.sort((a, b) => {
      for (const p of active) {
        const cmp = compareField(a, b, p.field, p.dir);
        if (cmp !== 0) return cmp;
      }
      // Deterministic, stable tie-breaker: preserve original Meesho DOM order
      return (a.origIndex ?? 0) - (b.origIndex ?? 0);
    });

    return sorted;
  }

  /**
   * Evaluate whether a product matches the active filters.
   * Missing data fails any positive threshold filter cleanly.
   */
  function matchesFilters(product, prefs) {
    const minRating = Number(prefs.minRating) || 0;
    const minReviews = Number(prefs.minReviews) || 0;
    const maxPrice = Number(prefs.maxPrice) || 0;
    const minPhotoReviews = Number(prefs.minPhotoReviews) || 0;
    const onlyWithPhoto = Boolean(prefs.onlyWithPhotoReviews);

    if (minRating > 0) {
      if (typeof product.rating !== 'number' || product.rating < minRating) return false;
    }

    if (minReviews > 0) {
      if (typeof product.effectiveReviewCount !== 'number' || product.effectiveReviewCount < minReviews) {
        return false;
      }
    }

    if (maxPrice > 0) {
      if (typeof product.price !== 'number' || product.price > maxPrice) return false;
    }

    if (onlyWithPhoto) {
      if (typeof product.photoReviewCount !== 'number' || product.photoReviewCount <= 0) {
        return false;
      }
    }

    if (minPhotoReviews > 0) {
      if (typeof product.photoReviewCount !== 'number' || product.photoReviewCount < minPhotoReviews) {
        return false;
      }
    }

    return true;
  }

  function hasActiveFilters(prefs) {
    return (
      (Number(prefs.minRating) || 0) > 0 ||
      (Number(prefs.minReviews) || 0) > 0 ||
      (Number(prefs.maxPrice) || 0) > 0 ||
      (Number(prefs.minPhotoReviews) || 0) > 0 ||
      Boolean(prefs.onlyWithPhotoReviews)
    );
  }

  /**
   * Remove all SmartSort badges from cards inside a container (or entire document).
   */
  function clearBadges(root = document) {
    const badges = root.querySelectorAll(`[${BADGE_ATTR}]`);
    for (const b of badges) {
      b.remove();
    }
  }

  /**
   * Render a compact, non-intrusive SmartSort pill inside a product card.
   * Uses pointer-events: none so clicking the product card always works normally.
   */
  function updateCardBadge(product, prefs) {
    const cardRoot = product.cardRoot;
    if (!cardRoot) return;

    const existing = cardRoot.querySelector(`[${BADGE_ATTR}]`);
    const activePriorities = getActivePriorities(prefs);
    const first = activePriorities[0] || null;
    const usesPhotoCriterion = activePriorities.some(
      (p) => p.criterion === 'photoReviews' || p.criterion === 'photoReviewPct'
    );

    const shouldShow =
      Boolean(prefs.showBadges) &&
      (first !== null || product.photoReviewStatus !== 'not-checked');

    if (!shouldShow) {
      if (existing) existing.remove();
      return;
    }

    const parts = [];
    if (first) {
      if (first.criterion === 'bestValue' && product.bestValueScore !== null) {
        parts.push(`Value ${product.bestValueScore}`);
      } else if (first.criterion === 'rating' && product.rating !== null) {
        parts.push(`★ ${product.rating}`);
      } else if (first.criterion === 'reviews' && product.effectiveReviewCount !== null) {
        const label = product.countKind === 'ratings' ? 'ratings' : 'reviews';
        const fmt = NS.parser ? NS.parser.formatCount(product.effectiveReviewCount) : product.effectiveReviewCount;
        parts.push(`${fmt} ${label}`);
      } else if (first.criterion === 'photoReviewPct' && typeof product.photoReviewPercentage === 'number') {
        parts.push(`📷 ${product.photoReviewPercentage}%`);
      }
    }

    if (product.photoReviewStatus === 'verified' && product.photoReviewCount !== null) {
      if (!parts.some((t) => t.startsWith('📷'))) {
        const pctSuffix = typeof product.photoReviewPercentage === 'number' && usesPhotoCriterion
          ? ` (${product.photoReviewPercentage}%)`
          : '';
        parts.push(`📷 ${product.photoReviewCount}${pctSuffix}`);
      }
    } else if (product.photoReviewStatus === 'partial' && product.photoReviewSampleCount) {
      parts.push(`📷 ${product.photoReviewSampleCount}+ seen`);
    } else if (usesPhotoCriterion || prefs.onlyWithPhotoReviews || Number(prefs.minPhotoReviews) > 0) {
      if (product.photoReviewStatus === 'unavailable') parts.push('📷 N/A');
      else if (product.photoReviewStatus === 'error') parts.push('📷 Error');
      else parts.push('📷 Unscanned');
    }

    if (parts.length === 0) {
      if (existing) existing.remove();
      return;
    }

    const text = parts.join(' • ');
    if (existing) {
      if (existing.textContent !== text) existing.textContent = text;
      return;
    }

    // Ensure cardRoot can anchor an absolutely positioned badge without disrupting layout
    const target = product.anchor && cardRoot.contains(product.anchor) ? product.anchor : cardRoot;
    if (typeof global.getComputedStyle === 'function') {
      const pos = global.getComputedStyle(target).position;
      if (pos === 'static') {
        target.classList.add('mss-badge-anchor');
      }
    } else {
      target.classList.add('mss-badge-anchor');
    }

    const badge = document.createElement('span');
    badge.setAttribute(BADGE_ATTR, 'true');
    badge.className = 'mss-card-badge';
    badge.textContent = text;
    if (product.photoReviewStatus === 'verified') badge.classList.add('mss-badge-verified');
    if (first && first.criterion === 'bestValue' && product.bestValueScore !== null) {
      badge.title = `SmartSort Best Value Score: ${product.bestValueScore}/100 (Rating 50%, Reviews 25%, Price 25%)`;
    }
    target.appendChild(badge);
  }

  /**
   * Count products missing rating or review/rating count metadata.
   */
  function countMissingData(products) {
    let missingRating = 0;
    let missingReviews = 0;
    let missingEither = 0;
    for (const p of products) {
      const noRating = typeof p.rating !== 'number' || !Number.isFinite(p.rating);
      const noReviews = typeof p.effectiveReviewCount !== 'number' || !Number.isFinite(p.effectiveReviewCount);
      if (noRating) missingRating++;
      if (noReviews) missingReviews++;
      if (noRating || noReviews) missingEither++;
    }
    return { missingRating, missingReviews, missingEither };
  }

  /**
   * Normalize the container argument so `applyToDom` and `restoreOriginalOrder`
   * seamlessly support BOTH:
   *  - single DOM Element (`container`)
   *  - array of row descriptor objects (`[{ element, cards, capacity, trailingAnchor }, ...]`)
   */
  function normalizeContainers(containerOrList, products) {
    if (Array.isArray(containerOrList) && containerOrList.length > 0) {
      return containerOrList.filter((d) => d && d.element);
    }
    if (containerOrList && containerOrList.children) {
      const cardSet = new Set(products.map((p) => p.cardRoot));
      let trailingAnchor = null;
      const children = Array.from(containerOrList.children);
      for (let i = 0; i < children.length; i++) {
        const ch = children[i];
        if (!cardSet.has(ch)) {
          let hasCardAfter = false;
          for (let j = i + 1; j < children.length; j++) {
            if (cardSet.has(children[j])) { hasCardAfter = true; break; }
          }
          if (!hasCardAfter) { trailingAnchor = ch; break; }
        }
      }
      return [{
        element: containerOrList,
        cards: products.map((p) => p.cardRoot),
        capacity: products.length,
        trailingAnchor,
      }];
    }
    return [];
  }

  /**
   * Check whether a product card node is currently displayed (not hidden by filter CSS).
   */
  function isCardDisplayed(cardRoot) {
    if (!cardRoot) return false;
    if (cardRoot.classList && cardRoot.classList.contains(HIDDEN_CLASS)) return false;
    if (typeof global.getComputedStyle === 'function') {
      const style = global.getComputedStyle(cardRoot);
      if (style && style.display === 'none') return false;
    }
    return true;
  }

  /**
   * Reorder live DOM card elements across a single grid OR multiple row containers cleanly:
   * - Sorts ALL detected products globally (cards from row 5 can move into row 1!)
   * - Preserves each row container's original CSS classes, layout, and card-slot capacity
   * - Preserves original DOM nodes, images, links, and event listeners (zero cloning / duplication)
   * - Moves ONLY nodes whose position/row differs from the target order
   * - Keeps non-card nodes (inline ads or trailing infinite-scroll loaders/sentinels) intact
   * - Applies/removes the CSS hidden class for filtering without deleting DOM nodes
   */
  function applyToDom(containerOrList, products, prefs) {
    const rowDescriptors = normalizeContainers(containerOrList, products || []);
    if (rowDescriptors.length === 0 || !Array.isArray(products) || products.length === 0) {
      return { total: 0, matched: 0, displayed: 0, missingData: 0, missingRating: 0, missingReviews: 0, moved: 0 };
    }

    // Compute Best Value scores across all detected products so scores stay consistent,
    // then EXECUTE FILTERS STRICTLY BEFORE SORTING!
    computeBestValueScores(products);
    const missing = countMissingData(products);
    const cardSet = new Set(products.map((p) => p.cardRoot));

    const matchedProducts = [];
    const hiddenProducts = [];

    for (const p of products) {
      const isMatch = matchesFilters(p, prefs);
      if (isMatch) {
        matchedProducts.push(p);
        if (p.cardRoot.classList.contains(HIDDEN_CLASS)) {
          p.cardRoot.classList.remove(HIDDEN_CLASS);
        }
      } else {
        hiddenProducts.push(p);
        if (!p.cardRoot.classList.contains(HIDDEN_CLASS)) {
          p.cardRoot.classList.add(HIDDEN_CLASS);
        }
      }
      updateCardBadge(p, prefs);
    }

    // Sort only the filtered/matched subset lexicographically by active priorities;
    // keep hidden items stably ordered by original index behind them.
    const sortedMatched = sortProducts(matchedProducts, prefs);
    const stableHidden = hiddenProducts.slice().sort((a, b) => (a.origIndex ?? 0) - (b.origIndex ?? 0));
    const sorted = sortedMatched.concat(stableHidden);

    const matched = matchedProducts.length;
    const matchedNodes = sortedMatched.map((p) => p.cardRoot);
    const hiddenNodes = stableHidden.map((p) => p.cardRoot);

    // Global desired order across ALL rows: matching cards first, filtered-out cards last.
    const desiredOrder = matchedNodes.concat(hiddenNodes);

    // Partition desiredOrder across row containers using each row's exact observed slot capacity
    // so multi-row Meesho layouts (e.g. 4 cards/row) stay aligned without hardcoding any number.
    const rowTargets = [];
    let cursor = 0;
    for (let r = 0; r < rowDescriptors.length; r++) {
      const row = rowDescriptors[r];
      const isLastRow = r === rowDescriptors.length - 1;
      const cap = isLastRow ? Math.max(0, desiredOrder.length - cursor) : Math.max(0, row.capacity);
      rowTargets.push(desiredOrder.slice(cursor, cursor + cap));
      cursor += cap;
    }

    // Compute per-row trailing anchor fresh from current DOM so newly appended loaders stay at the bottom.
    const rowAnchors = rowDescriptors.map((row) => {
      const children = Array.from(row.element.children);
      for (let i = 0; i < children.length; i++) {
        const ch = children[i];
        if (!cardSet.has(ch)) {
          let hasCardAfter = false;
          for (let j = i + 1; j < children.length; j++) {
            if (cardSet.has(children[j])) { hasCardAfter = true; break; }
          }
          if (!hasCardAfter) return ch;
        }
      }
      return null;
    });

    // Check if EVERY row already matches its target sequence — if so, perform ZERO DOM mutations.
    let alreadyOrdered = true;
    for (let r = 0; r < rowDescriptors.length; r++) {
      const row = rowDescriptors[r];
      const target = rowTargets[r];
      const currentCards = Array.from(row.element.children).filter((ch) => cardSet.has(ch));
      if (currentCards.length !== target.length) {
        alreadyOrdered = false;
        break;
      }
      for (let i = 0; i < target.length; i++) {
        if (currentCards[i] !== target[i]) {
          alreadyOrdered = false;
          break;
        }
      }
      if (!alreadyOrdered) break;
    }

    let moved = 0;
    if (!alreadyOrdered) {
      // Move out-of-place live DOM nodes directly into their target row in reverse order
      // relative to each row's trailing non-card anchor (preserves listeners, images, and layout).
      for (let r = 0; r < rowDescriptors.length; r++) {
        const row = rowDescriptors[r];
        const target = rowTargets[r];
        let referenceNode = rowAnchors[r];
        for (let i = target.length - 1; i >= 0; i--) {
          const node = target[i];
          if (node.parentElement !== row.element || node.nextSibling !== referenceNode) {
            row.element.insertBefore(node, referenceNode);
            moved++;
          }
          referenceNode = node;
        }
      }
    }

    let displayed = 0;
    for (const p of sorted) {
      if (isCardDisplayed(p.cardRoot)) displayed++;
    }

    return {
      total: sorted.length,
      matched,
      displayed,
      missingData: missing.missingEither,
      missingRating: missing.missingRating,
      missingReviews: missing.missingReviews,
      moved,
      sorted,
    };
  }

  /**
   * Restore original Meesho DOM order across single or multi-row containers and show all hidden cards.
   */
  function restoreOriginalOrder(containerOrList, products) {
    const rowDescriptors = normalizeContainers(containerOrList, products || []);
    if (rowDescriptors.length === 0 || !Array.isArray(products)) return;

    const defaultPrefs = Object.assign({}, NS.storage ? NS.storage.DEFAULT_PREFS : {}, {
      sortPriorities: [
        { enabled: false, criterion: 'rating', dir: 'desc' },
        { enabled: false, criterion: 'price', dir: 'asc' },
        { enabled: false, criterion: 'reviews', dir: 'desc' },
      ],
      primarySort: 'default',
      primaryDir: 'asc',
      secondarySort: 'none',
      minRating: 0,
      minReviews: 0,
      maxPrice: 0,
      minPhotoReviews: 0,
      onlyWithPhotoReviews: false,
      showBadges: false,
    });
    applyToDom(rowDescriptors, products, defaultPrefs);

    for (const row of rowDescriptors) {
      clearBadges(row.element);
    }
    for (const p of products) {
      if (p.cardRoot) p.cardRoot.classList.remove(HIDDEN_CLASS);
      if (p.anchor) p.anchor.classList.remove('mss-badge-anchor');
      if (p.cardRoot) p.cardRoot.classList.remove('mss-badge-anchor');
    }
  }

  NS.sorting = {
    HIDDEN_CLASS,
    SORT_CRITERIA,
    CRITERION_MAP,
    SORT_OPTIONS,
    SORT_PRESET_MAP,
    resolveSortSpec,
    getActivePriorities,
    hasActiveSort,
    describeSortOrder,
    computeBestValueScores,
    compareField,
    sortProducts,
    matchesFilters,
    hasActiveFilters,
    countMissingData,
    isCardDisplayed,
    applyToDom,
    restoreOriginalOrder,
    clearBadges,
  };
})(typeof window !== 'undefined' ? window : globalThis);
