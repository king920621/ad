// bot/yuyutei.js
// 查詢並解析 Yuyu-tei（遊々亭）Weiss Schwarz 單卡販售價格

const YUYUTEI_ORIGIN = 'https://yuyu-tei.jp';
const DEFAULT_DELAY_MS = 600;
const DEFAULT_TIMEOUT_MS = 15000;

const REQUEST_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'ja,zh-TW;q=0.9,en;q=0.8',
  Referer: 'https://yuyu-tei.jp/',
};

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function decodeHtmlEntities(str) {
  if (!str) return '';
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0*39;/g, "'")
    .replace(/&#x0*27;/gi, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_, num) => String.fromCharCode(Number(num)))
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
}

function stripTags(html) {
  return decodeHtmlEntities(html.replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeCardId(id) {
  return String(id || '').trim().toUpperCase();
}

/**
 * 產生 Yuyu-tei WS 販售搜尋網址（kizu=0 排除傷品）
 */
export function getYuyuteiSearchUrl(cardId) {
  const params = new URLSearchParams({
    search_word: String(cardId || '').trim(),
    kizu: '0',
  });
  return `${YUYUTEI_ORIGIN}/sell/ws/s/search?${params.toString()}`;
}

/**
 * 從 Yuyu-tei 單一 <div class="card-product ..."> 區塊解析商品資訊
 */
function parseCardProductBlock(blockHtml, openTagAttrs, sectionRarity, fallbackUrl) {
  // 1. 卡片編號：<span class="d-block border border-dark p-1 w-100 text-center my-2">NIK/S135-P01S</span>
  const idMatch = blockHtml.match(
    /<span\b[^>]*class=["'][^"']*\bborder-dark\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/i
  );
  if (!idMatch) return null;
  const id = stripTags(idMatch[1]);
  if (!id) return null;

  // 2. 價格：<strong class="d-block text-end ...">3,480 円</strong>
  //    若是特價商品，內部可能會有 <del>原價</del> 特價 円，先移除 <del> 區段再擷取
  const strongMatch =
    blockHtml.match(/<strong\b[^>]*class=["'][^"']*\btext-end\b[^"']*["'][^>]*>([\s\S]*?)<\/strong>/i) ||
    blockHtml.match(/<strong\b[^>]*>([\s\S]*?円[\s\S]*?)<\/strong>/i);
  if (!strongMatch) return null;

  const priceSectionWithoutDel = strongMatch[1].replace(/<del\b[^>]*>[\s\S]*?<\/del>/gi, ' ');
  const priceMatches = [...stripTags(priceSectionWithoutDel).matchAll(/(\d[\d,]*)\s*円/g)];
  if (priceMatches.length === 0) return null;

  // 若仍有兩個價格（例如原價與特價並列），取最後一個實際售價
  const priceStr = priceMatches[priceMatches.length - 1][1];
  const price = parseInt(priceStr.replace(/,/g, ''), 10);
  if (!Number.isFinite(price) || price <= 0) return null;

  // 3. 卡名：<h4 class="text-primary fw-bold">...</h4>
  const nameMatch = blockHtml.match(/<h4\b[^>]*>([\s\S]*?)<\/h4>/i);
  const name = nameMatch ? stripTags(nameMatch[1]) : '';

  // 4. 單卡頁面連結
  const linkMatch = blockHtml.match(/href=["']([^"']*\/sell\/ws\/card\/[^"']*)["']/i);
  let url = fallbackUrl;
  if (linkMatch) {
    const href = decodeHtmlEntities(linkMatch[1].trim());
    if (href.startsWith('http://') || href.startsWith('https://')) {
      url = href;
    } else {
      url = `${YUYUTEI_ORIGIN}${href.startsWith('/') ? '' : '/'}${href}`;
    }
  }

  // 5. 稀有度（優先用區塊標題，其次從 img alt 推斷）
  let rarity = sectionRarity || '';
  if (!rarity) {
    const alts = [...blockHtml.matchAll(/<img\b[^>]*alt=["']([^"']+)["']/gi)].map(m =>
      decodeHtmlEntities(m[1]).trim()
    );
    const cardAlt = alts.find(alt => alt.toUpperCase().startsWith(id.toUpperCase() + ' '));
    if (cardAlt) {
      const tokens = cardAlt.split(/\s+/);
      if (tokens.length >= 2) rarity = tokens[1];
    }
  }

  // 6. 庫存與狀態
  const hasSoldOutClass = /\bsold-out\b/i.test(openTagAttrs);
  const cartLimitMatch = blockHtml.match(
    /<input\b[^>]*class=["'][^"']*\bcart_limit\b[^"']*["'][^>]*value=["'](\d+)["']/i
  );
  const zaikoMatch = blockHtml.match(
    /<label\b[^>]*class=["'][^"']*\bcart_sell_zaiko\b[^"']*["'][^>]*>([\s\S]*?)<\/label>/i
  );
  const zaikoText = zaikoMatch ? stripTags(zaikoMatch[1]) : '';
  const soldOut =
    hasSoldOutClass ||
    (cartLimitMatch ? Number(cartLimitMatch[1]) === 0 : false) ||
    /在庫\s*[:：]\s*[×✕xX0]\b/.test(zaikoText) ||
    /売り切れ|品切れ/.test(zaikoText);

  const isSale =
    /\btext-danger\b/i.test(strongMatch[0]) ||
    /<del\b/i.test(strongMatch[1]) ||
    /\bsale\b|特価/i.test(openTagAttrs);

  const isDamaged =
    /キズ|傷[有あ]|ダメージ|\(傷\)|【傷】/i.test(name) ||
    /\/sell\/ws\/s\/damage/i.test(url);

  return {
    id,
    name,
    price,
    url,
    rarity,
    soldOut,
    isSale,
    isDamaged,
  };
}

/**
 * 解析 Yuyu-tei 搜尋結果頁 HTML，回傳所有 card-product 清單
 * （純函式，方便單元測試）
 */
export function parseYuyuteiSearchHtml(html, fallbackUrl = YUYUTEI_ORIGIN) {
  if (!html || typeof html !== 'string') return [];

  // 先找出每個 rarity 區段（cards-list）的位置，以便推斷該區段的稀有度
  const rarityMarkers = [];
  const sectionRegex =
    /<div\b[^>]*class=["'][^"']*\bcards-list\b[^"']*["'][^>]*>[\s\S]{0,600}?<h3\b[^>]*>[\s\S]*?<span\b[^>]*>([\s\S]*?)<\/span>/gi;
  let secMatch;
  while ((secMatch = sectionRegex.exec(html)) !== null) {
    rarityMarkers.push({
      index: secMatch.index,
      rarity: stripTags(secMatch[1]),
    });
  }

  const productOpenRegex = /<div\b([^>]*class=["'][^"']*\bcard-product\b[^"']*["'][^>]*)>/gi;
  const openMatches = [];
  let prodMatch;
  while ((prodMatch = productOpenRegex.exec(html)) !== null) {
    openMatches.push({
      index: prodMatch.index,
      contentStart: prodMatch.index + prodMatch[0].length,
      attrs: prodMatch[1],
    });
  }

  const listings = [];
  for (let i = 0; i < openMatches.length; i++) {
    const current = openMatches[i];
    const nextStart = i + 1 < openMatches.length ? openMatches[i + 1].index : html.length;
    // 單一卡片區塊 HTML 不會過長，限制切片上限避免吃入頁尾雜訊
    const blockEnd = Math.min(nextStart, current.contentStart + 8000);
    const blockHtml = html.slice(current.contentStart, blockEnd);

    // 找出此卡片之前最近的一個 rarity 標記
    let sectionRarity = '';
    for (let r = rarityMarkers.length - 1; r >= 0; r--) {
      if (rarityMarkers[r].index < current.index) {
        sectionRarity = rarityMarkers[r].rarity;
        break;
      }
    }

    const parsed = parseCardProductBlock(blockHtml, current.attrs, sectionRarity, fallbackUrl);
    if (parsed) {
      listings.push(parsed);
    }
  }

  return listings;
}

/**
 * 從多個解析結果中選出最符合目標卡片的販售項目
 */
export function findMatchingListing(listings, card) {
  const targetId = normalizeCardId(card?.id);
  if (!targetId || !Array.isArray(listings) || listings.length === 0) return null;

  const exactMatches = listings.filter(item => normalizeCardId(item.id) === targetId);
  if (exactMatches.length === 0) return null;

  // 優先排除傷品
  const nonDamaged = exactMatches.filter(item => !item.isDamaged);
  const pool = nonDamaged.length > 0 ? nonDamaged : exactMatches;

  // 若有多筆同卡號，優先比對 rarity（例如 pr vs pr+）
  const targetRarity = String(card?.rarity || '').trim().toLowerCase();
  let rarityPool = pool;
  if (targetRarity) {
    const byRarity = pool.filter(
      item => String(item.rarity || '').trim().toLowerCase() === targetRarity
    );
    if (byRarity.length > 0) rarityPool = byRarity;
  }

  // 優先選非特價常規價（若有）；其次選有庫存的
  const sorted = [...rarityPool].sort((a, b) => {
    if (a.isSale !== b.isSale) return a.isSale ? 1 : -1;
    if (a.soldOut !== b.soldOut) return a.soldOut ? 1 : -1;
    return 0;
  });

  return sorted[0];
}

async function fetchHtmlWithRetry(url, { fetchImpl = fetch, timeoutMs = DEFAULT_TIMEOUT_MS, retries = 1 } = {}) {
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetchImpl(url, {
        method: 'GET',
        headers: REQUEST_HEADERS,
        signal: controller.signal,
      });
      if (!res.ok) {
        const err = new Error(`HTTP ${res.status}`);
        err.status = res.status;
        throw err;
      }
      return await res.text();
    } catch (err) {
      lastError = err;
      const shouldRetry =
        attempt < retries &&
        (err.name === 'AbortError' || !err.status || err.status >= 500 || err.status === 429);
      if (!shouldRetry) break;
      await sleep(1000 * (attempt + 1));
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError;
}

/**
 * 查詢單張卡片在 Yuyu-tei 上的最新販售價格
 * runCache 會快取同一次查價中已抓回的頁面結果（例如查 P01 時一併快取 P01S / P01EX）
 */
export async function fetchYuyuteiPriceForCard(card, runCache = new Map(), options = {}) {
  const targetId = normalizeCardId(card?.id);
  const searchUrl = getYuyuteiSearchUrl(card?.id);

  if (!targetId) {
    return { found: false, reason: '卡片缺少編號 (id)', searchUrl };
  }

  // 1. 先檢查本次查價快取
  if (runCache.has(targetId)) {
    const cachedListings = runCache.get(targetId);
    const match = findMatchingListing(cachedListings, card);
    if (match) {
      return { found: true, ...match, searchUrl };
    }
  }

  // 2. 向 Yuyu-tei 查詢
  const delayMs = options.delayMs ?? (Number(process.env.YUYUTEI_REQUEST_DELAY_MS) || DEFAULT_DELAY_MS);
  if (options._hasFetchedBefore && delayMs > 0) {
    await sleep(delayMs);
  }
  options._hasFetchedBefore = true;

  try {
    const html = await fetchHtmlWithRetry(searchUrl, options);
    const listings = parseYuyuteiSearchHtml(html, searchUrl);

    // 將同一搜尋頁回傳的所有卡片依 ID 寫入本次快取
    for (const item of listings) {
      const key = normalizeCardId(item.id);
      if (!runCache.has(key)) {
        runCache.set(key, []);
      }
      const bucket = runCache.get(key);
      if (!bucket.some(existing => existing.url === item.url && existing.price === item.price)) {
        bucket.push(item);
      }
    }

    const match = findMatchingListing(listings, card);
    if (!match) {
      return {
        found: false,
        reason: 'Yuyu-tei 搜尋結果中找不到完全符合的卡號',
        searchUrl,
      };
    }

    return { found: true, ...match, searchUrl };
  } catch (error) {
    const msg = error?.name === 'AbortError' ? '連線逾時' : error?.message || '未知錯誤';
    return {
      found: false,
      reason: `查詢失敗（${msg}）`,
      searchUrl,
    };
  }
}

/**
 * 檢查 data.json 內所有（或指定區塊）卡片在 Yuyu-tei 的價格差異
 * 僅讀取比對，絕不修改任何資料
 */
export async function checkAllCardPrices(data, options = {}) {
  const { sectionTitle = null } = options;
  const sections = Array.isArray(data?.sections) ? data.sections : [];
  const targetSections = sectionTitle
    ? sections.filter(s => s.title === sectionTitle)
    : sections;

  const runCache = new Map();
  const fetchOptions = {
    fetchImpl: options.fetchImpl,
    delayMs: options.delayMs,
    timeoutMs: options.timeoutMs,
    retries: options.retries,
    _hasFetchedBefore: false,
  };

  const changed = [];
  const unchanged = [];
  const notFound = [];
  let totalChecked = 0;

  for (const section of targetSections) {
    const cards = Array.isArray(section.cards) ? section.cards : [];
    for (const card of cards) {
      totalChecked++;
      const result = await fetchYuyuteiPriceForCard(card, runCache, fetchOptions);

      if (!result.found) {
        notFound.push({
          section: section.title,
          card,
          reason: result.reason,
          searchUrl: result.searchUrl,
        });
        continue;
      }

      const currentPrice = card.price != null ? Number(card.price) : null;
      const yuyuteiPrice = result.price;

      if (currentPrice !== yuyuteiPrice) {
        changed.push({
          section: section.title,
          card,
          currentPrice,
          yuyuteiPrice,
          diff: currentPrice != null ? yuyuteiPrice - currentPrice : null,
          url: result.url,
          soldOut: result.soldOut,
          isSale: result.isSale,
        });
      } else {
        unchanged.push({
          section: section.title,
          card,
          yuyuteiPrice,
          url: result.url,
          soldOut: result.soldOut,
        });
      }
    }
  }

  return {
    checkedAt: new Date(),
    dataLastUpdated: data?.lastUpdated || '',
    sectionFilter: sectionTitle,
    totalChecked,
    changed,
    unchanged,
    notFound,
  };
}
