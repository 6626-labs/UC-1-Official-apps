package main

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/emersion/go-imap/v2"

	"github.com/6626-labs/UC-1-Official-apps/email/internal/fakemail"
	"github.com/6626-labs/UC-1-Official-apps/internal/manifestcheck"
)

type env struct {
	t    *testing.T
	a    *app
	fake *fakemail.Server
	srv  *httptest.Server
	acct *Account
	dir  string
}

func hostPort(t *testing.T, addr string) (string, int) {
	h, p, err := net.SplitHostPort(addr)
	if err != nil {
		t.Fatal(err)
	}
	n, _ := strconv.Atoi(p)
	return h, n
}

func newEnv(t *testing.T, seed int) *env {
	t.Helper()
	fake, err := fakemail.Start("", "")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(fake.Close)
	if err := fake.Seed(seed); err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	a, err := newApp(dir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(a.pool.closeAll)
	ih, ip := hostPort(t, fake.IMAPAddr)
	sh, sp := hostPort(t, fake.SMTPAddr)
	acct := &Account{Provider: "custom", Name: "Me", Email: fakemail.User, Auth: authPassword,
		IMAP: Server{Host: ih, Port: ip, Security: "none"}, SMTP: Server{Host: sh, Port: sp, Security: "none"},
		Secrets: Secrets{IMAPPassword: fakemail.Password}}
	if err := acct.validate(); err != nil {
		t.Fatal(err)
	}
	if err := a.store.add(acct); err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(a.handler())
	t.Cleanup(srv.Close)
	return &env{t: t, a: a, fake: fake, srv: srv, acct: acct, dir: dir}
}

func (e *env) do(method, path string, body any, out any) int {
	e.t.Helper()
	var rd io.Reader
	if body != nil {
		raw, _ := json.Marshal(body)
		rd = bytes.NewReader(raw)
	}
	req, _ := http.NewRequest(method, e.srv.URL+"/"+path, rd)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		e.t.Fatal(err)
	}
	defer res.Body.Close()
	raw, _ := io.ReadAll(res.Body)
	if out != nil {
		if s, ok := out.(*string); ok {
			*s = string(raw)
		} else if err := json.Unmarshal(raw, out); err != nil {
			e.t.Fatalf("%s %s: %v: %s", method, path, err, raw)
		}
	}
	return res.StatusCode
}

func (e *env) q(path string, kv ...string) string {
	v := url.Values{"acct": {e.acct.ID}}
	for i := 0; i+1 < len(kv); i += 2 {
		v.Add(kv[i], kv[i+1])
	}
	return path + "?" + v.Encode()
}

func (e *env) page(folder string, offset int) Page {
	var p Page
	if c := e.do("GET", e.q("api/messages", "folder", folder, "offset", strconv.Itoa(offset)), nil, &p); c != 200 {
		e.t.Fatalf("messages: %d", c)
	}
	return p
}

func (e *env) find(folder, subject string) Summary {
	for _, it := range e.page(folder, 0).Items {
		if it.Subject == subject {
			return it
		}
	}
	e.t.Fatalf("no %q in %s", subject, folder)
	return Summary{}
}

func TestManifest(t *testing.T) {
	m := manifestcheck.Load(t, "email")
	c := m.Containers["web"]
	if c.MemoryLimitMiB == 0 || c.MemoryLimitMiB > 128 {
		t.Fatalf("memory limit %d", c.MemoryLimitMiB)
	}
	if m.Network == nil || len(m.Network.Allow) != 2 {
		t.Fatal("Mail needs the network")
	}
}

func TestFolderTree(t *testing.T) {
	e := newEnv(t, 3)
	var res struct {
		Folders []*Folder `json:"folders"`
	}
	if c := e.do("GET", e.q("api/folders"), nil, &res); c != 200 {
		t.Fatal(c)
	}
	var roles []string
	for _, f := range res.Folders {
		roles = append(roles, f.Role+":"+f.Name)
	}
	got := strings.Join(roles, ",")
	want := "inbox:Inbox,drafts:Drafts,sent:Sent,archive:Archive,junk:Junk,trash:Trash,:Projects"
	if got != want {
		t.Fatalf("tree %s, want %s", got, want)
	}
	proj := res.Folders[len(res.Folders)-1]
	if len(proj.Children) != 1 || proj.Children[0].Path != "Projects/UC-1" || proj.Children[0].Name != "UC-1" {
		t.Fatalf("nested: %+v", proj.Children)
	}
	if res.Folders[0].Total != 5 || res.Folders[0].Unread != 4 {
		t.Fatalf("inbox counts %d/%d", res.Folders[0].Unread, res.Folders[0].Total)
	}
}

func TestSpecialUseWinsOverNames(t *testing.T) {
	list := []*imap.ListData{
		{Mailbox: "INBOX", Delim: '/'},
		{Mailbox: "[Gmail]", Delim: '/', Attrs: []imap.MailboxAttr{imap.MailboxAttrNoSelect}},
		{Mailbox: "[Gmail]/Sent Mail", Delim: '/', Attrs: []imap.MailboxAttr{imap.MailboxAttrSent}},
		{Mailbox: "[Gmail]/All Mail", Delim: '/', Attrs: []imap.MailboxAttr{imap.MailboxAttrAll}},
		{Mailbox: "[Gmail]/Bin", Delim: '/', Attrs: []imap.MailboxAttr{imap.MailboxAttrTrash}},
		{Mailbox: "[Gmail]/Spam", Delim: '/', Attrs: []imap.MailboxAttr{imap.MailboxAttrJunk}},
		{Mailbox: "[Gmail]/Drafts", Delim: '/', Attrs: []imap.MailboxAttr{imap.MailboxAttrDrafts}},
		{Mailbox: "[Gmail]/Starred", Delim: '/', Attrs: []imap.MailboxAttr{imap.MailboxAttrFlagged}},
		{Mailbox: "Sent", Delim: '/'}, // a plain folder that only looks like Sent
		{Mailbox: "Work/Clients", Delim: '/'},
		{Mailbox: "Work", Delim: '/'},
	}
	tree := buildTree(list, nil)
	var got []string
	for _, f := range tree {
		got = append(got, f.Role+":"+f.Path)
	}
	want := "inbox:INBOX,drafts:[Gmail]/Drafts,sent:[Gmail]/Sent Mail,archive:[Gmail]/All Mail,junk:[Gmail]/Spam,trash:[Gmail]/Bin,:Sent,:Work,:[Gmail]"
	if strings.Join(got, ",") != want {
		t.Fatalf("got %s\nwant %s", strings.Join(got, ","), want)
	}
	last := tree[len(tree)-1]
	if len(last.Children) != 1 || last.Children[0].Role != "flagged" {
		t.Fatalf("[Gmail] keeps Starred: %+v", last.Children)
	}
}

func TestPagingNewestFirst(t *testing.T) {
	e := newEnv(t, 120)
	p := e.page("INBOX", 0)
	if p.Total != 122 || len(p.Items) != 50 {
		t.Fatalf("total %d items %d", p.Total, len(p.Items))
	}
	if p.Items[0].Subject != "Notes attached" || !p.Items[0].Attach {
		t.Fatalf("newest first with clip: %+v", p.Items[0])
	}
	for i := 1; i < len(p.Items); i++ {
		if p.Items[i].UID >= p.Items[i-1].UID {
			t.Fatal("not newest first")
		}
	}
	p2 := e.page("INBOX", 100)
	if len(p2.Items) != 22 || p2.Items[len(p2.Items)-1].Subject != "Message number 1" {
		t.Fatalf("last page: %d", len(p2.Items))
	}
	msg := e.find("INBOX", "Message number 120")
	if !strings.HasPrefix(msg.Preview, "Hello, this is message 120") || strings.Contains(msg.Preview, "quoted") {
		t.Fatalf("preview %q", msg.Preview)
	}
	if msg.From.Addr != "ada@example.org" || msg.From.Name != "Ada Lovelace" {
		t.Fatalf("from %+v", msg.From)
	}
	// The cache answers at once next time.
	var c Page
	e.do("GET", e.q("api/messages", "folder", "INBOX", "cache", "1"), nil, &c)
	if !c.Cached || len(c.Items) != 50 {
		t.Fatalf("cache: %v %d", c.Cached, len(c.Items))
	}
}

func TestFlagsMoveDeleteSearch(t *testing.T) {
	e := newEnv(t, 5)
	m := e.find("INBOX", "Message number 2")
	if m.Seen || m.Flagged {
		t.Fatal("unexpected flags")
	}
	if c := e.do("POST", "api/flags", actionReq{Acct: e.acct.ID, Folder: "INBOX", UIDs: []uint32{m.UID}, Add: []string{"flagged", "seen"}}, nil); c != 200 {
		t.Fatal(c)
	}
	m = e.find("INBOX", "Message number 2")
	if !m.Seen || !m.Flagged {
		t.Fatal("flags not set")
	}
	var mv map[string]any
	if c := e.do("POST", "api/move", actionReq{Acct: e.acct.ID, Folder: "INBOX", UIDs: []uint32{m.UID}, Role: "archive"}, &mv); c != 200 || mv["to"] != "Archive" {
		t.Fatal(c, mv)
	}
	a := e.find("Archive", "Message number 2")
	if c := e.do("POST", "api/move", actionReq{Acct: e.acct.ID, Folder: "Archive", UIDs: []uint32{a.UID}, To: "Projects/UC-1"}, nil); c != 200 {
		t.Fatal(c)
	}
	p := e.find("Projects/UC-1", "Message number 2")
	// Delete moves to Trash.
	var del map[string]any
	if c := e.do("POST", "api/delete", actionReq{Acct: e.acct.ID, Folder: "Projects/UC-1", UIDs: []uint32{p.UID}}, &del); c != 200 || del["to"] != "Trash" {
		t.Fatal(c, del)
	}
	tr := e.find("Trash", "Message number 2")
	// In Trash it asks first, then deletes for good.
	if c := e.do("POST", "api/delete", actionReq{Acct: e.acct.ID, Folder: "Trash", UIDs: []uint32{tr.UID}}, &del); c != 409 || del["confirm"] != true {
		t.Fatal(c, del)
	}
	if c := e.do("POST", "api/delete", actionReq{Acct: e.acct.ID, Folder: "Trash", UIDs: []uint32{tr.UID}, Permanent: true}, nil); c != 200 {
		t.Fatal(c)
	}
	if e.page("Trash", 0).Total != 0 {
		t.Fatal("not expunged")
	}
	// Spam goes to Junk.
	m4 := e.find("INBOX", "Message number 4")
	if c := e.do("POST", "api/move", actionReq{Acct: e.acct.ID, Folder: "INBOX", UIDs: []uint32{m4.UID}, Role: "junk"}, nil); c != 200 {
		t.Fatal(c)
	}
	e.find("Junk", "Message number 4")
	// Server search, one folder only.
	var sr Page
	if c := e.do("GET", e.q("api/search", "folder", "INBOX", "q", "message 3"), nil, &sr); c != 200 {
		t.Fatal(c)
	}
	if sr.Total != 1 || sr.Items[0].Subject != "Message number 3" {
		t.Fatalf("search: %+v", sr)
	}
}

func TestReadAndSanitize(t *testing.T) {
	e := newEnv(t, 0)
	m := e.find("INBOX", "Your weekly update")
	var res struct {
		Message MessageView `json:"message"`
	}
	if c := e.do("GET", e.q("api/message", "folder", "INBOX", "uid", strconv.Itoa(int(m.UID))), nil, &res); c != 200 {
		t.Fatal(c)
	}
	v := res.Message
	if !v.HasHTML || !v.HasText || !v.Remote || !v.Seen {
		t.Fatalf("view %+v", v)
	}
	if len(v.Attachments) != 1 || !v.Attachments[0].Inline {
		t.Fatalf("inline picture: %+v", v.Attachments)
	}
	if e.find("INBOX", "Your weekly update").Seen != true {
		t.Fatal("not marked read")
	}
	req, _ := http.NewRequest("GET", e.srv.URL+"/"+e.q("api/body", "folder", "INBOX", "uid", strconv.Itoa(int(m.UID))), nil)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	body := string(raw)
	csp := resp.Header.Get("Content-Security-Policy")
	if !strings.Contains(csp, "sandbox") || strings.Contains(csp, "allow-same-origin") || strings.Contains(csp, "allow-scripts") || strings.Contains(csp, "https:") || strings.Contains(csp, "script-src") {
		t.Fatalf("csp %q", csp)
	}
	for _, bad := range []string{"<script", "alert(", "onclick", "tracker.example", "javascript:", "<iframe", "<form", "<input", "<style>body{background"} {
		if strings.Contains(body, bad) {
			t.Fatalf("body keeps %q:\n%s", bad, body)
		}
	}
	if !strings.Contains(body, "data:image/png;base64,") || !strings.Contains(body, `href="https://shop.example/sale"`) || !strings.Contains(body, `data-blocked="1"`) {
		t.Fatalf("missing inline image, link or placeholder:\n%s", body)
	}
	// With images allowed the remote picture is kept and allowed by CSP.
	var withImages string
	e.do("GET", e.q("api/body", "folder", "INBOX", "uid", strconv.Itoa(int(m.UID)), "images", "1"), nil, &withImages)
	if !strings.Contains(withImages, "https://tracker.example/pixel.gif") {
		t.Fatal("remote image not loaded on request")
	}
	// Plain-text alternative.
	var plain string
	e.do("GET", e.q("api/body", "folder", "INBOX", "uid", strconv.Itoa(int(m.UID)), "plain", "1"), nil, &plain)
	if !strings.Contains(plain, "Plain version") {
		t.Fatal("plain alternative")
	}
	// Attachments download, decoded.
	at := e.find("INBOX", "Notes attached")
	e.do("GET", e.q("api/message", "folder", "INBOX", "uid", strconv.Itoa(int(at.UID))), nil, &res)
	if len(res.Message.Attachments) != 1 || res.Message.Attachments[0].Name != "notes.txt" {
		t.Fatalf("attachments %+v", res.Message.Attachments)
	}
	var file string
	e.do("GET", e.q("api/part", "folder", "INBOX", "uid", strconv.Itoa(int(at.UID)), "part", res.Message.Attachments[0].Part), nil, &file)
	if file != "The bug was a moth.\n" {
		t.Fatalf("attachment %q", file)
	}
	// Charsets: ISO-8859-1 quoted-printable and an encoded subject.
	pj := e.find("Projects/UC-1", "Prototype résumé")
	var pb string
	e.do("GET", e.q("api/body", "folder", "Projects/UC-1", "uid", strconv.Itoa(int(pj.UID))), nil, &pb)
	if !strings.Contains(pb, "Le prototype est prêt.") {
		t.Fatalf("charset: %s", pb)
	}
	var hdr map[string]string
	e.do("GET", e.q("api/headers", "folder", "INBOX", "uid", strconv.Itoa(int(at.UID))), nil, &hdr)
	if !strings.Contains(hdr["headers"], "Message-ID: <att1@example.org>") {
		t.Fatalf("headers %q", hdr["headers"])
	}
	// The sender was remembered for address completion.
	var contacts []Contact
	e.do("GET", e.q("api/contacts"), nil, &contacts)
	if len(contacts) != 2 || (contacts[0].Addr != "grace@example.org" && contacts[1].Addr != "grace@example.org") {
		t.Fatalf("contacts %+v", contacts)
	}
}

func TestSanitizer(t *testing.T) {
	in := `<div onmouseover="x()" style="position:fixed;color:red;background:url(javascript:x);width:10px">Hi
<a href="vbscript:x">v</a><a href="mailto:a@b.c">m</a><img src="http://t.example/a.png" onerror="x()">
<svg><script>x</script></svg><math>1</math><object data="x"></object><b style="font-weight:700;behavior:url(x.htc)">B</b>
<table background="https://t.example/bg.png"><tr><td bgcolor="red; x" colspan="2">c</td></tr></table>
<p style="background-image:url(https://t.example/b.png)">bg</p><o:p>office</o:p><base href="https://evil.example/">
<a href="https://ok.example/?a=1&b=2">ok</a></div>`
	res := sanitizeHTML(in, sanitizeOpts{})
	out := res.HTML
	for _, bad := range []string{"onmouseover", "onerror", "position", "javascript", "vbscript", "t.example", "<svg", "<script", "<math", "<object", "behavior", "bgcolor", "<base", "evil.example"} {
		if strings.Contains(out, bad) {
			t.Fatalf("kept %q: %s", bad, out)
		}
	}
	for _, good := range []string{`color:red`, `width:10px`, `href="mailto:a@b.c"`, `target="_blank"`, `font-weight:700`, `colspan="2"`, "office", `href="https://ok.example/?a=1&amp;b=2"`} {
		if !strings.Contains(out, good) {
			t.Fatalf("lost %q: %s", good, out)
		}
	}
	if res.Blocked != 3 {
		t.Fatalf("blocked %d, want 3 (img, table background, css background)", res.Blocked)
	}
	allowed := sanitizeHTML(in, sanitizeOpts{RemoteImages: true}).HTML
	if !strings.Contains(allowed, `src="http://t.example/a.png"`) || !strings.Contains(allowed, `url(&#34;https://t.example/b.png&#34;)`) {
		t.Fatalf("remote images on request: %s", allowed)
	}
	if got := htmlToText("<p>Thanks for the notes, <b>both</b>!</p><p>Next</p>", 0); got != "Thanks for the notes, both!\n\nNext" {
		t.Fatalf("html to text %q", got)
	}
	if got := textToHTML("Hi <b>\n> quoted https://x.example/a?b=1.\n>> deeper"); !strings.Contains(got, `&lt;b&gt;`) || strings.Count(got, `<blockquote`) != 2 || !strings.Contains(got, `href="https://x.example/a?b=1"`) {
		t.Fatalf("text: %s", got)
	}
}

func TestSendReplyAndSent(t *testing.T) {
	e := newEnv(t, 2)
	orig := e.find("INBOX", "Notes attached")
	var d Draft
	if c := e.do("GET", e.q("api/compose", "folder", "INBOX", "uid", strconv.Itoa(int(orig.UID)), "mode", "replyall"), nil, &d); c != 200 {
		t.Fatal(c)
	}
	if d.Subject != "Re: Notes attached" || d.InReplyTo != "<att1@example.org>" || len(d.To) != 1 || d.To[0] != "Grace Hopper <grace@example.org>" || len(d.Cc) != 1 {
		t.Fatalf("prefill %+v", d)
	}
	if !strings.Contains(d.QuoteHTML, "Here are the notes") || !strings.Contains(d.QuoteText, "> Here are the notes") || !strings.Contains(d.QuoteHTML, "Grace Hopper wrote:") {
		t.Fatalf("quote %q / %q", d.QuoteHTML, d.QuoteText)
	}
	d.HTML = `<p>Thanks <b>both</b>!</p><script>x()</script>` + d.QuoteHTML
	d.Bcc = []string{"secret@example.org"}
	var res SendResult
	if c := e.do("POST", "api/send", d, &res); c != 200 || res.Status != "sent" {
		t.Fatal(c, res)
	}
	sent := e.fake.SentMessages()
	if len(sent) != 1 || len(sent[0].To) != 3 {
		t.Fatalf("smtp got %+v", sent)
	}
	data := string(sent[0].Data)
	if strings.Contains(data, "secret@example.org") || strings.Contains(data, "<script") {
		t.Fatal("Bcc or script leaked")
	}
	for _, want := range []string{"In-Reply-To: <att1@example.org>", "References: <att1@example.org>", "Subject: Re: Notes attached", "multipart/alternative", "text/plain", "Thanks"} {
		if !strings.Contains(data, want) {
			t.Fatalf("missing %q in\n%s", want, data)
		}
	}
	s := e.find("Sent", "Re: Notes attached")
	if !s.Seen {
		t.Fatal("sent copy should be read")
	}
	if !e.find("INBOX", "Notes attached").Answered {
		t.Fatal("original not marked answered")
	}
	// The recipients are remembered.
	var contacts []Contact
	e.do("GET", e.q("api/contacts"), nil, &contacts)
	found := false
	for _, c := range contacts {
		found = found || c.Addr == "secret@example.org"
	}
	if !found {
		t.Fatal("recipients not remembered")
	}
	// Servers that file sent mail themselves: no second copy.
	e.acct.SentCopy = true
	_ = e.a.store.save(e.acct)
	d2 := Draft{Account: e.acct.ID, From: fakemail.User, To: []string{"ada@example.org"}, Subject: "Plain one", Plain: true, Text: "Just text"}
	if c := e.do("POST", "api/send", d2, &res); c != 200 || res.Status != "sent" {
		t.Fatal(c, res)
	}
	if e.page("Sent", 0).Total != 1 {
		t.Fatal("appended although the server files sent mail")
	}
	// Forward carries the attachment from the server.
	var fw Draft
	e.do("GET", e.q("api/compose", "folder", "INBOX", "uid", strconv.Itoa(int(orig.UID)), "mode", "forward"), nil, &fw)
	if fw.Subject != "Fwd: Notes attached" || len(fw.Attachments) != 1 {
		t.Fatalf("forward %+v", fw)
	}
	fw.To = []string{"linus@example.net"}
	fw.HTML = "<p>FYI</p>" + fw.QuoteHTML
	if c := e.do("POST", "api/send", fw, &res); c != 200 || res.Status != "sent" {
		t.Fatal(c, res)
	}
	last := string(e.fake.SentMessages()[2].Data)
	if !strings.Contains(last, `filename=notes.txt`) || !strings.Contains(last, "VGhlIGJ1ZyB3YXMgYSBtb3RoLgo=") || !strings.Contains(last, "Begin forwarded message") {
		t.Fatalf("forward:\n%s", last)
	}
}

func upload(t *testing.T, e *env, name string, data []byte, chunk int) AttRef {
	t.Helper()
	id := ""
	off := 0
	for {
		end := off + chunk
		if end > len(data) {
			end = len(data)
		}
		q := url.Values{"name": {name}, "type": {"text/plain"}}
		if id != "" {
			q = url.Values{"id": {id}, "offset": {strconv.Itoa(off)}}
		}
		req, _ := http.NewRequest("POST", e.srv.URL+"/api/upload?"+q.Encode(), bytes.NewReader(data[off:end]))
		req.Header.Set("Content-Type", "application/octet-stream")
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		var out struct {
			ID    string `json:"id"`
			Size  int64  `json:"size"`
			Error string `json:"error"`
		}
		_ = json.NewDecoder(res.Body).Decode(&out)
		res.Body.Close()
		if res.StatusCode != 200 {
			t.Fatalf("upload: %d %s", res.StatusCode, out.Error)
		}
		id = out.ID
		off = end
		if off >= len(data) {
			return AttRef{Kind: "upload", ID: id, Name: name, Type: "text/plain", Size: out.Size}
		}
	}
}

func TestDraftsAndOutbox(t *testing.T) {
	e := newEnv(t, 0)
	att := upload(t, e, "list.txt", bytes.Repeat([]byte("milk eggs\n"), 1000), 4096)
	d := Draft{Account: e.acct.ID, From: fakemail.User, To: []string{"ada@example.org"}, Subject: "Shopping", HTML: "<p>First</p>", Attachments: []AttRef{att}}
	var saved map[string]any
	if c := e.do("POST", "api/draft", d, &saved); c != 200 {
		t.Fatal(c, saved)
	}
	uid := uint32(saved["draftUid"].(float64))
	if uid == 0 || saved["folder"] != "Drafts" {
		t.Fatal(saved)
	}
	raw, _ := json.Marshal(saved["attachments"])
	var atts []AttRef
	_ = json.Unmarshal(raw, &atts)
	if len(atts) != 1 || atts[0].Kind != "upload" {
		t.Fatalf("draft attachments %+v", atts)
	}
	// Saving again replaces the draft.
	d.HTML, d.DraftUID, d.Attachments = "<p>Second</p>", uid, atts
	if c := e.do("POST", "api/draft", d, &saved); c != 200 {
		t.Fatal(c, saved)
	}
	dp := e.page("Drafts", 0)
	if dp.Total != 1 || dp.Items[0].Subject != "Shopping" || !dp.Items[0].Attach {
		t.Fatalf("drafts: %+v", dp)
	}
	var ed Draft
	e.do("GET", e.q("api/compose", "folder", "Drafts", "uid", strconv.Itoa(int(dp.Items[0].UID)), "mode", "edit"), nil, &ed)
	if !strings.Contains(ed.HTML, "Second") || ed.DraftUID != dp.Items[0].UID || len(ed.Attachments) != 1 || ed.To[0] != "ada@example.org" {
		t.Fatalf("edit draft %+v", ed)
	}
	// Attachments taken from the saved draft on the server.
	if ed.Attachments[0].Kind != "imap" {
		t.Fatalf("edit draft attachments %+v", ed.Attachments)
	}
	// Offline: the message waits in the Outbox.
	e.fake.SMTPDown.Store(true)
	var res SendResult
	if c := e.do("POST", "api/send", ed, &res); c != 200 || res.Status != "outbox" || res.Error == "" {
		t.Fatal(c, res)
	}
	var ob []OutboxItem
	e.do("GET", e.q("api/outbox"), nil, &ob)
	if len(ob) != 1 || ob[0].Subject != "Shopping" || ob[0].Attempts != 1 {
		t.Fatalf("outbox %+v", ob)
	}
	var obMsg struct {
		Message MessageView `json:"message"`
	}
	e.do("GET", e.q("api/message", "src", "outbox", "id", ob[0].ID), nil, &obMsg)
	if len(obMsg.Message.Attachments) != 1 || obMsg.Message.Attachments[0].Name != "list.txt" {
		t.Fatalf("outbox message %+v", obMsg.Message)
	}
	// Retry while still offline keeps it; then online it goes.
	e.do("POST", "api/outbox/retry", localReq{Acct: e.acct.ID, ID: ob[0].ID}, &res)
	if res.Status != "outbox" {
		t.Fatal(res)
	}
	e.fake.SMTPDown.Store(false)
	e.do("POST", "api/outbox/retry", localReq{Acct: e.acct.ID, ID: ob[0].ID}, &res)
	if res.Status != "sent" {
		t.Fatal(res)
	}
	e.do("GET", e.q("api/outbox"), nil, &ob)
	if len(ob) != 0 {
		t.Fatal("outbox not emptied")
	}
	if len(e.fake.SentMessages()) != 1 || !strings.Contains(string(e.fake.SentMessages()[0].Data), `filename=list.txt`) {
		t.Fatalf("not sent with attachment: %d %s", len(e.fake.SentMessages()), e.fake.SentMessages()[0].Data)
	}
	if e.page("Drafts", 0).Total != 0 {
		t.Fatal("draft not removed after sending")
	}
	if e.page("Sent", 0).Total != 1 {
		t.Fatal("no sent copy")
	}
}

func TestUploadLimit(t *testing.T) {
	e := newEnv(t, 0)
	old := maxAttachTotalForTest()
	_ = old
	big := make([]byte, maxUploadChunk+10)
	req, _ := http.NewRequest("POST", e.srv.URL+"/api/upload?name=a.bin", bytes.NewReader(big))
	req.Header.Set("Content-Type", "application/octet-stream")
	res, _ := http.DefaultClient.Do(req)
	if res.StatusCode != 413 {
		t.Fatalf("chunk over 4 MB: %d", res.StatusCode)
	}
	req, _ = http.NewRequest("POST", e.srv.URL+"/api/upload?name=a.bin", strings.NewReader("x"))
	req.Header.Set("Content-Type", "text/plain")
	res, _ = http.DefaultClient.Do(req)
	if res.StatusCode != 415 {
		t.Fatalf("form-style upload: %d", res.StatusCode)
	}
}

func maxAttachTotalForTest() int { return maxAttachTotal }

func TestSaved(t *testing.T) {
	e := newEnv(t, 0)
	allowPrivate = true
	defer func() { allowPrivate = false }()
	// A web server for the remote picture.
	img := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "image/gif")
		_, _ = w.Write([]byte("GIF89a"))
	}))
	defer img.Close()
	html := strings.ReplaceAll(fakemail.HTMLMessage, "https://tracker.example/pixel.gif", img.URL+"/pixel.gif")
	html = strings.ReplaceAll(html, "Your weekly update", "Remote pic")
	if err := e.fake.Append("INBOX", html); err != nil {
		t.Fatal(err)
	}
	at := e.find("INBOX", "Notes attached")
	var m SavedMeta
	if c := e.do("POST", "api/save", map[string]any{"acct": e.acct.ID, "folder": "INBOX", "uid": at.UID, "attachments": false, "media": false}, &m); c != 200 {
		t.Fatal(c)
	}
	var v struct {
		Message MessageView `json:"message"`
	}
	e.do("GET", e.q("api/message", "src", "saved", "id", m.ID), nil, &v)
	if len(v.Message.Attachments) != 0 {
		t.Fatalf("attachment kept although not chosen: %+v", v.Message.Attachments)
	}
	var body string
	e.do("GET", e.q("api/body", "src", "saved", "id", m.ID), nil, &body)
	if !strings.Contains(body, "Here are the notes") || !strings.Contains(body, "Not saved on the UC-1: notes.txt") {
		t.Fatalf("saved body: %s", body)
	}
	var m2 SavedMeta
	e.do("POST", "api/save", map[string]any{"acct": e.acct.ID, "folder": "INBOX", "uid": at.UID, "attachments": true}, &m2)
	e.do("GET", e.q("api/message", "src", "saved", "id", m2.ID), nil, &v)
	if len(v.Message.Attachments) != 1 {
		t.Fatal("attachment not saved")
	}
	var file string
	e.do("GET", e.q("api/part", "src", "saved", "id", m2.ID, "part", v.Message.Attachments[0].Part), nil, &file)
	if file != "The bug was a moth.\n" {
		t.Fatalf("saved attachment %q", file)
	}
	// Images and media: inline and remote pictures are kept on the device.
	rp := e.find("INBOX", "Remote pic")
	var m3 SavedMeta
	e.do("POST", "api/save", map[string]any{"acct": e.acct.ID, "folder": "INBOX", "uid": rp.UID, "media": true}, &m3)
	e.do("GET", e.q("api/body", "src", "saved", "id", m3.ID), nil, &body)
	if !strings.Contains(body, "data:image/gif;base64,R0lGODlh") || !strings.Contains(body, "data:image/png;base64,") {
		t.Fatalf("saved media: %s", body)
	}
	var m4 SavedMeta
	e.do("POST", "api/save", map[string]any{"acct": e.acct.ID, "folder": "INBOX", "uid": rp.UID}, &m4)
	e.do("GET", e.q("api/body", "src", "saved", "id", m4.ID), nil, &body)
	if strings.Contains(body, "data:image/") {
		t.Fatal("pictures kept although not chosen")
	}
	// It stays readable after the original is deleted from the server.
	_ = e.a.expunge(context.Background(), e.acct, "INBOX", []uint32{at.UID})
	e.a.pool.closeAll()
	e.fake.Close()
	e.do("GET", e.q("api/body", "src", "saved", "id", m2.ID), nil, &body)
	if !strings.Contains(body, "Here are the notes") {
		t.Fatal("saved copy not readable offline")
	}
	var list []SavedMeta
	e.do("GET", e.q("api/saved", "q", "notes"), nil, &list)
	if len(list) != 2 {
		t.Fatalf("search saved: %d", len(list))
	}
	var eml string
	e.do("GET", e.q("api/raw", "src", "saved", "id", m2.ID), nil, &eml)
	if !strings.Contains(eml, "Message-ID: <att1@example.org>") {
		t.Fatal("export")
	}
	if c := e.do("POST", "api/saved/delete", localReq{Acct: e.acct.ID, ID: m2.ID}, nil); c != 200 {
		t.Fatal(c)
	}
	e.do("GET", e.q("api/saved"), nil, &list)
	if len(list) != 3 {
		t.Fatalf("after delete: %d", len(list))
	}
}

func TestAccountsStore(t *testing.T) {
	e := newEnv(t, 0)
	// Secrets never go to the browser.
	var page string
	e.do("GET", "", nil, &page)
	var state string
	e.do("GET", "api/state", nil, &state)
	if strings.Contains(page, fakemail.Password) || strings.Contains(state, fakemail.Password) {
		t.Fatal("password sent to the browser")
	}
	info, err := os.Stat(filepath.Join(e.dir, "accounts", e.acct.ID, "account.json"))
	if err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("account file mode %v %v", info.Mode(), err)
	}
	// Update without a password keeps it.
	req := acctReq{ID: e.acct.ID, Provider: "custom", Label: "Home", Name: "Me", Email: fakemail.User, IMAP: e.acct.IMAP, SMTP: e.acct.SMTP, Auth: authPassword, Signature: "-- \nMe"}
	if c := e.do("POST", "api/accounts/update", req, nil); c != 200 {
		t.Fatal(c)
	}
	// Restart: a second instance reads what the first wrote.
	a2, err := newApp(e.dir)
	if err != nil {
		t.Fatal(err)
	}
	got, err := a2.store.get(e.acct.ID)
	if err != nil || got.Label != "Home" || got.Secrets.IMAPPassword != fakemail.Password || got.Signature != "-- \nMe" {
		t.Fatalf("after restart: %+v %v", got, err)
	}
	// A leftover temporary file from a power cut is removed.
	tmp := filepath.Join(e.dir, "accounts", e.acct.ID, "account.json.tmp")
	_ = os.WriteFile(tmp, []byte("{half"), 0o600)
	if _, err := newApp(e.dir); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(tmp); !os.IsNotExist(err) {
		t.Fatal("leftover not cleaned")
	}
	// Connection test: wrong password gives a readable error.
	bad := req
	bad.ID, bad.Password = "", "nope"
	var tr TestResult
	if c := e.do("POST", "api/accounts/test", bad, &tr); c != 200 || tr.OK || !strings.Contains(tr.IMAP, "refused the user name or password") || !strings.Contains(tr.SMTP, "refused") {
		t.Fatalf("%d %+v", c, tr)
	}
	good := req
	good.ID, good.Password = "", fakemail.Password
	if c := e.do("POST", "api/accounts/test", good, &tr); c != 200 || !tr.OK {
		t.Fatalf("%d %+v", c, tr)
	}
	// Adding: tested first; a second account is completely separate.
	var added map[string]any
	if c := e.do("POST", "api/accounts", good, &added); c != 200 {
		t.Fatal(c, added)
	}
	if len(e.a.store.list()) != 2 {
		t.Fatal("not added")
	}
	var r map[string]any
	if c := e.do("POST", "api/accounts", bad, &r); c != 422 {
		t.Fatal("bad account added", c)
	}
	unsupported := good
	unsupported.Provider = "tuta"
	if c := e.do("POST", "api/accounts", unsupported, &r); c != 400 {
		t.Fatal("unsupported provider added", c)
	}
	if c := e.do("POST", "api/accounts/delete", map[string]string{"id": e.acct.ID}, nil); c != 200 {
		t.Fatal(c)
	}
	if _, err := os.Stat(filepath.Join(e.dir, "accounts", e.acct.ID)); !os.IsNotExist(err) {
		t.Fatal("account data not removed")
	}
}

func TestSecurityHeadersAndCrossSite(t *testing.T) {
	e := newEnv(t, 0)
	res, err := http.Get(e.srv.URL + "/")
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	csp := res.Header.Get("Content-Security-Policy")
	if !strings.Contains(csp, "frame-ancestors 'self'") || !strings.Contains(csp, "frame-src 'self'") || strings.Contains(csp, "unsafe-eval") || res.Header.Get("Cache-Control") != "no-store" {
		t.Fatalf("headers %v", res.Header)
	}
	req, _ := http.NewRequest("POST", e.srv.URL+"/api/flags", strings.NewReader(`{}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Sec-Fetch-Site", "cross-site")
	res, _ = http.DefaultClient.Do(req)
	if res.StatusCode != 403 {
		t.Fatalf("cross-site write: %d", res.StatusCode)
	}
	req, _ = http.NewRequest("POST", e.srv.URL+"/api/flags", strings.NewReader(`{}`))
	req.Header.Set("Content-Type", "text/plain")
	res, _ = http.DefaultClient.Do(req)
	if res.StatusCode != 415 {
		t.Fatalf("form-type write: %d", res.StatusCode)
	}
	res, _ = http.Get(e.srv.URL + "/static/app.js")
	if res.Header.Get("Cache-Control") != "public, max-age=31536000, immutable" {
		t.Fatal("bundle not cacheable")
	}
}

func TestIdleConnectionsClose(t *testing.T) {
	old := idleTimeout
	idleTimeout = 100 * time.Millisecond
	defer func() { idleTimeout = old }()
	e := newEnv(t, 1)
	e.page("INBOX", 0)
	if e.a.pool.count() != 1 {
		t.Fatalf("open connections %d", e.a.pool.count())
	}
	time.Sleep(400 * time.Millisecond)
	if e.a.pool.count() != 0 {
		t.Fatal("idle connection not closed")
	}
	// It reconnects on the next use.
	if e.page("INBOX", 0).Total != 3 {
		t.Fatal("reconnect")
	}
}

func TestProviders(t *testing.T) {
	main := 0
	ids := map[string]bool{}
	for _, p := range providers {
		if ids[p.ID] {
			t.Fatalf("duplicate %s", p.ID)
		}
		ids[p.ID] = true
		if p.Main {
			main++
		}
		if p.Supported {
			for _, s := range []Server{p.IMAP, p.SMTP} {
				if !hostRe.MatchString(s.Host) || s.Port == 0 || (s.Security != "tls" && s.Security != "starttls") {
					t.Fatalf("%s: bad server %+v", p.ID, s)
				}
			}
			if p.Help == "" || p.PassLabel == "" {
				t.Fatalf("%s: no help", p.ID)
			}
		} else if p.Why == "" || len(p.Instead) == 0 {
			t.Fatalf("%s: unsupported without explanation", p.ID)
		}
		if p.Source == "" {
			t.Fatalf("%s: no source", p.ID)
		}
	}
	if main != 5 {
		t.Fatalf("main providers %d", main)
	}
	for _, id := range []string{"gmail", "outlook", "office365", "icloud", "yahoo", "aol", "gmx", "mailcom", "mail2world", "proton", "tuta", "hushmail", "mailfence", "kolabnow", "mysudo", "aster", "fastmail", "hey", "zoho", "lycos"} {
		if !ids[id] {
			t.Fatalf("missing %s", id)
		}
	}
	p, ok := providerForAddress("someone@hotmail.com")
	if !ok || p.ID != "outlook" {
		t.Fatal("domain detection")
	}
	g, _ := providerByID("gmx")
	im, sm := g.serversFor("x@gmx.de")
	if im.Host != "imap.gmx.net" || sm.Host != "mail.gmx.net" {
		t.Fatal("gmx.de override")
	}
	ic, _ := providerByID("icloud")
	if ic.userFor("emily@icloud.com") != "emily" || ic.smtpUserFor("emily@icloud.com") != "emily@icloud.com" {
		t.Fatal("icloud user names")
	}
}

func TestMicrosoftDeviceFlow(t *testing.T) {
	polls := 0
	ms := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = r.ParseForm()
		w.Header().Set("Content-Type", "application/json")
		switch {
		case strings.HasSuffix(r.URL.Path, "/devicecode"):
			if r.Form.Get("client_id") != "ms-client" || !strings.Contains(r.Form.Get("scope"), "IMAP.AccessAsUser.All") {
				w.WriteHeader(400)
				return
			}
			_, _ = io.WriteString(w, `{"device_code":"dc","user_code":"ABCD-EFGH","verification_uri":"https://microsoft.com/devicelogin","expires_in":900,"interval":1}`)
		case r.Form.Get("grant_type") == "refresh_token":
			_, _ = io.WriteString(w, `{"access_token":"at2","refresh_token":"rt2","expires_in":3600}`)
		default:
			polls++
			if polls == 1 {
				w.WriteHeader(400)
				_, _ = io.WriteString(w, `{"error":"authorization_pending"}`)
				return
			}
			_, _ = io.WriteString(w, `{"access_token":"at","refresh_token":"rt","expires_in":1,"id_token":"x.eyJlbWFpbCI6Im1lQG91dGxvb2suY29tIn0.y"}`)
		}
	}))
	defer ms.Close()
	old := msAuthority
	msAuthority = ms.URL
	defer func() { msAuthority = old }()
	a, err := newApp(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := a.startMicrosoft(); err == nil || !strings.Contains(err.Error(), "client) ID") {
		t.Fatal("no client id should explain", err)
	}
	t.Setenv("EMAIL_MS_CLIENT_ID", "ms-client")
	fl, info, err := a.startMicrosoft()
	if err != nil || info["userCode"] != "ABCD-EFGH" {
		t.Fatal(err, info)
	}
	if st, err := a.pollMicrosoft(fl.id); err != nil || st != "pending" {
		t.Fatal(st, err)
	}
	a.flows.mu.Lock()
	fl.nextPoll = time.Time{}
	a.flows.mu.Unlock()
	if st, err := a.pollMicrosoft(fl.id); err != nil || st != "done" {
		t.Fatal(st, err)
	}
	tok, ok := a.flows.take(fl.id, "microsoft")
	if !ok || tok.Refresh != "rt" || tok.Email != "me@outlook.com" {
		t.Fatalf("%+v", tok)
	}
	acct := &Account{Provider: "outlook", Email: "me@outlook.com", Auth: authMicrosoft, IMAP: srv("outlook.office365.com", 993, "tls"), SMTP: srv("smtp-mail.outlook.com", 587, "starttls"),
		Secrets: Secrets{RefreshToken: tok.Refresh, AccessToken: tok.Access, Expiry: tok.Expiry}}
	if err := a.store.add(acct); err != nil {
		t.Fatal(err)
	}
	// The token expires at once: the next use refreshes and stores the
	// rotated refresh token.
	at, err := a.accessToken(context.Background(), acct)
	if err != nil || at != "at2" {
		t.Fatal(at, err)
	}
	got, _ := a.store.get(acct.ID)
	if got.Secrets.RefreshToken != "rt2" {
		t.Fatal("rotated refresh token not stored")
	}
	if x, _, _ := (&xoauth2{user: "u", token: "t"}).Start(); x != "XOAUTH2" {
		t.Fatal("mechanism")
	}
}

func TestGoogleFlowPaste(t *testing.T) {
	g := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = r.ParseForm()
		if r.Form.Get("code") != "the-code" || r.Form.Get("code_verifier") == "" || r.Form.Get("redirect_uri") != googleRedirect {
			w.WriteHeader(400)
			_, _ = io.WriteString(w, `{"error":"invalid_grant"}`)
			return
		}
		_, _ = io.WriteString(w, `{"access_token":"gat","refresh_token":"grt","expires_in":3600}`)
	}))
	defer g.Close()
	old := googleTokenURL
	googleTokenURL = g.URL
	defer func() { googleTokenURL = old }()
	t.Setenv("EMAIL_GOOGLE_CLIENT_ID", "g-client")
	a, _ := newApp(t.TempDir())
	fl, u, err := a.startGoogle("me@gmail.com")
	if err != nil || !strings.Contains(u, "code_challenge_method=S256") || !strings.Contains(u, "login_hint=me%40gmail.com") {
		t.Fatal(u, err)
	}
	if err := a.finishGoogle(fl.id, "http://127.0.0.1:53682/?state=wrong&code=the-code"); err == nil {
		t.Fatal("wrong state accepted")
	}
	if err := a.finishGoogle(fl.id, "http://127.0.0.1:53682/?state="+fl.state+"&code=the-code&scope=x"); err != nil {
		t.Fatal(err)
	}
	if tok, ok := a.flows.take(fl.id, "google"); !ok || tok.Refresh != "grt" {
		t.Fatal(tok)
	}
}

func TestOfflineSendWithUploadGoesToOutbox(t *testing.T) {
	e := newEnv(t, 0)
	att := upload(t, e, "offline.txt", []byte("kept on the device\n"), 1024)
	d := Draft{Account: e.acct.ID, From: fakemail.User, To: []string{"ada@example.org"}, Subject: "Offline", HTML: "<p>Later</p>", Attachments: []AttRef{att}}
	var saved map[string]any
	if c := e.do("POST", "api/draft", d, &saved); c != 200 {
		t.Fatal(c, saved)
	}
	d.DraftUID = uint32(saved["draftUid"].(float64))
	e.a.pool.closeAll()
	e.fake.Close() // the server is gone: no IMAP, no SMTP
	var res SendResult
	if c := e.do("POST", "api/send", d, &res); c != 200 || res.Status != "outbox" {
		t.Fatal(c, res)
	}
	var obMsg struct {
		Message MessageView `json:"message"`
	}
	e.do("GET", e.q("api/message", "src", "outbox", "id", res.ID), nil, &obMsg)
	if len(obMsg.Message.Attachments) != 1 || obMsg.Message.Attachments[0].Name != "offline.txt" {
		t.Fatalf("outbox copy %+v", obMsg.Message)
	}
}
