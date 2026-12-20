(function (global) {
  'use strict';

  const NS = (global.MeeshoSmartSort = global.MeeshoSmartSort || {});

  /**
   * Parse a compact or comma-formatted count string such as:
   * "1,234" -> 1234
   * "1.2k"  -> 1200
   * "2.5 L" -> 250000
   * "1.1Cr" -> 11000000
   * Returns null if invalid or negative.
   */
  function parseCount(raw) {
    if (raw === null || raw === undefined) return null;
    if (typeof raw === 'number') {
      return Number.isFinite(raw) && raw >= 0 ? Math.round(raw) : null;
    }
    const text = String(raw).trim();
    if (!text) return null;

    const match = text.match(/^([\d,]+(?:\.\d+)?)\s*(k|thousand|l|lac|lakh|lakhs|m|million|cr|crore)?$/i);
    if (!match) return null;

    const numeric = parseFloat(match[1].replace(/,/g, ''));
    if (!Number.isFinite(numeric) || numeric < 0) return null;

    const suffix = (match[2] || '').toLowerCase();
    let multiplier = 1;
    if (suffix === 'k' || suffix === 'thousand') multiplier = 1000;
    else if (suffix === 'l' || suffix === 'lac' || suffix === 'lakh' || suffix === 'lakhs') multiplier = 100000;
    else if (suffix === 'm' || suffix === 'million') multiplier = 1000000;
    else if (suffix === 'cr' || suffix === 'crore') multiplier = 10000000;

    return Math.round(numeric * multiplier);
  }

  /**
   * Extract a currency price in INR from text.
   * Rejects discount/savings/coupon phrases so "₹50 off" is never mistaken for price.
   * Returns null if no valid selling price is found.
   */
  function parsePrice(raw) {
    if (raw === null || raw === undefined) return null;
    if (typeof raw === 'number') {
      return Number.isFinite(raw) && raw > 0 ? raw : null;
    }
    const text = String(raw).replace(/\s+/g, ' ').trim();
    if (!text || !/₹|rs\.?|inr/i.test(text)) return null;

    // Exclude discount/coupon/savings/cashback phrasing
    if (/\b(off|save|discount|cashback|coupon|extra|delivery|shipping|emi|per\s+month)\b/i.test(text)) {
      return null;
    }

    const match = text.match(/(?:₹|rs\.?|inr)\s*([\d,]+(?:\.\d{1,2})?)/i);
    if (!match) return null;

    const value = parseFloat(match[1].replace(/,/g, ''));
    if (!Number.isFinite(value) || value <= 0 || value > 10000000) return null;
    return value;
  }

  /**
   * Check whether a text string looks purely like a standalone price label,
   * e.g. "₹399", "₹1,249", "₹299 onwards".
   */
  function isStandalonePriceText(raw) {
    if (!raw) return false;
    const text = String(raw).replace(/\s+/g, ' ').trim();
    return /^(?:₹|rs\.?|inr)\s*[\d,]+(?:\.\d{1,2})?(?:\s+onwards)?$/i.test(text);
  }

  /**
   * Parse a product rating strictly within [1.0, 5.0].
   * Rejects percentages, currency strings, dimensions, and counts.
   */
  function parseRating(raw) {
    if (raw === null || raw === undefined) return null;
    if (typeof raw === 'number') {
      return Number.isFinite(raw) && raw >= 1 && raw <= 5 ? Math.round(raw * 100) / 100 : null;
    }
    const text = String(raw).replace(/\s+/g, ' ').trim();
    if (!text) return null;

    // Reject obvious non-rating strings
    if (/₹|rs\.?|inr|%|\boff\b|\bdays?\b|\bhours?\b|\bml\b|\bkg\b|\bcm\b|\bpack\b|\bpcs?\b|\bcombo\b|\bsize\b|\bqty\b/i.test(text)) {
      return null;
    }

    // Match explicit aria/label format: "Rated 4.2 out of 5"
    let match = text.match(/\brated\s+([1-5](?:\.\d{1,2})?)\s*(?:out\s+of\s+5|\/\s*5)?\b/i);
    if (!match) {
      // Match rating with star glyph or slash: "4.2 ★", "4.2/5", "4.2"
      match = text.match(/^([1-5](?:\.\d{1,2})?)\s*(?:★|⭐|☆|\/\s*5)?$/);
    }
    if (!match) return null;

    const value = parseFloat(match[1]);
    if (!Number.isFinite(value) || value < 1 || value > 5) return null;
    return Math.round(value * 100) / 100;
  }

  /**
   * Extract explicit Ratings count and Reviews count from card text.
   * Deliberately conservative: never invents counts or assumes arbitrary
   * numbers near a rating are review counts.
   *
   * Returns:
   *   { ratingsCount: number|null, reviewsCount: number|null, photoReviewCount: number|null }
   */
  function parseReviewMetrics(text) {
    const result = {
      ratingsCount: null,
      reviewsCount: null,
      photoReviewCount: null,
    };
    if (!text) return result;
    const normalized = String(text).replace(/\s+/g, ' ').trim();

    // Explicit "1,234 Ratings" or "1.2k Rating"
    const ratingsMatch = normalized.match(/\b([\d,]+(?:\.\d+)?\s*(?:k|l|lakh|lac|m|cr)?)\s+ratings?\b/i);
    if (ratingsMatch) {
      result.ratingsCount = parseCount(ratingsMatch[1]);
    }

    // Explicit "456 Reviews" or "1.2k Review" (avoid matching "photo reviews" here)
    const reviewsRegex = /\b([\d,]+(?:\.\d+)?\s*(?:k|l|lakh|lac|m|cr)?)\s+(?!photo\s+)reviews?\b/gi;
    let rm;
    while ((rm = reviewsRegex.exec(normalized)) !== null) {
      const prefix = normalized.slice(Math.max(0, rm.index - 12), rm.index);
      if (/\b(?:photo|image|pic|with\s+photo)s?\s*$/i.test(prefix)) continue;
      const parsed = parseCount(rm[1]);
      if (parsed !== null) {
        result.reviewsCount = parsed;
        break;
      }
    }

    // Explicit photo review count if present on card or PDP filter pill:
    // e.g. "12 Photo Reviews", "With Photos (12)", "12 Customer Photos", "12 Real Images"
    const photoPatterns = [
      /\b([\d,]+(?:\.\d+)?\s*(?:k|l)?)\s+(?:customer\s+|verified\s+|user\s+)?(?:photo|image|picture|pic)s?\s+(?:reviews?)\b/i,
      /\b(?:photo|image)\s+reviews?\s*[\(:]\s*([\d,]+(?:\.\d+)?\s*(?:k|l)?)\s*\)?/i,
      /\bwith\s+(?:photos?|images?)\s*\(\s*([\d,]+(?:\.\d+)?\s*(?:k|l)?)\s*\)/i,
      /\b(?:customer|buyer|user|real)\s+(?:photos?|images?)\s*\(\s*([\d,]+(?:\.\d+)?\s*(?:k|l)?)\s*\)/i,
      /\b([\d,]+(?:\.\d+)?\s*(?:k|l)?)\s+(?:customer|buyer|user|real)\s+(?:photos?|images?)\b/i,
    ];
    for (const pat of photoPatterns) {
      const pm = normalized.match(pat);
      if (pm) {
        const parsed = parseCount(pm[1]);
        if (parsed !== null) {
          result.photoReviewCount = parsed;
          break;
        }
      }
    }

    return result;
  }

  /**
   * Strictly parse a parenthesized count like "(1,234)" or "(1.2k)" when
   * found directly adjacent to a verified rating badge.
   */
  function parseParenthesizedCount(raw) {
    if (!raw) return null;
    const text = String(raw).replace(/\s+/g, ' ').trim();
    const match = text.match(/^\(\s*([\d,]+(?:\.\d+)?\s*(?:k|l|lakh|lac|m)?)\s*\)$/i);
    if (!match) return null;
    return parseCount(match[1]);
  }

  /**
   * Normalize a Meesho product URL and extract its product ID.
   * Typical format: https://www.meesho.com/some-product-name/p/abc123
   */
  function normalizeProductUrl(href, origin = 'https://www.meesho.com') {
    if (!href) return { url: null, productId: null };
    try {
      const parsed = new URL(href, origin);
      if (!/\/p\/([a-z0-9]+)/i.test(parsed.pathname)) {
        return { url: null, productId: null };
      }
      const idMatch = parsed.pathname.match(/\/p\/([a-z0-9]+)/i);
      return {
        url: `${parsed.origin}${parsed.pathname}`,
        productId: idMatch ? idMatch[1].toLowerCase() : null,
      };
    } catch {
      return { url: null, productId: null };
    }
  }

  /**
   * Format INR price cleanly for compact UI badges.
   */
  function formatPrice(value) {
    if (value === null || value === undefined || !Number.isFinite(value)) return '—';
    return '₹' + Math.round(value).toLocaleString('en-IN');
  }

  /**
   * Parse Meesho's reported total results summary text, e.g.:
   * - "Showing 1–20 out of 10000 products"
   * - "Showing 1-20 of 10,000 results"
   * - "10,000+ products"
   * Returns { loadedStart, loadedEnd, totalResults, raw } or null if unavailable.
   */
  function parseTotalResultsSummary(raw) {
    if (!raw) return null;
    const text = String(raw).replace(/\s+/g, ' ').trim();
    if (!text || text.length > 100) return null;

    // Priority 1: "Showing 1–20 out of 10000 products" / "1-20 of 10,000 results"
    const rangeMatch = text.match(/\b(?:showing\s+)?(\d[\d,]*)\s*[–—-]\s*(\d[\d,]*)\s+(?:out\s+of|of)\s+(\d[\d,]*\s*(?:k|l|lakh|lac|m|cr)?)\+?\s*(?:products?|results?|items?)\b/i);
    if (rangeMatch) {
      const start = parseCount(rangeMatch[1]);
      const end = parseCount(rangeMatch[2]);
      const total = parseCount(rangeMatch[3]);
      if (total !== null && total > 0 && end !== null && start !== null && start <= end) {
        return {
          loadedStart: start,
          loadedEnd: end,
          totalResults: total,
          raw: text,
        };
      }
    }

    // Priority 2: Standalone total label like "10,000 products" or "10,000+ results"
    const totalOnlyMatch = text.match(/^(\d[\d,]*\s*(?:k|l|lakh|lac|m|cr)?)\+?\s+(?:products?|results?|items?)$/i);
    if (totalOnlyMatch) {
      const total = parseCount(totalOnlyMatch[1]);
      if (total !== null && total > 0) {
        return {
          loadedStart: null,
          loadedEnd: null,
          totalResults: total,
          raw: text,
        };
      }
    }

    return null;
  }

  /**
   * Format integer count compactly (e.g., 12450 -> "12.5k").
   */
  function formatCount(value) {
    if (value === null || value === undefined || !Number.isFinite(value)) return '—';
    if (value >= 100000) return `${(value / 100000).toFixed(value % 100000 === 0 ? 0 : 1)}L`;
    if (value >= 1000) return `${(value / 1000).toFixed(value >= 10000 ? 0 : 1)}k`;
    return String(Math.round(value));
  }

  NS.parser = {
    parseCount,
    parsePrice,
    isStandalonePriceText,
    parseRating,
    parseReviewMetrics,
    parseParenthesizedCount,
    parseTotalResultsSummary,
    normalizeProductUrl,
    formatPrice,
    formatCount,
  };
})(typeof window !== 'undefined' ? window : globalThis);
