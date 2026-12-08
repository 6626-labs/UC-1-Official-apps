package main

import (
	"bufio"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"syscall"
	"time"

	"github.com/emersion/go-imap/v2"
	"github.com/emersion/go-imap/v2/imapclient"
	"github.com/emersion/go-message/textproto"

	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

// Saved messages are copies kept on the UC-1, readable when the original
// is gone from the server or the device is offline. Each one is a folder:
//
//	saved/<id>/message.eml   the message (attachments and pictures only if chosen)
//	saved/<id>/meta.json     list row, options, search text
//	saved/<id>/parts/r<n>    remote pictures fetched when "images and media" was chosen

const (
	maxSavedMessage = 60 << 20
	maxRemoteImages = 40
	maxRemoteImage  = 5 << 20
	maxRemoteTotal  = 20 << 20
	savedTextIndex  = 8 << 10
)

// SavedMeta describes a saved message.
type SavedMeta struct {
	Format      int               `json:"format"`
	ID          string            `json:"id"`
	Subject     string            `json:"subject"`
	From        Addr              `json:"from"`
	To          []Addr            `json:"to"`
	Date        time.Time         `json:"date"`
	SavedAt     time.Time         `json:"savedAt"`
	Folder      string            `json:"folder"`
	Size        int64             `json:"size"`
	Attachments bool              `json:"attachments"`
	Media       bool              `json:"media"`
	HasAttach   bool              `json:"hasAttach"`
	Preview     string            `json:"preview"`
	Text        string            `json:"text"` // for search
	Remote      map[string]string `json:"remote,omitempty"`
}

func (a *app) savedDir(acct string) string { return filepath.Join(a.store.acctDir(acct), "saved") }

func (a *app) savedFile(acct, id string) (string, error) {
	if !validID(id) {
		return "", userErr(400, "Unknown saved message.")
	}
	p := filepath.Join(a.savedDir(acct), id, "message.eml")
	if _, err := os.Stat(p); err != nil {
		return "", userErr(404, "That saved message is no longer on this UC-1.")
	}
	return p, nil
}

func (a *app) savedMeta(acct, id string) (*SavedMeta, error) {
	if !validID(id) {
		return nil, userErr(400, "Unknown saved message.")
	}
	raw, err := os.ReadFile(filepath.Join(a.savedDir(acct), id, "meta.json"))
	if err != nil {
		return nil, userErr(404, "That saved message is no longer on this UC-1.")
	}
	var m SavedMeta
	if err := json.Unmarshal(raw, &m); err != nil {
		return nil, err
	}
	return &m, nil
}

// savedList lists saved messages, newest first, optionally filtered.
func (a *app) savedList(acct, q string) []SavedMeta {
	entries, _ := os.ReadDir(a.savedDir(acct))
	words := strings.Fields(strings.ToLower(q))
	out := []SavedMeta{}
	for _, e := range entries {
		if !e.IsDir() || !validID(e.Name()) {
			continue
		}
		m, err := a.savedMeta(acct, e.Name())
		if err != nil {
			continue
		}
		if len(words) > 0 {
			hay := strings.ToLower(m.Subject + " " + m.From.Name + " " + m.From.Addr + " " + m.Text)
			for _, t := range m.To {
				hay += " " + strings.ToLower(t.Name+" "+t.Addr)
			}
			match := true
			for _, w := range words {
				if !strings.Contains(hay, w) {
					match = false
					break
				}
			}
			if !match {
				continue
			}
		}
		m.Text, m.Remote = "", nil
		out = append(out, *m)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].SavedAt.After(out[j].SavedAt) })
	return out
}

// saveMessage copies a message from the server to the device.
func (a *app) saveMessage(ctx context.Context, acct *Account, folder string, uid uint32, withAttach, withMedia bool) (*SavedMeta, error) {
	id := web.NewID()
	dir := filepath.Join(a.savedDir(acct.ID), id)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	ok := false
	defer func() {
		if !ok {
			_ = os.RemoveAll(dir)
		}
	}()
	full := filepath.Join(a.store.tmpDir(), "save-"+id+".eml")
	defer os.Remove(full)
	if err := a.fetchRaw(ctx, acct, folder, uid, full); err != nil {
		return nil, err
	}
	final := filepath.Join(dir, "message.eml")
	if withAttach && withMedia {
		if err := os.Rename(full, final+".tmp"); err != nil {
			return nil, err
		}
	} else {
		if err := rewriteWithout(full, final+".tmp", func(p partInfo) bool {
			if p.Type == "text/plain" || p.Type == "text/html" {
				return p.isAttachment() && !withAttach
			}
			if p.isAttachment() {
				return !withAttach
			}
			return !withMedia // inline pictures
		}); err != nil {
			return nil, err
		}
	}
	if f, err := os.Open(final + ".tmp"); err == nil {
		_ = f.Sync()
		f.Close()
	}
	if err := os.Rename(final+".tmp", final); err != nil {
		return nil, err
	}
	l, err := loadFile(ctx, final, "")
	if err != nil {
		return nil, err
	}
	v := l.view
	m := &SavedMeta{Format: dataFormat, ID: id, Subject: v.Subject, To: v.To, Date: v.Date, SavedAt: time.Now().UTC(),
		Folder: folder, Size: v.Size, Attachments: withAttach, Media: withMedia}
	if len(v.From) > 0 {
		m.From = v.From[0]
	}
	for _, at := range v.Attachments {
		if !at.Inline {
			m.HasAttach = true
		}
	}
	text := l.text
	if text == "" {
		text = htmlToText(l.html, savedTextIndex)
	}
	m.Preview = collapse(stripQuoted(text), 180)
	m.Text = clip(strings.Join(strings.Fields(text), " "), savedTextIndex)
	if withMedia && l.html != "" {
		m.Remote = a.fetchRemoteImages(ctx, l.html, filepath.Join(dir, "parts"))
	}
	if err := writeJSONFile(filepath.Join(dir, "meta.json"), m); err != nil {
		return nil, err
	}
	ok = true
	return m, nil
}

// fetchRaw streams a whole message from the server into a file.
func (a *app) fetchRaw(ctx context.Context, acct *Account, folder string, uid uint32, path string) error {
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o600)
	if err != nil {
		return err
	}
	defer f.Close()
	err = a.pool.with(ctx, acct, func(ic *imapConn) error {
		if _, _, err := ic.selectBox(folder); err != nil {
			return err
		}
		if _, err := f.Seek(0, 0); err != nil {
			return err
		}
		_ = f.Truncate(0)
		var set imap.UIDSet
		set.AddNum(imap.UID(uid))
		cmd := ic.c.Fetch(set, &imap.FetchOptions{UID: true, BodySection: []*imap.FetchItemBodySection{{Peek: true}}})
		defer cmd.Close()
		found := false
		for msg := cmd.Next(); msg != nil; msg = cmd.Next() {
			for item := msg.Next(); item != nil; item = msg.Next() {
				if bs, ok := item.(imapclient.FetchItemDataBodySection); ok && bs.Literal != nil && !found {
					found = true
					if bs.Literal.Size() > maxSavedMessage {
						return userErr(413, "This message is larger than 60 MB, too large to save on the UC-1.")
					}
					if _, err := io.Copy(f, bs.Literal); err != nil {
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
		return friendly(acct.IMAP.Host, err)
	}
	return f.Sync()
}

// rewriteWithout copies a message, replacing the parts drop selects with a
// short note, keeping everything else byte for byte.
func rewriteWithout(src, dst string, drop func(partInfo) bool) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.OpenFile(dst, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o600)
	if err != nil {
		return err
	}
	bw := bufio.NewWriter(out)
	br := bufio.NewReader(in)
	h, err := textproto.ReadHeader(br)
	if err != nil {
		out.Close()
		return err
	}
	if err := copyEntity(bw, h, br, nil, true, drop); err != nil {
		out.Close()
		return err
	}
	if err := bw.Flush(); err != nil {
		out.Close()
		return err
	}
	return out.Close()
}

func copyEntity(w io.Writer, h textproto.Header, body io.Reader, path []int, root bool, drop func(partInfo) bool) error {
	return copyPart(func(h textproto.Header) (io.Writer, error) { return w, textproto.WriteHeader(w, h) }, h, body, path, root, drop)
}

// copyPart writes one entity through create, which writes its header and
// returns where its body goes.
func copyPart(create func(textproto.Header) (io.Writer, error), h textproto.Header, body io.Reader, path []int, root bool, drop func(partInfo) bool) error {
	mt, params, _ := mime.ParseMediaType(h.Get("Content-Type"))
	mt = strings.ToLower(mt)
	if strings.HasPrefix(mt, "multipart/") && params["boundary"] != "" {
		w, err := create(h)
		if err != nil {
			return err
		}
		mr := textproto.NewMultipartReader(body, params["boundary"])
		mw := textproto.NewMultipartWriter(w)
		if err := mw.SetBoundary(params["boundary"]); err != nil {
			return err
		}
		for i := 1; ; i++ {
			p, err := mr.NextPart()
			if err == io.EOF {
				break
			}
			if err != nil {
				return err
			}
			child := append(append([]int(nil), path...), i)
			if err := copyPart(mw.CreatePart, p.Header, p, child, false, drop); err != nil {
				return err
			}
		}
		return mw.Close()
	}
	if root {
		path = []int{1}
	}
	if mt == "" {
		mt = "text/plain"
	}
	info := partInfo{Path: path, Type: mt, CID: strings.Trim(h.Get("Content-Id"), "<> ")}
	if d, dp, err := mime.ParseMediaType(h.Get("Content-Disposition")); err == nil {
		info.Disp, info.Name = strings.ToLower(d), dp["filename"]
	}
	if info.Name == "" {
		info.Name = params["name"]
	}
	if !root && drop(info) {
		n, err := io.Copy(io.Discard, body)
		if err != nil {
			return err
		}
		var nh textproto.Header
		nh.Set("Content-Type", "text/plain; charset=utf-8")
		nh.Set("Content-Disposition", "inline")
		nh.Set("X-UC1-Removed", "1")
		w, err := create(nh)
		if err != nil {
			return err
		}
		name := decodeWord(info.Name)
		if name == "" {
			name = "a " + info.Type + " part"
		}
		_, err = fmt.Fprintf(w, "[Not saved on the UC-1: %s, about %s]\r\n", name, humanSize(n))
		return err
	}
	w, err := create(h)
	if err != nil {
		return err
	}
	_, err = io.Copy(w, body)
	return err
}

func humanSize(n int64) string {
	switch {
	case n < 1000:
		return fmt.Sprintf("%d bytes", n)
	case n < 1000*1000:
		return fmt.Sprintf("%.0f kB", float64(n)/1000)
	}
	return fmt.Sprintf("%.1f MB", float64(n)/1000/1000)
}

// fetchRemoteImages downloads the pictures an HTML message loads from the
// web, so the saved copy shows them offline. Only public web addresses are
// fetched, with size and count limits.
func (a *app) fetchRemoteImages(ctx context.Context, htmlSrc, dir string) map[string]string {
	urls := map[string]bool{}
	var order []string
	collect := func(u string) string {
		if !urls[u] && len(order) < maxRemoteImages {
			urls[u] = true
			order = append(order, u)
		}
		return ""
	}
	sanitizeHTML(htmlSrc, sanitizeOpts{Remote: collect})
	out := map[string]string{}
	total := int64(0)
	for i, u := range order {
		if total > maxRemoteTotal {
			break
		}
		name := fmt.Sprintf("r%d", i+1)
		n, typ, err := a.download(ctx, u, filepath.Join(dir, name))
		if err != nil {
			continue
		}
		total += n
		out[u] = name + "|" + typ
	}
	return out
}

var errPrivate = errors.New("address not allowed")

// remoteHTTP refuses private, loopback and link-local addresses at connect
// time, so a message cannot make the UC-1 reach into the local network.
var remoteHTTP = &http.Client{
	Timeout: 20 * time.Second,
	Transport: &http.Transport{
		DialContext: (&net.Dialer{Timeout: 10 * time.Second, Control: func(_, address string, _ syscall.RawConn) error {
			host, _, err := net.SplitHostPort(address)
			if err != nil {
				return err
			}
			ip := net.ParseIP(host)
			if ip == nil || !publicIP(ip) {
				return errPrivate
			}
			return nil
		}}).DialContext,
		TLSHandshakeTimeout:   10 * time.Second,
		ResponseHeaderTimeout: 15 * time.Second,
		MaxIdleConns:          2,
		IdleConnTimeout:       10 * time.Second,
	},
	CheckRedirect: func(req *http.Request, via []*http.Request) error {
		if len(via) >= 3 || (req.URL.Scheme != "https" && req.URL.Scheme != "http") {
			return errPrivate
		}
		return nil
	},
}

// allowPrivate lets tests fetch from a local server.
var allowPrivate = false

func publicIP(ip net.IP) bool {
	if allowPrivate {
		return true
	}
	return !(ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() ||
		ip.IsMulticast() || ip.IsUnspecified() || ip.IsInterfaceLocalMulticast())
}

func (a *app) download(ctx context.Context, raw, path string) (int64, string, error) {
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Host == "" {
		return 0, "", errPrivate
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return 0, "", err
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 (compatible; Mail)")
	res, err := remoteHTTP.Do(req)
	if err != nil {
		return 0, "", err
	}
	defer res.Body.Close()
	typ := strings.ToLower(strings.TrimSpace(strings.Split(res.Header.Get("Content-Type"), ";")[0]))
	if res.StatusCode != 200 || !dataImg.MatchString("data:"+typ+";base64,A") {
		return 0, "", errPrivate
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return 0, "", err
	}
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o600)
	if err != nil {
		return 0, "", err
	}
	n, err := io.Copy(f, io.LimitReader(res.Body, maxRemoteImage+1))
	cerr := f.Close()
	if err == nil {
		err = cerr
	}
	if err != nil || n > maxRemoteImage {
		_ = os.Remove(path)
		return 0, "", errPrivate
	}
	return n, typ, nil
}

// loadSaved opens a saved message.
func (a *app) loadSaved(ctx context.Context, acct, id string) (*loaded, *SavedMeta, error) {
	m, err := a.savedMeta(acct, id)
	if err != nil {
		return nil, nil, err
	}
	file, err := a.savedFile(acct, id)
	if err != nil {
		return nil, nil, err
	}
	l, err := loadFile(ctx, file, "saved\x00"+acct+"\x00"+id)
	if err != nil {
		return nil, nil, err
	}
	l.view.Folder = "local:saved"
	return l, m, nil
}

// savedRemap shows a saved copy's downloaded pictures as data: URIs.
func (a *app) savedRemap(acct string, m *SavedMeta) func(string) string {
	if len(m.Remote) == 0 {
		return nil
	}
	dir := filepath.Join(a.savedDir(acct), m.ID, "parts")
	budget := maxRemoteTotal
	return func(u string) string {
		v, ok := m.Remote[u]
		if !ok {
			return ""
		}
		name, typ, _ := strings.Cut(v, "|")
		if !validID(name+"xxx") || !dataImg.MatchString("data:"+typ+";base64,A") {
			return ""
		}
		raw, err := os.ReadFile(filepath.Join(dir, name))
		if err != nil || len(raw) > budget {
			return ""
		}
		budget -= len(raw)
		return "data:" + typ + ";base64," + base64.StdEncoding.EncodeToString(raw)
	}
}

func (a *app) deleteSaved(acct, id string) error {
	if !validID(id) {
		return userErr(400, "Unknown saved message.")
	}
	dir := filepath.Join(a.savedDir(acct), id)
	if _, err := os.Stat(dir); err != nil {
		return userErr(404, "That saved message is no longer on this UC-1.")
	}
	// Remove the meta first: a half-removed folder is then simply ignored.
	_ = os.Remove(filepath.Join(dir, "meta.json"))
	return os.RemoveAll(dir)
}
