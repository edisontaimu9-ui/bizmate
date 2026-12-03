// Pure time and slot helpers for appointment booking. Times are stored in UTC;
// working hours are interpreted in the business time zone (IANA name).

const pad = (n) => String(n).padStart(2, "0");

// Wall-clock parts of an instant in a zone.
export function zonedParts(date, tz) {
  const f = new Intl.DateTimeFormat("en-GB", {
    timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", weekday: "short",
  });
  const p = Object.fromEntries(f.formatToParts(date).map((x) => [x.type, x.value]));
  const dow = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }[p.weekday];
  return { y: +p.year, m: +p.month, d: +p.day, hh: +p.hour, mm: +p.minute, dow };
}

// UTC instant for a wall-clock time in a zone.
export function zonedToUtc(y, m, d, hh, mm, tz) {
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  const off = (t) => {
    const p = zonedParts(new Date(t), tz);
    return Date.UTC(p.y, p.m - 1, p.d, p.hh, p.mm) - t;
  };
  let utc = guess - off(guess);
  utc = guess - off(utc);
  return new Date(utc);
}

const toMin = (hhmm) => {
  const [h, m] = String(hhmm).split(":").map(Number);
  return h * 60 + (m || 0);
};

// Days (starting today) that have at least one free slot. Returns
// [{ key: "2026-12-07", label: "Mon 7 Dec", slots: [Date, ...] }]
export function availableDays(settings, taken, now = new Date(), leadMinutes = 60) {
  const tz = settings.tz;
  const open = toMin(settings.open_time);
  const close = toMin(settings.close_time);
  const step = Math.max(15, settings.slot_minutes);
  const earliest = now.getTime() + leadMinutes * 60000;
  const counts = new Map();
  for (const t of taken) counts.set(new Date(t).getTime(), (counts.get(new Date(t).getTime()) || 0) + 1);

  const today = zonedParts(now, tz);
  const days = [];
  for (let i = 0; i <= settings.days_ahead; i++) {
    const noon = zonedToUtc(today.y, today.m, today.d + i, 12, 0, tz);
    const p = zonedParts(noon, tz);
    if (!settings.work_days.includes(p.dow)) continue;
    const slots = [];
    for (let t = open; t + step <= close; t += step) {
      const at = zonedToUtc(p.y, p.m, p.d, Math.floor(t / 60), t % 60, tz);
      if (at.getTime() < earliest) continue;
      if ((counts.get(at.getTime()) || 0) >= settings.capacity) continue;
      slots.push(at);
    }
    if (slots.length) {
      const label = new Intl.DateTimeFormat("en-GB", { timeZone: tz, weekday: "short", day: "numeric", month: "short" }).format(noon);
      days.push({ key: `${p.y}-${pad(p.m)}-${pad(p.d)}`, label, slots });
    }
  }
  return days;
}

export function formatSlot(date, tz) {
  const f = new Intl.DateTimeFormat("en-GB", {
    timeZone: tz, weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  });
  return f.format(date).replace(",", "");
}

export const timeLabel = (date, tz) =>
  new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(date);
