package main

import (
	"bufio"
	"bytes"
	"errors"
	"io/fs"
	"path"
	"regexp"
	"strings"
	"unicode/utf8"
)

// query is one project-wide search: the text, how to match it, and which
// files to look in.
type query struct {
	Text      string `json:"q"`
	MatchCase bool   `json:"case"`
	Word      bool   `json:"word"`
	Regex     bool   `json:"regex"`
	Include   string `json:"include"`
	Exclude   string `json:"exclude"`
}

var errBadQuery = errors.New("the search pattern is not valid")

// matcher finds the query in one line of text. Plain case-sensitive text
// uses strings.Index; everything else compiles to a regular expression.
type matcher struct {
	re    *regexp.Regexp
	plain string
}

func (q query) matcher() (*matcher, error) {
	if q.Text == "" || len(q.Text) > 500 {
		return nil, errBadQuery
	}
	if q.MatchCase && !q.Word && !q.Regex {
		return &matcher{plain: q.Text}, nil
	}
	pat := q.Text
	if !q.Regex {
		pat = regexp.QuoteMeta(pat)
	}
	if q.Word {
		pat = `\b(?:` + pat + `)\b`
	}
	flags := "(?m)" // ^ and $ match at line ends in a whole-file replace
	if !q.MatchCase {
		flags = "(?mi)"
	}
	pat = flags + pat
	re, err := regexp.Compile(pat)
	if err != nil {
		return nil, errBadQuery
	}
	return &matcher{re: re}, nil
}

// find returns the byte offsets of the first match in line, or -1.
func (m *matcher) find(line string) (int, int) {
	if m.re == nil {
		i := strings.Index(line, m.plain)
		if i < 0 {
			return -1, -1
		}
		return i, i + len(m.plain)
	}
	loc := m.re.FindStringIndex(line)
	if loc == nil || loc[0] == loc[1] {
		return -1, -1
	}
	return loc[0], loc[1]
}

// globs is a comma-separated list of patterns such as "*.go, src/, test".
// A pattern without a slash matches any path segment (a file or folder
// name); one with a slash matches the path from the project root, or a
// folder prefix.
type globs []string

func parseGlobs(s string) globs {
	var out globs
	for _, p := range strings.Split(s, ",") {
		p = strings.TrimSpace(p)
		p = strings.TrimPrefix(p, "./")
		for strings.HasPrefix(p, "**/") {
			p = p[3:]
		}
		p = strings.TrimSuffix(strings.TrimSuffix(p, "/**"), "/")
		if p != "" {
			out = append(out, p)
		}
	}
	return out
}

func (g globs) match(rel string) bool {
	for _, p := range g {
		if strings.Contains(p, "/") {
			if ok, _ := path.Match(p, rel); ok || strings.HasPrefix(rel, p+"/") {
				return true
			}
			continue
		}
		for _, seg := range strings.Split(rel, "/") {
			if ok, _ := path.Match(p, seg); ok {
				return true
			}
		}
	}
	return false
}

type match struct {
	Path string `json:"path"`
	Line int    `json:"line"`
	Text string `json:"text"`
}

// maxLineText is how much of a long matching line is returned.
const maxLineText = 400

// excerpt cuts a long line to a window around the match, on rune
// boundaries.
func excerpt(line string, start int) string {
	if len(line) <= maxLineText {
		return line
	}
	from := max(0, start-80)
	for from > 0 && !utf8.RuneStart(line[from]) {
		from--
	}
	to := min(len(line), from+maxLineText)
	for to < len(line) && !utf8.RuneStart(line[to]) {
		to--
	}
	return line[from:to]
}

// searchFiles visits the project's text files that the query's include and
// exclude lists allow.
func (w *workspace) searchFiles(dir string, q query, fn func(p string) error) error {
	inc, exc := parseGlobs(q.Include), parseGlobs(q.Exclude)
	return w.walk(dir, func(p string, d fs.DirEntry) error {
		rel := strings.TrimPrefix(p, dir+"/")
		if (len(inc) > 0 && !inc.match(rel)) || exc.match(rel) {
			return nil
		}
		info, err := d.Info()
		if err != nil || info.Size() > maxEditable {
			return nil
		}
		return fn(p)
	})
}

func (w *workspace) search(dir string, q query) ([]match, bool, error) {
	m, err := q.matcher()
	if err != nil {
		return nil, false, err
	}
	out := []match{}
	truncated := false
	err = w.searchFiles(dir, q, func(p string) error {
		f, err := w.root.Open(p)
		if err != nil {
			return nil
		}
		defer f.Close()
		sc := bufio.NewScanner(f)
		sc.Buffer(make([]byte, 64<<10), 1<<20)
		n := 0
		for sc.Scan() {
			n++
			line := sc.Bytes()
			if bytes.IndexByte(line, 0) >= 0 {
				return nil // binary
			}
			s := strings.TrimSuffix(string(line), "\r")
			if start, _ := m.find(s); start >= 0 {
				out = append(out, match{Path: p, Line: n, Text: excerpt(s, start)})
				if len(out) >= maxSearch {
					truncated = true
					return errStop
				}
			}
		}
		return nil
	})
	if err != nil && !errors.Is(err, errStop) {
		return nil, false, err
	}
	return out, truncated, nil
}

// replace rewrites every match of q in the given files (all inside dir) and
// returns how many files changed and how many matches were replaced. Files
// that are not text, too large or no longer match are left alone.
func (w *workspace) replace(dir string, q query, with string, files []string) (int, int, error) {
	m, err := q.matcher()
	if err != nil {
		return 0, 0, err
	}
	re := m.re
	if re == nil {
		re = regexp.MustCompile(regexp.QuoteMeta(m.plain))
	}
	changed, count := 0, 0
	for _, f := range files {
		p, err := clean(f)
		if err != nil || !strings.HasPrefix(p, dir+"/") {
			return changed, count, errBadPath
		}
		content, _, err := w.read(p)
		if err != nil {
			continue
		}
		n := len(re.FindAllStringIndex(content, -1))
		if n == 0 {
			continue
		}
		var out string
		if q.Regex {
			out = re.ReplaceAllString(content, with) // expands $1 and ${name}
		} else {
			out = re.ReplaceAllLiteralString(content, with)
		}
		if n == 0 || out == content {
			continue
		}
		if _, err := w.write(p, out, ""); err != nil {
			return changed, count, err
		}
		changed++
		count += n
	}
	return changed, count, nil
}
