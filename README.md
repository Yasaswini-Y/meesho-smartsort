# Meesho SmartSort – Feature Upgrade and Bug Fix

Act as a senior Chrome Extension developer. Inspect the existing Meesho SmartSort codebase and implement the following changes without breaking existing functionality.

## ISSUE 1: Meesho displays only 1–20 out of 10000 products

Currently, Meesho displays a message similar to:

"Showing 1–20 out of 10000 products"

Investigate this behaviour.

Requirements:

1. Determine whether Meesho uses pagination, infinite scrolling, lazy loading or another product-loading mechanism.
2. Understand how additional products become available.
3. Detect all product cards currently loaded in the DOM.
4. Include newly loaded products when the user scrolls.
5. Do not assume all 10,000 products are available in the browser.
6. Do not fabricate product data.
7. Do not attempt to bypass access restrictions or use undocumented private APIs.
8. If only 20 products are loaded, clearly display that SmartSort is sorting 20 currently loaded products.

Add a product-loading status:

- Products detected: X
- Products matching filters: Y
- Products currently sorted: Z
- Total results reported by Meesho: N (only if reliably available)

If more products can be loaded by scrolling, automatically incorporate them into the sorting engine.

Do not automatically load thousands of products without user consent.

## ISSUE 2: Implement configurable multi-level sorting

The current implementation has lost or broken secondary sorting.

Replace the existing primary/secondary sorting interface with a flexible multi-level sorting system.

The user must be able to select up to THREE sorting priorities.

### Example

Priority 1:
Rating – Highest to Lowest

Priority 2:
Price – Lowest to Highest

Priority 3:
Number of Reviews – Highest to Lowest

### Available sorting criteria

- Rating
- Number of Reviews
- Price
- Number of Photo Reviews
- Photo Review Percentage

Each priority must have its own sorting direction:

- Ascending
- Descending

### User interface

Display three configurable sorting rows:

Priority 1:
[Select criterion] [Sort direction]

Priority 2:
[Select criterion] [Sort direction]

Priority 3:
[Select criterion] [Sort direction]

Allow users to:
- Enable or disable individual priorities.
- Change their order.
- Select different criteria.
- Change the sorting direction independently.
- Reset all priorities.
- Apply all sorting priorities together.

Do not allow the same criterion to be selected multiple times unless there is a meaningful reason.

Make the third priority optional.

The user should be able to sort by only one, two or three criteria.

## ISSUE 3: Correct sorting algorithm

Implement lexicographical multi-level sorting.

For every pair of products:

1. Compare Priority 1.
2. If equal, compare Priority 2.
3. If equal, compare Priority 3.
4. If all criteria are equal, preserve original order.

Example:

Product A: Rating 4.5, Price ₹300, Reviews 500
Product B: Rating 4.5, Price ₹200, Reviews 200
Product C: Rating 4.7, Price ₹400, Reviews 100
Product D: Rating 4.5, Price ₹200, Reviews 800

With:
- Priority 1: Rating descending
- Priority 2: Price ascending
- Priority 3: Reviews descending

Expected order:
C → D → B → A

Use a stable sorting implementation.

Handle missing values consistently. Missing ratings or review counts must not be treated as zero-quality products accidentally. Put unavailable values last by default.

## ISSUE 4: Preserve existing functionality

Do not remove:
- Price filters.
- Minimum rating filter.
- Minimum review count filter.
- Photo-review functionality.
- Floating panel.
- Product extraction.
- Dynamic content detection.

Ensure that filters execute before sorting.

## ISSUE 5: UI improvements

Create a clean sorting configuration interface.

Add:
- Three sorting priority rows.
- Independent ascending/descending controls.
- Add/remove priority controls if necessary.
- Apply button.
- Reset button.
- Current sorting summary.
- Product count statistics.

Make the interface responsive and consistent with the existing purple Meesho-inspired design.

## ISSUE 6: Dynamic product loading

When new products are loaded:
- Extract new product cards.
- Avoid duplicates.
- Preserve original ordering metadata.
- Reapply active filters.
- Reapply all active sorting priorities.
- Avoid infinite MutationObserver loops.

Do not reset the user's sorting configuration when new products appear.

## TESTING

Test the following combinations:

1. Rating descending.
2. Rating descending + price ascending.
3. Rating descending + price ascending + reviews descending.
4. Price ascending + rating descending.
5. Reviews descending + photo reviews descending.
6. Missing rating and review values.
7. Newly loaded products after scrolling.
8. Search query changes.
9. Reset sorting.
10. Changing sorting priorities without refreshing the page.

Verify that sorting works across all currently loaded rows.

## IMPORTANT

Before modifying files:

1. Inspect the current project.
2. Identify why secondary sorting disappeared.
3. Identify why only 20 products are currently available.
4. Explain the root causes.
5. Modify the existing implementation.
6. Test the actual Meesho page.
7. Report what works and what remains unsupported.

Do not replace working code unnecessarily. Preserve the existing extension architecture and UI wherever possible.# Meesho SmartSort — Chrome Extension (Manifest V3)

**Meesho SmartSort** is a lightweight, zero-dependency Manifest V3 Chrome extension that sorts and filters products **directly on Meesho search and category pages** by reviews, ratings, price, customer photo reviews, and a Bayesian-adjusted Best Value score.

---

## Implemented Features

- **In-page DOM sorting** (reorders existing Meesho product-card DOM nodes in place, preserving images, links, click handlers, event listeners, and infinite-scroll sentinels).
- **8 Sorting modes**:
  1. Most Reviews (`reviews-desc`)
  2. Least Reviews (`reviews-asc`)
  3. Highest Rated (`rating-desc`)
  4. Lowest Rated (`rating-asc`)
  5. Price: Low to High (`price-asc`)
  6. Price: High to Low (`price-desc`)
  7. Most Photo Reviews (`photo-reviews-desc`)
  8. Best Value Score (`best-value`) — Bayesian-adjusted rating (50%) + log-scaled review count (25%) + log-scaled affordability (25%)
- **Combined sorting**: primary sort + optional secondary sort + independent ascending/descending toggles, plus quick preset chips (`4★+ & 100+ Rev`, `Lowest ₹ (4★+)`, `Best Value ≤₹500`).
- **Non-destructive filters** (uses CSS hiding so DOM nodes are never removed and Reset is instant):
  - Minimum rating
  - Minimum review/rating count
  - Maximum price (₹)
  - Minimum photo-review count
  - Only products with customer photo reviews
- **Missing-data honesty**: unavailable ratings, review counts, prices, and photo-review counts are stored as `null` (never fabricated) and always sort to the end regardless of direction.
- **Explicit ratings vs reviews separation**: keeps `ratingsCount` and `reviewsCount` separate. Uses explicit `Reviews` count when present; falls back transparently to explicit `Ratings` count when Meesho search cards only display ratings. Rejects bare numbers near ratings unless labeled or strictly parenthesized immediately beside the verified rating badge.
- **Dynamic content handling**: debounced `MutationObserver` with self-mutation guard (`takeRecords()` + suppression window) to prevent infinite loops, plus SPA route detection for Next.js search query transitions and infinite scroll.
- **Opt-in customer photo-review inspection**:
  - Same-origin, rate-limited (1.5s delay between fetches), configurable batch cap (5 / 8 / 12 / 20 products), cancellable via **Stop**.
  - Stops immediately on HTTP `403`, `429`, or CAPTCHA/challenge indicators — never bypasses access controls.
  - Caches results in `chrome.storage.local` for 24 hours (capped at 500 entries).
  - Clearly distinguishes **verified** exact totals, **partial** sample images (initial batch only, `photoReviewCount` stays `null`), and **unavailable** SSR data.
  - Passively inspects and caches photo-review counts when you visit a Meesho product detail page (`/p/`).
- **Floating control panel & toolbar popup**: modern white + Meesho-purple (`#9F2089`) UI with collapse/expand pill, live detected/matching/cached stats, quick toggles, and `chrome.storage.local` persistence.

---

## Project Structure

```text
meesho-smartsort/
├── manifest.json
├── content/
│   ├── content.js           # Floating UI, state orchestration, opt-in photo scanner
│   ├── content.css          # Scoped white + purple UI styles & card badges
│   ├── productExtractor.js  # Resilient container detection, card & PDP extraction
│   ├── sortingEngine.js     # Sorting, Best Value formula, filtering & safe DOM reorder
│   └── observer.js          # Debounced MutationObserver + SPA route watcher
├── popup/
│   ├── popup.html
│   ├── popup.css
│   └── popup.js
├── utils/
│   ├── parser.js            # Price, rating, review, photo-review & URL parsers
│   └── storage.js           # chrome.storage.local preferences & TTL photo cache
├── icons/
│   ├── icon16.png
│   ├── icon48.png
│   └── icon128.png
└── README.md
```

---

## Installation Instructions (Chrome)

1. Open Google Chrome and navigate to `chrome://extensions/`.
2. Enable **Developer mode** using the toggle in the top-right corner.
3. Click **Load unpacked**.
4. Select the folder:
   `c:\Projects\Meesho\meesho-smartsort`
5. Confirm **Meesho SmartSort** appears in your extensions list with no errors.
6. Visit `https://www.meesho.com/` and open any search or category listing page (e.g., search for `kurti`).
7. Use the floating **SmartSort** panel in the bottom-right corner (or the toolbar icon popup) to sort and filter products directly on the page.

---

## Known Limitations & Live Inspection Notes

- **Live Meesho DOM verification pending**: During development, live browser inspection via Chrome DevTools MCP was blocked because Chrome remote debugging (`DevToolsActivePort`) was not running on this machine. The extraction layer therefore avoids brittle styled-components class hashes and instead uses structural/semantic detection (`a[href*="/p/"]`, lowest common single-card grid container, strikethrough/discount price rejection, and strict rating/review keyword parsing).
- **Photo reviews on search cards**: Meesho typically does not display customer photo-review counts on search result cards. If customer reviews are loaded client-side via XHR after page load instead of inside `__NEXT_DATA__`, the background HTML fetch will honestly report `unavailable` until you visit the product page directly and scroll to its **Ratings & Reviews** section (at which point SmartSort caches the verified count automatically).
- **Multi-container pages**: If a page renders multiple separate grids (e.g., search results plus a "Similar Products" carousel), SmartSort intentionally targets only the primary vertical listing container.
- **Ratings vs Reviews label**: Many Meesho search cards display only `"X Ratings"` without a separate `"Y Reviews"` count; SmartSort transparently falls back to `ratingsCount` for review-count sorting/filtering while labeling card badges accordingly.

### Quick Manual Verification Checklist (in Chrome DevTools)

When opening a live Meesho search page, verify these items in DevTools (`F12`):
1. Check that **Detected** matches the visible product card count in the main grid.
2. Test sorting by **Price: Low to High**, **Price: High to Low**, **Highest Rated**, **Most Reviews**, and **Best Value Score**; confirm card images, links, and click navigation still work.
3. Combine **Primary: Product Rating** + **Secondary: Reviews**, and enable **Min Rating 4.0+** and **Min Reviews 100**.
4. Scroll down to trigger infinite scrolling and verify newly loaded cards are sorted into place without page flicker or console errors.
5. Search a new query directly on Meesho (SPA navigation) and confirm the panel updates its counts cleanly.
6. Click **Scan Photo Reviews** (with batch size `5`) and verify polite pacing, cache persistence across reloads, and accurate distinction between verified / partial / unavailable counts.
7. Click **Reset** and confirm original Meesho order returns with all hidden cards restored and badges cleared.
8. Inspect a product card's DOM in DevTools if any field shows `null` unexpectedly — update `content/productExtractor.js` selectors accordingly.

---

## Automated Checks Run Locally

Run with Node.js (external to the extension package):
- `node --check` syntax validation on every `.js` file.
- Manifest V3 structure, permissions, referenced paths, and PNG icon checks.
- Unit tests for `utils/parser.js` (prices, discounts, ratings, review/rating/photo counts, parenthesized counts, URL normalization).
- Unit tests for `content/sortingEngine.js` (all 8 sort modes, combined primary+secondary sorting, null-last ordering, Bayesian Best Value ranking, all 5 filters).
- Simulated DOM integration tests covering container detection (ignoring header/panel), card extraction (ignoring MRP `<del>`, `"₹50 off"`, and bare numbers near ratings), non-destructive filtering, loader sentinel preservation, infinite scrolling, order reset, and `__NEXT_DATA__` photo-review honesty (`verified` vs `partial` vs `unavailable`).
