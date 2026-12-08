// Watermarks, headers, footers, page numbers and Bates numbers.
export function expand(template, page, total, bates, date) {
  return template.replace(/\{page\}/g, page).replace(/\{pages\}/g, total).replace(/\{bates\}/g, bates).replace(/\{date\}/g, date);
}

export function stamp(pdf, { text, position = "bottom-center", size = 10, color = [0, 0, 0], opacity = 1, from = 1, to = Infinity, batesPrefix = "", batesStart = 1, batesDigits = 6, date = "" }) {
  const total = pdf.pageCount;
  const first = Math.max(1, from), last = Math.min(total, to || total);
  if (first > last) throw new Error("No pages in that range");
  for (let n = first; n <= last; n++) {
    const page = pdf.size(n - 1);
    const bates = batesPrefix + String(batesStart + n - first).padStart(batesDigits, "0");
    const line = expand(text, n, total, bates, date);
    const margin = 28;
    if (position === "watermark") {
      const big = Math.min(96, (Math.hypot(page.width, page.height) * 0.75) / Math.max(1, line.length * 0.55));
      pdf.addText(n - 1, line, { x: page.width / 2, y: page.height / 2, size: big, color, opacity: Math.min(opacity, 0.3), angle: 45, align: "center", font: "Helvetica-Bold" });
      continue;
    }
    const [v, h] = position.split("-");
    pdf.addText(n - 1, line, {
      x: h === "left" ? margin : h === "right" ? page.width - margin : page.width / 2,
      y: v === "top" ? margin : page.height - margin + size / 2,
      size, color, opacity, align: h === "center" ? "center" : h,
    });
  }
  return last - first + 1;
}
