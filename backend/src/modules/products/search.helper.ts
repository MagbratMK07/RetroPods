import { getEffectiveVariantPrice } from '../../utils/pricing.js';

export interface SearchableProductRecord {
  id: string;
  slug: string;
  name: string;
  generation: string | null;
  salesCount: number;
  images: Array<{ url: string }>;
  variants: Array<{
    priceInr: number;
    discountedPriceInr: number | null;
  }>;
}

export interface ProductSearchSuggestion {
  id: string;
  slug: string;
  name: string;
  generation: string | null;
  priceInr: number | null;
  primaryImageUrl: string | null;
  matchType: 'exact' | 'similar';
}

export function normalizeSearchText(value: string): string {
  return value
    .toLowerCase()
    .replace(/['’`]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function phoneticNormalize(value: string): string {
  return value
    .replace(/ph/g, 'f')
    .replace(/ck/g, 'k')
    .replace(/([a-z0-9])\1+/g, '$1');
}

export function damerauLevenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;

  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = 0; i <= m; i += 1) {
    dp[i]![0] = i;
  }
  for (let j = 0; j <= n; j += 1) {
    dp[0]![j] = j;
  }

  for (let i = 1; i <= m; i += 1) {
    const row = dp[i]!;
    const prevRow = dp[i - 1]!;
    const aChar = a[i - 1]!;
    for (let j = 1; j <= n; j += 1) {
      const bChar = b[j - 1]!;
      const cost = aChar === bChar ? 0 : 1;
      let best = Math.min(prevRow[j]! + 1, row[j - 1]! + 1, prevRow[j - 1]! + cost);

      if (i > 1 && j > 1 && aChar === b[j - 2] && a[i - 2] === bChar) {
        best = Math.min(best, dp[i - 2]![j - 2]! + 1);
      }

      row[j] = best;
    }
  }

  return dp[m]![n]!;
}

/**
 * Returns a positive similarity score in [100..550] when two tokens are genuinely
 * close (small typo or phonetic spelling variant such as "headfone" -> "headphone"),
 * or 0 when unrelated so non-matching queries return no false positives.
 */
function scoreTokenSimilarity(queryToken: string, nameToken: string): number {
  if (queryToken.length < 3 || nameToken.length < 3) {
    return 0;
  }

  if (queryToken === nameToken) {
    return 550;
  }

  const maxLen = Math.max(queryToken.length, nameToken.length);
  const minLen = Math.min(queryToken.length, nameToken.length);

  if (Math.abs(queryToken.length - nameToken.length) > 3) {
    // Allow phonetic prefix match (e.g. "headfone" vs "headphones")
    const pq = phoneticNormalize(queryToken);
    const pn = phoneticNormalize(nameToken);
    if (pq.length >= 4 && pn.startsWith(pq)) {
      return 430;
    }
    return 0;
  }

  const pq = phoneticNormalize(queryToken);
  const pn = phoneticNormalize(nameToken);

  if (pq === pn) {
    return 520;
  }

  if (pq.length >= 4 && (pn.startsWith(pq) || pq.startsWith(pn))) {
    const lengthGap = Math.abs(pq.length - pn.length);
    if (lengthGap <= 2) {
      return 460 - lengthGap * 20;
    }
  }

  const rawDist = damerauLevenshtein(queryToken, nameToken);
  const phoneticDist = damerauLevenshtein(pq, pn);
  const bestDist = Math.min(rawDist, phoneticDist);

  let allowed = false;
  if (maxLen <= 4) {
    allowed = rawDist <= 1 || (phoneticDist === 0 && rawDist <= 2);
  } else if (maxLen <= 7) {
    allowed =
      (rawDist <= 2 && rawDist / maxLen <= 0.34) ||
      (phoneticDist <= 1 && rawDist <= 2 && minLen >= 4);
  } else {
    allowed =
      rawDist <= 2 ||
      (phoneticDist <= 1 && rawDist <= 3 && minLen >= 6);
  }

  if (!allowed) {
    return 0;
  }

  const similarity = 1 - bestDist / Math.max(1, maxLen);
  const phoneticBonus = phoneticDist < rawDist ? 40 : 0;
  return Math.round(200 + similarity * 260 + phoneticBonus);
}

interface RankedProduct {
  product: SearchableProductRecord;
  score: number;
  matchType: 'exact' | 'similar';
}

export function scoreProductNameMatch(
  productName: string,
  rawQuery: string
): { score: number; matchType: 'exact' | 'similar' } {
  const cleanQuery = normalizeSearchText(rawQuery);
  const cleanName = normalizeSearchText(productName);
  if (!cleanQuery || !cleanName) {
    return { score: 0, matchType: 'similar' };
  }

  const queryTokens = cleanQuery.split(' ').filter(Boolean);
  const compactQuery = cleanQuery.replace(/\s+/g, '');
  const nameTokens = cleanName.split(' ').filter(Boolean);
  const compactName = cleanName.replace(/\s+/g, '');

  // Tier 1: Direct / matching names first
  if (cleanName === cleanQuery || compactName === compactQuery) {
    return { score: 1000, matchType: 'exact' };
  }
  if (cleanName.startsWith(cleanQuery) || compactName.startsWith(compactQuery)) {
    return {
      score: 920 - Math.min(40, Math.abs(cleanName.length - cleanQuery.length)),
      matchType: 'exact',
    };
  }
  if (queryTokens.length === 1) {
    const qt = queryTokens[0]!;
    if (nameTokens.includes(qt)) {
      return { score: 860, matchType: 'exact' };
    }
    if (nameTokens.some((nt) => nt.startsWith(qt))) {
      return { score: 820, matchType: 'exact' };
    }
    if (cleanName.includes(cleanQuery) || compactName.includes(compactQuery)) {
      return { score: 740, matchType: 'exact' };
    }
  } else {
    const allPrefix = queryTokens.every((qt) => nameTokens.some((nt) => nt.startsWith(qt)));
    if (allPrefix) {
      return { score: 840, matchType: 'exact' };
    }
    if (cleanName.includes(cleanQuery) || compactName.includes(compactQuery)) {
      return { score: 770, matchType: 'exact' };
    }
    if (
      queryTokens.every((qt) =>
        qt.length === 1
          ? nameTokens.some((nt) => nt.startsWith(qt))
          : cleanName.includes(qt) || compactName.includes(qt)
      )
    ) {
      return { score: 710, matchType: 'exact' };
    }
  }

  // Tier 2: Similar names & small spelling mistakes (never unrelated products)
  if (compactQuery.length >= 3) {
    if (queryTokens.length === 1) {
      const qt = queryTokens[0]!;
      let bestTokenScore = 0;
      for (const nt of nameTokens) {
        bestTokenScore = Math.max(bestTokenScore, scoreTokenSimilarity(qt, nt));
      }
      if (Math.abs(compactName.length - compactQuery.length) <= 3 && compactName.length <= 20) {
        bestTokenScore = Math.max(bestTokenScore, scoreTokenSimilarity(compactQuery, compactName));
      }
      return { score: bestTokenScore, matchType: 'similar' };
    }

    let total = 0;
    let matchedAll = true;
    let sawFuzzyOrExact = false;

    for (const qt of queryTokens) {
      if (qt.length < 2) {
        if (!nameTokens.some((nt) => nt.startsWith(qt))) {
          matchedAll = false;
          break;
        }
        total += 350;
        continue;
      }

      if (nameTokens.some((nt) => nt.startsWith(qt)) || cleanName.includes(qt)) {
        total += 520;
        sawFuzzyOrExact = true;
        continue;
      }

      let bestTokenScore = 0;
      for (const nt of nameTokens) {
        bestTokenScore = Math.max(bestTokenScore, scoreTokenSimilarity(qt, nt));
      }
      if (bestTokenScore === 0) {
        matchedAll = false;
        break;
      }
      total += bestTokenScore;
      sawFuzzyOrExact = true;
    }

    if (matchedAll && sawFuzzyOrExact) {
      return { score: Math.round(total / queryTokens.length), matchType: 'similar' };
    }
    if (Math.abs(compactName.length - compactQuery.length) <= 3 && compactName.length <= 24) {
      return { score: scoreTokenSimilarity(compactQuery, compactName), matchType: 'similar' };
    }
  }

  return { score: 0, matchType: 'similar' };
}

export function rankProductSuggestions(
  products: SearchableProductRecord[],
  rawQuery: string,
  limit = 8
): ProductSearchSuggestion[] {
  const cleanQuery = normalizeSearchText(rawQuery);
  if (!cleanQuery) {
    return [];
  }

  const ranked: RankedProduct[] = [];

  for (const product of products) {
    const { score, matchType } = scoreProductNameMatch(product.name, cleanQuery);
    if (score > 0) {
      ranked.push({ product, score, matchType });
    }
  }

  ranked.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (b.product.salesCount !== a.product.salesCount) {
      return b.product.salesCount - a.product.salesCount;
    }
    return a.product.name.length - b.product.name.length;
  });

  return ranked.slice(0, Math.max(1, Math.min(8, limit))).map(({ product, matchType }) => {
    const prices = product.variants.map((variant) => getEffectiveVariantPrice(variant));
    const priceInr = prices.length > 0 ? Math.min(...prices) : null;
    return {
      id: product.id,
      slug: product.slug,
      name: product.name,
      generation: product.generation,
      priceInr,
      primaryImageUrl: product.images[0]?.url ?? null,
      matchType,
    };
  });
}
