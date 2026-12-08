import { tool, text, choice, lines } from "./util.js";

const line = (id, label, value) => ({ id, label, value, line: true });
const DAY = 86400000;
const iso = (d) => d.toISOString().slice(0, 10);
const parseDay = (s) => {
  const t = s.trim(), d = new Date(t + "T00:00:00Z");
  if (!/^\d{4}-\d\d-\d\d$/.test(t) || Number.isNaN(d.getTime()) || iso(d) !== t) throw new Error("Dates are YYYY-MM-DD: " + (t || "(empty)"));
  return d;
};

const offsetAt = (date, zone) => {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
    .formatToParts(date).map((p) => [p.type, p.value]));
  return Date.UTC(+parts.year, parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second) - Math.floor(date.getTime() / 1000) * 1000;
};

export function zoned(wall, zone) {
  const m = /^(\d{4})-(\d\d)-(\d\d)[ T](\d\d):(\d\d)$/.exec(wall.trim());
  if (!m) throw new Error("Time is YYYY-MM-DD HH:MM");
  const guess = Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5]);
  try {
    let t = guess - offsetAt(new Date(guess), zone);
    t = guess - offsetAt(new Date(t), zone);
    return new Date(t);
  } catch { throw new Error("Unknown time zone: " + zone); }
}

const showIn = (date, zone) => {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: zone, dateStyle: "full", timeStyle: "short" }).format(date);
  } catch { throw new Error("Unknown time zone: " + zone); }
};

// Five-field cron with lists, ranges, steps and month or day names.
export function cron(expr) {
  const shortcuts = { "@yearly": "0 0 1 1 *", "@monthly": "0 0 1 * *", "@weekly": "0 0 * * 0", "@daily": "0 0 * * *", "@hourly": "0 * * * *" };
  const f = (shortcuts[expr.trim()] || expr.trim()).split(/\s+/);
  if (f.length !== 5) throw new Error("Five fields: minute hour day month weekday");
  const months = "jan feb mar apr may jun jul aug sep oct nov dec".split(" "), days = "sun mon tue wed thu fri sat".split(" ");
  const specs = [[0, 59], [0, 23], [1, 31], [1, 12, months, 1], [0, 7, days, 0]];
  return f.map((field, i) => {
    const [lo, hi, names, base] = specs[i];
    const value = (s) => {
      const at = names?.indexOf(s.toLowerCase()) ?? -1;
      const n = at >= 0 ? at + base : /^\d+$/.test(s) ? Number(s) : NaN;
      if (!(n >= lo && n <= hi)) throw new Error(`"${s}" is out of range in field ${i + 1}`);
      return n;
    };
    const set = new Set();
    for (const part of field.split(",")) {
      const [range, step = "1"] = part.split("/");
      const every = Number(step);
      if (!Number.isInteger(every) || every < 1) throw new Error("Bad step in " + part);
      const [a, b] = range === "*" ? [lo, hi] : range.includes("-") ? range.split("-").map(value) : [value(range), part.includes("/") ? hi : value(range)];
      if (a > b) throw new Error("Range backwards: " + part);
      for (let n = a; n <= b; n += every) set.add(i === 4 ? n % 7 : n);
    }
    return { set, any: field.startsWith("*") };
  });
}

export function cronNext(expr, from, count = 5) {
  const [min, hour, dom, month, dow] = cron(expr);
  const out = [];
  const t = new Date(from);
  t.setUTCSeconds(0, 0);
  for (let day = 0; day < 366 * 8 && out.length < count; day++) {
    const date = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate() + day));
    const d = dom.set.has(date.getUTCDate()), w = dow.set.has(date.getUTCDay());
    // When both day fields are restricted, either one is enough.
    if (!month.set.has(date.getUTCMonth() + 1) || !(dom.any || dow.any ? d && w : d || w)) continue;
    for (const h of [...hour.set].sort((a, b) => a - b))
      for (const m of [...min.set].sort((a, b) => a - b)) {
        const when = new Date(date.getTime() + h * 3600000 + m * 60000);
        if (when > from && out.length < count) out.push(when);
      }
  }
  return out;
}

const describeCron = (expr) => {
  const parts = cron(expr);
  const names = ["Minutes", "Hours", "Days of month", "Months", "Weekdays (0 = Sunday)"];
  return parts.map((p, i) => `${names[i]}: ${p.any && p.set.size === [60, 24, 31, 12, 7][i] ? "every" : [...p.set].sort((a, b) => a - b).join(", ")}`).join("\n");
};

export function forensic(raw) {
  const s = raw.trim();
  if (!/^-?\d+(\.\d+)?$/.test(s)) throw new Error("Enter the raw number");
  const n = Number(s), big = BigInt(s.split(".")[0]);
  const rows = [["Unix seconds", n * 1000], ["Unix milliseconds", n], ["Unix microseconds", n / 1000], ["Windows FILETIME", Number(big / 10000n) - 11644473600000],
    ["WebKit / Chrome (µs since 1601)", Number(big / 1000n) - 11644473600000], ["Mac / Cocoa seconds since 2001", n * 1000 + 978307200000],
    ["Excel serial date (1900 system)", (n - 25569) * DAY], [".NET ticks", Number(big / 10000n) - 62135596800000], ["GPS seconds (no leap adjustment)", n * 1000 + 315964800000]];
  return rows.map(([name, ms]) => [name, new Date(ms)]).filter(([, d]) => !Number.isNaN(d.getTime()) && d.getUTCFullYear() >= 1970 && d.getUTCFullYear() <= 2100)
    .map(([name, d]) => `${name}: ${d.toISOString()}`).join("\n") || "No reading gives a date between 1970 and 2100";
}

export function deadline(start, count, kind, holidays, rule) {
  const off = new Set(lines(holidays).map((h) => h.trim()).filter(Boolean).map((h) => iso(parseDay(h))));
  const n = Number(count);
  if (!Number.isInteger(n) || n < 1 || n > 5000) throw new Error("Days: a whole number from 1 to 5000");
  const closed = (d) => d.getUTCDay() === 0 || d.getUTCDay() === 6 || off.has(iso(d));
  let d = parseDay(start);
  const log = [`Start ${iso(d)} (not counted)`];
  for (let counted = 0; counted < n; ) {
    d = new Date(d.getTime() + DAY);
    if (kind === "calendar days" || !closed(d)) counted++;
    else log.push(`skipped ${iso(d)}`);
  }
  if (rule === "if it falls on a closed day, move to the next open day") {
    while (closed(d)) { log.push(`${iso(d)} is closed, moved on`); d = new Date(d.getTime() + DAY); }
  }
  return [`Deadline: ${iso(d)} (${d.toLocaleDateString("en", { weekday: "long", timeZone: "UTC" })})`, "", `Counted ${n} ${kind}. Weekends and your ${off.size} holidays are closed.`, ...log.slice(0, 100)].join("\n");
}

export function duration(s) {
  const m = /^P(?:(\d+)Y)?(?:(\d+)M)?(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/.exec(s.trim());
  if (!m || s.trim() === "P" || s.trim().endsWith("T")) throw new Error("ISO 8601 duration such as P1Y2M3DT4H5M6S");
  const [y = 0, mo = 0, w = 0, d = 0, h = 0, mi = 0, sec = 0] = m.slice(1).map((x) => (x === undefined ? undefined : Number(x)));
  return { y, mo, days: w * 7 + d, seconds: h * 3600 + mi * 60 + sec };
}

const logTime = /(\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d(?:[.,]\d+)?(?:Z| ?[+-]\d\d:?\d\d)?)|(\d\d)\/(\w{3})\/(\d{4}):(\d\d:\d\d:\d\d) ([+-]\d{4})/;

export function mergeLogs(sources, assumeUTC = true) {
  const rows = [], skipped = [];
  sources.forEach((src, i) => {
    for (const l of lines(src).filter((x) => x.trim())) {
      const m = logTime.exec(l);
      let t = NaN;
      if (m?.[1]) {
        let s = m[1].replace(" ", "T").replace(",", ".").replace(" ", "").replace(/([+-]\d\d)(\d\d)$/, "$1:$2");
        if (!/Z|[+-]\d\d:\d\d$/.test(s) && assumeUTC) s += "Z";
        t = Date.parse(s);
      } else if (m) t = Date.parse(`${m[2]} ${m[3]} ${m[4]} ${m[5]} GMT${m[6]}`);
      if (Number.isNaN(t)) skipped.push(`[${i + 1}] ${l}`);
      else rows.push([t, i + 1, l]);
    }
  });
  rows.sort((a, b) => a[0] - b[0]);
  return [...rows.map(([t, i, l]) => `${new Date(t).toISOString()}  [${i}]  ${l}`), ...(skipped.length ? ["", `No time found (${skipped.length}):`, ...skipped.slice(0, 50)] : [])].join("\n");
}

export function parseICS(s) {
  const unfolded = lines(s.replace(/\r?\n[ \t]/g, ""));
  const out = [];
  let current = null;
  for (const l of unfolded) {
    const m = /^([A-Z-]+)((?:;[^:]*)?):(.*)$/i.exec(l);
    if (!m) continue;
    const [, name, , value] = m, key = name.toUpperCase();
    if (key === "BEGIN" && /^(VEVENT|VCARD|VTODO)$/i.test(value)) current = [value.toUpperCase()];
    else if (key === "END" && current && value.toUpperCase() === current[0]) { out.push(current.join("\n  ")); current = null; }
    else if (current && !/^(UID|DTSTAMP|PHOTO|VERSION|SEQUENCE|PRODID)$/.test(key)) current.push(`${key}: ${value.replace(/\\n/gi, " / ").replace(/\\([,;])/g, "$1").slice(0, 300)}`);
  }
  return out.slice(0, 500).join("\n\n") || "No events or contacts found";
}

const zones = ["America/Montreal", "UTC", "America/Toronto", "America/Vancouver", "America/New_York", "America/Chicago", "America/Los_Angeles", "Europe/London", "Europe/Paris", "Europe/Berlin", "Africa/Johannesburg", "Asia/Dubai", "Asia/Kolkata", "Asia/Shanghai", "Asia/Tokyo", "Australia/Sydney"];

const g = "Time";
export default [
  tool(g, "time-zones", "Time zone converter and meeting planner", (v) => {
    const at = zoned(v.when, v.from);
    const list = v.zones.split(/[,\s]+/).filter(Boolean);
    return [`UTC: ${at.toISOString()}`, ...list.map((z) => {
      const hour = +new Intl.DateTimeFormat("en-CA", { timeZone: z, hour: "2-digit", hourCycle: "h23" }).formatToParts(at).find((p) => p.type === "hour").value;
      return `${z}: ${showIn(at, z)}${hour >= 9 && hour < 17 ? "" : "   (outside 9-17)"}`;
    })].join("\n");
  }, [line("when", "Date and time (YYYY-MM-DD HH:MM)"), choice("from", "In this zone", zones), line("zones", "Show in these zones", "UTC, America/Vancouver, Europe/Paris, Asia/Tokyo")], { keywords: "timezone meeting" }),
  tool(g, "forensic-time", "Forensic timestamps (FILETIME, Mac, Excel...)", (v) => forensic(v.in), [line("in", "Raw value")], { note: "Several readings can be plausible" }),
  tool(g, "cron", "Cron expression explainer", (v) => {
    const next = cronNext(v.in, new Date());
    return `${describeCron(v.in)}\n\nNext runs (UTC):\n${next.map((d) => d.toISOString().slice(0, 16).replace("T", " ")).join("\n") || "never"}`;
  }, [line("in", "Cron expression")], { keywords: "crontab schedule" }),
  tool(g, "deadline", "Deadline calculator", (v) => deadline(v.start, v.days, v.kind, v.holidays, v.rule),
    [line("start", "Start date"), line("days", "Number of days", "30"), choice("kind", "Count", ["business days", "calendar days"]), choice("rule", "Last day", ["if it falls on a closed day, move to the next open day", "keep it as counted"]), { id: "holidays", label: "Your holidays, one date per line" }],
    { note: "Check the rule that applies to your matter", keywords: "business days limitation" }),
  tool(g, "retention", "Limitation and retention dates", (v) => lines(v.in).filter((l) => l.trim()).map((l) => {
    const m = /^(.*?)[,;]\s*(\d{4}-\d\d-\d\d)[,;]\s*(\d+)\s*(years?|months?|days?)$/i.exec(l.trim());
    if (!m) throw new Error("Each line: label, start date, period (for example: Contract, 2026-01-31, 6 years)");
    const d = parseDay(m[2]), n = Number(m[3]);
    if (/^day/i.test(m[4])) d.setUTCDate(d.getUTCDate() + n);
    else {
      const day = d.getUTCDate();
      d.setUTCDate(1);
      d.setUTCMonth(d.getUTCMonth() + n * (/^year/i.test(m[4]) ? 12 : 1));
      d.setUTCDate(Math.min(day, new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate()));
    }
    return `${m[1]}: ${m[2]} + ${n} ${m[4]} = ${iso(d)}`;
  }).join("\n"), [text("label, start date, period — one per line")], { note: "You supply the periods; none are built in" }),
  tool(g, "duration", "ISO 8601 durations and intervals", (v) => {
    const d = duration(v.in);
    const total = d.days * 86400 + d.seconds;
    let out = `Years: ${d.y}, months: ${d.mo}, days: ${d.days}, seconds: ${d.seconds}`;
    if (!d.y && !d.mo) out += `\nTotal seconds: ${total}`;
    if (v.start.trim()) {
      const at = new Date(v.start.trim());
      if (Number.isNaN(at.getTime())) throw new Error("The start is not a date");
      at.setUTCFullYear(at.getUTCFullYear() + d.y, at.getUTCMonth() + d.mo);
      out += `\nEnds: ${new Date(at.getTime() + total * 1000).toISOString()}`;
    }
    return out;
  }, [line("in", "Duration", "PT1H30M"), line("start", "Start (optional, ISO)")]),
  tool(g, "log-timeline", "Merge logs into one UTC timeline", (v) => mergeLogs([v.a, v.b, v.c].filter((s) => s.trim()), v.zone === "assume UTC"),
    [{ id: "a", label: "Log 1" }, { id: "b", label: "Log 2" }, { id: "c", label: "Log 3" }, choice("zone", "Times with no zone", ["assume UTC", "assume this computer's zone"])], { keywords: "incident correlate" }),
  tool(g, "ics", "Read calendar (.ics) and contact (.vcf) text", (v) => parseICS(v.in), [text("File contents")]),
];
