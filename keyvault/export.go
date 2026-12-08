package main

import (
	"bytes"
	"encoding/json"
	"strconv"
	"strings"
	"time"
	"unicode"
)

// envPair is one variable of an export.
type envPair struct {
	Name, Value string
}

// envPairs lists the variables of the secrets in items, in order. Fields
// without a variable name get one made from the item and field names;
// repeated names get a numeric suffix so no value is silently lost.
func envPairs(items []item) []envPair {
	seen := map[string]int{}
	var out []envPair
	for _, it := range items {
		if it.Kind != "secret" {
			continue
		}
		for _, f := range it.Fields {
			if f.Value == "" {
				continue
			}
			name := f.EnvVar
			if name == "" {
				name = envName(it.Name)
				if len(it.Fields) > 1 {
					name += "_" + envName(f.Label)
				}
			}
			seen[name]++
			if n := seen[name]; n > 1 {
				name += "_" + strconv.Itoa(n)
			}
			out = append(out, envPair{name, f.Value})
		}
	}
	return out
}

// envName turns a label into an environment variable name: "My key" ->
// "MY_KEY".
func envName(s string) string {
	var b strings.Builder
	under := false
	for _, r := range strings.ToUpper(s) {
		if r < 0x80 && (unicode.IsLetter(r) || unicode.IsDigit(r)) {
			b.WriteRune(r)
			under = false
		} else if !under && b.Len() > 0 {
			b.WriteByte('_')
			under = true
		}
	}
	name := strings.TrimRight(b.String(), "_")
	if name == "" {
		name = "SECRET"
	}
	if name[0] >= '0' && name[0] <= '9' {
		name = "_" + name
	}
	return name
}

// formatExport writes pairs as a .env file, shell export lines or JSON.
func formatExport(format, title string, pairs []envPair, now time.Time) ([]byte, string, string) {
	var b bytes.Buffer
	switch format {
	case "json":
		// An object keeps the order of the export.
		b.WriteString("{\n")
		for i, p := range pairs {
			k, _ := json.Marshal(p.Name)
			v, _ := json.Marshal(p.Value)
			b.WriteString("  ")
			b.Write(k)
			b.WriteString(": ")
			b.Write(v)
			if i < len(pairs)-1 {
				b.WriteByte(',')
			}
			b.WriteByte('\n')
		}
		b.WriteString("}\n")
		return b.Bytes(), "application/json", ".json"
	case "shell":
		b.WriteString("# " + title + "\n# Exported from Key Vault on " + now.UTC().Format("2006-01-02") + ". Contains secrets: delete it after use.\n")
		for _, p := range pairs {
			b.WriteString("export " + p.Name + "=" + shellQuote(p.Value) + "\n")
		}
		return b.Bytes(), "text/x-shellscript; charset=utf-8", ".sh"
	}
	b.WriteString("# " + title + "\n# Exported from Key Vault on " + now.UTC().Format("2006-01-02") + ". Contains secrets: do not commit this file.\n")
	for _, p := range pairs {
		b.WriteString(p.Name + "=" + dotenvQuote(p.Value) + "\n")
	}
	return b.Bytes(), "text/plain; charset=utf-8", ".env"
}

// dotenvQuote double-quotes a value the way dotenv parsers (Node's dotenv,
// python-dotenv, docker compose) read it back: \n for line breaks, and \",
// \\ and \$ escaped.
func dotenvQuote(v string) string {
	var b strings.Builder
	b.WriteByte('"')
	for _, r := range v {
		switch r {
		case '\\':
			b.WriteString(`\\`)
		case '"':
			b.WriteString(`\"`)
		case '$':
			b.WriteString(`\$`)
		case '\n':
			b.WriteString(`\n`)
		case '\r':
		default:
			b.WriteRune(r)
		}
	}
	b.WriteByte('"')
	return b.String()
}

// shellQuote single-quotes a value for sh, bash and zsh.
func shellQuote(v string) string {
	return "'" + strings.ReplaceAll(v, "'", `'\''`) + "'"
}
