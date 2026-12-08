import { tool, text } from "./util.js";

const line = (id, label, value = "") => ({ id, label, value, line: true });

const parseDate = (s) => {
  const t = s.trim();
  // 11 or fewer digits are seconds since 1970, more are milliseconds.
  const d = /^-?\d+$/.test(t) ? new Date(Number(t) * (t.replace("-", "").length <= 11 ? 1000 : 1)) : new Date(t);
  if (!t || Number.isNaN(d.getTime())) throw new Error("Not a date or Unix time: " + (t || "(empty)"));
  return d;
};

const day = (s) => {
  const d = /^\d{4}-\d{2}-\d{2}$/.test(s.trim()) ? new Date(s.trim() + "T00:00:00Z") : null;
  if (!d || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s.trim()) throw new Error("Dates are YYYY-MM-DD: " + s);
  return d;
};

export default [
  tool("Time", "unix-time", "Unix time and dates", (v) => {
    const d = parseDate(v.in);
    return ["Unix seconds: " + Math.floor(d.getTime() / 1000), "Unix milliseconds: " + d.getTime(),
      "ISO 8601 (UTC): " + d.toISOString(), "This computer: " + d.toString()].join("\n");
  }, [line("in", "Date or Unix time")], { keywords: "epoch timestamp" }),
  tool("Time", "date-diff", "Days between dates", (v) => {
    const a = day(v.from), b = day(v.to);
    const days = Math.round((b - a) / 86400000);
    let business = 0;
    const [lo, hi] = a < b ? [a, b] : [b, a];
    if (hi - lo > 366 * 200 * 86400000) throw new Error("The range is too long");
    for (let t = lo.getTime() + 86400000; t <= hi.getTime(); t += 86400000)
      if (![0, 6].includes(new Date(t).getUTCDay())) business++;
    return `Calendar days: ${days}\nWeekdays (holidays not removed): ${days < 0 ? -business : business}`;
  }, [line("from", "From (YYYY-MM-DD)"), line("to", "To (YYYY-MM-DD)")], { keywords: "deadline business days" }),
  tool("Time", "date-add", "Add days to a date", (v) => {
    const n = Number(v.days);
    if (!Number.isInteger(n) || v.days.trim() === "") throw new Error("Days must be a whole number");
    const d = new Date(day(v.from).getTime() + n * 86400000);
    if (Number.isNaN(d.getTime())) throw new Error("Out of range");
    return d.toISOString().slice(0, 10) + " (" + d.toLocaleDateString("en", { weekday: "long", timeZone: "UTC" }) + ")";
  }, [line("from", "Start (YYYY-MM-DD)"), line("days", "Days (negative to go back)")]),
];
