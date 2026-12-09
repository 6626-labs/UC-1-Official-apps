// Reads MATLAB .mat files at version 7 (zlib-compressed MAT v5 elements), in
// the page, because this engine build has no zlib. Numbers, text and logical
// arrays become an Octave script that creates the same variables. Cells,
// structs, sparse arrays and complex numbers are listed as skipped.

const TYPE = { INT8: 1, UINT8: 2, INT16: 3, UINT16: 4, INT32: 5, UINT32: 6, SINGLE: 7, DOUBLE: 9, INT64: 12, UINT64: 13, MATRIX: 14, COMPRESSED: 15, UTF8: 16, UTF16: 17 };
const CLASS = { 4: "char", 6: "double", 7: "single", 8: "int8", 9: "uint8", 10: "int16", 11: "uint16", 12: "int32", 13: "uint32", 14: "int64", 15: "uint64" };

export const isMat = (bytes) => bytes.length > 128 && String.fromCharCode(...bytes.subarray(0, 6)) === "MATLAB";

// Reads one element at off. Returns { type, data (Uint8Array), next }.
function element(bytes, off, little) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const first = view.getUint32(off, little);
  if (first >>> 16) {
    // Small element: the size and type share the first word; data is up to 4 bytes.
    const size = first >>> 16;
    return { type: first & 0xffff, data: bytes.subarray(off + 4, off + 4 + size), next: off + 8 };
  }
  const size = view.getUint32(off + 4, little);
  const start = off + 8;
  const end = start + size;
  if (end > bytes.length) throw new Error("the file is cut short");
  return { type: first, data: bytes.subarray(start, end), next: end + ((8 - (size % 8)) % 8) };
}

async function inflate(data) {
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

// Numbers of an element as a plain array, in the element's own order.
function numbers(e, little) {
  const v = new DataView(e.data.buffer, e.data.byteOffset, e.data.byteLength);
  const n = (k) => Math.floor(e.data.byteLength / k);
  const out = [];
  switch (e.type) {
    case TYPE.INT8: for (let i = 0; i < n(1); i++) out.push(v.getInt8(i)); break;
    case TYPE.UINT8: case TYPE.UTF8: for (let i = 0; i < n(1); i++) out.push(v.getUint8(i)); break;
    case TYPE.INT16: for (let i = 0; i < n(2); i++) out.push(v.getInt16(i * 2, little)); break;
    case TYPE.UINT16: case TYPE.UTF16: for (let i = 0; i < n(2); i++) out.push(v.getUint16(i * 2, little)); break;
    case TYPE.INT32: for (let i = 0; i < n(4); i++) out.push(v.getInt32(i * 4, little)); break;
    case TYPE.UINT32: for (let i = 0; i < n(4); i++) out.push(v.getUint32(i * 4, little)); break;
    case TYPE.SINGLE: for (let i = 0; i < n(4); i++) out.push(v.getFloat32(i * 4, little)); break;
    case TYPE.DOUBLE: for (let i = 0; i < n(8); i++) out.push(v.getFloat64(i * 8, little)); break;
    case TYPE.INT64: for (let i = 0; i < n(8); i++) out.push(Number(v.getBigInt64(i * 8, little))); break;
    case TYPE.UINT64: for (let i = 0; i < n(8); i++) out.push(Number(v.getBigUint64(i * 8, little))); break;
    default: throw new Error("unknown number type " + e.type);
  }
  return out;
}

// One miMATRIX element: returns { name, cls, dims, logical, complex, values }.
function matrix(e, little) {
  let off = 0;
  const parts = [];
  while (off < e.data.length) {
    const el = element(e.data, off, little);
    parts.push(el);
    off = el.next;
  }
  const [flags, dimsEl, nameEl, dataEl] = parts;
  const fword = new DataView(flags.data.buffer, flags.data.byteOffset, 8).getUint32(0, little);
  const cls = fword & 0xff;
  const logical = !!(fword & 0x200);
  const complex = !!(fword & 0x800);
  const dims = numbers(dimsEl, little);
  const name = String.fromCharCode(...nameEl.data);
  const values = dataEl ? numbers(dataEl, little) : [];
  return { name, cls, dims, logical, complex, values };
}

// Reads every variable. Returns { vars, skipped }; skipped lists names and why
// they were not read.
export async function readMat(bytes) {
  const little = String.fromCharCode(bytes[126], bytes[127]) === "IM";
  const vars = [], skipped = [];
  const take = (e) => {
    if (e.type !== TYPE.MATRIX) return;
    const m = matrix(e, little);
    if (m.complex) skipped.push(`${m.name} (complex numbers are not read yet)`);
    else if (!(m.cls in CLASS) && !m.logical) skipped.push(`${m.name} (cells, structs and objects are not read yet)`);
    else vars.push(m);
  };
  let at = 128;
  while (at < bytes.length) {
    const e = element(bytes, at, little);
    at = e.next;
    if (e.type === TYPE.COMPRESSED) {
      const raw = await inflate(e.data);
      for (let k = 0; k < raw.length;) {
        const inner = element(raw, k, little);
        k = inner.next;
        take(inner);
      }
    } else take(e);
  }
  return { vars, skipped };
}

const num = (v) => (Number.isNaN(v) ? "NaN" : v === Infinity ? "Inf" : v === -Infinity ? "-Inf" : String(v));

// The Octave script that creates the variables.
export function octaveScript(vars) {
  const lines = [];
  for (const m of vars) {
    const [r = 0, c = 1] = m.dims;
    const isChar = m.cls === 4 && !m.logical;
    if (isChar) {
      const rows = [];
      for (let i = 0; i < r; i++) {
        let s = "";
        for (let j = 0; j < c; j++) s += String.fromCharCode(m.values[i + j * r]);
        rows.push("'" + s.replace(/'/g, "''") + "'");
      }
      lines.push(`${m.name} = ${rows.length === 1 ? rows[0] : `char({${rows.join(";")}})`};`);
      continue;
    }
    const wrap = m.logical ? "logical" : CLASS[m.cls];
    const list = m.values.map(num).join(" ");
    if (m.values.length === 1) lines.push(`${m.name} = ${wrap}(${list});`);
    else if (m.values.length === 0) lines.push(`${m.name} = ${wrap}(zeros(${r}, ${c}));`);
    else lines.push(`${m.name} = ${wrap}(reshape([${list}], [${r} ${c}]));`);
  }
  return lines.join("\n") + (lines.length ? "\n" : "");
}

// For an imported .mat file: the script that creates its variables, with the
// names that could not be read. Null when the file is not a MAT file.
export async function scriptFromMat(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!isMat(bytes)) return null;
  const { vars, skipped } = await readMat(bytes);
  const base = file.name.replace(/\.mat$/i, "").replace(/[^A-Za-z0-9_]/g, "_");
  const name = (/^[A-Za-z_]/.test(base) ? base : "m" + base) + "_mat.m";
  return { name, text: octaveScript(vars), count: vars.length, skipped };
}
