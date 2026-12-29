// bot/priceChecker.js
// 每週定時查價排程與 Discord 報表推播（僅提醒需更新清單，不自動修改 data.json）

import { checkAllCardPrices } from './yuyutei.js';

const MAX_DISCORD_MSG_LEN = 1950;
const CHECK_INTERVAL_MS = 30 * 1000;

const WEEKDAY_SHORT_TO_INDEX = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

const WEEKDAY_ZH = ['週日', '週一', '週二', '週三', '週四', '週五', '週六'];

/**
 * 取得指定通知頻道 ID（支援多種常見環境變數名稱）
 */
export function getNotifyChannelId(env = process.env) {
  return (
    env.PRICE_NOTIFY_CHANNEL_ID ||
    env.DISCORD_CHANNEL_ID ||
    env.NOTIFY_CHANNEL_ID ||
    ''
  ).trim();
}

/**
 * 解析每週排程設定（預設：每週日 21:00 台灣時間）
 */
export function parseScheduleConfig(env = process.env) {
  const enabled = String(env.PRICE_CHECK_ENABLED ?? 'true').toLowerCase() !== 'false';
  const timeZone = (env.PRICE_CHECK_TIMEZONE || 'Asia/Taipei').trim();

  const parseBoundedInt = (raw, fallback, min, max) => {
    if (raw === undefined || raw === '') return fallback;
    const num = Number(raw);
    if (!Number.isInteger(num) || num < min || num > max) return fallback;
    return num;
  };

  return {
    enabled,
    timeZone,
    dayOfWeek: parseBoundedInt(env.PRICE_CHECK_DAY, 0, 0, 6),
    hour: parseBoundedInt(env.PRICE_CHECK_HOUR, 21, 0, 23),
    minute: parseBoundedInt(env.PRICE_CHECK_MINUTE, 0, 0, 59),
  };
}

/**
 * 取得指定時區的日期時間拆解（避免受容器預設 UTC 時區影響）
 */
export function getZonedDateParts(date = new Date(), timeZone = 'Asia/Taipei') {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });

  const parts = {};
  for (const part of formatter.formatToParts(date)) {
    if (part.type !== 'literal') {
      parts[part.type] = part.value;
    }
  }

  const weekday = WEEKDAY_SHORT_TO_INDEX[parts.weekday];
  const hour = Number(parts.hour) % 24;
  const minute = Number(parts.minute);

  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    weekday,
    hour,
    minute,
    slotKey: `${parts.year}-${parts.month}-${parts.day} ${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`,
  };
}

function formatYen(value) {
  if (value == null || !Number.isFinite(Number(value))) return '—';
  return `¥${Number(value).toLocaleString('en-US')}`;
}

function formatDiff(diff) {
  if (diff == null || !Number.isFinite(diff)) return '新增價格';
  if (diff > 0) return `📈 +${diff.toLocaleString('en-US')}`;
  if (diff < 0) return `📉 ${diff.toLocaleString('en-US')}`;
  return '0';
}

/**
 * 將多行文字拆分為多則符合 Discord 2000 字上限的訊息
 */
export function splitDiscordMessages(lines, maxLen = MAX_DISCORD_MSG_LEN) {
  const chunks = [];
  let current = '';

  const pushLine = line => {
    if (line.length > maxLen) {
      if (current) {
        chunks.push(current);
        current = '';
      }
      for (let i = 0; i < line.length; i += maxLen) {
        chunks.push(line.slice(i, i + maxLen));
      }
      return;
    }

    const candidate = current ? `${current}\n${line}` : line;
    if (candidate.length > maxLen) {
      chunks.push(current);
      current = line;
    } else {
      current = candidate;
    }
  };

  for (const line of lines) {
    pushLine(line);
  }
  if (current) chunks.push(current);

  return chunks;
}

/**
 * 將查價報告格式化為一則或多則 Discord 訊息
 */
export function formatPriceCheckMessages(report, { timeZone = 'Asia/Taipei' } = {}) {
  const checkedAtStr = (report.checkedAt || new Date()).toLocaleString('zh-TW', {
    timeZone,
    hour12: false,
  });

  const lines = [
    `📊 **Yuyu-tei 價格核對報告**${report.sectionFilter ? `（區塊：${report.sectionFilter}）` : ''}`,
    `🕒 查價時間：${checkedAtStr}（${timeZone}）`,
    `🗂️ data.json 最後更新：${report.dataLastUpdated || '—'}`,
    `📌 核對總數：**${report.totalChecked}** 張｜🔔 需更新：**${report.changed.length}** 張｜✅ 無變動：**${report.unchanged.length}** 張｜⚠️ 待確認：**${report.notFound.length}** 張`,
  ];

  // 區塊一：需要更新的卡片
  if (report.changed.length === 0) {
    lines.push('');
    lines.push('✅ **目前所有已查到的卡片價格皆與 Yuyu-tei 一致，無需更新。**');
  } else {
    lines.push('');
    lines.push(`🔔 **需要更新的卡片清單（共 ${report.changed.length} 張）**`);

    const bySection = new Map();
    for (const item of report.changed) {
      if (!bySection.has(item.section)) bySection.set(item.section, []);
      bySection.get(item.section).push(item);
    }

    for (const [sectionTitle, items] of bySection.entries()) {
      lines.push(`\n**【${sectionTitle}】**`);
      for (const item of items) {
        const rarityTag = item.card.rarity ? ` (${item.card.rarity})` : '';
        const flags = [];
        if (item.soldOut) flags.push('缺貨');
        if (item.isSale) flags.push('特價');
        const flagStr = flags.length > 0 ? ` [${flags.join('/')}]` : '';

        lines.push(
          `• \`${item.card.id}\` ${item.card.name}${rarityTag}${flagStr}\n` +
            `  ${formatYen(item.currentPrice)} → **${formatYen(item.yuyuteiPrice)}**（${formatDiff(item.diff)}）｜[Yuyu-tei](<${item.url}>)`
        );
      }
    }

    lines.push('');
    lines.push('💡 *僅為更新提醒，未自動修改 data.json；確認後可使用 `/updatecard` 更新。*');
  }

  // 區塊二：查無資料／待手動確認
  if (report.notFound.length > 0) {
    lines.push('');
    lines.push(`⚠️ **查無資料／需手動確認（共 ${report.notFound.length} 張）**`);
    for (const item of report.notFound) {
      lines.push(
        `• \`${item.card.id}\`（${item.section}）${item.card.name} — ${item.reason}｜[手動查詢](<${item.searchUrl}>)`
      );
    }
  }

  return splitDiscordMessages(lines);
}

let isPriceCheckRunning = false;

/**
 * 執行一次完整查價（不修改 data.json）並回傳報表與格式化訊息
 */
export async function executePriceCheck({
  sectionTitle = null,
  timeZone = 'Asia/Taipei',
  readDataFn = null,
  fetchImpl = undefined,
  delayMs = undefined,
} = {}) {
  const loadData = readDataFn ?? (await import('./dataManager.js')).readData;
  const data = await loadData();
  if (sectionTitle && !data.sections.some(s => s.title === sectionTitle)) {
    throw new Error(`找不到標題「${sectionTitle}」`);
  }
  const report = await checkAllCardPrices(data, { sectionTitle, fetchImpl, delayMs });
  const messages = formatPriceCheckMessages(report, { timeZone });
  return { report, messages };
}

/**
 * 執行查價並推播至指定 Discord 頻道
 */
export async function runPriceCheckAndNotify(client, channelId, options = {}) {
  if (isPriceCheckRunning) {
    console.log('⏳ 已有查價任務執行中，略過重複觸發');
    return null;
  }

  isPriceCheckRunning = true;
  try {
    const channel = await client.channels.fetch(channelId);
    if (!channel || !channel.isTextBased()) {
      throw new Error(`找不到文字頻道或無權限存取（Channel ID: ${channelId}）`);
    }

    console.log(`🔍 開始執行 Yuyu-tei 價格核對（通知頻道：${channelId}）...`);
    const { report, messages } = await executePriceCheck(options);

    for (const msg of messages) {
      await channel.send({ content: msg });
    }

    console.log(
      `✅ 價格核對完成並已推播至頻道 ${channelId}（共 ${report.totalChecked} 張，需更新 ${report.changed.length} 張，待確認 ${report.notFound.length} 張）`
    );
    return report;
  } catch (error) {
    console.error('❌ 每週查價通知執行失敗:', error);
    return null;
  } finally {
    isPriceCheckRunning = false;
  }
}

/**
 * 啟動每週定時查價排程（預設：每週日 21:00 台灣時間）
 */
export function startPriceCheckScheduler(client, env = process.env) {
  const config = parseScheduleConfig(env);
  const channelId = getNotifyChannelId(env);

  if (!config.enabled) {
    console.log('⏸️ 已停用自動每週查價排程（PRICE_CHECK_ENABLED=false）');
    return { stop: () => {} };
  }

  if (!channelId) {
    console.warn(
      '⚠️ 未設定 PRICE_NOTIFY_CHANNEL_ID（或 DISCORD_CHANNEL_ID），已略過自動每週查價排程（仍可使用 /checkprices 指令手動查價）'
    );
    return { stop: () => {} };
  }

  const hh = String(config.hour).padStart(2, '0');
  const mm = String(config.minute).padStart(2, '0');
  console.log(
    `⏰ 已啟用每週查價排程：每${WEEKDAY_ZH[config.dayOfWeek]} ${hh}:${mm}（${config.timeZone}）→ 推播至頻道 ${channelId}`
  );

  let lastTriggeredSlot = null;

  const tick = () => {
    const nowParts = getZonedDateParts(new Date(), config.timeZone);
    const isMatch =
      nowParts.weekday === config.dayOfWeek &&
      nowParts.hour === config.hour &&
      nowParts.minute === config.minute;

    if (isMatch && lastTriggeredSlot !== nowParts.slotKey) {
      lastTriggeredSlot = nowParts.slotKey;
      void runPriceCheckAndNotify(client, channelId, { timeZone: config.timeZone });
    }
  };

  const timer = setInterval(tick, CHECK_INTERVAL_MS);
  if (typeof timer.unref === 'function') {
    timer.unref();
  }

  return {
    config,
    channelId,
    stop: () => clearInterval(timer),
  };
}
