(function (global) {
  'use strict';

  const NS = (global.MeeshoSmartSort = global.MeeshoSmartSort || {});
  const parser = NS.parser;

  const PANEL_ROOT_ID = 'meesho-smartsort-root';
  const BADGE_ATTR = 'data-smartsort-badge';

  // Store original indices in a WeakMap so we never mutate Meesho's DOM just to index cards.
  const origIndexMap = new WeakMap();
  let nextOrigIndex = 0;
  let lastListingRootRef = null;

  /**
   * Reset original index tracking (e.g., after an SPA route change).
   */
  function resetIndexing() {
    nextOrigIndex = 0;
    lastListingRootRef = null;
  }

  function isInsideExtensionUI(el) {
    if (!el || !el.closest) return false;
    return Boolean(el.closest(`#${PANEL_ROOT_ID}`) || el.closest(`[${BADGE_ATTR}]`));
  }

  function isInsideChromeLayout(el) {
    if (!el || !el.closest) return false;
    return Boolean(el.closest('header, footer, nav, [role="navigation"], [role="banner"], [role="contentinfo"]'));
  }

  /**
   * Collect all valid product link elements (`a[href*="/p/"]`) representing
   * product cards (excluding nav links, extension UI, and duplicate nested anchors).
   */
  function findProductAnchors(root = document) {
    const anchors = Array.from(root.querySelectorAll('a[href*="/p/"]'));
    const seenIds = new Map(); // productId -> anchor
    const valid = [];

    for (const a of anchors) {
      if (isInsideExtensionUI(a) || isInsideChromeLayout(a)) continue;

      const { url, productId } = parser.normalizeProductUrl(a.getAttribute('href'), global.location && global.location.origin);
      if (!url || !productId) continue;

      // Accept cards with an image/picture, INR price text, or substantial card text
      // (covers lazy-loaded rows below the fold before images finish decoding).
      const hasImage = Boolean(a.querySelector('img, picture'));
      const text = (a.innerText || a.textContent || '').trim();
      const hasPrice = /₹|rs\.?/i.test(text);
      if (!hasImage && !hasPrice && text.length < 8) continue;

      // Deduplicate by product ID (prefer the anchor that contains both image and price)
      if (seenIds.has(productId)) {
        const prev = seenIds.get(productId);
        const prevScore = (prev.querySelector('img') ? 2 : 0) + (/₹/.test(prev.textContent || '') ? 2 : 0) + (prev.textContent || '').length * 0.01;
        const curScore = (hasImage ? 2 : 0) + (hasPrice ? 2 : 0) + text.length * 0.01;
        if (curScore > prevScore) {
          const idx = valid.indexOf(prev);
          if (idx !== -1) valid[idx] = a;
          seenIds.set(productId, a);
        }
        continue;
      }

      seenIds.set(productId, a);
      valid.push(a);
    }

    return valid;
  }

  /**
   * Check whether a candidate container is a horizontal-scrollable carousel
   * (e.g. "Similar Products") rather than a primary vertical product grid.
   */
  function isHorizontalScroller(el) {
    if (!el || typeof global.getComputedStyle !== 'function') return false;
    const style = global.getComputedStyle(el);
    if ((style.overflowX === 'auto' || style.overflowX === 'scroll') && style.flexWrap === 'nowrap') {
      return true;
    }
    return false;
  }

  /**
   * Check whether a direct child element wraps exactly one product anchor from our set.
   */
  function countAnchorsInside(el, anchorSet) {
    let count = 0;
    for (const anchor of anchorSet) {
      if (el === anchor || el.contains(anchor)) count++;
      if (count > 1) return count;
    }
    return count;
  }

  /**
   * Count total product anchors contained anywhere inside `el`.
   */
  function getAnchorsInside(el, anchorSet) {
    const found = [];
    for (const anchor of anchorSet) {
      if (el === anchor || el.contains(anchor)) found.push(anchor);
    }
    return found;
  }

  /**
   * Normalize class name string for comparing sibling row containers.
   */
  function getContainerSignature(el) {
    if (!el) return '';
    const classes = String(el.className || '')
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .sort()
      .join('.');
    return `${el.tagName}|${classes}`;
  }

  /**
   * Compare two DOM elements in document order (works in browsers and minimal test DOMs).
   */
  function compareDomOrder(a, b) {
    if (a === b) return 0;
    if (typeof a.compareDocumentPosition === 'function') {
      const pos = a.compareDocumentPosition(b);
      if (pos & 4) return -1; // Node.DOCUMENT_POSITION_FOLLOWING (a before b)
      if (pos & 2) return 1;  // Node.DOCUMENT_POSITION_PRECEDING (b before a)
    }
    // Fallback: walk parent chain to lowest common ancestor and compare child indices
    const aChain = [];
    let cur = a;
    while (cur) { aChain.push(cur); cur = cur.parentElement; }
    cur = b;
    const bSet = new Map();
    let idx = 0;
    while (cur) { bSet.set(cur, idx++); cur = cur.parentElement; }
    for (let i = 0; i < aChain.length; i++) {
      if (bSet.has(aChain[i])) {
        const lca = aChain[i];
        const aChild = i > 0 ? aChain[i - 1] : null;
        let bChild = b;
        while (bChild && bChild.parentElement !== lca) bChild = bChild.parentElement;
        if (lca && lca.children && aChild && bChild) {
          const children = Array.from(lca.children);
          return children.indexOf(aChild) - children.indexOf(bChild);
        }
        break;
      }
    }
    return 0;
  }

  /**
   * Find the lowest common ancestor of a list of DOM elements (excluding body/html when possible).
   */
  function findCommonAncestor(elements) {
    if (!elements || elements.length === 0) return null;
    if (elements.length === 1) return elements[0].parentElement || elements[0];

    const firstChain = [];
    let cur = elements[0];
    while (cur) {
      firstChain.push(cur);
      cur = cur.parentElement;
    }

    let common = new Set(firstChain);
    for (let i = 1; i < elements.length; i++) {
      const nextSet = new Set();
      cur = elements[i];
      while (cur) {
        if (common.has(cur)) nextSet.add(cur);
        cur = cur.parentElement;
      }
      common = nextSet;
    }

    for (const node of firstChain) {
      if (common.has(node)) return node;
    }
    return document.body;
  }

  /**
   * Find the nearest ancestor shared between `el` and `root` within `maxDepth` steps.
   */
  function getAncestorWithin(el, maxDepth) {
    const out = [];
    let cur = el.parentElement;
    let d = 0;
    while (cur && cur !== document.documentElement && d < maxDepth) {
      out.push({ node: cur, depth: d + 1 });
      if (cur === document.body) break;
      cur = cur.parentElement;
      d++;
    }
    return out;
  }

  /**
   * Find the primary product-list container(s) and ALL individual reorderable card-root elements.
   *
   * Correctly handles all three Meesho layout shapes without hardcoding any row/card count:
   *  1. Single flat grid:
   *     `<div class="grid"><div class="col"><a href="/p/1"/></div>...<div class="col"><a href="/p/20"/></div></div>`
   *  2. Sibling row containers (e.g. 4 cards per row):
   *     `<div class="outer"><div class="row">4 cards</div><div class="row">4 cards</div>...</div>`
   *  3. Nested/chunked row wrappers (e.g. infinite-scroll page wrappers with matching row signatures).
   *
   * Returns:
   * {
   *   container: Element|null,          // First/primary container (backward-compatible)
   *   containers: Array<{ element, cards, capacity, trailingAnchor }>,
   *   isMultiRow: boolean,
   *   items: Array<{ cardRoot, anchor, productId, url, origIndex, container }>,
   *   containerInfo: object
   * }
   */
  function locateProductList(root = document) {
    const anchors = findProductAnchors(root);
    if (anchors.length === 0) {
      return {
        container: null,
        containers: [],
        isMultiRow: false,
        items: [],
        containerInfo: { strategy: 'none', mode: 'none', rowCount: 0, anchorCount: 0, cardCount: 0 },
      };
    }

    const anchorSet = new Set(anchors);

    // Pass A: For each product anchor, find its IMMEDIATE card-row container:
    // the lowest ancestor holding >= 2 anchors where each direct child wraps ONLY 1 anchor.
    // This guarantees we never accidentally pick a row container as a "card" OR stop at row 1!
    const containerRecords = new Map(); // element -> { element, cardToAnchor: Map, signature, display, isCarousel, classHint, cardRootTag }

    for (const anchor of anchors) {
      let child = anchor;
      let parent = anchor.parentElement;
      let depth = 0;

      while (parent && parent !== document.documentElement && depth < 12) {
        if (parent.id === PANEL_ROOT_ID) break;
        if (isInsideChromeLayout(parent)) break;

        // If this direct child already wraps more than 1 anchor, stop climbing —
        // this ancestor is above individual card level!
        const childCount = countAnchorsInside(child, anchorSet);
        if (childCount > 1) break;

        // Does `parent` contain at least 2 distinct product anchors?
        const anchorsInParent = getAnchorsInside(parent, anchorSet);
        if (anchorsInParent.length >= 2) {
          // Ensure parent is NOT our extension root wrapper
          if (parent.id !== PANEL_ROOT_ID && !(parent.querySelector && parent.querySelector(`#${PANEL_ROOT_ID}`) && parent === document.body)) {
            let rec = containerRecords.get(parent);
            if (!rec) {
              let display = '';
              if (typeof global.getComputedStyle === 'function') {
                display = global.getComputedStyle(parent).display || '';
              }
              rec = {
                element: parent,
                cardToAnchor: new Map(), // directChild -> anchor
                signature: getContainerSignature(parent),
                display,
                isCarousel: isHorizontalScroller(parent),
                classHint: /product|catalog|grid|list|feed|row/i.test(String(parent.className || '')),
                cardRootTags: new Map(),
              };
              containerRecords.set(parent, rec);
            }
            if (!rec.cardToAnchor.has(child)) {
              rec.cardToAnchor.set(child, anchor);
              rec.cardRootTags.set(child.tagName, (rec.cardRootTags.get(child.tagName) || 0) + 1);
            }
          }
          break;
        }

        child = parent;
        parent = parent.parentElement;
        depth++;
      }
    }

    // Remove body containers if they somehow captured cards directly alongside panel root,
    // and drop horizontal carousels when vertical listing containers exist.
    const allRecs = Array.from(containerRecords.values()).filter((rec) => {
      if (rec.element === document.body) return false;
      if (rec.element.id === PANEL_ROOT_ID) return false;
      if (rec.element.querySelector && rec.element.querySelector(`#${PANEL_ROOT_ID}`)) return false;
      return rec.cardToAnchor.size > 0;
    });

    // Edge case: single product card on the entire page (no container holds >= 2 anchors)
    if (allRecs.length === 0) {
      const onlyAnchor = anchors[0];
      const fallbackContainer = onlyAnchor.parentElement;
      if (!fallbackContainer || fallbackContainer === document.body) {
        return {
          container: null,
          containers: [],
          isMultiRow: false,
          items: [],
          containerInfo: { strategy: 'fallback-empty', mode: 'none', rowCount: 0, anchorCount: anchors.length, cardCount: 0 },
        };
      }
      if (!origIndexMap.has(onlyAnchor)) origIndexMap.set(onlyAnchor, nextOrigIndex++);
      const { url, productId } = parser.normalizeProductUrl(onlyAnchor.getAttribute('href'), global.location && global.location.origin);
      return {
        container: fallbackContainer,
        containers: [{ element: fallbackContainer, cards: [onlyAnchor], capacity: 1, trailingAnchor: null }],
        isMultiRow: false,
        items: [{ cardRoot: onlyAnchor, anchor: onlyAnchor, productId, url, origIndex: origIndexMap.get(onlyAnchor), container: fallbackContainer }],
        containerInfo: { strategy: 'single-card', mode: 'single-grid', rowCount: 1, anchorCount: anchors.length, cardCount: 1 },
      };
    }

    // Pass B: Group compatible row containers belonging to the same primary listing!
    // Uses Union-Find so all sibling rows (or chunked rows with matching signature within 3 levels)
    // merge into ONE listing group rather than picking only Row 1!
    const parentIdx = allRecs.map((_, i) => i);
    const find = (i) => {
      while (parentIdx[i] !== i) {
        parentIdx[i] = parentIdx[parentIdx[i]];
        i = parentIdx[i];
      }
      return i;
    };
    const union = (i, j) => {
      const ri = find(i);
      const rj = find(j);
      if (ri !== rj) parentIdx[rj] = ri;
    };

    const dominantTag = (rec) => {
      let bestTag = '';
      let bestCount = -1;
      for (const [t, c] of rec.cardRootTags.entries()) {
        if (c > bestCount) { bestTag = t; bestCount = c; }
      }
      return bestTag;
    };

    const areCompatibleRows = (a, b) => {
      // Never mix horizontal carousels with vertical product grids
      if (a.isCarousel !== b.isCarousel) return false;
      // Same exact tag & card-root tag is required to prevent merging unrelated widgets
      if (a.element.tagName !== b.element.tagName) return false;

      const sameParent = a.element.parentElement && a.element.parentElement === b.element.parentElement;
      const sameSig = a.signature === b.signature;
      const sameCardTag = dominantTag(a) === dominantTag(b);

      // Direct sibling rows under the same outer listing wrapper (most common Meesho row layout!)
      if (sameParent && (sameSig || (sameCardTag && !a.isCarousel))) {
        return true;
      }

      // Slightly nested row wrappers (e.g. infinite-scroll page chunk divs holding row containers)
      if (sameSig && sameCardTag && !a.isCarousel) {
        const ancA = getAncestorWithin(a.element, 4);
        const ancB = new Set(getAncestorWithin(b.element, 4).map((x) => x.node));
        for (const item of ancA) {
          if (item.node !== document.body && ancB.has(item.node)) {
            return true;
          }
        }
      }

      return false;
    };

    for (let i = 0; i < allRecs.length; i++) {
      for (let j = i + 1; j < allRecs.length; j++) {
        if (areCompatibleRows(allRecs[i], allRecs[j])) {
          union(i, j);
        }
      }
    }

    // Score each listing group — primary factor is TOTAL unique product cards across ALL rows
    const groupsMap = new Map();
    for (let i = 0; i < allRecs.length; i++) {
      const r = find(i);
      if (!groupsMap.has(r)) groupsMap.set(r, []);
      groupsMap.get(r).push(allRecs[i]);
    }

    let bestGroup = null;
    for (const groupRecs of groupsMap.values()) {
      const totalCards = groupRecs.reduce((sum, rec) => sum + rec.cardToAnchor.size, 0);
      const anyCarousel = groupRecs.some((rec) => rec.isCarousel);
      const anyClassHint = groupRecs.some((rec) => rec.classHint);
      const anyGridOrFlex = groupRecs.some((rec) => rec.display.includes('grid') || rec.display.includes('flex'));

      const score =
        totalCards * 100 +
        (anyGridOrFlex ? 25 : 0) +
        (anyClassHint ? 15 : 0) -
        (anyCarousel ? 800 : 0) -
        groupRecs.length * 0.1;

      if (!bestGroup || score > bestGroup.score) {
        bestGroup = { recs: groupRecs, totalCards, score, anyCarousel, anyClassHint };
      }
    }

    const winningRecs = bestGroup.recs.slice();

    // Pass C: Pick up incomplete trailing row(s) containing only 1 card (e.g. 17 products = 4×4 + 1)!
    // Check ANY anchor not already assigned to a container in `winningRecs` (even if Pass A
    // temporarily attached it to the outer wrapper above the row).
    const assignedAnchors = new Set();
    for (const rec of winningRecs) {
      for (const a of rec.cardToAnchor.values()) assignedAnchors.add(a);
    }
    const remainingAnchors = anchors.filter((a) => !assignedAnchors.has(a));

    if (remainingAnchors.length > 0 && winningRecs.length > 0) {
      const sampleRec = winningRecs[0];
      const allowedParents = new Set(winningRecs.map((r) => r.element.parentElement).filter(Boolean));
      const allowedSigs = new Set(winningRecs.map((r) => r.signature));
      const expectedCardTag = dominantTag(sampleRec);

      for (const anchor of remainingAnchors) {
        let child = anchor;
        let parent = anchor.parentElement;
        let depth = 0;
        while (parent && parent !== document.body && parent !== document.documentElement && depth < 12) {
          if (parent.id === PANEL_ROOT_ID || isInsideChromeLayout(parent)) break;
          const matchesSig = allowedSigs.has(getContainerSignature(parent));
          const matchesParent = parent.parentElement && allowedParents.has(parent.parentElement);
          if (
            (matchesSig || matchesParent) &&
            parent.tagName === sampleRec.element.tagName &&
            child.tagName === expectedCardTag &&
            countAnchorsInside(parent, anchorSet) === 1 &&
            !winningRecs.some((r) => r.element === parent)
          ) {
            const singleMap = new Map();
            singleMap.set(child, anchor);
            winningRecs.push({
              element: parent,
              cardToAnchor: singleMap,
              signature: getContainerSignature(parent),
              display: sampleRec.display,
              isCarousel: false,
              classHint: sampleRec.classHint,
              cardRootTags: new Map([[child.tagName, 1]]),
            });
            break;
          }
          child = parent;
          parent = parent.parentElement;
          depth++;
        }
      }
    }

    // Sort winning row containers strictly in DOM document order
    winningRecs.sort((a, b) => compareDomOrder(a.element, b.element));

    // Reset original index sequence only if the listing root detached (new search/page)
    const listingRoot = findCommonAncestor(winningRecs.map((r) => r.element));
    if (lastListingRootRef && lastListingRootRef !== listingRoot && document.body && !document.body.contains(lastListingRootRef)) {
      nextOrigIndex = 0;
    }
    lastListingRootRef = listingRoot;

    // Build ordered row descriptors and global deduplicated item list across ALL rows
    const seenProductIds = new Set();
    const seenCardRoots = new Set();
    const rowDescriptors = [];
    const items = [];

    for (const rec of winningRecs) {
      const containerEl = rec.element;
      const domOrder = Array.from(containerEl.children);
      const rawCardRoots = Array.from(rec.cardToAnchor.keys())
        .sort((a, b) => domOrder.indexOf(a) - domOrder.indexOf(b));

      const rowCards = [];
      for (const cardRoot of rawCardRoots) {
        if (seenCardRoots.has(cardRoot)) continue;
        const anchor = rec.cardToAnchor.get(cardRoot);
        if (!anchor) continue;

        const { url, productId } = parser.normalizeProductUrl(anchor.getAttribute('href'), global.location && global.location.origin);
        if (!url || !productId || seenProductIds.has(productId)) continue;

        seenCardRoots.add(cardRoot);
        seenProductIds.add(productId);
        rowCards.push(cardRoot);

        if (!origIndexMap.has(cardRoot)) {
          origIndexMap.set(cardRoot, nextOrigIndex++);
        }

        items.push({
          cardRoot,
          anchor,
          productId,
          url,
          origIndex: origIndexMap.get(cardRoot),
          container: containerEl,
        });
      }

      if (rowCards.length === 0) continue;

      // Identify first trailing non-card element in this row (e.g. infinite-scroll loader/sentinel)
      // so reordering never pushes loaders above product cards.
      const cardSet = new Set(rowCards);
      let trailingAnchor = null;
      for (let i = 0; i < containerEl.children.length; i++) {
        const ch = containerEl.children[i];
        if (!cardSet.has(ch)) {
          let hasCardAfter = false;
          for (let j = i + 1; j < containerEl.children.length; j++) {
            if (cardSet.has(containerEl.children[j])) {
              hasCardAfter = true;
              break;
            }
          }
          if (!hasCardAfter) {
            trailingAnchor = ch;
            break;
          }
        }
      }

      rowDescriptors.push({
        element: containerEl,
        cards: rowCards,
        capacity: rowCards.length,
        trailingAnchor,
      });
    }

    if (rowDescriptors.length === 0 || items.length === 0) {
      return {
        container: null,
        containers: [],
        isMultiRow: false,
        items: [],
        containerInfo: { strategy: 'fallback-empty', mode: 'none', rowCount: 0, anchorCount: anchors.length, cardCount: 0 },
      };
    }

    const isMultiRow = rowDescriptors.length > 1;
    return {
      container: rowDescriptors[0].element,
      containers: rowDescriptors,
      isMultiRow,
      items,
      containerInfo: {
        strategy: bestGroup.anyClassHint ? 'semantic-grid' : 'lca-structural',
        mode: isMultiRow ? 'multi-row' : 'single-grid',
        rowCount: rowDescriptors.length,
        tag: rowDescriptors[0].element.tagName,
        className: String(rowDescriptors[0].element.className || '').slice(0, 120),
        display: winningRecs[0].display,
        anchorCount: anchors.length,
        cardCount: items.length,
        isCarousel: bestGroup.anyCarousel,
      },
    };
  }

  /**
   * Check whether an element has strikethrough styling (MRP / crossed-out original price).
   */
  function isStrikethrough(el) {
    if (!el) return false;
    if (el.closest('del, s, strike')) return true;
    if (typeof global.getComputedStyle === 'function') {
      const style = global.getComputedStyle(el);
      if (style.textDecoration && style.textDecoration.includes('line-through')) return true;
      if (style.textDecorationLine && style.textDecorationLine.includes('line-through')) return true;
    }
    return false;
  }

  /**
   * Check whether an element is visible (non-hidden) and not inside our SmartSort badge.
   */
  function isCandidateTextEl(el) {
    if (!el || isInsideExtensionUI(el)) return false;
    const tag = el.tagName;
    if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'SVG' || tag === 'PATH') return false;
    return true;
  }

  /**
   * Extract the current selling price from a card element.
   */
  function extractPrice(card) {
    const candidates = Array.from(card.querySelectorAll('h1,h2,h3,h4,h5,h6,span,p,div'));
    let best = null;

    for (const el of candidates) {
      if (!isCandidateTextEl(el)) continue;
      // Prefer leaf or near-leaf elements to avoid capturing whole card text
      if (el.children.length > 2) continue;

      const text = (el.textContent || '').replace(/\s+/g, ' ').trim();
      if (!text || text.length > 40 || !/₹|rs\.?|inr/i.test(text)) continue;
      if (isStrikethrough(el)) continue;

      const value = parser.parsePrice(text);
      if (value === null) continue;

      const standalone = parser.isStandalonePriceText(text);
      const isHeading = /^H[1-6]$/.test(el.tagName);
      let fontSize = 14;
      if (typeof global.getComputedStyle === 'function') {
        const parsedSize = parseFloat(global.getComputedStyle(el).fontSize);
        if (Number.isFinite(parsedSize)) fontSize = parsedSize;
      }

      // Score: standalone selling price in a heading / larger font wins over tiny "₹250 with 1 special offer"
      const score =
        (standalone ? 50 : 0) +
        (isHeading ? 25 : 0) +
        Math.min(fontSize, 32) +
        (el.children.length === 0 ? 15 : 0) -
        text.length * 0.4;

      if (!best || score > best.score) {
        best = { value, score, raw: text };
      }
    }

    return best ? best.value : null;
  }

  /**
   * Extract product rating (1.0 - 5.0) and surrounding verified rating/review counts.
   * Uses strict contextual guards so arbitrary numbers near ratings are NOT treated as review counts.
   */
  function extractRatingAndReviews(card) {
    let rating = null;
    let ratingsCount = null;
    let reviewsCount = null;
    let photoReviewCount = null;
    let countSource = null;
    let ratingEl = null;

    // 1. Check explicit aria-label / title attributes first (most reliable when present)
    const labeled = Array.from(card.querySelectorAll('[aria-label], [title]'));
    for (const el of labeled) {
      if (!isCandidateTextEl(el)) continue;
      const label = (el.getAttribute('aria-label') || el.getAttribute('title') || '').trim();
      if (!label) continue;
      if (rating === null) {
        const r = parser.parseRating(label);
        if (r !== null) {
          rating = r;
          ratingEl = el;
        }
      }
      const m = parser.parseReviewMetrics(label);
      if (ratingsCount === null && m.ratingsCount !== null) {
        ratingsCount = m.ratingsCount;
        countSource = 'aria-ratings';
      }
      if (reviewsCount === null && m.reviewsCount !== null) {
        reviewsCount = m.reviewsCount;
        countSource = 'aria-reviews';
      }
      if (photoReviewCount === null && m.photoReviewCount !== null) {
        photoReviewCount = m.photoReviewCount;
      }
    }

    // 2. Scan card elements for rating pill (numeric 1.0–5.0 adjacent to star SVG / star glyph / rating class)
    if (rating === null) {
      const candidates = Array.from(card.querySelectorAll('span, div, p'));
      let bestRating = null;

      for (const el of candidates) {
        if (!isCandidateTextEl(el)) continue;
        if (el.children.length > 2) continue;

        const text = (el.textContent || '').replace(/\s+/g, ' ').trim();
        if (!text || text.length > 14) continue;

        const r = parser.parseRating(text);
        if (r === null) continue;

        const classStr = String(el.className || '') + ' ' + String((el.parentElement && el.parentElement.className) || '');
        const hasStarGlyph = /[★⭐☆]/.test(text);
        const hasSiblingSvg = Boolean(
          el.querySelector('svg') ||
          (el.parentElement && el.parentElement.querySelector('svg'))
        );
        const hasRatingClass = /rating|star|pill/i.test(classStr);
        const parentText = el.parentElement ? (el.parentElement.textContent || '') : '';
        const hasReviewContext = /\b(ratings?|reviews?)\b/i.test(parentText);

        // Require at least one genuine rating context signal so size/price/count digits are rejected!
        if (!hasStarGlyph && !hasRatingClass && !hasReviewContext && !(hasSiblingSvg && text.includes('.'))) {
          continue;
        }

        // Avoid matching price numerals or discount badges
        if (/₹|rs\.?|%|\boff\b/i.test(parentText.length <= 24 ? parentText : text)) continue;

        const score =
          (hasRatingClass ? 40 : 0) +
          (hasReviewContext ? 35 : 0) +
          (hasStarGlyph ? 30 : 0) +
          (hasSiblingSvg ? 20 : 0) +
          (text.includes('.') ? 15 : 0);

        if (!bestRating || score > bestRating.score) {
          bestRating = { value: r, el, score };
        }
      }

      if (bestRating) {
        rating = bestRating.value;
        ratingEl = bestRating.el;
      }
    }

    // 3. Scan explicit keyword counts ("1,234 Ratings", "456 Reviews", "12 Photo Reviews") across the card
    const fullText = (card.innerText || card.textContent || '').replace(/\s+/g, ' ');
    const cardMetrics = parser.parseReviewMetrics(fullText);
    if (ratingsCount === null && cardMetrics.ratingsCount !== null) {
      ratingsCount = cardMetrics.ratingsCount;
      countSource = 'explicit-ratings';
    }
    if (reviewsCount === null && cardMetrics.reviewsCount !== null) {
      reviewsCount = cardMetrics.reviewsCount;
      countSource = 'explicit-reviews';
    }
    if (photoReviewCount === null && cardMetrics.photoReviewCount !== null) {
      photoReviewCount = cardMetrics.photoReviewCount;
    }

    // 4. Strictly check immediate sibling of the verified rating badge for parenthesized count e.g. "(1,234)"
    if (reviewsCount === null && ratingsCount === null && ratingEl) {
      const container = ratingEl.parentElement;
      const nearby = [];
      if (ratingEl.nextElementSibling) nearby.push(ratingEl.nextElementSibling);
      if (container && container.nextElementSibling) nearby.push(container.nextElementSibling);

      for (const sib of nearby) {
        if (!isCandidateTextEl(sib)) continue;
        const sibText = (sib.textContent || '').replace(/\s+/g, ' ').trim();
        const parenCount = parser.parseParenthesizedCount(sibText);
        if (parenCount !== null) {
          ratingsCount = parenCount;
          countSource = 'parenthesized-near-rating';
          break;
        }
      }
    }

    // Unified count for sorting/filtering: prefer explicit Reviews count when present;
    // otherwise transparently fall back to explicit Ratings count (Meesho PLP cards often show only Ratings).
    let effectiveReviewCount = null;
    let countKind = null;
    if (reviewsCount !== null) {
      effectiveReviewCount = reviewsCount;
      countKind = 'reviews';
    } else if (ratingsCount !== null) {
      effectiveReviewCount = ratingsCount;
      countKind = 'ratings';
    }

    return {
      rating,
      ratingsCount,
      reviewsCount,
      effectiveReviewCount,
      countKind,
      countSource,
      photoReviewCount,
    };
  }

  /**
   * Extract product name/title from a card element.
   */
  function extractTitle(card) {
    const titleSelectors = [
      'p[class*="ProductTitle"]',
      '[class*="ProductTitle"]',
      '[class*="product-title"]',
      'h4',
      'h3',
      'h5',
      'p',
    ];

    for (const sel of titleSelectors) {
      const els = Array.from(card.querySelectorAll(sel));
      for (const el of els) {
        if (!isCandidateTextEl(el)) continue;
        const text = (el.textContent || '').replace(/\s+/g, ' ').trim();
        if (!text || text.length < 4) continue;
        if (parser.isStandalonePriceText(text)) continue;
        if (/^(free delivery|onwards|top rated|meesho mall|verified|new|hot|best seller)$/i.test(text)) continue;
        if (/^\d[\d,.]*\s*(ratings?|reviews?)$/i.test(text)) continue;
        if (/^[1-5](\.\d)?\s*[★⭐]?$/.test(text)) continue;
        if (/^\d+%\s*off$/i.test(text)) continue;
        return text;
      }
    }

    const img = card.querySelector('img[alt]');
    if (img) {
      const alt = (img.getAttribute('alt') || '').trim();
      if (alt.length >= 4 && !/^(product|image|photo)$/i.test(alt)) return alt;
    }

    return null;
  }

  /**
   * Extract product thumbnail URL from a card element.
   */
  function extractImage(card) {
    const img = card.querySelector('img');
    if (!img) return null;
    return img.currentSrc || img.getAttribute('src') || img.getAttribute('data-src') || null;
  }

  /**
   * Extract full structured product record from a located list item.
   * Merges cached photo-review data honestly when available.
   */
  function extractProduct(item, photoCache = {}) {
    const { cardRoot, anchor, productId, url, origIndex, container } = item;
    // Clone-free reading: read from anchor if anchor has card content, else cardRoot
    const readRoot = cardRoot.querySelector('img') ? cardRoot : anchor;

    const name = extractTitle(readRoot);
    const image = extractImage(readRoot);
    const price = extractPrice(readRoot);
    const metrics = extractRatingAndReviews(readRoot);

    let photoReviewCount = metrics.photoReviewCount;
    let photoReviewSampleCount = null;
    let photoReviewStatus = photoReviewCount !== null ? 'verified' : 'not-checked';
    let photoReviewSource = photoReviewCount !== null ? 'search-card' : null;

    const cached = photoCache && productId ? photoCache[productId] : null;
    if (cached && photoReviewCount === null) {
      photoReviewCount = typeof cached.photoReviewCount === 'number' ? cached.photoReviewCount : null;
      photoReviewSampleCount = typeof cached.photoReviewSampleCount === 'number' ? cached.photoReviewSampleCount : null;
      photoReviewStatus = cached.status || 'unavailable';
      photoReviewSource = cached.source || 'cache';
    }

    return {
      cardRoot,
      anchor,
      container,
      productId,
      url,
      origIndex,
      name,
      image,
      price,
      rating: metrics.rating,
      ratingsCount: metrics.ratingsCount,
      reviewsCount: metrics.reviewsCount,
      effectiveReviewCount: metrics.effectiveReviewCount,
      countKind: metrics.countKind,
      countSource: metrics.countSource,
      photoReviewCount,
      photoReviewSampleCount,
      photoReviewPercentage: computePhotoReviewPercentage(photoReviewCount, metrics.reviewsCount, metrics.ratingsCount),
      photoReviewStatus,
      photoReviewSource,
      bestValueScore: null,
    };
  }

  /**
   * Compute verified photo-review percentage (0–100) honestly:
   * - Requires an exact verified `photoReviewCount` (>= 0)
   * - Uses explicit `reviewsCount` (> 0) when available, else `ratingsCount` (> 0)
   * - Returns null when either value is missing or zero (never fabricates 0%).
   */
  function computePhotoReviewPercentage(photoReviewCount, reviewsCount, ratingsCount) {
    if (typeof photoReviewCount !== 'number' || !Number.isFinite(photoReviewCount) || photoReviewCount < 0) {
      return null;
    }
    const denominator = (typeof reviewsCount === 'number' && reviewsCount > 0)
      ? reviewsCount
      : (typeof ratingsCount === 'number' && ratingsCount > 0 ? ratingsCount : null);
    if (!denominator) return null;
    return Math.round((photoReviewCount / denominator) * 10000) / 100;
  }

  /**
   * Detect Meesho's reported total results summary on the page, e.g.:
   * "Showing 1–20 out of 10000 products".
   * Returns { loadedStart, loadedEnd, totalResults, raw } or null if not reliably present.
   */
  function extractTotalResults(root = document) {
    if (!root || !root.querySelectorAll) return null;
    const els = Array.from(root.querySelectorAll('span, p, div, h1, h2, h3, h4, h5, h6'));
    let fallbackTotalOnly = null;

    for (const el of els) {
      if (isInsideExtensionUI(el)) continue;
      if (el.children && el.children.length > 3) continue;
      // Ignore product card internals
      if (el.closest && el.closest('a[href*="/p/"]')) continue;

      const text = (el.textContent || '').replace(/\s+/g, ' ').trim();
      if (!text || text.length > 90 || !/products?|results?|items?/i.test(text)) continue;

      const parsed = parser.parseTotalResultsSummary(text);
      if (!parsed) continue;

      // Prefer explicit range summary ("Showing 1–20 out of 10000 products")
      if (parsed.loadedEnd !== null) return parsed;
      if (!fallbackTotalOnly) fallbackTotalOnly = parsed;
    }

    return fallbackTotalOnly;
  }

  /**
   * Extract all products from the primary product listing (single grid or multi-row containers).
   */
  function extractAllProducts(photoCache = {}, root = document) {
    const { container, containers, isMultiRow, items, containerInfo } = locateProductList(root);
    const products = items.map((item) => extractProduct(item, photoCache));
    const totalResultsInfo = extractTotalResults(root);
    return { container, containers, isMultiRow, products, containerInfo, totalResultsInfo };
  }

  /**
   * Inspect a Next.js `__NEXT_DATA__` JSON object for verified customer review
   * and customer-photo review counts. Strictly distinguishes review media from
   * catalog/seller product gallery images!
   */
  function extractPhotoInfoFromNextData(nextData) {
    let exactCount = null;
    let exactSource = null;
    let ratingsCount = null;
    let reviewsCount = null;
    const sampleImageUrls = new Set();

    const visited = new WeakSet();

    function walk(node, pathKey, inReviewContext) {
      if (!node || typeof node !== 'object') return;
      if (visited.has(node)) return;
      visited.add(node);

      if (Array.isArray(node)) {
        if (inReviewContext && node.length <= 200) {
          for (const item of node) {
            if (item && typeof item === 'object') {
              // Review media items inside a review list or media array
              if (Array.isArray(item.media)) {
                for (const m of item.media) {
                  const u = typeof m === 'string' ? m : (m && (m.url || m.image_url || m.src));
                  if (typeof u === 'string' && /^https?:\/\//i.test(u)) sampleImageUrls.add(u);
                }
              }
              if (Array.isArray(item.images)) {
                for (const img of item.images) {
                  const u = typeof img === 'string' ? img : (img && (img.url || img.image_url || img.src));
                  if (typeof u === 'string' && /^https?:\/\//i.test(u)) sampleImageUrls.add(u);
                }
              }
              if (item.url && /image|photo|media/i.test(pathKey) && typeof item.url === 'string' && /^https?:\/\//i.test(item.url)) {
                sampleImageUrls.add(item.url);
              }
            } else if (typeof item === 'string' && /^https?:\/\//i.test(item) && /image|photo|media/i.test(pathKey)) {
              sampleImageUrls.add(item);
            }
            walk(item, pathKey, inReviewContext);
          }
        } else {
          for (const item of node) {
            if (item && typeof item === 'object') walk(item, pathKey, inReviewContext);
          }
        }
        return;
      }

      const keys = Object.keys(node);
      for (const k of keys) {
        const lower = k.toLowerCase();
        const val = node[k];
        const nextReviewCtx = inReviewContext || /review|rating|feedback/i.test(lower);

        if (typeof val === 'number' && Number.isFinite(val) && val >= 0) {
          // Exact total photo/image count ONLY when inside a review-related object or explicitly named
          if (
            exactCount === null &&
            (
              /review.*(image|photo|media).*count|total.*(image|photo|media).*review|(image|photo|media).*count.*review|with_photo.*count|photo_review.*count|customer_photo.*count/.test(lower) ||
              (inReviewContext && /^(image_count|photo_count|media_count|total_images|total_photos|total_media|images_count|photos_count)$/.test(lower))
            )
          ) {
            exactCount = Math.round(val);
            exactSource = `next-data:${k}`;
          }

          if (inReviewContext && ratingsCount === null && /^(rating_count|ratings_count|total_ratings)$/.test(lower)) {
            ratingsCount = Math.round(val);
          }
          if (inReviewContext && reviewsCount === null && /^(review_count|reviews_count|total_reviews)$/.test(lower)) {
            reviewsCount = Math.round(val);
          }
        }

        if (val && typeof val === 'object') {
          walk(val, lower, nextReviewCtx);
        }
      }
    }

    walk(nextData, 'root', false);

    if (exactCount !== null) {
      return {
        photoReviewCount: exactCount,
        photoReviewSampleCount: sampleImageUrls.size > 0 ? sampleImageUrls.size : null,
        ratingsCount,
        reviewsCount,
        status: 'verified',
        source: exactSource || 'next-data',
      };
    }

    if (sampleImageUrls.size > 0) {
      return {
        photoReviewCount: null, // Do NOT fabricate total from a partial initial batch
        photoReviewSampleCount: sampleImageUrls.size,
        ratingsCount,
        reviewsCount,
        status: 'partial',
        source: 'next-data-sample',
      };
    }

    return {
      photoReviewCount: null,
      photoReviewSampleCount: null,
      ratingsCount,
      reviewsCount,
      status: 'unavailable',
      source: 'next-data-missing',
    };
  }

  /**
   * Inspect a product detail page Document (either parsed via DOMParser from fetch
   * or the live `document` when the user is currently viewing a `/p/` PDP page).
   */
  function inspectProductDetailDocument(doc) {
    if (!doc) {
      return { photoReviewCount: null, photoReviewSampleCount: null, status: 'unavailable', source: 'no-document' };
    }

    // 1. Check __NEXT_DATA__ script first
    const nextScript = doc.querySelector('script#__NEXT_DATA__');
    if (nextScript && nextScript.textContent) {
      try {
        const data = JSON.parse(nextScript.textContent);
        const result = extractPhotoInfoFromNextData(data);
        if (result.status === 'verified') return result;

        // Keep partial result as fallback while also checking rendered DOM
        const domResult = inspectProductDetailDom(doc);
        if (domResult.status === 'verified') return domResult;
        if (result.status === 'partial') return result;
        if (domResult.status === 'partial') return domResult;
        return result;
      } catch {
        // Fall through to DOM check
      }
    }

    // 2. Fallback to DOM inspection (useful on live hydrated PDP pages)
    return inspectProductDetailDom(doc);
  }

  /**
   * Inspect rendered DOM text/headings on a product detail page for customer photos.
   */
  function inspectProductDetailDom(doc) {
    const bodyText = (doc.body && (doc.body.innerText || doc.body.textContent)) || '';
    const metrics = parser.parseReviewMetrics(bodyText);

    if (metrics.photoReviewCount !== null) {
      return {
        photoReviewCount: metrics.photoReviewCount,
        photoReviewSampleCount: null,
        ratingsCount: metrics.ratingsCount,
        reviewsCount: metrics.reviewsCount,
        status: 'verified',
        source: 'pdp-dom-label',
      };
    }

    // Look for a "Customer Photos / Customer Images / Real Images" section and count unique images
    const headings = Array.from(doc.querySelectorAll('h1,h2,h3,h4,h5,h6,p,span,div'));
    for (const el of headings) {
      if (isInsideExtensionUI(el)) continue;
      if (el.children.length > 2) continue;
      const text = (el.textContent || '').replace(/\s+/g, ' ').trim();
      if (!/^(customer|buyer|user|real)\s+(photos?|images?|pictures?)/i.test(text) && !/^photos?\s*(?:&|and)\s*videos?$/i.test(text)) {
        continue;
      }

      // Check for count right inside the heading, e.g. "Customer Photos (18)"
      const hm = parser.parseReviewMetrics(text);
      if (hm.photoReviewCount !== null) {
        return {
          photoReviewCount: hm.photoReviewCount,
          photoReviewSampleCount: null,
          ratingsCount: metrics.ratingsCount,
          reviewsCount: metrics.reviewsCount,
          status: 'verified',
          source: 'pdp-heading-count',
        };
      }

      // Look at the nearest section container holding review images
      const section = el.closest('section') || el.parentElement;
      if (section) {
        const imgs = Array.from(section.querySelectorAll('img'))
          .filter((img) => {
            const src = img.currentSrc || img.getAttribute('src') || '';
            return /^https?:\/\//i.test(src) && !/avatar|profile|icon|logo|badge/i.test(src);
          });
        const uniqueSrcs = new Set(imgs.map((img) => img.currentSrc || img.getAttribute('src')));

        // Check for "+N" overflow overlay inside the gallery
        const plusMatch = (section.textContent || '').match(/\+\s*(\d[\d,]*)/);
        if (uniqueSrcs.size > 0) {
          if (plusMatch) {
            const extra = parser.parseCount(plusMatch[1]);
            if (extra !== null) {
              return {
                photoReviewCount: uniqueSrcs.size + extra,
                photoReviewSampleCount: uniqueSrcs.size,
                ratingsCount: metrics.ratingsCount,
                reviewsCount: metrics.reviewsCount,
                status: 'verified',
                source: 'pdp-gallery-plus-count',
              };
            }
          }
          return {
            photoReviewCount: null,
            photoReviewSampleCount: uniqueSrcs.size,
            ratingsCount: metrics.ratingsCount,
            reviewsCount: metrics.reviewsCount,
            status: 'partial',
            source: 'pdp-gallery-visible',
          };
        }
      }
    }

    return {
      photoReviewCount: null,
      photoReviewSampleCount: null,
      ratingsCount: metrics.ratingsCount,
      reviewsCount: metrics.reviewsCount,
      status: 'unavailable',
      source: 'pdp-not-found',
    };
  }

  /**
   * Detect whether the current URL is a Meesho Product Detail Page (`/p/<id>`).
   */
  function isProductDetailPage(href = global.location && global.location.href) {
    if (!href) return false;
    return /\/p\/[a-z0-9]+/i.test(href);
  }

  NS.extractor = {
    PANEL_ROOT_ID,
    BADGE_ATTR,
    resetIndexing,
    findProductAnchors,
    locateProductList,
    extractPrice,
    extractRatingAndReviews,
    extractTitle,
    extractImage,
    extractProduct,
    extractAllProducts,
    computePhotoReviewPercentage,
    extractTotalResults,
    extractPhotoInfoFromNextData,
    inspectProductDetailDocument,
    inspectProductDetailDom,
    isProductDetailPage,
  };
})(typeof window !== 'undefined' ? window : globalThis);
