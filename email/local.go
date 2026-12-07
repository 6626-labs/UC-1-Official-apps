package main

import (
	"bufio"
	"context"
	"errors"
	"io"
	"os"
	"strings"

	"github.com/emersion/go-message"
	_ "github.com/emersion/go-message/charset" // charset decoding for go-message
	"github.com/emersion/go-message/mail"
)

// Messages kept on the device (Outbox, Saved) are .eml files. They are
// read part by part, streamed from the file, with the same part numbers
// as IMAP sections so the rest of the app treats both alike.

type fileSource struct{ path string }

func openEntity(path string) (*message.Entity, *os.File, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, nil, err
	}
	e, err := message.Read(bufio.NewReader(f))
	if err != nil && !message.IsUnknownCharset(err) && !message.IsUnknownEncoding(err) {
		f.Close()
		return nil, nil, err
	}
	return e, f, nil
}

// walkEntity visits the leaves of a message with IMAP-style paths. visit
// returns true to stop.
func walkEntity(e *message.Entity, path []int, root bool, visit func([]int, *message.Entity) bool) (bool, error) {
	if mr := e.MultipartReader(); mr != nil {
		for i := 1; ; i++ {
			p, err := mr.NextPart()
			if err == io.EOF {
				return false, nil
			}
			if err != nil && !message.IsUnknownCharset(err) && !message.IsUnknownEncoding(err) {
				return false, err
			}
			if i > 300 {
				return true, nil
			}
			child := append(append([]int(nil), path...), i)
			if stop, err := walkEntity(p, child, false, visit); stop || err != nil {
				return stop, err
			}
		}
	}
	if root {
		path = []int{1}
	}
	return visit(path, e), nil
}

func entityPart(path []int, e *message.Entity) partInfo {
	t, params, _ := e.Header.ContentType()
	if t == "" {
		t = "text/plain"
	}
	p := partInfo{Path: path, Type: strings.ToLower(t), Encoding: "binary"}
	if strings.HasPrefix(p.Type, "text/") {
		p.Charset = "utf-8" // go-message has already decoded it
	}
	disp, dparams, _ := e.Header.ContentDisposition()
	p.Disp = strings.ToLower(disp)
	p.Name = dparams["filename"]
	if p.Name == "" {
		p.Name = params["name"]
	}
	p.CID = strings.Trim(e.Header.Get("Content-Id"), "<> ")
	if p.Type == "message/rfc822" && p.Name == "" {
		p.Name = "Attached message.eml"
	}
	return p
}

// fileParts lists the leaves of an .eml file with their sizes.
func fileParts(path string) ([]partInfo, *message.Entity, error) {
	e, f, err := openEntity(path)
	if err != nil {
		return nil, nil, err
	}
	defer f.Close()
	var out []partInfo
	_, err = walkEntity(e, nil, true, func(p []int, pe *message.Entity) bool {
		info := entityPart(p, pe)
		n, _ := io.Copy(io.Discard, pe.Body)
		info.Size = n
		out = append(out, info)
		return false
	})
	return out, e, err
}

func (s *fileSource) read(_ context.Context, want partInfo, limit int64, fn func(io.Reader) error) error {
	e, f, err := openEntity(s.path)
	if err != nil {
		return err
	}
	defer f.Close()
	found := false
	var ferr error
	_, err = walkEntity(e, nil, true, func(p []int, pe *message.Entity) bool {
		if sectionKey(p) != want.section() {
			return false
		}
		found = true
		var r io.Reader = pe.Body
		if limit > 0 {
			r = io.LimitReader(r, limit+1)
		}
		ferr = fn(r)
		return true
	})
	if ferr != nil {
		return ferr
	}
	if err != nil {
		return err
	}
	if !found {
		return userErr(404, "That part of the message was not found.")
	}
	return nil
}

func mailAddrs(h mail.Header, key string) []Addr {
	list, _ := h.AddressList(key)
	out := make([]Addr, 0, len(list))
	for _, a := range list {
		out = append(out, Addr{Name: a.Name, Addr: a.Address})
	}
	return out
}

// loadFile reads a local .eml into the same shape as a server message.
func loadFile(ctx context.Context, path, key string) (*loaded, error) {
	parts, e, err := fileParts(path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil, userErr(404, "That message is no longer on this UC-1.")
		}
		return nil, err
	}
	h := mail.Header{Header: e.Header}
	l := &loaded{key: key, parts: parts, src: &fileSource{path: path}}
	v := &l.view
	v.Subject, _ = h.Subject()
	v.From, v.To, v.Cc, v.Bcc, v.ReplyTo = mailAddrs(h, "From"), mailAddrs(h, "To"), mailAddrs(h, "Cc"), mailAddrs(h, "Bcc"), mailAddrs(h, "Reply-To")
	v.Date, _ = h.Date()
	if id, err := h.MessageID(); err == nil && id != "" {
		v.MessageID = "<" + id + ">"
	}
	if refs, err := h.MsgIDList("References"); err == nil {
		for _, r := range refs {
			v.References = append(v.References, "<"+r+">")
		}
	}
	v.Seen = true
	if info, err := os.Stat(path); err == nil {
		v.Size = info.Size()
	}
	if err := fill(ctx, l); err != nil {
		return nil, err
	}
	return l, nil
}
