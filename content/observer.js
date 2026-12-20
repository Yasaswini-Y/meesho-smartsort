(function (global) {
  'use strict';

  const NS = (global.MeeshoSmartSort = global.MeeshoSmartSort || {});

  const PANEL_ROOT_ID = 'meesho-smartsort-root';
  const BADGE_ATTR = 'data-smartsort-badge';

  function isOwnNode(node) {
    if (!node || node.nodeType !== 1) return false;
    if (node.id === PANEL_ROOT_ID) return true;
    if (node.hasAttribute && node.hasAttribute(BADGE_ATTR)) return true;
    if (node.closest && (node.closest(`#${PANEL_ROOT_ID}`) || node.closest(`[${BADGE_ATTR}]`))) {
      return true;
    }
    return false;
  }

  function mutationContainsExternalChanges(mutations) {
    for (const m of mutations) {
      if (m.type !== 'childList') continue;
      if (isOwnNode(m.target)) continue;

      const added = m.addedNodes || [];
      const removed = m.removedNodes || [];

      for (const n of added) {
        if (n.nodeType === 1 && !isOwnNode(n)) return true;
      }
      for (const n of removed) {
        if (n.nodeType === 1 && !isOwnNode(n)) return true;
      }
    }
    return false;
  }

  /**
   * Create a debounced dynamic content observer for Meesho's infinite scroll,
   * dynamic search result updates, and Next.js SPA route transitions.
   *
   * Includes a self-mutation guard (`runWithoutObserving`) to strictly prevent
   * infinite observer <-> sorting loops.
   */
  function createObserver({ onContentChange, onRouteChange, debounceMs = 400, maxWaitMs = 1500 }) {
    let observer = null;
    let routeTimer = null;
    let debounceTimer = null;
    let firstPendingAt = 0;
    let suppressCount = 0;
    let lastHref = global.location ? global.location.href : '';
    let active = false;

    function scheduleContentChange() {
      const now = Date.now();
      if (firstPendingAt === 0) firstPendingAt = now;

      if (debounceTimer) clearTimeout(debounceTimer);

      const elapsed = now - firstPendingAt;
      const delay = elapsed >= maxWaitMs ? 50 : debounceMs;

      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        firstPendingAt = 0;
        if (suppressCount > 0) return;
        if (typeof onContentChange === 'function') {
          onContentChange();
        }
      }, delay);
    }

    function checkRoute() {
      const currentHref = global.location ? global.location.href : '';
      if (currentHref && currentHref !== lastHref) {
        const prevHref = lastHref;
        lastHref = currentHref;
        if (debounceTimer) {
          clearTimeout(debounceTimer);
          debounceTimer = null;
          firstPendingAt = 0;
        }
        if (typeof onRouteChange === 'function') {
          onRouteChange(currentHref, prevHref);
        }
      }
    }

    function handleMutations(mutations) {
      if (suppressCount > 0) return;
      if (!mutationContainsExternalChanges(mutations)) return;
      scheduleContentChange();
    }

    function start() {
      if (active) return;
      active = true;

      if (typeof MutationObserver === 'function' && document.body) {
        observer = new MutationObserver(handleMutations);
        observer.observe(document.body, {
          childList: true,
          subtree: true,
        });
      }

      global.addEventListener('popstate', checkRoute);
      // Lightweight URL poll catches Next.js history.pushState calls made in page world
      routeTimer = setInterval(checkRoute, 650);
    }

    function stop() {
      active = false;
      if (observer) {
        observer.disconnect();
        observer = null;
      }
      if (debounceTimer) {
        clearTimeout(debounceTimer);
        debounceTimer = null;
      }
      if (routeTimer) {
        clearInterval(routeTimer);
        routeTimer = null;
      }
      global.removeEventListener('popstate', checkRoute);
    }

    /**
     * Execute a DOM-mutating callback while ignoring resulting mutations.
     * Flushes any queued mutation records before re-enabling observation so
     * our own reordering never re-triggers the observer.
     */
    function runWithoutObserving(fn) {
      suppressCount++;
      try {
        return fn();
      } finally {
        if (observer) {
          // Drain mutations caused synchronously by our DOM reorder
          observer.takeRecords();
        }
        // Release guard on next microtask/frame so async observer deliveries are also ignored
        setTimeout(() => {
          suppressCount = Math.max(0, suppressCount - 1);
        }, 60);
      }
    }

    return {
      start,
      stop,
      runWithoutObserving,
      triggerNow: scheduleContentChange,
    };
  }

  NS.observer = {
    createObserver,
  };
})(typeof window !== 'undefined' ? window : globalThis);
