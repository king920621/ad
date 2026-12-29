import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getYuyuteiSearchUrl,
  parseYuyuteiSearchHtml,
  findMatchingListing,
  checkAllCardPrices,
} from '../bot/yuyutei.js';
import {
  getNotifyChannelId,
  parseScheduleConfig,
  getZonedDateParts,
  splitDiscordMessages,
  formatPriceCheckMessages,
  runPriceCheckAndNotify,
} from '../bot/priceChecker.js';

const SAMPLE_YUYUTEI_HTML = `
<div class="py-4 cards-list" id="card-list1">
  <h3>
    <span class="py-2 d-inline-block px-2 me-2 text-white fw-bold">PR+</span>
    Card List
  </h3>
  <div class="row mt-2">
    <div class="col-md">
      <div class="card-product position-relative mt-4 sold-out">
        <a href="/sell/ws/card/nik2.0/10313">
          <img alt="NIK/S135-P01EX PR+ ラピ：レッドフード - チェリッシュドレッド(箔押し入り)">
        </a>
        <span class="d-block border border-dark p-1 w-100 text-center my-2">NIK/S135-P01EX</span>
        <a href="/sell/ws/card/nik2.0/10313"><h4 class="text-primary fw-bold">ラピ：レッドフード - チェリッシュドレッド(箔押し入り)</h4></a>
        <strong class="d-block text-end">89,800 円</strong>
        <label class="cart_sell_zaiko">在庫 : ×</label>
        <input class="cart_limit" type="hidden" value="0"/>
      </div>
    </div>
  </div>
</div>

<div class="py-4 cards-list" id="card-list2">
  <h3>
    <span class="py-2 d-inline-block px-2 me-2 text-white fw-bold">PR</span>
    Card List
  </h3>
  <div class="row mt-2">
    <div class="col-md">
      <div class="card-product position-relative mt-4">
        <a href="/sell/ws/card/nik2.0/10311">
          <img alt="NIK/S135-P01 PR ラピ：レッドフード - チェリッシュドレッド">
        </a>
        <span class="d-block border border-dark p-1 w-100 text-center my-2">NIK/S135-P01</span>
        <a href="/sell/ws/card/nik2.0/10311"><h4 class="text-primary fw-bold">ラピ：レッドフード - チェリッシュドレッド</h4></a>
        <strong class="d-block text-end">500 円</strong>
        <label class="cart_sell_zaiko">在庫 : 4 点</label>
        <input class="cart_limit" type="hidden" value="4"/>
      </div>
    </div>
    <div class="col-md">
      <div class="card-product position-relative mt-4">
        <a href="/sell/ws/card/nik2.0/10312">
          <img alt="NIK/S135-P01S PR ラピ：レッドフード - チェリッシュドレッド(箔押し入り)">
        </a>
        <span class="d-block border border-dark p-1 w-100 text-center my-2">NIK/S135-P01S</span>
        <a href="/sell/ws/card/nik2.0/10312"><h4 class="text-primary fw-bold">ラピ：レッドフード - チェリッシュドレッド(箔押し入り)</h4></a>
        <strong class="d-block text-end text-danger"><del>3,980 円</del> 2,980 円</strong>
        <label class="cart_sell_zaiko">在庫 : 8 点</label>
        <input class="cart_limit" type="hidden" value="8"/>
      </div>
    </div>
    <div class="col-md">
      <div class="card-product position-relative mt-4">
        <a href="/sell/ws/card/nik2.0/99999">
          <img alt="NIK/S135-P01 PR (キズ)ラピ：レッドフード - チェリッシュドレッド">
        </a>
        <span class="d-block border border-dark p-1 w-100 text-center my-2">NIK/S135-P01</span>
        <a href="/sell/ws/card/nik2.0/99999"><h4 class="text-primary fw-bold">(キズ)ラピ：レッドフード - チェリッシュドレッド</h4></a>
        <strong class="d-block text-end">300 円</strong>
        <label class="cart_sell_zaiko">在庫 : 1 点</label>
        <input class="cart_limit" type="hidden" value="1"/>
      </div>
    </div>
  </div>
</div>
`;

test('getYuyuteiSearchUrl encodes card id and sets kizu=0', () => {
  const url = getYuyuteiSearchUrl('NIK/S135-P01');
  assert.equal(url, 'https://yuyu-tei.jp/sell/ws/s/search?search_word=NIK%2FS135-P01&kizu=0');
});

test('parseYuyuteiSearchHtml parses regular, sold-out, sale, and damaged listings accurately', () => {
  const listings = parseYuyuteiSearchHtml(SAMPLE_YUYUTEI_HTML);
  assert.equal(listings.length, 4);

  const ex = findMatchingListing(listings, { id: 'NIK/S135-P01EX', rarity: 'pr+' });
  assert.equal(ex.price, 89800);
  assert.equal(ex.soldOut, true);
  assert.equal(ex.rarity, 'PR+');
  assert.equal(ex.url, 'https://yuyu-tei.jp/sell/ws/card/nik2.0/10313');

  // 應優先排除傷品 (300 円) 而回傳正常品 (500 円)
  const normal = findMatchingListing(listings, { id: 'NIK/S135-P01', rarity: 'pr' });
  assert.equal(normal.price, 500);
  assert.equal(normal.isDamaged, false);
  assert.equal(normal.soldOut, false);

  // 特價品應忽略 <del>3,980 円</del> 並擷取實際售價 2980
  const foil = findMatchingListing(listings, { id: 'NIK/S135-P01S', rarity: 'pr' });
  assert.equal(foil.price, 2980);
  assert.equal(foil.isSale, true);
});

test('checkAllCardPrices caches sibling variants and does not mutate input data', async () => {
  let fetchCount = 0;
  const mockFetch = async url => {
    fetchCount++;
    if (url.includes('NIK%2FS135-P01')) {
      return { ok: true, status: 200, text: async () => SAMPLE_YUYUTEI_HTML };
    }
    return { ok: true, status: 200, text: async () => '<html><body>no results</body></html>' };
  };

  const data = {
    lastUpdated: '2026/12/29 00:37:02',
    sections: [
      {
        title: '11~12月',
        cards: [
          { id: 'NIK/S135-P01', name: 'ラピ Normal', price: 500, rarity: 'pr', prevPrice: 980 },
          { id: 'NIK/S135-P01S', name: 'ラピ Foil', price: 3480, rarity: 'pr', prevPrice: 7980 },
          { id: 'NIK/S135-P01EX', name: 'ラピ EX', price: 79800, rarity: 'pr+', prevPrice: 79800 },
          { id: 'UNKNOWN/W999-P01', name: '未知卡', price: 100, rarity: 'pr', prevPrice: null },
        ],
      },
    ],
  };
  const snapshot = JSON.stringify(data);

  const report = await checkAllCardPrices(data, { fetchImpl: mockFetch, delayMs: 0 });

  // NIK/S135-P01 查一次即可同時快取 P01S 和 P01EX，加上 UNKNOWN 共只需 2 次請求
  assert.equal(fetchCount, 2);
  assert.equal(report.totalChecked, 4);
  assert.equal(report.unchanged.length, 1);
  assert.equal(report.changed.length, 2);
  assert.equal(report.notFound.length, 1);

  assert.equal(report.changed[0].card.id, 'NIK/S135-P01S');
  assert.equal(report.changed[0].diff, -500);
  assert.equal(report.changed[1].card.id, 'NIK/S135-P01EX');
  assert.equal(report.changed[1].diff, 10000);

  // 確保輸入資料未被修改
  assert.equal(JSON.stringify(data), snapshot);
});

test('schedule config and timezone conversion match Sunday 21:00 Asia/Taipei', () => {
  const cfg = parseScheduleConfig({});
  assert.deepEqual(cfg, {
    enabled: true,
    timeZone: 'Asia/Taipei',
    dayOfWeek: 0,
    hour: 21,
    minute: 0,
  });

  // 2027-01-03 是週日，UTC 13:00 = 台灣時間 21:00
  const sunEveningTaipei = getZonedDateParts(new Date('2027-01-03T13:00:00Z'), 'Asia/Taipei');
  assert.equal(sunEveningTaipei.weekday, 0);
  assert.equal(sunEveningTaipei.hour, 21);
  assert.equal(sunEveningTaipei.minute, 0);
  assert.equal(sunEveningTaipei.slotKey, '2027-01-03 21:00');

  // 午夜 00:00 不應出現 hour=24
  const midnightTaipei = getZonedDateParts(new Date('2027-01-03T16:00:00Z'), 'Asia/Taipei');
  assert.equal(midnightTaipei.weekday, 1);
  assert.equal(midnightTaipei.hour, 0);
  assert.equal(midnightTaipei.minute, 0);

  assert.equal(getNotifyChannelId({ PRICE_NOTIFY_CHANNEL_ID: '111' }), '111');
  assert.equal(getNotifyChannelId({ DISCORD_CHANNEL_ID: '222' }), '222');
});

test('formatPriceCheckMessages splits long reports safely under Discord 2000-char limit', () => {
  const manyChanged = Array.from({ length: 35 }, (_, idx) => ({
    section: '11~12月',
    card: {
      id: `TEST/W100-P${String(idx + 1).padStart(2, '0')}`,
      name: `測試卡片名稱非常長用來驗證分段功能_${idx + 1}`,
      rarity: 'pr+',
    },
    currentPrice: 1000,
    yuyuteiPrice: 1500 + idx * 100,
    diff: 500 + idx * 100,
    url: `https://yuyu-tei.jp/sell/ws/card/test/${10000 + idx}`,
    soldOut: idx % 3 === 0,
    isSale: idx % 5 === 0,
  }));

  const messages = formatPriceCheckMessages({
    checkedAt: new Date('2027-01-03T13:00:00Z'),
    dataLastUpdated: '2026/12/29 00:37:02',
    sectionFilter: null,
    totalChecked: 35,
    changed: manyChanged,
    unchanged: [],
    notFound: [],
  });

  assert.ok(messages.length >= 2);
  for (const msg of messages) {
    assert.ok(msg.length <= 1950, `chunk exceeded limit: ${msg.length}`);
  }
  assert.match(messages[0], /Yuyu-tei 價格核對報告/);
  assert.match(messages.join('\n'), /TEST\/W100-P35/);

  const tinySplit = splitDiscordMessages(['a'.repeat(50)], 20);
  assert.deepEqual(tinySplit, ['a'.repeat(20), 'a'.repeat(20), 'a'.repeat(10)]);
});

test('runPriceCheckAndNotify fetches prices and pushes alert to designated Discord channel', async () => {
  const sentPayloads = [];
  const mockClient = {
    channels: {
      fetch: async id => ({
        id,
        isTextBased: () => true,
        send: async payload => {
          sentPayloads.push(payload.content);
        },
      }),
    },
  };

  const mockReadData = async () => ({
    lastUpdated: '2026/12/29 00:37:02',
    sections: [
      {
        title: '11~12月',
        cards: [
          { id: 'NIK/S135-P01', name: 'ラピ Normal', price: 500, rarity: 'pr' },
          { id: 'NIK/S135-P01EX', name: 'ラピ EX', price: 79800, rarity: 'pr+' },
        ],
      },
    ],
  });

  const mockFetch = async () => ({
    ok: true,
    status: 200,
    text: async () => SAMPLE_YUYUTEI_HTML,
  });

  const report = await runPriceCheckAndNotify(mockClient, '1234567890', {
    readDataFn: mockReadData,
    fetchImpl: mockFetch,
    delayMs: 0,
  });

  assert.equal(report.totalChecked, 2);
  assert.equal(report.changed.length, 1);
  assert.equal(sentPayloads.length, 1);
  assert.match(sentPayloads[0], /NIK\/S135-P01EX/);
  assert.match(sentPayloads[0], /¥79,800 → \*\*¥89,800\*\*/);
  assert.match(sentPayloads[0], /\[缺貨\]/);
  assert.match(sentPayloads[0], /未自動修改 data\.json/);
});

