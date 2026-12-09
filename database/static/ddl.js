// A small SQL colouriser for definitions. It only ever creates text nodes
// inside spans, so a hostile definition cannot inject markup.

const KEYWORDS = new Set(
  ("ABORT ACTION ADD AFTER ALL ALTER ALWAYS AND AS ASC AUTOINCREMENT BEFORE BEGIN BETWEEN BY CASCADE CASE CAST CHECK COLLATE COLUMN COMMIT CONFLICT CONSTRAINT CREATE CROSS CURRENT_DATE CURRENT_TIME CURRENT_TIMESTAMP DEFAULT DEFERRABLE DEFERRED DELETE DESC DISTINCT DROP EACH ELSE END ESCAPE EXCEPT EXISTS EXPLAIN FAIL FOR FOREIGN FROM FULL GENERATED GLOB GROUP HAVING IF IGNORE IMMEDIATE IN INDEX INITIALLY INNER INSERT INSTEAD INTERSECT INTO IS ISNULL JOIN KEY LEFT LIKE LIMIT MATCH NATURAL NO NOT NOTNULL NULL OF OFFSET ON OR ORDER OUTER PRIMARY REFERENCES REGEXP REINDEX RELEASE RENAME REPLACE RESTRICT RIGHT ROLLBACK ROW ROWID SAVEPOINT SELECT SET STORED STRICT TABLE TEMP TEMPORARY THEN TO TRANSACTION TRIGGER UNION UNIQUE UPDATE USING VACUUM VALUES VIEW VIRTUAL WHEN WHERE WITH WITHOUT").split(" "),
);

const TOKEN = /(--[^\n]*|\/\*[\s\S]*?(?:\*\/|$))|('(?:[^']|'')*'?)|("(?:[^"]|"")*"?|`[^`]*`?|\[[^\]]*\]?)|(\b\d+(?:\.\d+)?\b)|([A-Za-z_][A-Za-z_0-9]*)/g;

export function highlight(sql, into) {
  let last = 0;
  const text = (s, cls) => {
    if (!s) return;
    if (!cls) {
      into.append(document.createTextNode(s));
      return;
    }
    const span = document.createElement("span");
    span.className = cls;
    span.textContent = s;
    into.append(span);
  };
  for (const m of sql.matchAll(TOKEN)) {
    text(sql.slice(last, m.index));
    last = m.index + m[0].length;
    if (m[1]) text(m[0], "tk-c");
    else if (m[2]) text(m[0], "tk-s");
    else if (m[3]) text(m[0], "");
    else if (m[4]) text(m[0], "tk-n");
    else if (KEYWORDS.has(m[5].toUpperCase())) text(m[0], "tk-k");
    else text(m[0], "");
  }
  text(sql.slice(last));
  return into;
}

// prettyJson re-indents JSON text without parsing the numbers, so a 64-bit
// integer in it is not rounded. It returns null when the text is not JSON.
export function prettyJson(text) {
  const t = text.trim();
  if (!/^[[{]/.test(t) || t.length > 1_000_000) return null;
  try {
    JSON.parse(t);
  } catch {
    return null;
  }
  let out = "";
  let depth = 0;
  let inString = false;
  const nl = () => "\n" + "  ".repeat(depth);
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (inString) {
      out += c;
      if (c === "\\") out += t[++i];
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') {
      inString = true;
      out += c;
    } else if (c === "{" || c === "[") {
      const close = c === "{" ? "}" : "]";
      if (t[i + 1] === close) {
        out += c + close;
        i++;
      } else {
        depth++;
        out += c + nl();
      }
    } else if (c === "}" || c === "]") {
      depth--;
      out += nl() + c;
    } else if (c === ",") out += c + nl();
    else if (c === ":") out += ": ";
    else if (!/\s/.test(c)) out += c;
  }
  return out;
}

// hexDump formats bytes (a Uint8Array) as lines of offset, hex and text.
export function hexDump(bytes, max = 512, per = 16) {
  const lines = [];
  const n = Math.min(bytes.length, max);
  for (let i = 0; i < n; i += per) {
    const row = bytes.subarray(i, Math.min(i + per, n));
    const hex = Array.from(row, (b) => b.toString(16).padStart(2, "0")).join(" ");
    const txt = Array.from(row, (b) => (b >= 32 && b < 127 ? String.fromCharCode(b) : ".")).join("");
    lines.push(i.toString(16).padStart(4, "0") + "  " + hex.padEnd(per * 3 - 1) + "  " + txt);
  }
  if (bytes.length > n) lines.push("… " + (bytes.length - n) + " more bytes");
  return lines.join("\n");
}
