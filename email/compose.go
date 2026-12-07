package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"io"
	"mime"
	"net/http"
	netmail "net/mail"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/emersion/go-message/mail"

	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

// Limits for outgoing mail. Most services refuse messages over 25 MB.
const (
	maxAttachTotal = 25 << 20
	maxUploadChunk = 4 << 20
	maxRecipients  = 100
	maxBodyHTML    = 4 << 20
)

// MsgRef points at a message on the server.
type MsgRef struct {
	Folder string `json:"folder"`
	UID    uint32 `json:"uid"`
}

// AttRef is an attachment of a message being written: an upload, or a
// part of a message on the server or on the device.
type AttRef struct {
	Kind   string `json:"kind"` // upload, imap, outbox, saved
	ID     string `json:"id,omitempty"`
	Folder string `json:"folder,omitempty"`
	UID    uint32 `json:"uid,omitempty"`
	Part   string `json:"part,omitempty"`
	Name   string `json:"name"`
	Type   string `json:"type"`
	Size   int64  `json:"size"`
}

// Draft is a message being written, as the compose sheet sends it.
type Draft struct {
	Account     string   `json:"account"`
	From        string   `json:"from"`
	To          []string `json:"to"`
	Cc          []string `json:"cc"`
	Bcc         []string `json:"bcc"`
	Subject     string   `json:"subject"`
	HTML        string   `json:"html"`
	Text        string   `json:"text"`
	Plain       bool     `json:"plain"`
	Attachments []AttRef `json:"attachments"`
	InReplyTo   string   `json:"inReplyTo,omitempty"`
	References  []string `json:"references,omitempty"`
	Reply       *MsgRef  `json:"reply,omitempty"`
	Forward     *MsgRef  `json:"forward,omitempty"`
	DraftUID    uint32   `json:"draftUid,omitempty"`
	OutboxID    string   `json:"outboxId,omitempty"`
	QuoteHTML   string   `json:"quoteHtml,omitempty"` // prefill only
	QuoteText   string   `json:"quoteText,omitempty"` // prefill only
}

// ---- uploads ---------------------------------------------------------------

type uploadMeta struct {
	Name string `json:"name"`
	Type string `json:"type"`
	Size int64  `json:"size"`
}

var mediaTypeRe = regexp.MustCompile(`^[a-z0-9][a-z0-9!#$&^_.+-]{0,63}/[a-z0-9][a-z0-9!#$&^_.+-]{0,127}$`)

func (a *app) uploadPath(id string) string { return filepath.Join(a.store.tmpDir(), "up-"+id) }

// apiUpload takes a file in pieces of up to 4 MB (the platform proxy caps a
// request at 8 MB): the first piece creates it, the next ones append at
// ?offset=. Files wait in the data volume's tmp folder until sent.
func (a *app) apiUpload(w http.ResponseWriter, r *http.Request) {
	if r.Header.Get("Content-Type") != "application/octet-stream" {
		writeErr(w, userErr(415, "Upload the file as application/octet-stream."))
		return
	}
	q := r.URL.Query()
	id := q.Get("id")
	offset, _ := strconv.ParseInt(q.Get("offset"), 10, 64)
	var meta uploadMeta
	if id == "" {
		meta = uploadMeta{Name: safeFileName(q.Get("name")), Type: strings.ToLower(q.Get("type"))}
		if !mediaTypeRe.MatchString(meta.Type) {
			meta.Type = "application/octet-stream"
		}
		id = web.NewID()
		offset = 0
	} else {
		if !validID(id) {
			writeErr(w, userErr(400, "Unknown upload."))
			return
		}
		raw, err := os.ReadFile(a.uploadPath(id) + ".json")
		if err != nil || json.Unmarshal(raw, &meta) != nil {
			writeErr(w, userErr(410, "This upload expired. Attach the file again."))
			return
		}
		if offset != meta.Size {
			writeErr(w, userErr(409, "The upload got out of step. Attach the file again."))
			return
		}
	}
	flag := os.O_WRONLY | os.O_CREATE | os.O_APPEND
	if offset == 0 {
		flag = os.O_WRONLY | os.O_CREATE | os.O_TRUNC
	}
	f, err := os.OpenFile(a.uploadPath(id), flag, 0o600)
	if err != nil {
		writeErr(w, err)
		return
	}
	n, err := io.Copy(f, http.MaxBytesReader(w, r.Body, maxUploadChunk))
	cerr := f.Close()
	if err == nil {
		err = cerr
	}
	if err != nil {
		var mbe *http.MaxBytesError
		if errors.As(err, &mbe) {
			err = userErr(413, "Upload pieces must be 4 MB or smaller.")
		}
		writeErr(w, err)
		return
	}
	meta.Size += n
	if meta.Size > maxAttachTotal {
		_ = os.Remove(a.uploadPath(id))
		writeErr(w, userErr(413, "Attachments can be up to 25 MB in total, the limit of most mail services. Share bigger files another way, for example with a link."))
		return
	}
	if err := writeJSONFile(a.uploadPath(id)+".json", meta); err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, 200, map[string]any{"id": id, "size": meta.Size, "name": meta.Name, "type": meta.Type})
}

func (a *app) removeUploads(atts []AttRef) {
	for _, at := range atts {
		if at.Kind == "upload" && validID(at.ID) {
			_ = os.Remove(a.uploadPath(at.ID))
			_ = os.Remove(a.uploadPath(at.ID) + ".json")
		}
	}
}

// ---- building messages -----------------------------------------------------

// parseRecipients checks the To/Cc/Bcc fields.
func parseRecipients(fields ...[]string) ([][]*mail.Address, error) {
	out := make([][]*mail.Address, len(fields))
	total := 0
	for i, list := range fields {
		for _, s := range list {
			s = strings.TrimSpace(s)
			if s == "" {
				continue
			}
			addrs, err := netmail.ParseAddressList(s)
			if err != nil {
				return nil, userErr(400, fmt.Sprintf("%q is not a valid address. Use name@example.com or Name <name@example.com>.", clip(s, 80)))
			}
			for _, a := range addrs {
				if !validAddress(a.Address) {
					return nil, userErr(400, fmt.Sprintf("%q is not a valid address.", clip(a.Address, 80)))
				}
				out[i] = append(out[i], &mail.Address{Name: a.Name, Address: a.Address})
				total++
			}
		}
	}
	if total > maxRecipients {
		return nil, userErr(400, "A message can go to at most 100 people.")
	}
	return out, nil
}

// built is a finished message file.
type built struct {
	path  string
	size  int64
	msgID string
	from  string
	rcpts []string
}

func domainOf(addr string) string {
	if i := strings.LastIndexByte(addr, '@'); i >= 0 {
		return addr[i+1:]
	}
	return "uc1.invalid"
}

// buildMessage writes the MIME message for d to path.
func (a *app) buildMessage(ctx context.Context, acct *Account, d *Draft, path string, needRcpt bool) (*built, error) {
	from := strings.TrimSpace(d.From)
	ok := false
	for _, id := range acct.identities() {
		if strings.EqualFold(id, from) {
			from, ok = id, true
		}
	}
	if !ok {
		from = acct.Email
	}
	lists, err := parseRecipients(d.To, d.Cc, d.Bcc)
	if err != nil {
		return nil, err
	}
	b := &built{path: path, from: from}
	for _, l := range lists {
		for _, ad := range l {
			b.rcpts = append(b.rcpts, ad.Address)
		}
	}
	if needRcpt && len(b.rcpts) == 0 {
		return nil, userErr(400, "Add at least one recipient.")
	}
	if len(d.HTML) > maxBodyHTML || len(d.Text) > maxBodyHTML {
		return nil, userErr(413, "The message text is too long.")
	}
	var h mail.Header
	h.SetDate(time.Now())
	h.SetAddressList("From", []*mail.Address{{Name: acct.Name, Address: from}})
	if len(lists[0]) > 0 {
		h.SetAddressList("To", lists[0])
	}
	if len(lists[1]) > 0 {
		h.SetAddressList("Cc", lists[1])
	}
	if len(lists[2]) > 0 {
		h.SetAddressList("Bcc", lists[2]) // removed when sending
	}
	h.SetSubject(clip(strings.ReplaceAll(strings.ReplaceAll(d.Subject, "\r", ""), "\n", " "), 998))
	b.msgID = web.NewID() + "." + strconv.FormatInt(time.Now().UnixNano()%1e9, 36) + "@" + domainOf(from)
	h.SetMessageID(b.msgID)
	if ids := msgIDRe.FindAllString(d.InReplyTo, 1); len(ids) == 1 {
		h.Set("In-Reply-To", ids[0])
	}
	var refs []string
	for _, r := range d.References {
		refs = append(refs, msgIDRe.FindAllString(r, -1)...)
	}
	if len(refs) > 20 {
		refs = append(refs[:1], refs[len(refs)-19:]...)
	}
	if len(refs) > 0 {
		h.Set("References", strings.Join(refs, " "))
	}
	h.Set("MIME-Version", "1.0")

	f, err := os.OpenFile(path+".tmp", os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o600)
	if err != nil {
		return nil, err
	}
	fail := func(err error) (*built, error) {
		f.Close()
		_ = os.Remove(path + ".tmp")
		return nil, err
	}
	bw := bufio.NewWriter(f)
	lw := &limitWriter{w: bw, left: maxAttachTotal*4/3 + 2*maxBodyHTML + 1<<20}

	var textBody, htmlBody string
	if d.Plain {
		textBody = d.Text
	} else {
		clean := sanitizeHTML(d.HTML, sanitizeOpts{RemoteImages: true})
		htmlBody = `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body>` + clean.HTML + `</body></html>`
		textBody = htmlToText(clean.HTML, 0)
	}
	textBody = strings.ReplaceAll(textBody, "\r\n", "\n")
	writeBodies := func(iw *mail.InlineWriter) error {
		var th mail.InlineHeader
		th.SetContentType("text/plain", map[string]string{"charset": "utf-8"})
		pw, err := iw.CreatePart(th)
		if err != nil {
			return err
		}
		if _, err := io.WriteString(pw, textBody); err != nil {
			return err
		}
		if err := pw.Close(); err != nil {
			return err
		}
		var hh mail.InlineHeader
		hh.SetContentType("text/html", map[string]string{"charset": "utf-8"})
		pw, err = iw.CreatePart(hh)
		if err != nil {
			return err
		}
		if _, err := io.WriteString(pw, htmlBody); err != nil {
			return err
		}
		return pw.Close()
	}
	switch {
	case len(d.Attachments) == 0 && d.Plain:
		var ih mail.InlineHeader
		ih.SetContentType("text/plain", map[string]string{"charset": "utf-8"})
		h.Set("Content-Type", ih.Get("Content-Type"))
		h.Set("Content-Transfer-Encoding", "quoted-printable")
		w, err := mail.CreateSingleInlineWriter(lw, h)
		if err != nil {
			return fail(err)
		}
		if _, err := io.WriteString(w, textBody); err != nil {
			return fail(err)
		}
		if err := w.Close(); err != nil {
			return fail(err)
		}
	case len(d.Attachments) == 0:
		iw, err := mail.CreateInlineWriter(lw, h)
		if err != nil {
			return fail(err)
		}
		if err := writeBodies(iw); err != nil {
			return fail(err)
		}
		if err := iw.Close(); err != nil {
			return fail(err)
		}
	default:
		mw, err := mail.CreateWriter(lw, h)
		if err != nil {
			return fail(err)
		}
		if d.Plain {
			var ih mail.InlineHeader
			ih.SetContentType("text/plain", map[string]string{"charset": "utf-8"})
			pw, err := mw.CreateSingleInline(ih)
			if err != nil {
				return fail(err)
			}
			if _, err := io.WriteString(pw, textBody); err != nil {
				return fail(err)
			}
			if err := pw.Close(); err != nil {
				return fail(err)
			}
		} else {
			iw, err := mw.CreateInline()
			if err != nil {
				return fail(err)
			}
			if err := writeBodies(iw); err != nil {
				return fail(err)
			}
			if err := iw.Close(); err != nil {
				return fail(err)
			}
		}
		var total int64
		for _, at := range d.Attachments {
			if err := a.writeAttachment(ctx, acct, mw, at, &total); err != nil {
				return fail(err)
			}
		}
		if err := mw.Close(); err != nil {
			return fail(err)
		}
	}
	if err := bw.Flush(); err != nil {
		return fail(err)
	}
	if lw.over {
		return fail(userErr(413, "The message is too large to send."))
	}
	if err := f.Sync(); err != nil {
		return fail(err)
	}
	info, err := f.Stat()
	if err != nil {
		return fail(err)
	}
	if err := f.Close(); err != nil {
		return fail(err)
	}
	if err := os.Rename(path+".tmp", path); err != nil {
		return nil, err
	}
	syncDir(filepath.Dir(path))
	b.size = info.Size()
	return b, nil
}

type limitWriter struct {
	w    io.Writer
	left int64
	over bool
}

func (l *limitWriter) Write(p []byte) (int, error) {
	if int64(len(p)) > l.left {
		l.over = true
		return 0, userErr(413, "The message is too large to send. Attachments can be up to 25 MB in total.")
	}
	l.left -= int64(len(p))
	return l.w.Write(p)
}

// writeAttachment streams one attachment into the message.
func (a *app) writeAttachment(ctx context.Context, acct *Account, mw *mail.Writer, at AttRef, total *int64) error {
	var ah mail.AttachmentHeader
	typ := strings.ToLower(at.Type)
	if !mediaTypeRe.MatchString(typ) {
		typ = "application/octet-stream"
	}
	name := safeFileName(at.Name)
	ah.SetContentType(typ, map[string]string{"name": name})
	ah.SetFilename(name)
	copyIn := func(r io.Reader) error {
		w, err := mw.CreateAttachment(ah)
		if err != nil {
			return err
		}
		n, err := io.Copy(w, io.LimitReader(r, maxAttachTotal-*total+1))
		*total += n
		if err != nil {
			return err
		}
		if *total > maxAttachTotal {
			return userErr(413, "Attachments can be up to 25 MB in total, the limit of most mail services.")
		}
		return w.Close()
	}
	switch at.Kind {
	case "upload":
		if !validID(at.ID) {
			return userErr(400, "Unknown attachment.")
		}
		f, err := os.Open(a.uploadPath(at.ID))
		if err != nil {
			return userErr(410, "The attachment "+name+" is no longer on the UC-1. Attach it again.")
		}
		defer f.Close()
		return copyIn(f)
	case "imap":
		p, err := parsePath(at.Part)
		if err != nil {
			return err
		}
		enc, err := a.partEncoding(ctx, acct, at.Folder, at.UID, at.Part)
		if err != nil {
			return userErr(502, "The attachment "+name+" is on the server and could not be fetched: "+err.Error())
		}
		src := &imapSource{a: a, acct: acct, folder: at.Folder, uid: at.UID}
		if err := src.read(ctx, partInfo{Path: p, Encoding: enc}, 0, copyIn); err != nil {
			return userErr(502, "The attachment "+name+" is on the server and could not be fetched: "+err.Error())
		}
		return nil
	case "outbox", "saved":
		p, err := parsePath(at.Part)
		if err != nil {
			return err
		}
		var file string
		if at.Kind == "outbox" {
			file, err = a.outboxFile(acct.ID, at.ID)
		} else {
			file, err = a.savedFile(acct.ID, at.ID)
		}
		if err != nil {
			return err
		}
		return (&fileSource{path: file}).read(ctx, partInfo{Path: p}, 0, copyIn)
	}
	return userErr(400, "Unknown attachment.")
}

var pathRe = regexp.MustCompile(`^[1-9][0-9]{0,3}(\.[1-9][0-9]{0,3}){0,15}$`)

func parsePath(s string) ([]int, error) {
	if !pathRe.MatchString(s) {
		return nil, userErr(400, "Unknown message part.")
	}
	var out []int
	for _, p := range strings.Split(s, ".") {
		n, _ := strconv.Atoi(p)
		out = append(out, n)
	}
	return out, nil
}

// partEncoding finds a server part's transfer encoding (from the cached
// message when it was just opened).
func (a *app) partEncoding(ctx context.Context, acct *Account, folder string, uid uint32, part string) (string, error) {
	l, err := a.loadMessage(ctx, acct, folder, uid)
	if err != nil {
		return "", err
	}
	for _, p := range l.parts {
		if p.section() == part {
			return p.Encoding, nil
		}
	}
	return "", userErr(404, "That part of the message was not found.")
}

// stripBcc hides the Bcc header from recipients while sending.
func stripBcc(r io.Reader) io.Reader {
	br := bufio.NewReader(r)
	pr, pw := io.Pipe()
	go func() {
		inBcc := false
		for {
			line, err := br.ReadString('\n')
			if line == "\r\n" || line == "\n" || (err != nil && line == "") {
				if line != "" {
					_, _ = pw.Write([]byte(line))
				}
				break
			}
			if line[0] == ' ' || line[0] == '\t' {
				if !inBcc {
					_, _ = pw.Write([]byte(line))
				}
				continue
			}
			inBcc = strings.HasPrefix(strings.ToLower(line), "bcc:")
			if !inBcc {
				_, _ = pw.Write([]byte(line))
			}
			if err != nil {
				break
			}
		}
		_, err := io.Copy(pw, br)
		pw.CloseWithError(err)
	}()
	return pr
}

// ---- prefill for reply, forward and editing --------------------------------

func addrString(a Addr) string {
	if a.Name == "" {
		return a.Addr
	}
	name := a.Name
	if strings.ContainsAny(name, `,;<>@"()[]:\.`) {
		name = `"` + strings.ReplaceAll(strings.ReplaceAll(name, `\`, `\\`), `"`, `\"`) + `"`
	}
	return name + " <" + a.Addr + ">"
}

func addrStrings(list []Addr, skip func(string) bool, seen map[string]bool) []string {
	out := []string{}
	for _, a := range list {
		k := strings.ToLower(a.Addr)
		if a.Addr == "" || seen[k] || (skip != nil && skip(k)) {
			continue
		}
		seen[k] = true
		out = append(out, addrString(a))
	}
	return out
}

var rePrefix = regexp.MustCompile(`(?i)^\s*((re|aw|sv|vs|antw|réf|ref)\s*(\[\d+\])?\s*:\s*)+`)
var fwdPrefix = regexp.MustCompile(`(?i)^\s*((fwd?|wg|tr|rv|enc)\s*:\s*)+`)

func formatAddrList(list []Addr) string {
	s := make([]string, 0, len(list))
	for _, a := range list {
		s = append(s, addrString(a))
	}
	return strings.Join(s, ", ")
}

// prefill builds a reply, reply-all or forward of a loaded message.
func prefill(acct *Account, l *loaded, mode string, ref MsgRef) *Draft {
	v := l.view
	d := &Draft{Account: acct.ID, From: acct.Email, To: []string{}, Cc: []string{}, Bcc: []string{}, Attachments: []AttRef{}}
	mine := map[string]bool{}
	for _, id := range acct.identities() {
		mine[strings.ToLower(id)] = true
	}
	// Reply from the address the message was sent to.
	for _, list := range [][]Addr{v.To, v.Cc} {
		for _, a := range list {
			if mine[strings.ToLower(a.Addr)] {
				d.From = a.Addr
			}
		}
	}
	isMine := func(k string) bool { return mine[k] }
	subj := strings.TrimSpace(v.Subject)
	date := v.Date.UTC().Format("Mon, 2 Jan 2006 at 15:04 UTC")
	sender := "someone"
	if len(v.From) > 0 {
		sender = addrString(v.From[0])
		if v.From[0].Name != "" {
			sender = v.From[0].Name
		}
	}
	quoted := quoteSource(l)
	switch mode {
	case "reply", "replyall":
		d.Subject = "Re: " + rePrefix.ReplaceAllString(subj, "")
		seen := map[string]bool{}
		target := v.ReplyTo
		if len(target) == 0 {
			target = v.From
		}
		if len(v.From) > 0 && mine[strings.ToLower(v.From[0].Addr)] && len(v.ReplyTo) == 0 {
			target = v.To // replying to my own sent message
		}
		d.To = addrStrings(target, nil, seen)
		if mode == "replyall" {
			d.To = append(d.To, addrStrings(v.To, isMine, seen)...)
			d.Cc = addrStrings(v.Cc, isMine, seen)
		}
		d.InReplyTo = v.MessageID
		d.References = append(append([]string(nil), v.References...), v.MessageID)
		d.Reply = &ref
		intro := "On " + date + ", " + sender + " wrote:"
		d.QuoteHTML = `<p>` + html.EscapeString(intro) + `</p><blockquote type="cite">` + quoted.HTML + `</blockquote>`
		d.QuoteText = intro + "\n" + quoteLines(quoted.Text)
	case "forward":
		d.Subject = "Fwd: " + fwdPrefix.ReplaceAllString(subj, "")
		d.Forward = &ref
		rows := [][2]string{{"From", formatAddrList(v.From)}, {"Date", date}, {"Subject", subj}, {"To", formatAddrList(v.To)}}
		if len(v.Cc) > 0 {
			rows = append(rows, [2]string{"Cc", formatAddrList(v.Cc)})
		}
		var hb, tb strings.Builder
		hb.WriteString(`<p>Begin forwarded message:</p><blockquote type="cite">`)
		tb.WriteString("Begin forwarded message:\n\n")
		for _, r := range rows {
			hb.WriteString(`<div><b>` + r[0] + `:</b> ` + html.EscapeString(r[1]) + `</div>`)
			tb.WriteString(r[0] + ": " + r[1] + "\n")
		}
		hb.WriteString(`<br>` + quoted.HTML + `</blockquote>`)
		tb.WriteString("\n" + quoted.Text)
		d.QuoteHTML, d.QuoteText = hb.String(), tb.String()
		for _, at := range v.Attachments {
			if at.Inline {
				continue
			}
			d.Attachments = append(d.Attachments, AttRef{Kind: "imap", Folder: ref.Folder, UID: ref.UID, Part: at.Part, Name: at.Name, Type: at.Type, Size: at.Size})
		}
	}
	return d
}

type quotedBody struct{ HTML, Text string }

// quoteSource is the original message for quoting: sanitized, without
// remote or inline pictures.
func quoteSource(l *loaded) quotedBody {
	text := l.text
	if text == "" && l.html != "" {
		text = htmlToText(l.html, 0)
	}
	var h string
	if l.html != "" {
		h = sanitizeHTML(l.html, sanitizeOpts{quote: true}).HTML
	} else {
		h = textToHTML(text)
	}
	if len(text) > 512<<10 {
		text = text[:512<<10]
	}
	return quotedBody{HTML: h, Text: text}
}

func quoteLines(s string) string {
	lines := strings.Split(strings.TrimRight(s, "\n"), "\n")
	for i, l := range lines {
		if strings.HasPrefix(l, ">") {
			lines[i] = ">" + l
		} else {
			lines[i] = "> " + l
		}
	}
	return strings.Join(lines, "\n")
}

// editDraft turns a stored message (a draft on the server or an Outbox
// file) back into a compose sheet.
func editDraft(acct *Account, l *loaded, kind string, ref MsgRef, id string) *Draft {
	v := l.view
	d := &Draft{Account: acct.ID, From: acct.Email, Subject: v.Subject, Attachments: []AttRef{}}
	if len(v.From) > 0 {
		d.From = v.From[0].Addr
	}
	d.To = addrStrings(v.To, nil, map[string]bool{})
	d.Cc = addrStrings(v.Cc, nil, map[string]bool{})
	d.Bcc = addrStrings(v.Bcc, nil, map[string]bool{})
	if l.html != "" {
		d.HTML = sanitizeHTML(l.html, sanitizeOpts{RemoteImages: true}).HTML
	} else {
		d.Plain, d.Text = true, l.text
	}
	if len(v.References) > 0 {
		d.References = v.References
		d.InReplyTo = v.References[len(v.References)-1]
	}
	for _, at := range v.Attachments {
		r := AttRef{Kind: kind, Part: at.Part, Name: at.Name, Type: at.Type, Size: at.Size}
		if kind == "imap" {
			r.Folder, r.UID = ref.Folder, ref.UID
		} else {
			r.ID = id
		}
		d.Attachments = append(d.Attachments, r)
	}
	if kind == "imap" {
		d.DraftUID = ref.UID
	} else {
		d.OutboxID = id
	}
	return d
}

// encodeName keeps non-ASCII names readable in headers we write by hand.
func encodeName(s string) string { return mime.QEncoding.Encode("utf-8", s) }
