package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"mime/quotedprintable"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/emersion/go-imap/v2"
	"github.com/emersion/go-message/charset"
	"golang.org/x/net/html"
)

// ---- folders ---------------------------------------------------------------

// Folder is a node of an account's folder tree.
type Folder struct {
	Path     string    `json:"path"`
	Name     string    `json:"name"`
	Role     string    `json:"role,omitempty"` // inbox, drafts, sent, archive, junk, trash, all, flagged
	NoSelect bool      `json:"noselect,omitempty"`
	Unread   uint32    `json:"unread"`
	Total    uint32    `json:"total"`
	Children []*Folder `json:"children,omitempty"`
}

var roleOrder = map[string]int{"inbox": 1, "drafts": 2, "sent": 3, "archive": 6, "junk": 7, "trash": 8}

var roleNames = map[string][]string{
	"drafts":  {"drafts", "draft", "entwürfe", "brouillons", "borradores"},
	"sent":    {"sent", "sent items", "sent mail", "sent messages", "sent-mail", "gesendet", "gesendete objekte", "envoyés", "éléments envoyés", "enviados"},
	"junk":    {"junk", "spam", "junk e-mail", "junk email", "bulk mail", "bulk", "courrier indésirable"},
	"trash":   {"trash", "deleted items", "deleted messages", "deleted", "bin", "papierkorb", "corbeille", "papelera"},
	"archive": {"archive", "archives", "archiv"},
}

// roleFor maps a LIST entry to a role: SPECIAL-USE attributes first, then
// common names.
func roleFor(d *imap.ListData) string {
	if r := roleByAttr(d); r != "" {
		return r
	}
	return roleByName(d)
}

func roleByAttr(d *imap.ListData) string {
	if strings.EqualFold(d.Mailbox, "INBOX") {
		return "inbox"
	}
	for _, at := range d.Attrs {
		switch at {
		case imap.MailboxAttrDrafts:
			return "drafts"
		case imap.MailboxAttrSent:
			return "sent"
		case imap.MailboxAttrJunk:
			return "junk"
		case imap.MailboxAttrTrash:
			return "trash"
		case imap.MailboxAttrArchive:
			return "archive"
		case imap.MailboxAttrAll:
			return "all"
		case imap.MailboxAttrFlagged:
			return "flagged"
		}
	}
	return ""
}

func roleByName(d *imap.ListData) string {
	name := strings.ToLower(leaf(d.Mailbox, d.Delim))
	// Only top-level or INBOX children by name, so "Projects/Sent" stays a
	// plain folder.
	parent := parentPath(d.Mailbox, d.Delim)
	if parent != "" && !strings.EqualFold(parent, "INBOX") && !strings.EqualFold(parent, "[Gmail]") && !strings.EqualFold(parent, "[Google Mail]") {
		return ""
	}
	for role, names := range roleNames {
		for _, n := range names {
			if name == n {
				return role
			}
		}
	}
	return ""
}

func leaf(path string, delim rune) string {
	if delim == 0 {
		return path
	}
	if i := strings.LastIndex(path, string(delim)); i >= 0 {
		return path[i+utf8.RuneLen(delim):]
	}
	return path
}

func parentPath(path string, delim rune) string {
	if delim == 0 {
		return ""
	}
	if i := strings.LastIndex(path, string(delim)); i >= 0 {
		return path[:i]
	}
	return ""
}

// buildTree turns LIST results into the sidebar tree: the special folders
// first in a fixed order (lifted out of containers such as [Gmail]), then
// the others, nested.
func buildTree(list []*imap.ListData, status map[string]*imap.StatusData) []*Folder {
	roles := map[string]string{}
	used := map[string]bool{}
	// One folder per role: SPECIAL-USE attributes win over names.
	for _, by := range []func(*imap.ListData) string{roleByAttr, roleByName} {
		for _, d := range list {
			if hasAttr(d, imap.MailboxAttrNoSelect) || hasAttr(d, imap.MailboxAttrNonExistent) || roles[d.Mailbox] != "" {
				continue
			}
			r := by(d)
			if r == "" || used[r] {
				continue
			}
			used[r] = true
			roles[d.Mailbox] = r
		}
	}
	// Gmail's All Mail is where archived mail goes.
	if !used["archive"] {
		for p, r := range roles {
			if r == "all" {
				roles[p] = "archive"
			}
		}
	}
	nodes := map[string]*Folder{}
	var top, special []*Folder
	byPath := map[string]*imap.ListData{}
	for _, d := range list {
		byPath[d.Mailbox] = d
	}
	paths := make([]string, 0, len(list))
	for _, d := range list {
		if hasAttr(d, imap.MailboxAttrNonExistent) {
			continue
		}
		paths = append(paths, d.Mailbox)
	}
	// Alphabetical, with provider containers such as [Gmail] last.
	sort.Slice(paths, func(i, j int) bool {
		bi, bj := strings.HasPrefix(paths[i], "["), strings.HasPrefix(paths[j], "[")
		if bi != bj {
			return bj
		}
		return strings.ToLower(paths[i]) < strings.ToLower(paths[j])
	})
	for _, p := range paths {
		d := byPath[p]
		f := &Folder{Path: p, Name: leaf(p, d.Delim), Role: roles[p], NoSelect: hasAttr(d, imap.MailboxAttrNoSelect)}
		if f.Role == "inbox" {
			f.Name = "Inbox"
		}
		if st := status[p]; st != nil {
			if st.NumUnseen != nil {
				f.Unread = *st.NumUnseen
			}
			if st.NumMessages != nil {
				f.Total = *st.NumMessages
			}
		}
		nodes[p] = f
	}
	for _, p := range paths {
		f := nodes[p]
		d := byPath[p]
		if roleOrder[f.Role] > 0 {
			special = append(special, f)
			continue
		}
		parent := parentPath(p, d.Delim)
		if pn, ok := nodes[parent]; ok && parent != "" {
			pn.Children = append(pn.Children, f)
			continue
		}
		top = append(top, f)
	}
	sort.SliceStable(special, func(i, j int) bool { return roleOrder[special[i].Role] < roleOrder[special[j].Role] })
	// Drop empty containers (like [Gmail] once its folders moved up).
	var prune func([]*Folder) []*Folder
	prune = func(in []*Folder) []*Folder {
		out := in[:0]
		for _, f := range in {
			f.Children = prune(f.Children)
			if f.NoSelect && len(f.Children) == 0 {
				continue
			}
			out = append(out, f)
		}
		return out
	}
	return append(special, prune(top)...)
}

func hasAttr(d *imap.ListData, a imap.MailboxAttr) bool {
	for _, x := range d.Attrs {
		if strings.EqualFold(string(x), string(a)) {
			return true
		}
	}
	return false
}

const maxFolders = 500

// folders lists an account's folders with unread counts.
func (a *app) folders(ctx context.Context, acct *Account) ([]*Folder, error) {
	var tree []*Folder
	err := a.pool.with(ctx, acct, func(ic *imapConn) error {
		caps := ic.c.Caps()
		opts := &imap.ListOptions{}
		if caps.Has(imap.CapSpecialUse) {
			opts.ReturnSpecialUse = true
		}
		listStatus := caps.Has(imap.CapListStatus) || caps.Has(imap.CapIMAP4rev2)
		statusOpts := &imap.StatusOptions{NumMessages: true, NumUnseen: true}
		if listStatus {
			opts.ReturnStatus = statusOpts
		}
		list, err := ic.c.List("", "*", opts).Collect()
		if err != nil {
			return err
		}
		if len(list) > maxFolders {
			list = list[:maxFolders]
		}
		status := map[string]*imap.StatusData{}
		for _, d := range list {
			if d.Status != nil {
				status[d.Mailbox] = d.Status
			}
		}
		if !listStatus {
			n := 0
			for _, d := range list {
				if hasAttr(d, imap.MailboxAttrNoSelect) || hasAttr(d, imap.MailboxAttrNonExistent) {
					continue
				}
				if n++; n > 80 {
					break
				}
				if st, err := ic.c.Status(d.Mailbox, statusOpts).Wait(); err == nil {
					status[d.Mailbox] = st
				}
			}
		}
		tree = buildTree(list, status)
		return nil
	})
	if err != nil {
		return nil, friendly(acct.IMAP.Host, err)
	}
	a.rememberRoles(acct.ID, tree)
	return tree, nil
}

// roleCache remembers each account's special folders, so actions such as
// Archive know where to go without listing again.
type roleCache struct {
	mu sync.Mutex
	m  map[string]map[string]string // account -> role -> path
}

func (a *app) rememberRoles(acct string, tree []*Folder) {
	m := map[string]string{}
	var walk func([]*Folder)
	walk = func(fs []*Folder) {
		for _, f := range fs {
			if f.Role != "" {
				if _, ok := m[f.Role]; !ok {
					m[f.Role] = f.Path
				}
			}
			walk(f.Children)
		}
	}
	walk(tree)
	a.roles.mu.Lock()
	if a.roles.m == nil {
		a.roles.m = map[string]map[string]string{}
	}
	a.roles.m[acct] = m
	a.roles.mu.Unlock()
}

// rolePath finds the folder for a role, listing folders if needed. It
// returns "" when the account has none.
func (a *app) rolePath(ctx context.Context, acct *Account, role string) (string, error) {
	a.roles.mu.Lock()
	m, ok := a.roles.m[acct.ID]
	a.roles.mu.Unlock()
	if !ok {
		if _, err := a.folders(ctx, acct); err != nil {
			return "", err
		}
		a.roles.mu.Lock()
		m = a.roles.m[acct.ID]
		a.roles.mu.Unlock()
	}
	return m[role], nil
}

// ensureRole returns the folder for a role, creating it under its usual
// name when the account has none.
func (a *app) ensureRole(ctx context.Context, acct *Account, role string) (string, error) {
	p, err := a.rolePath(ctx, acct, role)
	if err != nil || p != "" {
		return p, err
	}
	name := map[string]string{"archive": "Archive", "drafts": "Drafts", "sent": "Sent", "trash": "Trash", "junk": "Junk"}[role]
	err = a.pool.with(ctx, acct, func(ic *imapConn) error {
		opts := &imap.CreateOptions{}
		if ic.c.Caps().Has(imap.CapCreateSpecialUse) {
			opts.SpecialUse = []imap.MailboxAttr{imap.MailboxAttr("\\" + name)}
		}
		if err := ic.c.Create(name, opts).Wait(); err != nil {
			var ie *imap.Error
			if !errors.As(err, &ie) || ie.Code != imap.ResponseCodeAlreadyExists {
				return err
			}
		}
		_ = ic.c.Subscribe(name).Wait()
		return nil
	})
	if err != nil {
		return "", friendly(acct.IMAP.Host, err)
	}
	a.roles.mu.Lock()
	if a.roles.m[acct.ID] == nil {
		a.roles.m[acct.ID] = map[string]string{}
	}
	a.roles.m[acct.ID][role] = name
	a.roles.mu.Unlock()
	return name, nil
}

// ---- message lists ---------------------------------------------------------

// Addr is a name and address.
type Addr struct {
	Name string `json:"n,omitempty"`
	Addr string `json:"a"`
}

// Summary is one row of the message list.
type Summary struct {
	UID       uint32    `json:"uid"`
	Folder    string    `json:"folder,omitempty"` // account-wide search only
	From      Addr      `json:"from"`
	To        []Addr    `json:"to,omitempty"`
	Subject   string    `json:"subject"`
	Preview   string    `json:"preview"`
	Date      time.Time `json:"date"`
	Seen      bool      `json:"seen"`
	Flagged   bool      `json:"flagged"`
	Answered  bool      `json:"answered,omitempty"`
	Forwarded bool      `json:"forwarded,omitempty"`
	Attach    bool      `json:"attach,omitempty"`
	Size      int64     `json:"size"`
}

// Page is a slice of a folder, newest first.
type Page struct {
	Total       int       `json:"total"`
	UIDValidity uint32    `json:"uidValidity"`
	Items       []Summary `json:"items"`
	Cached      bool      `json:"cached,omitempty"`
}

const pageSize = 50

func addrs(list []imap.Address) []Addr {
	out := make([]Addr, 0, len(list))
	for _, a := range list {
		if a.IsGroupStart() || a.IsGroupEnd() {
			continue
		}
		out = append(out, Addr{Name: a.Name, Addr: a.Addr()})
	}
	return out
}

func summaryFetchOptions() *imap.FetchOptions {
	return &imap.FetchOptions{UID: true, Flags: true, Envelope: true, InternalDate: true, RFC822Size: true, BodyStructure: &imap.FetchItemBodyStructure{Extended: true}}
}

// listPage fetches one page of a folder by sequence numbers, newest first.
func (a *app) listPage(ctx context.Context, acct *Account, folder string, offset, limit int) (*Page, error) {
	if limit <= 0 || limit > 100 {
		limit = pageSize
	}
	if offset < 0 {
		offset = 0
	}
	page := &Page{Items: []Summary{}}
	err := a.pool.with(ctx, acct, func(ic *imapConn) error {
		n, v, err := ic.selectBox(folder)
		if err != nil {
			return err
		}
		page.Total, page.UIDValidity = int(n), v
		hi := int(n) - offset
		if hi < 1 {
			return nil
		}
		lo := hi - limit + 1
		if lo < 1 {
			lo = 1
		}
		var set imap.SeqSet
		set.AddRange(uint32(lo), uint32(hi))
		page.Items, err = fetchSummaries(ic, set)
		return err
	})
	if err != nil {
		return nil, friendly(acct.IMAP.Host, err)
	}
	return page, nil
}

// fetchSummaries fetches list rows and their previews.
func fetchSummaries(ic *imapConn, set imap.NumSet) ([]Summary, error) {
	msgs, err := ic.c.Fetch(set, summaryFetchOptions()).Collect()
	if err != nil {
		return nil, err
	}
	sort.Slice(msgs, func(i, j int) bool {
		if msgs[i].SeqNum != msgs[j].SeqNum {
			return msgs[i].SeqNum > msgs[j].SeqNum
		}
		return msgs[i].UID > msgs[j].UID
	})
	out := make([]Summary, 0, len(msgs))
	// Group the preview fetches by section so one FETCH serves many rows.
	type want struct {
		idx  int
		part *imap.BodyStructureSinglePart
	}
	groups := map[string][]want{}
	sections := map[string][]int{}
	for _, m := range msgs {
		s := Summary{UID: uint32(m.UID), Date: m.InternalDate, Size: m.RFC822Size}
		if env := m.Envelope; env != nil {
			s.Subject = env.Subject
			if f := addrs(env.From); len(f) > 0 {
				s.From = f[0]
			}
			s.To = addrs(env.To)
			if len(s.To) > 3 {
				s.To = s.To[:3]
			}
			if !env.Date.IsZero() {
				s.Date = env.Date
			}
		}
		for _, f := range m.Flags {
			switch f {
			case imap.FlagSeen:
				s.Seen = true
			case imap.FlagFlagged:
				s.Flagged = true
			case imap.FlagAnswered:
				s.Answered = true
			case "$Forwarded":
				s.Forwarded = true
			}
		}
		if m.BodyStructure != nil {
			s.Attach = hasAttachment(m.BodyStructure)
			if path, part := previewPart(m.BodyStructure); part != nil {
				key := sectionKey(path)
				groups[key] = append(groups[key], want{idx: len(out), part: part})
				sections[key] = path
			}
		}
		out = append(out, s)
	}
	for key, ws := range groups {
		var uids imap.UIDSet
		byUID := map[imap.UID]want{}
		for _, w := range ws {
			uid := imap.UID(out[w.idx].UID)
			uids.AddNum(uid)
			byUID[uid] = w
		}
		sec := &imap.FetchItemBodySection{Part: sections[key], Peek: true, Partial: &imap.SectionPartial{Offset: 0, Size: 1200}}
		if len(sec.Part) == 0 {
			sec.Specifier = imap.PartSpecifierText
		}
		res, err := ic.c.Fetch(uids, &imap.FetchOptions{UID: true, BodySection: []*imap.FetchItemBodySection{sec}}).Collect()
		if err != nil {
			return nil, err
		}
		for _, r := range res {
			w, ok := byUID[r.UID]
			if !ok {
				continue
			}
			for _, b := range r.BodySection {
				out[w.idx].Preview = previewText(b.Bytes, w.part)
			}
		}
	}
	return out, nil
}

func sectionKey(path []int) string {
	var b strings.Builder
	for i, p := range path {
		if i > 0 {
			b.WriteByte('.')
		}
		b.WriteString(itoa(p))
	}
	return b.String()
}

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	var b [20]byte
	i := len(b)
	neg := n < 0
	if neg {
		n = -n
	}
	for n > 0 {
		i--
		b[i] = byte('0' + n%10)
		n /= 10
	}
	if neg {
		i--
		b[i] = '-'
	}
	return string(b[i:])
}

// previewPart picks the part whose start makes the list preview.
func previewPart(bs imap.BodyStructure) ([]int, *imap.BodyStructureSinglePart) {
	var plain, htmlP *imap.BodyStructureSinglePart
	var plainPath, htmlPath []int
	bs.Walk(func(path []int, part imap.BodyStructure) bool {
		sp, ok := part.(*imap.BodyStructureSinglePart)
		if !ok {
			// Do not look into attached messages.
			return true
		}
		if isAttachmentPart(sp) {
			return false
		}
		switch sp.MediaType() {
		case "text/plain":
			if plain == nil {
				plain, plainPath = sp, append([]int(nil), path...)
			}
		case "text/html":
			if htmlP == nil {
				htmlP, htmlPath = sp, append([]int(nil), path...)
			}
		}
		return sp.MediaType() != "message/rfc822"
	})
	if plain != nil {
		return singlePath(bs, plainPath), plain
	}
	if htmlP != nil {
		return singlePath(bs, htmlPath), htmlP
	}
	return nil, nil
}

// singlePath: a message that is one part has its text at section "1"
// (RFC 3501); BODY[1] works for it on every server, BODY[TEXT] too.
func singlePath(bs imap.BodyStructure, path []int) []int {
	if _, ok := bs.(*imap.BodyStructureSinglePart); ok {
		return []int{1}
	}
	return path
}

func isAttachmentPart(sp *imap.BodyStructureSinglePart) bool {
	if d := sp.Disposition(); d != nil && strings.EqualFold(d.Value, "attachment") {
		return true
	}
	mt := sp.MediaType()
	if strings.HasPrefix(mt, "text/") || strings.HasPrefix(mt, "multipart/") {
		return sp.Filename() != "" && (sp.Disposition() == nil || !strings.EqualFold(sp.Disposition().Value, "inline"))
	}
	if sp.ID != "" && strings.HasPrefix(mt, "image/") {
		return false // inline picture referenced from the HTML
	}
	return mt != "message/delivery-status"
}

func hasAttachment(bs imap.BodyStructure) bool {
	found := false
	bs.Walk(func(path []int, part imap.BodyStructure) bool {
		if sp, ok := part.(*imap.BodyStructureSinglePart); ok && isAttachmentPart(sp) {
			if d := sp.Disposition(); (d != nil && strings.EqualFold(d.Value, "attachment")) || sp.Filename() != "" || sp.MediaType() == "message/rfc822" {
				found = true
			}
			return false
		}
		return !found
	})
	return found
}

// decodePart undoes the transfer encoding and charset of a (possibly cut
// short) body section.
func decodePart(raw []byte, encoding, cs string) string {
	var r io.Reader = bytes.NewReader(raw)
	switch strings.ToLower(encoding) {
	case "base64":
		clean := make([]byte, 0, len(raw))
		for _, c := range raw {
			if c != '\r' && c != '\n' && c != ' ' && c != '\t' {
				clean = append(clean, c)
			}
		}
		clean = clean[:len(clean)/4*4]
		dec, _ := io.ReadAll(base64.NewDecoder(base64.StdEncoding, bytes.NewReader(clean)))
		r = bytes.NewReader(dec)
	case "quoted-printable":
		var buf bytes.Buffer
		_, _ = io.Copy(&buf, quotedprintable.NewReader(bytes.NewReader(raw)))
		r = &buf
	}
	if cs != "" && !strings.EqualFold(cs, "utf-8") && !strings.EqualFold(cs, "us-ascii") {
		if cr, err := charset.Reader(cs, r); err == nil {
			r = cr
		}
	}
	out, _ := io.ReadAll(r)
	return strings.ToValidUTF8(string(out), "�")
}

func previewText(raw []byte, part *imap.BodyStructureSinglePart) string {
	text := decodePart(raw, part.Encoding, part.Params["charset"])
	if part.MediaType() == "text/html" {
		text = htmlToText(text, 400)
	}
	return collapse(stripQuoted(text), 180)
}

// stripQuoted drops quoted lines ("> ...") from a preview.
func stripQuoted(s string) string {
	lines := strings.Split(s, "\n")
	out := lines[:0]
	for _, l := range lines {
		if strings.HasPrefix(strings.TrimSpace(l), ">") {
			continue
		}
		out = append(out, l)
	}
	return strings.Join(out, " ")
}

func collapse(s string, max int) string {
	s = strings.Join(strings.Fields(s), " ")
	if utf8.RuneCountInString(s) > max {
		r := []rune(s)
		s = strings.TrimSpace(string(r[:max])) + "…"
	}
	return s
}

// htmlToText extracts readable text from HTML (for previews and the plain
// part of outgoing mail), up to max runes (0: no limit).
func htmlToText(s string, max int) string {
	z := html.NewTokenizer(strings.NewReader(s))
	var b strings.Builder
	skip := 0
	listDepth := 0
	pendingSpace := false
	for {
		tt := z.Next()
		switch tt {
		case html.ErrorToken:
			return strings.TrimSpace(squeezeBlank(b.String()))
		case html.TextToken:
			if skip == 0 {
				raw := string(z.Text())
				t := strings.Join(strings.Fields(raw), " ")
				lead := raw != "" && strings.ContainsRune(" \n\t\r", rune(raw[0]))
				if t == "" {
					pendingSpace = pendingSpace || lead
					break
				}
				if (pendingSpace || lead) && b.Len() > 0 && !strings.HasSuffix(b.String(), "\n") && !strings.HasSuffix(b.String(), " ") {
					b.WriteByte(' ')
				}
				b.WriteString(t)
				pendingSpace = strings.ContainsRune(" \n\t\r", rune(raw[len(raw)-1]))
			}
		case html.StartTagToken, html.SelfClosingTagToken, html.EndTagToken:
			name, _ := z.TagName()
			tag := string(name)
			switch tag {
			case "script", "style", "head", "title", "noscript", "template":
				if tt == html.StartTagToken {
					skip++
				} else if tt == html.EndTagToken && skip > 0 {
					skip--
				}
			case "br":
				b.WriteString("\n")
				pendingSpace = false
			case "p", "div", "tr", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "table", "pre":
				if !strings.HasSuffix(b.String(), "\n") && b.Len() > 0 {
					b.WriteString("\n")
				}
				if tt == html.EndTagToken && (tag == "p" || strings.HasPrefix(tag, "h")) {
					b.WriteString("\n")
				}
			case "ul", "ol":
				if tt == html.StartTagToken {
					listDepth++
				} else if tt == html.EndTagToken && listDepth > 0 {
					listDepth--
				}
			case "li":
				if tt == html.StartTagToken {
					if !strings.HasSuffix(b.String(), "\n") && b.Len() > 0 {
						b.WriteString("\n")
					}
					b.WriteString(strings.Repeat("  ", max0(listDepth-1)) + "• ")
				}
			case "td", "th":
				if tt == html.StartTagToken {
					b.WriteString(" ")
				}
			}
		}
		if max > 0 && b.Len() > max*4 {
			return strings.TrimSpace(squeezeBlank(b.String()))
		}
	}
}

func max0(n int) int {
	if n < 0 {
		return 0
	}
	return n
}

func squeezeBlank(s string) string {
	lines := strings.Split(s, "\n")
	out := make([]string, 0, len(lines))
	blank := 0
	for _, l := range lines {
		l = strings.TrimRight(l, " \t")
		if strings.TrimSpace(l) == "" {
			blank++
			if blank > 1 {
				continue
			}
			l = ""
		} else {
			blank = 0
		}
		out = append(out, l)
	}
	return strings.Join(out, "\n")
}

// search runs an IMAP SEARCH on the server in one folder.
func (a *app) search(ctx context.Context, acct *Account, folder, q string, offset int) (*Page, error) {
	q = strings.TrimSpace(q)
	page := &Page{Items: []Summary{}}
	err := a.pool.with(ctx, acct, func(ic *imapConn) error {
		_, v, err := ic.selectBox(folder)
		if err != nil {
			return err
		}
		page.UIDValidity = v
		crit := &imap.SearchCriteria{}
		for _, w := range strings.Fields(q) {
			if len(crit.Text) >= 8 {
				break
			}
			crit.Text = append(crit.Text, w)
		}
		data, err := ic.c.UIDSearch(crit, nil).Wait()
		if err != nil {
			return err
		}
		uids := data.AllUIDs()
		sort.Slice(uids, func(i, j int) bool { return uids[i] > uids[j] })
		if len(uids) > 2000 {
			uids = uids[:2000]
		}
		page.Total = len(uids)
		if offset >= len(uids) {
			return nil
		}
		end := offset + pageSize
		if end > len(uids) {
			end = len(uids)
		}
		var set imap.UIDSet
		for _, u := range uids[offset:end] {
			set.AddNum(u)
		}
		items, err := fetchSummaries(ic, set)
		if err != nil {
			return err
		}
		sort.Slice(items, func(i, j int) bool { return items[i].UID > items[j].UID })
		page.Items = items
		return nil
	})
	if err != nil {
		return nil, friendly(acct.IMAP.Host, err)
	}
	return page, nil
}

// searchAccount searches every folder of one account (never several
// accounts) and returns the newest matches.
func (a *app) searchAccount(ctx context.Context, acct *Account, q string) (*Page, error) {
	tree, err := a.folders(ctx, acct)
	if err != nil {
		return nil, err
	}
	var paths []string
	var walk func([]*Folder)
	walk = func(fs []*Folder) {
		for _, f := range fs {
			if !f.NoSelect && f.Role != "all" && len(paths) < 40 {
				paths = append(paths, f.Path)
			}
			walk(f.Children)
		}
	}
	walk(tree)
	page := &Page{Items: []Summary{}}
	for _, p := range paths {
		res, err := a.search(ctx, acct, p, q, 0)
		if err != nil {
			continue
		}
		page.Total += res.Total
		for _, it := range res.Items {
			it.Folder = p
			page.Items = append(page.Items, it)
		}
	}
	sort.Slice(page.Items, func(i, j int) bool { return page.Items[i].Date.After(page.Items[j].Date) })
	if len(page.Items) > 100 {
		page.Items = page.Items[:100]
	}
	if page.Total > len(page.Items) {
		page.Total = len(page.Items) // only the newest are listed
	}
	return page, nil
}

// FolderState is what a refresh reports for one folder.
type FolderState struct {
	Path    string `json:"path"`
	Total   uint32 `json:"total"`
	Unread  uint32 `json:"unread"`
	UIDNext uint32 `json:"uidNext"`
}

// states asks the server for the counts of a few folders (the open one and
// the inbox): the page calls it every minute or so while it is visible.
func (a *app) states(ctx context.Context, acct *Account, paths []string) ([]FolderState, error) {
	var out []FolderState
	err := a.pool.with(ctx, acct, func(ic *imapConn) error {
		for _, p := range paths {
			st, err := ic.c.Status(p, &imap.StatusOptions{NumMessages: true, NumUnseen: true, UIDNext: true}).Wait()
			if err != nil {
				var ie *imap.Error
				if errors.As(err, &ie) {
					continue // folder gone
				}
				return err
			}
			fs := FolderState{Path: p, UIDNext: uint32(st.UIDNext)}
			if st.NumMessages != nil {
				fs.Total = *st.NumMessages
			}
			if st.NumUnseen != nil {
				fs.Unread = *st.NumUnseen
			}
			out = append(out, fs)
		}
		return nil
	})
	if err != nil {
		return nil, friendly(acct.IMAP.Host, err)
	}
	return out, nil
}

// ---- actions ---------------------------------------------------------------

func uidSet(uids []uint32) imap.UIDSet {
	var s imap.UIDSet
	for _, u := range uids {
		if u > 0 {
			s.AddNum(imap.UID(u))
		}
	}
	return s
}

// setFlags adds and removes flags on messages.
func (a *app) setFlags(ctx context.Context, acct *Account, folder string, uids []uint32, add, del []imap.Flag) error {
	err := a.pool.with(ctx, acct, func(ic *imapConn) error {
		if _, _, err := ic.selectBox(folder); err != nil {
			return err
		}
		set := uidSet(uids)
		if len(add) > 0 {
			if err := ic.c.Store(set, &imap.StoreFlags{Op: imap.StoreFlagsAdd, Silent: true, Flags: add}, nil).Close(); err != nil {
				return err
			}
		}
		if len(del) > 0 {
			if err := ic.c.Store(set, &imap.StoreFlags{Op: imap.StoreFlagsDel, Silent: true, Flags: del}, nil).Close(); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return friendly(acct.IMAP.Host, err)
	}
	return nil
}

// setFlagsAll changes flags on every message of a folder.
func (a *app) setFlagsAll(ctx context.Context, acct *Account, folder string, add, del []imap.Flag) error {
	err := a.pool.with(ctx, acct, func(ic *imapConn) error {
		n, _, err := ic.selectBox(folder)
		if err != nil || n == 0 {
			return err
		}
		var set imap.SeqSet
		set.AddRange(1, n)
		if len(add) > 0 {
			if err := ic.c.Store(set, &imap.StoreFlags{Op: imap.StoreFlagsAdd, Silent: true, Flags: add}, nil).Close(); err != nil {
				return err
			}
		}
		if len(del) > 0 {
			return ic.c.Store(set, &imap.StoreFlags{Op: imap.StoreFlagsDel, Silent: true, Flags: del}, nil).Close()
		}
		return nil
	})
	if err != nil {
		return friendly(acct.IMAP.Host, err)
	}
	return nil
}

// move moves messages to another folder.
func (a *app) move(ctx context.Context, acct *Account, folder string, uids []uint32, to string) error {
	if folder == to {
		return nil
	}
	err := a.pool.with(ctx, acct, func(ic *imapConn) error {
		if _, _, err := ic.selectBox(folder); err != nil {
			return err
		}
		_, err := ic.c.Move(uidSet(uids), to).Wait()
		return err
	})
	if err != nil {
		return friendly(acct.IMAP.Host, err)
	}
	return nil
}

// expunge deletes messages for good.
func (a *app) expunge(ctx context.Context, acct *Account, folder string, uids []uint32) error {
	err := a.pool.with(ctx, acct, func(ic *imapConn) error {
		if _, _, err := ic.selectBox(folder); err != nil {
			return err
		}
		set := uidSet(uids)
		if err := ic.c.Store(set, &imap.StoreFlags{Op: imap.StoreFlagsAdd, Silent: true, Flags: []imap.Flag{imap.FlagDeleted}}, nil).Close(); err != nil {
			return err
		}
		if ic.c.Caps().Has(imap.CapUIDPlus) || ic.c.Caps().Has(imap.CapIMAP4rev2) {
			return ic.c.UIDExpunge(set).Close()
		}
		return ic.c.Expunge().Close()
	})
	if err != nil {
		return friendly(acct.IMAP.Host, err)
	}
	return nil
}

// ---- header cache ----------------------------------------------------------

// The newest rows of recently opened folders are kept on the device so a
// folder shows at once while the server is asked. Small and capped.
const (
	cacheRows  = 50
	cacheFiles = 40
)

type cacheFile struct {
	Format int    `json:"format"`
	Folder string `json:"folder"`
	Page   *Page  `json:"page"`
}

func (a *app) cachePath(acct, folder string) string {
	sum := sha256.Sum256([]byte(folder))
	return filepath.Join(a.store.acctDir(acct), "cache", hex.EncodeToString(sum[:10])+".json")
}

func (a *app) readCache(acct, folder string) *Page {
	raw, err := os.ReadFile(a.cachePath(acct, folder))
	if err != nil {
		return nil
	}
	var f cacheFile
	if json.Unmarshal(raw, &f) != nil || f.Folder != folder || f.Page == nil {
		return nil
	}
	f.Page.Cached = true
	return f.Page
}

func (a *app) writeCache(acct, folder string, p *Page) {
	c := *p
	if len(c.Items) > cacheRows {
		c.Items = c.Items[:cacheRows]
	}
	raw, err := json.Marshal(cacheFile{Format: dataFormat, Folder: folder, Page: &c})
	if err != nil {
		return
	}
	path := a.cachePath(acct, folder)
	if old, err := os.ReadFile(path); err == nil && bytes.Equal(old, raw) {
		return // unchanged: spare the SD card
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return
	}
	if atomicWrite(path, raw) != nil {
		return
	}
	entries, err := os.ReadDir(filepath.Dir(path))
	if err != nil || len(entries) <= cacheFiles {
		return
	}
	type fi struct {
		name string
		t    time.Time
	}
	var files []fi
	for _, e := range entries {
		if info, err := e.Info(); err == nil {
			files = append(files, fi{e.Name(), info.ModTime()})
		}
	}
	sort.Slice(files, func(i, j int) bool { return files[i].t.After(files[j].t) })
	for _, f := range files[cacheFiles:] {
		_ = os.Remove(filepath.Join(filepath.Dir(path), f.name))
	}
}

func (a *app) dropCache(acct, folder string) {
	_ = os.Remove(a.cachePath(acct, folder))
}
