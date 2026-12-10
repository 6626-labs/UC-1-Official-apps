package web

import (
	"net/http"
	"slices"
)

// SchemeCookie carries the colour scheme the device dashboard chose. The
// dashboard sets it (path /, one year) whenever its preferences change, so
// every app page matches it without asking the platform.
const SchemeCookie = "uc_scheme"

// Schemes are the colour schemes every official app ships. They match the
// dashboard's (platform web/shell/src/styles.css and store.Schemes). light
// is the default when no scheme is known.
var Schemes = []string{"light", "dark", "sage", "dusk", "terminal"}

// SchemeFromRequest returns the scheme in the SchemeCookie, or "" when the
// cookie is missing or names a scheme this app does not know.
func SchemeFromRequest(r *http.Request) string {
	c, err := r.Cookie(SchemeCookie)
	if err != nil {
		return ""
	}
	if !slices.Contains(Schemes, c.Value) {
		return ""
	}
	return c.Value
}

// darkTokens are the colours of the dark scheme. The base light tokens live
// in cssBase (style.go); a page with no scheme cookie is light.
const darkTokens = `color-scheme: dark;
  --bg: #000000; --surface: #1c1c1e; --surface-2: #2c2c2e;
  --text: #f5f5f7; --muted: #98989d;
  --border: rgba(84, 84, 88, 0.6); --separator: rgba(84, 84, 88, 0.45);
  --accent: #0a84ff; --accent-hover: #409cff; --accent-text: #ffffff;
  --good: #30d158; --bad: #ff453a; --warn: #ff9f0a;
  --good-dot: #30d158; --bad-dot: #ff453a; --warn-dot: #ff9f0a;
  --fill: rgba(120, 120, 128, 0.24); --fill-hover: rgba(120, 120, 128, 0.34);
  --code: rgba(120, 120, 128, 0.16);
  --tk-keyword: #569cd6; --tk-string: #ce9178; --tk-number: #b5cea8; --tk-comment: #6a9955; --tk-function: #dcdcaa;
  --toolbar: rgba(22, 22, 23, 0.72);
  --shadow: none;
  --shadow-pop: 0 10px 30px rgba(0, 0, 0, 0.5), 0 0 0 1px rgba(255, 255, 255, 0.08);`

// Themed schemes also set the text fonts. The faces are bundled in fonts/
// and named by family here; UI files only ever use the tokens.
const schemeFonts = `@font-face { font-family: "UC Plex Serif"; src: url("uc-fonts/plex-serif-400.woff2") format("woff2"); font-weight: 400; font-display: swap; }
@font-face { font-family: "UC Plex Serif"; src: url("uc-fonts/plex-serif-600.woff2") format("woff2"); font-weight: 600 700; font-display: swap; }
@font-face { font-family: "UC Open Sans"; src: url("uc-fonts/open-sans-400.woff2") format("woff2"); font-weight: 400; font-display: swap; }
@font-face { font-family: "UC Open Sans"; src: url("uc-fonts/open-sans-600.woff2") format("woff2"); font-weight: 600 700; font-display: swap; }
@font-face { font-family: "UC Plex Mono"; src: url("uc-fonts/plex-mono-400.woff2") format("woff2"); font-weight: 400; font-display: swap; }
@font-face { font-family: "UC Plex Mono"; src: url("uc-fonts/plex-mono-600.woff2") format("woff2"); font-weight: 600 700; font-display: swap; }
@font-face { font-family: "UC Space Grotesk"; src: url("uc-fonts/space-grotesk-400.woff2") format("woff2"); font-weight: 400; font-display: swap; }
@font-face { font-family: "UC Space Grotesk"; src: url("uc-fonts/space-grotesk-700.woff2") format("woff2"); font-weight: 600 700; font-display: swap; }
`

// schemesCSS holds the font faces and one block per scheme. Each scheme
// block must set every token the light and dark tokens set; schemes_test.go
// checks that, so a new token cannot be missing from one scheme.
const schemesCSS = schemeFonts + `
:root[data-scheme="dark"] { ` + darkTokens + ` }
/* Sage: light and relaxing, warm paper and sage green, serif type. */
:root[data-scheme="sage"] {
  color-scheme: light;
  --bg: #f1eee6; --surface: #faf8f2; --surface-2: #e9e5d9;
  --text: #2d3a31; --muted: #6f7b70;
  --border: rgba(47, 68, 55, 0.16); --separator: rgba(47, 68, 55, 0.13);
  --accent: #4d7a62; --accent-hover: #3f6b53; --accent-text: #ffffff;
  --good: #3f7d4f; --bad: #b0412e; --warn: #a65f1e;
  --good-dot: #5fa371; --bad-dot: #c95a45; --warn-dot: #d08a3c;
  --fill: rgba(77, 110, 90, 0.12); --fill-hover: rgba(77, 110, 90, 0.2);
  --code: rgba(77, 110, 90, 0.1);
  --tk-keyword: #2f5d8a; --tk-string: #8a4b2e; --tk-number: #3f6b3f; --tk-comment: #6f7b70; --tk-function: #6b5a2e;
  --toolbar: rgba(241, 238, 230, 0.8);
  --shadow: 0 1px 2px rgba(47, 68, 55, 0.05), 0 4px 16px rgba(47, 68, 55, 0.06);
  --shadow-pop: 0 10px 30px rgba(47, 68, 55, 0.16), 0 1px 3px rgba(47, 68, 55, 0.08);
  --sans: "UC Plex Serif", Georgia, "Times New Roman", serif;
  --display: "UC Plex Serif", Georgia, "Times New Roman", serif;
  --mono: "UC Plex Mono", ui-monospace, Menlo, monospace;
}
/* Dusk: dark and relaxing, plum night and soft lavender, humanist sans. */
:root[data-scheme="dusk"] {
  color-scheme: dark;
  --bg: #1c1a2b; --surface: #26233a; --surface-2: #302c47;
  --text: #ebe6f7; --muted: #a29bbd;
  --border: rgba(170, 160, 220, 0.22); --separator: rgba(170, 160, 220, 0.16);
  --accent: #b4a2e8; --accent-hover: #c6b7f0; --accent-text: #1c1a2b;
  --good: #8fd3a8; --bad: #f08c8c; --warn: #f0b97a;
  --good-dot: #8fd3a8; --bad-dot: #f08c8c; --warn-dot: #f0b97a;
  --fill: rgba(180, 162, 232, 0.16); --fill-hover: rgba(180, 162, 232, 0.26);
  --code: rgba(180, 162, 232, 0.12);
  --tk-keyword: #c792ea; --tk-string: #f1c891; --tk-number: #9fd8c4; --tk-comment: #7f78a0; --tk-function: #8fc1d9;
  --toolbar: rgba(28, 26, 43, 0.8);
  --shadow: none;
  --shadow-pop: 0 10px 30px rgba(0, 0, 0, 0.45), 0 0 0 1px rgba(255, 255, 255, 0.07);
  --sans: "UC Open Sans", "Helvetica Neue", Arial, sans-serif;
  --display: "UC Open Sans", "Helvetica Neue", Arial, sans-serif;
  --mono: "UC Plex Mono", ui-monospace, Menlo, monospace;
}
/* Terminal: dark and techy, phosphor green on near-black, mono body type. */
:root[data-scheme="terminal"] {
  color-scheme: dark;
  --bg: #07110b; --surface: #0d1a12; --surface-2: #122219;
  --text: #b9f7cd; --muted: #5f9c74;
  --border: rgba(80, 255, 150, 0.24); --separator: rgba(80, 255, 150, 0.14);
  --accent: #3ddc84; --accent-hover: #6cf0a4; --accent-text: #04140a;
  --good: #3ddc84; --bad: #ff6b6b; --warn: #ffc857;
  --good-dot: #3ddc84; --bad-dot: #ff6b6b; --warn-dot: #ffc857;
  --fill: rgba(61, 220, 132, 0.12); --fill-hover: rgba(61, 220, 132, 0.22);
  --code: rgba(61, 220, 132, 0.1);
  --tk-keyword: #7fd6ff; --tk-string: #ffc857; --tk-number: #3ddc84; --tk-comment: #5f9c74; --tk-function: #b9f7cd;
  --toolbar: rgba(7, 17, 11, 0.82);
  --shadow: none;
  --shadow-pop: 0 10px 30px rgba(0, 0, 0, 0.6), 0 0 0 1px rgba(80, 255, 150, 0.18);
  --sans: "UC Plex Mono", ui-monospace, Menlo, monospace;
  --display: "UC Space Grotesk", "Helvetica Neue", Arial, sans-serif;
  --mono: "UC Plex Mono", ui-monospace, Menlo, monospace;
}
`
