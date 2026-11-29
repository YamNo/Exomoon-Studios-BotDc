const { config } = require('../config/config');

const WEEKDAY_MAP = {
  minggu: 0,
  ahad: 0,
  sun: 0,
  sunday: 0,
  senin: 1,
  mon: 1,
  monday: 1,
  selasa: 2,
  tue: 2,
  tuesday: 2,
  rabu: 3,
  wed: 3,
  wednesday: 3,
  kamis: 4,
  thu: 4,
  thursday: 4,
  jumat: 5,
  "jum'at": 5,
  fri: 5,
  friday: 5,
  sabtu: 6,
  sat: 6,
  saturday: 6,
};

const WEEKDAY_NAMES_ID = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];

/**
 * Extracts calendar and clock components for a Date in a specific IANA timezone.
 * @param {Date} date
 * @param {string} [timeZone]
 */
function getZonedParts(date, timeZone = config.branding.timezone) {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });

  const parts = {};
  for (const part of formatter.formatToParts(date)) {
    if (part.type !== 'literal') {
      parts[part.type] = part.value;
    }
  }

  const weekdayIndex = WEEKDAY_MAP[String(parts.weekday || '').toLowerCase()] ?? 0;
  let hour = Number.parseInt(parts.hour, 10);
  if (hour === 24) hour = 0;

  return {
    year: Number.parseInt(parts.year, 10),
    month: Number.parseInt(parts.month, 10),
    day: Number.parseInt(parts.day, 10),
    hour,
    minute: Number.parseInt(parts.minute, 10),
    second: Number.parseInt(parts.second, 10),
    dow: weekdayIndex,
  };
}

/**
 * Converts wall-clock date/time in a specific IANA timezone into a UTC Date.
 */
function zonedTimeToUtcDate({ year, month, day, hour, minute }, timeZone = config.branding.timezone) {
  let utcMs = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  for (let i = 0; i < 2; i += 1) {
    const p = getZonedParts(new Date(utcMs), timeZone);
    const actualAsUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, 0, 0);
    const targetAsUtc = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
    const diff = targetAsUtc - actualAsUtc;
    if (diff === 0) break;
    utcMs += diff;
  }
  return new Date(utcMs);
}

/**
 * Validates calendar date fields to prevent overflow like Feb 31.
 */
function isValidCalendarDate(year, month, day, hour, minute) {
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour < 0 || hour > 23 || minute < 0 || minute > 59) {
    return false;
  }
  const check = new Date(Date.UTC(year, month - 1, day));
  return (
    check.getUTCFullYear() === year &&
    check.getUTCMonth() === month - 1 &&
    check.getUTCDate() === day
  );
}

/**
 * Parses a single 5-field cron token into a Set of allowed integers.
 */
function parseCronField(token, min, max, isDow = false) {
  const allowed = new Set();
  const segments = token.split(',');

  for (const rawSeg of segments) {
    const seg = rawSeg.trim();
    if (!seg) return null;

    const [rangePart, stepPart] = seg.split('/');
    const step = stepPart !== undefined ? Number.parseInt(stepPart, 10) : 1;
    if (!Number.isInteger(step) || step <= 0) return null;

    let start = min;
    let end = max;

    if (rangePart !== '*') {
      if (rangePart.includes('-')) {
        const [rawA, rawB] = rangePart.split('-');
        const a = Number.parseInt(rawA, 10);
        const b = Number.parseInt(rawB, 10);
        if (!Number.isInteger(a) || !Number.isInteger(b) || a > b) return null;
        start = a;
        end = b;
      } else {
        const val = Number.parseInt(rangePart, 10);
        if (!Number.isInteger(val)) return null;
        start = val;
        end = stepPart !== undefined ? max : val;
      }
    }

    const maxAllowed = isDow ? 7 : max;
    if (start < min || end > maxAllowed) return null;

    for (let v = start; v <= end; v += step) {
      allowed.add(isDow && v === 7 ? 0 : v);
    }
  }

  return allowed.size > 0 ? allowed : null;
}

/**
 * Parses a standard 5-field cron expression.
 * @param {string} expr
 */
function parseCronExpression(expr) {
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) return null;

  const minutes = parseCronField(parts[0], 0, 59, false);
  const hours = parseCronField(parts[1], 0, 23, false);
  const dom = parseCronField(parts[2], 1, 31, false);
  const months = parseCronField(parts[3], 1, 12, false);
  const dow = parseCronField(parts[4], 0, 6, true);

  if (!minutes || !hours || !dom || !months || !dow) {
    return null;
  }

  return {
    minutes,
    hours,
    dom,
    months,
    dow,
    domWildcard: parts[2] === '*',
    dowWildcard: parts[4] === '*',
  };
}

/**
 * Computes the next matching Date in the given timezone after `afterDate`.
 * @param {string} cronExpr
 * @param {Date} [afterDate]
 * @param {string} [timeZone]
 * @returns {Date | null}
 */
function computeNextCronRun(
  cronExpr,
  afterDate = new Date(),
  timeZone = config.branding.timezone
) {
  const parsed = parseCronExpression(cronExpr);
  if (!parsed) return null;

  // Start at the next whole minute after afterDate
  const startMs = Math.floor(afterDate.getTime() / 60000) * 60000 + 60000;
  const maxMinutes = 366 * 24 * 60;

  for (let i = 0; i < maxMinutes; i += 1) {
    const candidate = new Date(startMs + i * 60000);
    const z = getZonedParts(candidate, timeZone);

    if (!parsed.months.has(z.month)) continue;
    if (!parsed.hours.has(z.hour)) continue;
    if (!parsed.minutes.has(z.minute)) continue;

    const domMatch = parsed.dom.has(z.day);
    const dowMatch = parsed.dow.has(z.dow);

    let dayValid;
    if (!parsed.domWildcard && !parsed.dowWildcard) {
      dayValid = domMatch || dowMatch;
    } else {
      dayValid = domMatch && dowMatch;
    }

    if (dayValid) {
      return candidate;
    }
  }

  return null;
}

/**
 * Pads a number to 2 digits.
 */
function pad2(n) {
  return String(n).padStart(2, '0');
}

/**
 * Parses human-friendly schedule strings (relative, exact WIB, harian, mingguan, or cron).
 * @param {string} rawInput
 * @param {Date} [now]
 * @param {string} [timeZone]
 * @returns {{
 *   ok: boolean,
 *   scheduleType?: 'once' | 'daily' | 'weekly' | 'cron',
 *   scheduleExpr?: string,
 *   scheduleLabel?: string,
 *   nextRunAt?: Date,
 *   reason?: string
 * }}
 */
function parseScheduleInput(
  rawInput,
  now = new Date(),
  timeZone = config.branding.timezone
) {
  const input = typeof rawInput === 'string' ? rawInput.trim() : '';
  if (!input) {
    return { ok: false, reason: 'Jadwal tidak boleh kosong.' };
  }

  const lower = input.toLowerCase();

  // 1. Relative: 10m, 2h, 1d
  const relMatch = lower.match(/^(\d+)\s*(m|menit|h|jam|d|hari)$/);
  if (relMatch) {
    const value = Number.parseInt(relMatch[1], 10);
    const unit = relMatch[2];
    if (!Number.isInteger(value) || value <= 0) {
      return { ok: false, reason: 'Durasi relatif harus lebih besar dari 0.' };
    }

    let multiplierMs = 60_000;
    let unitLabel = 'menit';
    if (unit === 'h' || unit === 'jam') {
      multiplierMs = 3_600_000;
      unitLabel = 'jam';
    } else if (unit === 'd' || unit === 'hari') {
      multiplierMs = 86_400_000;
      unitLabel = 'hari';
    }

    if (value * multiplierMs > 365 * 86_400_000) {
      return { ok: false, reason: 'Durasi maksimal penjadwalan adalah 365 hari.' };
    }

    const target = new Date(now.getTime() + value * multiplierMs);
    return {
      ok: true,
      scheduleType: 'once',
      scheduleExpr: target.toISOString(),
      scheduleLabel: `Sekali (${value} ${unitLabel} lagi)`,
      nextRunAt: target,
    };
  }

  // 2. Daily: "harian 20:00" or "daily 08:30"
  const dailyMatch = lower.match(/^(?:harian|daily)\s+(\d{1,2})[:.](\d{2})$/);
  if (dailyMatch) {
    const hour = Number.parseInt(dailyMatch[1], 10);
    const minute = Number.parseInt(dailyMatch[2], 10);
    if (hour < 0 || hour > 23 || minute < 0 || minute > 59) {
      return { ok: false, reason: 'Jam tidak valid. Gunakan format 00:00 sampai 23:59.' };
    }
    const cronExpr = `${minute} ${hour} * * *`;
    const nextRunAt = computeNextCronRun(cronExpr, now, timeZone);
    return {
      ok: true,
      scheduleType: 'daily',
      scheduleExpr: cronExpr,
      scheduleLabel: `Harian pukul ${pad2(hour)}:${pad2(minute)} WIB`,
      nextRunAt,
    };
  }

  // 3. Weekly: "mingguan senin 19:00" or "weekly friday 20:30"
  const weeklyMatch = lower.match(
    /^(?:mingguan|weekly)\s+([a-z']+)\s+(\d{1,2})[:.](\d{2})$/
  );
  if (weeklyMatch) {
    const dow = WEEKDAY_MAP[weeklyMatch[1]];
    const hour = Number.parseInt(weeklyMatch[2], 10);
    const minute = Number.parseInt(weeklyMatch[3], 10);
    if (dow === undefined) {
      return {
        ok: false,
        reason:
          'Nama hari tidak dikenali. Gunakan: `senin`, `selasa`, `rabu`, `kamis`, `jumat`, `sabtu`, atau `minggu`.',
      };
    }
    if (hour < 0 || hour > 23 || minute < 0 || minute > 59) {
      return { ok: false, reason: 'Jam tidak valid. Gunakan format 00:00 sampai 23:59.' };
    }
    const cronExpr = `${minute} ${hour} * * ${dow}`;
    const nextRunAt = computeNextCronRun(cronExpr, now, timeZone);
    return {
      ok: true,
      scheduleType: 'weekly',
      scheduleExpr: cronExpr,
      scheduleLabel: `Mingguan setiap ${WEEKDAY_NAMES_ID[dow]} pukul ${pad2(hour)}:${pad2(minute)} WIB`,
      nextRunAt,
    };
  }

  // 4. Exact WIB datetime: "YYYY-MM-DD HH:mm" or "DD-MM-YYYY HH:mm"
  const ymdMatch = input.match(/^(\d{4})-(\d{1,2})-(\d{1,2})\s+(\d{1,2})[:.](\d{2})$/);
  const dmyMatch = input.match(/^(\d{1,2})-(\d{1,2})-(\d{4})\s+(\d{1,2})[:.](\d{2})$/);
  if (ymdMatch || dmyMatch) {
    const year = Number.parseInt(ymdMatch ? ymdMatch[1] : dmyMatch[3], 10);
    const month = Number.parseInt(ymdMatch ? ymdMatch[2] : dmyMatch[2], 10);
    const day = Number.parseInt(ymdMatch ? ymdMatch[3] : dmyMatch[1], 10);
    const hour = Number.parseInt((ymdMatch || dmyMatch)[4], 10);
    const minute = Number.parseInt((ymdMatch || dmyMatch)[5], 10);

    if (!isValidCalendarDate(year, month, day, hour, minute)) {
      return { ok: false, reason: 'Tanggal atau jam tidak valid.' };
    }

    const target = zonedTimeToUtcDate({ year, month, day, hour, minute }, timeZone);
    if (target.getTime() <= now.getTime()) {
      return {
        ok: false,
        reason: 'Waktu jadwal sudah lewat. Masukkan waktu di masa depan (WIB).',
      };
    }

    return {
      ok: true,
      scheduleType: 'once',
      scheduleExpr: target.toISOString(),
      scheduleLabel: `Sekali pada ${pad2(day)}-${pad2(month)}-${year} ${pad2(hour)}:${pad2(minute)} WIB`,
      nextRunAt: target,
    };
  }

  // 5. Standard 5-field cron expression
  const cronNext = computeNextCronRun(input, now, timeZone);
  if (cronNext) {
    return {
      ok: true,
      scheduleType: 'cron',
      scheduleExpr: input,
      scheduleLabel: `Cron \`${input}\` (WIB)`,
      nextRunAt: cronNext,
    };
  }

  return {
    ok: false,
    reason: [
      'Format `jadwal` tidak valid. Contoh yang didukung:',
      '• Sekali (relatif): `15m`, `2h`, `1d`',
      '• Sekali (WIB): `2026-12-01 20:00` atau `01-12-2026 20:00`',
      '• Harian: `harian 20:00`',
      '• Mingguan: `mingguan sabtu 19:30`',
      '• Cron (WIB): `0 20 * * 5`',
    ].join('\n'),
  };
}

/**
 * Computes the next run timestamp for a stored scheduled_announcements record.
 * Returns null for completed one-shot schedules.
 */
function computeNextRunForRecord(
  record,
  afterDate = new Date(),
  timeZone = config.branding.timezone
) {
  if (record.schedule_type === 'once') {
    const onceDate = new Date(record.schedule_expr);
    if (!Number.isNaN(onceDate.getTime()) && onceDate.getTime() > afterDate.getTime()) {
      return onceDate;
    }
    return null;
  }

  return computeNextCronRun(record.schedule_expr, afterDate, timeZone);
}

module.exports = {
  getZonedParts,
  zonedTimeToUtcDate,
  parseCronExpression,
  computeNextCronRun,
  parseScheduleInput,
  computeNextRunForRecord,
};
