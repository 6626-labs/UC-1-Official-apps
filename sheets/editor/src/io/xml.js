// Tiny XML helpers for the Office formats: an element tree for small parts
// and entity escaping. Large sheet parts are scanned with regular
// expressions instead of building a tree.
export function unesc(s) {
  if (!s || s.indexOf('&') < 0 && s.indexOf('_x') < 0) return s || '';
  return s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (m, e) => {
    if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : +e.slice(1));
    return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[e.toLowerCase()];
  }).replace(/_x([0-9A-F]{4})_/g, (m, x) => String.fromCharCode(parseInt(x, 16)));
}
export function esc(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, (c) => '_x' + c.charCodeAt(0).toString(16).padStart(4, '0').toUpperCase() + '_');
}
export function attrs(s) {
  const o = {};
  if (!s) return o;
  for (const m of s.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
    const k = m[1].includes(':') && !m[1].startsWith('xmlns') ? m[1].split(':').pop() : m[1];
    o[k] = unesc(m[2] ?? m[3]);
  }
  return o;
}
const local = (n) => n.slice(n.indexOf(':') + 1);

export function tree(xml) {
  const root = { name: '#root', a: {}, kids: [], text: '' };
  const stack = [root];
  const re = /<(\/?)([\w:.-]+)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|<!\[CDATA\[([\s\S]*?)\]\]>|<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<![^>]*>|([^<]+)/g;
  let m;
  while ((m = re.exec(xml))) {
    if (m[2]) {
      if (m[1]) { if (stack.length > 1) stack.pop(); continue; }
      const el = { name: local(m[2]), a: attrs(m[3]), kids: [], text: '' };
      stack[stack.length - 1].kids.push(el);
      if (!m[4]) stack.push(el);
    } else if (m[5] !== undefined) stack[stack.length - 1].text += m[5];
    else if (m[6] !== undefined) stack[stack.length - 1].text += unesc(m[6]);
  }
  return root;
}
export const kid = (n, name) => (n ? n.kids.find((k) => k.name === name) : undefined);
export const kids = (n, name) => (n ? n.kids.filter((k) => k.name === name) : []);
export function deep(n, name, out = []) {
  if (!n) return out;
  for (const k of n.kids) { if (k.name === name) out.push(k); deep(k, name, out); }
  return out;
}
export function textOf(n) {
  if (!n) return '';
  let s = n.text || '';
  for (const k of n.kids) if (k.name !== 'rPh') s += textOf(k);
  return s;
}
