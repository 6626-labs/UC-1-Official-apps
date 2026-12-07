package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"io"
	"mime"
	"mime/quotedprintable"
	"net/textproto"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/emersion/go-imap/v2"
	"github.com/emersion/go-imap/v2/imapclient"
	"github.com/emersion/go-message/charset"
)

// partInfo describes one leaf of a message's MIME tree, numbered like IMAP
// sections (1, 1.2, ...), whether it comes from the server or a file.
type partInfo struct {
	Path     []int
	Type     string // lower-case media type
	Charset  string
	Encoding string
	Disp     string // attachment, inline or ""
	Name     string
	CID      string
	Size     int64 // encoded size
}

func (p partInfo) section() string { return sectionKey(p.Path) }

func (p partInfo) isAttachment() bool {
	if p.Disp == "attachment" {
		return true
	}
	if strings.HasPrefix(p.Type, "text/") {
		return p.Name != "" && p.Disp != "inline"
	}
	if p.CID != "" && strings.HasPrefix(p.Type, "image/") {
		return false
	}
	return true
}

// partsFromBS lists the leaves of an IMAP BODYSTRUCTURE. Attached messages
// are leaves: they are offered as .eml files.
func partsFromBS(bs imap.BodyStructure) []partInfo {
	var out []partInfo
	_, single := bs.(*imap.BodyStructureSinglePart)
	bs.Walk(func(path []int, part imap.BodyStructure) bool {
		sp, ok := part.(*imap.BodyStructureSinglePart)
		if !ok {
			return true
		}
		p := partInfo{Path: append([]int(nil), path...), Type: sp.MediaType(), Charset: sp.Params["charset"],
			Encoding: strings.ToLower(sp.Encoding), Name: decodeWord(sp.Filename()), CID: strings.Trim(sp.ID, "<> "), Size: int64(sp.Size)}
		if single {
			p.Path = []int{1}
		}
		if d := sp.Disposition(); d != nil {
			p.Disp = strings.ToLower(d.Value)
		}
		if p.Type == "message/rfc822" && p.Name == "" {
			p.Name = "Attached message.eml"
			if sp.MessageRFC822 != nil && sp.MessageRFC822.Envelope != nil && sp.MessageRFC822.Envelope.Subject != "" {
				p.Name = safeFileName(sp.MessageRFC822.Envelope.Subject) + ".eml"
			}
		}
		out = append(out, p)
		if len(out) > 300 {
			return false
		}
		return false
	})
	return out
}

var wordDecoder = &mime.WordDecoder{CharsetReader: charset.Reader}

func decodeWord(s string) string {
	if d, err := wordDecoder.DecodeHeader(s); err == nil {
		return d
	}
	return s
}

func safeFileName(s string) string {
	s = strings.Map(func(r rune) rune {
		if r < 0x20 || strings.ContainsRune(`/\:*?"<>|`, r) {
			return '_'
		}
		return r
	}, strings.TrimSpace(s))
	if s == "" {
		s = "message"
	}
	return clip(s, 120)
}

// Attachment is listed under a message.
type Attachment struct {
	Part   string `json:"part"`
	Name   string `json:"name"`
	Type   string `json:"type"`
	Size   int64  `json:"size"`
	Inline bool   `json:"inline,omitempty"`
}

// MessageView is what the reading pane shows above the body.
type MessageView struct {
	UID         uint32       `json:"uid"`
	Folder      string       `json:"folder"`
	Subject     string       `json:"subject"`
	From        []Addr       `json:"from"`
	To          []Addr       `json:"to"`
	Cc          []Addr       `json:"cc"`
	Bcc         []Addr       `json:"bcc,omitempty"`
	ReplyTo     []Addr       `json:"replyTo,omitempty"`
	Date        time.Time    `json:"date"`
	MessageID   string       `json:"messageId,omitempty"`
	References  []string     `json:"references,omitempty"`
	Seen        bool         `json:"seen"`
	Flagged     bool         `json:"flagged"`
	Answered    bool         `json:"answered"`
	HasHTML     bool         `json:"hasHtml"`
	HasText     bool         `json:"hasText"`
	Attachments []Attachment `json:"attachments"`
	Size        int64        `json:"size"`
	Truncated   bool         `json:"truncated,omitempty"`
	Remote      bool         `json:"remote"` // has remote images
}

// msgSource reads parts of one message, from the server or from a file.
type msgSource interface {
	read(ctx context.Context, p partInfo, limit int64, fn func(io.Reader) error) error
}

// loaded is a message with its text bodies decoded, kept briefly so the
// reading frame does not fetch the message a second time.
type loaded struct {
	key   string
	view  MessageView
	html  string
	text  string
	parts []partInfo
	src   msgSource
	size  int
}

const (
	maxTextPart  = 2 << 20 // per text part
	maxInlineImg = 3 << 20 // per inline picture
	maxInlineAll = 8 << 20 // all inline pictures of a message
)

// fill reads the text parts of a message and lists its attachments.
func fill(ctx context.Context, l *loaded) error {
	var htmls, texts []string
	l.view.Attachments = []Attachment{}
	for _, p := range l.parts {
		if p.isAttachment() {
			l.view.Attachments = append(l.view.Attachments, Attachment{Part: p.section(), Name: nameOr(p), Type: p.Type, Size: decodedSize(p)})
			continue
		}
		if p.Type != "text/plain" && p.Type != "text/html" {
			if strings.HasPrefix(p.Type, "image/") {
				l.view.Attachments = append(l.view.Attachments, Attachment{Part: p.section(), Name: nameOr(p), Type: p.Type, Size: decodedSize(p), Inline: true})
			}
			continue
		}
		if len(htmls)+len(texts) >= 8 {
			continue
		}
		var buf bytes.Buffer
		err := l.src.read(ctx, p, maxTextPart, func(r io.Reader) error {
			_, err := io.Copy(&buf, io.LimitReader(r, maxTextPart+1))
			return err
		})
		if err != nil {
			return err
		}
		if buf.Len() > maxTextPart {
			buf.Truncate(maxTextPart)
			l.view.Truncated = true
		}
		s := toUTF8(buf.Bytes(), p.Charset)
		if p.Type == "text/html" {
			htmls = append(htmls, s)
		} else {
			texts = append(texts, s)
		}
	}
	l.html = strings.Join(htmls, "\n")
	l.text = strings.Join(texts, "\n\n")
	l.view.HasHTML, l.view.HasText = l.html != "", l.text != ""
	if l.html != "" {
		l.view.Remote = sanitizeHTML(l.html, sanitizeOpts{}).Blocked > 0
	}
	l.size = len(l.html) + len(l.text)
	return nil
}

func nameOr(p partInfo) string {
	if p.Name != "" {
		return p.Name
	}
	ext := map[string]string{"image/png": ".png", "image/jpeg": ".jpg", "image/gif": ".gif", "application/pdf": ".pdf", "text/calendar": ".ics", "text/plain": ".txt", "text/html": ".html", "message/rfc822": ".eml"}[p.Type]
	if ext == "" {
		ext = ".bin"
	}
	return "Part " + p.section() + ext
}

func decodedSize(p partInfo) int64 {
	if p.Encoding == "base64" {
		return p.Size * 3 / 4
	}
	return p.Size
}

func toUTF8(b []byte, cs string) string {
	if cs != "" && !strings.EqualFold(cs, "utf-8") && !strings.EqualFold(cs, "us-ascii") && !strings.EqualFold(cs, "utf8") {
		if r, err := charset.Reader(cs, bytes.NewReader(b)); err == nil {
			if out, err := io.ReadAll(r); err == nil {
				b = out
			}
		}
	}
	return strings.ToValidUTF8(string(b), "�")
}

// transferDecoder undoes a Content-Transfer-Encoding while streaming.
func transferDecoder(r io.Reader, enc string) io.Reader {
	switch strings.ToLower(enc) {
	case "base64":
		return base64.NewDecoder(base64.StdEncoding, &b64Clean{r: bufio.NewReader(r)})
	case "quoted-printable":
		return quotedprintable.NewReader(r)
	}
	return r
}

// b64Clean drops characters that are not part of base64 (some senders add
// spaces), which the standard decoder would refuse.
type b64Clean struct{ r *bufio.Reader }

func (c *b64Clean) Read(p []byte) (int, error) {
	n := 0
	for n < len(p) {
		b, err := c.r.ReadByte()
		if err != nil {
			if n > 0 {
				return n, nil
			}
			return 0, err
		}
		if b >= 'A' && b <= 'Z' || b >= 'a' && b <= 'z' || b >= '0' && b <= '9' || b == '+' || b == '/' || b == '=' {
			p[n] = b
			n++
		}
	}
	return n, nil
}

// ---- the server as a source ------------------------------------------------

type imapSource struct {
	a      *app
	acct   *Account
	folder string
	uid    uint32
}

func (s *imapSource) read(ctx context.Context, p partInfo, limit int64, fn func(io.Reader) error) error {
	err := s.a.pool.with(ctx, s.acct, func(ic *imapConn) error {
		if _, _, err := ic.selectBox(s.folder); err != nil {
			return err
		}
		sec := &imap.FetchItemBodySection{Part: p.Path, Peek: true}
		if limit > 0 {
			// Ask for a little more than the decoded limit (base64 is 4/3).
			sec.Partial = &imap.SectionPartial{Offset: 0, Size: limit*4/3 + 4096}
		}
		var set imap.UIDSet
		set.AddNum(imap.UID(s.uid))
		cmd := ic.c.Fetch(set, &imap.FetchOptions{UID: true, BodySection: []*imap.FetchItemBodySection{sec}})
		defer cmd.Close()
		found := false
		for msg := cmd.Next(); msg != nil; msg = cmd.Next() {
			for item := msg.Next(); item != nil; item = msg.Next() {
				if bs, ok := item.(imapclient.FetchItemDataBodySection); ok && bs.Literal != nil && !found {
					found = true
					if err := fn(transferDecoder(bs.Literal, p.Encoding)); err != nil {
						return err
					}
				}
			}
		}
		if err := cmd.Close(); err != nil {
			return err
		}
		if !found {
			return errGone
		}
		return nil
	})
	if err != nil {
		return friendly(s.acct.IMAP.Host, err)
	}
	return nil
}

var errGone = userErr(404, "That message is no longer on the server. It may have been moved or deleted elsewhere.")

// loadMessage fetches a message's envelope, structure and text bodies.
func (a *app) loadMessage(ctx context.Context, acct *Account, folder string, uid uint32) (*loaded, error) {
	key := acct.ID + "\x00" + folder + "\x00" + itoa(int(uid))
	if l := a.bodies.get(key); l != nil {
		return l, nil
	}
	l := &loaded{key: key, src: &imapSource{a: a, acct: acct, folder: folder, uid: uid}}
	markRead := a.store.getSettings().markRead()
	err := a.pool.with(ctx, acct, func(ic *imapConn) error {
		if _, _, err := ic.selectBox(folder); err != nil {
			return err
		}
		var set imap.UIDSet
		set.AddNum(imap.UID(uid))
		hdr := &imap.FetchItemBodySection{Specifier: imap.PartSpecifierHeader, HeaderFields: []string{"References"}, Peek: true}
		opts := summaryFetchOptions()
		opts.BodySection = []*imap.FetchItemBodySection{hdr}
		msgs, err := ic.c.Fetch(set, opts).Collect()
		if err != nil {
			return err
		}
		if len(msgs) == 0 {
			return errGone
		}
		m := msgs[0]
		v := &l.view
		v.UID, v.Folder, v.Size, v.Date = uid, folder, m.RFC822Size, m.InternalDate
		if env := m.Envelope; env != nil {
			v.Subject = env.Subject
			if env.MessageID != "" {
				v.MessageID = "<" + strings.Trim(env.MessageID, "<>") + ">"
			}
			v.From, v.To, v.Cc, v.Bcc, v.ReplyTo = addrs(env.From), addrs(env.To), addrs(env.Cc), addrs(env.Bcc), addrs(env.ReplyTo)
			if !env.Date.IsZero() {
				v.Date = env.Date
			}
		}
		for _, b := range m.BodySection {
			v.References = parseRefs(b.Bytes)
		}
		for _, f := range m.Flags {
			switch f {
			case imap.FlagSeen:
				v.Seen = true
			case imap.FlagFlagged:
				v.Flagged = true
			case imap.FlagAnswered:
				v.Answered = true
			}
		}
		if m.BodyStructure != nil {
			l.parts = partsFromBS(m.BodyStructure)
		}
		if !v.Seen && markRead {
			if err := ic.c.Store(set, &imap.StoreFlags{Op: imap.StoreFlagsAdd, Silent: true, Flags: []imap.Flag{imap.FlagSeen}}, nil).Close(); err == nil {
				v.Seen = true
			}
		}
		return nil
	})
	if err != nil {
		return nil, friendly(acct.IMAP.Host, err)
	}
	if err := fill(ctx, l); err != nil {
		return nil, err
	}
	a.bodies.put(l)
	return l, nil
}

var msgIDRe = regexp.MustCompile(`<[^<>\s]+>`)

func parseRefs(raw []byte) []string {
	tp := textproto.NewReader(bufio.NewReader(bytes.NewReader(append(raw, '\r', '\n'))))
	h, _ := tp.ReadMIMEHeader()
	refs := msgIDRe.FindAllString(h.Get("References"), -1)
	if len(refs) > 30 {
		refs = refs[len(refs)-30:]
	}
	return refs
}

// ---- rendering -------------------------------------------------------------

var cidRe = regexp.MustCompile(`(?i)cid:([^"'\s>)]+)`)

// render builds the reading frame's document.
func render(ctx context.Context, l *loaded, remote, plain bool, remap func(string) string) (string, error) {
	if plain || l.html == "" {
		text := l.text
		if text == "" && l.html != "" {
			text = htmlToText(l.html, 0)
		}
		if text == "" {
			return mailDoc(`<p style="color:#8e8e93">This message has no text.</p>`, "", true), nil
		}
		return mailDoc(textToHTML(text), "", true), nil
	}
	// Inline pictures referenced by Content-ID become data: URIs.
	images := map[string]string{}
	total := 0
	for _, m := range cidRe.FindAllStringSubmatch(l.html, 50) {
		cid := m[1]
		if _, done := images[cid]; done {
			continue
		}
		images[cid] = ""
		for _, p := range l.parts {
			if !strings.EqualFold(p.CID, cid) || !strings.HasPrefix(p.Type, "image/") || total > maxInlineAll {
				continue
			}
			var buf bytes.Buffer
			err := l.src.read(ctx, p, maxInlineImg, func(r io.Reader) error {
				_, err := io.Copy(&buf, io.LimitReader(r, maxInlineImg+1))
				return err
			})
			if err != nil {
				var u *uerr
				if errors.As(err, &u) && u.status == 404 {
					continue
				}
				return "", err
			}
			if buf.Len() <= maxInlineImg && dataImg.MatchString("data:"+p.Type+";base64,A") {
				images[cid] = "data:" + p.Type + ";base64," + base64.StdEncoding.EncodeToString(buf.Bytes())
				total += buf.Len()
			}
			break
		}
	}
	res := sanitizeHTML(l.html, sanitizeOpts{RemoteImages: remote, Remote: remap, CID: func(cid string) string {
		for k, v := range images {
			if strings.EqualFold(k, cid) {
				return v
			}
		}
		return ""
	}})
	return mailDoc(res.HTML, res.BodyStyle, false), nil
}

// ---- small cache of opened messages ----------------------------------------

type bodyCache struct {
	mu    sync.Mutex
	items []*loaded
}

const (
	bodyCacheItems = 6
	bodyCacheBytes = 6 << 20
)

func (c *bodyCache) get(key string) *loaded {
	c.mu.Lock()
	defer c.mu.Unlock()
	for i, l := range c.items {
		if l.key == key {
			c.items = append(append([]*loaded{l}, c.items[:i]...), c.items[i+1:]...)
			return l
		}
	}
	return nil
}

func (c *bodyCache) put(l *loaded) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if l.size > bodyCacheBytes {
		return
	}
	c.items = append([]*loaded{l}, c.items...)
	total := 0
	for i, it := range c.items {
		total += it.size
		if i >= bodyCacheItems || total > bodyCacheBytes {
			c.items = c.items[:i]
			break
		}
	}
}

// drop forgets cached messages of an account (and folder, if given).
func (c *bodyCache) drop(prefix string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	out := c.items[:0]
	for _, l := range c.items {
		if !strings.HasPrefix(l.key, prefix) {
			out = append(out, l)
		}
	}
	c.items = out
}

// setFlag keeps a cached view in step after a flag change.
func (c *bodyCache) setFlag(prefix string, f func(v *MessageView)) {
	c.mu.Lock()
	defer c.mu.Unlock()
	for _, l := range c.items {
		if strings.HasPrefix(l.key, prefix) {
			f(&l.view)
		}
	}
}
