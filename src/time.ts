import type { DateRange } from './types.js';

const DEFAULT_TZ_OFFSET_MIN = 8 * 60; // Asia/Shanghai UTC+8

export function parseTimestampMs(raw: unknown): number | null {
  if (raw == null) return null;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return raw > 1e12 ? Math.trunc(raw) : Math.trunc(raw * 1000);
  }
  if (typeof raw === 'string' && raw.trim().length > 0) {
    const ms = Date.parse(raw);
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

export function formatLocalDate(tsMs: number, tzOffsetMin = DEFAULT_TZ_OFFSET_MIN): string {
  const d = new Date(tsMs + tzOffsetMin * 60_000);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function formatLocalDateTime(tsMs: number, tzOffsetMin = DEFAULT_TZ_OFFSET_MIN): string {
  const d = new Date(tsMs + tzOffsetMin * 60_000);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `${y}-${m}-${day} ${hh}:${mm}`;
}

export function localMidnightToUtcMs(
  year: number,
  month1Based: number,
  day: number,
  tzOffsetMin = DEFAULT_TZ_OFFSET_MIN,
): number {
  return Date.UTC(year, month1Based - 1, day, 0, 0, 0, 0) - tzOffsetMin * 60_000;
}

export function parseDateStr(
  str: string,
  tzOffsetMin = DEFAULT_TZ_OFFSET_MIN,
): { startMs: number; endMs: number } {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(str.trim());
  if (!match) {
    throw new Error(`Invalid date "${str}". Expected YYYY-MM-DD.`);
  }
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  const startMs = localMidnightToUtcMs(y, m, d, tzOffsetMin);
  const endMs = localMidnightToUtcMs(y, m, d + 1, tzOffsetMin);
  return { startMs, endMs };
}

export function parseMonthStr(
  str: string,
  tzOffsetMin = DEFAULT_TZ_OFFSET_MIN,
): DateRange {
  const match = /^(\d{4})-(\d{2})$/.exec(str.trim());
  if (!match) {
    throw new Error(`Invalid month "${str}". Expected YYYY-MM.`);
  }
  const y = Number(match[1]);
  const m = Number(match[2]);
  if (m < 1 || m > 12) {
    throw new Error(`Invalid month "${str}". Month must be 01..12.`);
  }
  const startMs = localMidnightToUtcMs(y, m, 1, tzOffsetMin);
  const nextY = m === 12 ? y + 1 : y;
  const nextM = m === 12 ? 1 : m + 1;
  const endMs = localMidnightToUtcMs(nextY, nextM, 1, tzOffsetMin);
  const endDisplay = formatLocalDate(endMs - 1, tzOffsetMin);
  return {
    startMs,
    endMs,
    label: `${str} (${formatLocalDate(startMs, tzOffsetMin)} ~ ${endDisplay})`,
  };
}

export function resolveDateRange(
  opts: {
    today?: boolean;
    last?: string;
    month?: string;
    thisMonth?: boolean;
    lastMonth?: boolean;
    from?: string;
    to?: string;
  },
  nowMs = Date.now(),
  tzOffsetMin = DEFAULT_TZ_OFFSET_MIN,
): DateRange {
  const nowShifted = new Date(nowMs + tzOffsetMin * 60_000);
  const curY = nowShifted.getUTCFullYear();
  const curM = nowShifted.getUTCMonth() + 1;
  const curD = nowShifted.getUTCDate();

  if (opts.month) {
    return parseMonthStr(opts.month, tzOffsetMin);
  }
  if (opts.thisMonth) {
    const label = `${curY}-${String(curM).padStart(2, '0')}`;
    return parseMonthStr(label, tzOffsetMin);
  }
  if (opts.lastMonth) {
    const prevY = curM === 1 ? curY - 1 : curY;
    const prevM = curM === 1 ? 12 : curM - 1;
    const label = `${prevY}-${String(prevM).padStart(2, '0')}`;
    return parseMonthStr(label, tzOffsetMin);
  }
  if (opts.today) {
    const startMs = localMidnightToUtcMs(curY, curM, curD, tzOffsetMin);
    const endMs = localMidnightToUtcMs(curY, curM, curD + 1, tzOffsetMin);
    const dayStr = formatLocalDate(startMs, tzOffsetMin);
    return { startMs, endMs, label: `today (${dayStr})` };
  }
  if (opts.from || opts.to) {
    const startMs = opts.from
      ? parseDateStr(opts.from, tzOffsetMin).startMs
      : localMidnightToUtcMs(curY, curM, curD - 29, tzOffsetMin);
    const endMs = opts.to
      ? parseDateStr(opts.to, tzOffsetMin).endMs
      : localMidnightToUtcMs(curY, curM, curD + 1, tzOffsetMin);
    if (endMs <= startMs) {
      throw new Error(`Invalid date range: --to must be on or after --from.`);
    }
    return {
      startMs,
      endMs,
      label: `${formatLocalDate(startMs, tzOffsetMin)} ~ ${formatLocalDate(endMs - 1, tzOffsetMin)}`,
    };
  }

  // Default or --last Nd (e.g., 7d, 30d, 14d)
  const lastSpec = (opts.last ?? '30d').trim().toLowerCase();
  const m = /^(\d+)d?$/.exec(lastSpec);
  if (!m) {
    throw new Error(`Invalid --last value "${opts.last}". Expected e.g. 7d or 30d.`);
  }
  const days = Math.max(1, Number(m[1]));
  const startMs = localMidnightToUtcMs(curY, curM, curD - (days - 1), tzOffsetMin);
  const endMs = localMidnightToUtcMs(curY, curM, curD + 1, tzOffsetMin);
  return {
    startMs,
    endMs,
    label: `last ${days}d (${formatLocalDate(startMs, tzOffsetMin)} ~ ${formatLocalDate(endMs - 1, tzOffsetMin)})`,
  };
}

export function isPeakHour(
  tsMs: number,
  tzOffsetMin = DEFAULT_TZ_OFFSET_MIN,
  peakHours: Array<[number, number]> = [
    [9, 12],
    [14, 18],
  ],
  holidays: Set<string> = new Set(),
): boolean {
  const shifted = new Date(tsMs + tzOffsetMin * 60_000);
  const dow = shifted.getUTCDay(); // 0=Sun, 6=Sat
  if (dow === 0 || dow === 6) return false;
  if (holidays.size > 0) {
    const dayStr = formatLocalDate(tsMs, tzOffsetMin);
    if (holidays.has(dayStr)) return false;
  }
  const hour = shifted.getUTCHours();
  return peakHours.some(([start, end]) => hour >= start && hour < end);
}
