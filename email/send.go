package main

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/mail"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/emersion/go-imap/v2"
	"github.com/emersion/go-sasl"
	"github.com/emersion/go-smtp"

	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

// dialSMTP connects and signs in to the account's outgoing server.
func (a *app) dialSMTP(ctx context.Context, acct *Account) (*smtp.Client, error) {
	host := acct.SMTP.Host
	addr := net.JoinHostPort(host, strconv.Itoa(acct.SMTP.Port))
	d := &net.Dialer{Timeout: dialTimeout}
	cfg := &tls.Config{ServerName: host, MinVersion: tls.VersionTLS12}
	var c *smtp.Client
	switch acct.SMTP.Security {
	case "tls":
		conn, err := tls.DialWithDialer(d, "tcp", addr, cfg)
		if err != nil {
			return nil, friendly(host, err)
		}
		c = smtp.NewClient(conn)
	case "starttls":
		conn, err := d.DialContext(ctx, "tcp", addr)
		if err != nil {
			return nil, friendly(host, err)
		}
		c, err = smtp.NewClientStartTLS(conn, cfg)
		if err != nil {
			conn.Close()
			return nil, friendly(host, err)
		}
	default:
		conn, err := d.DialContext(ctx, "tcp", addr)
		if err != nil {
			return nil, friendly(host, err)
		}
		c = smtp.NewClient(conn)
	}
	c.CommandTimeout = time.Minute
	c.SubmissionTimeout = 5 * time.Minute
	if err := c.Hello("uc1.localdomain"); err != nil {
		c.Close()
		return nil, friendly(host, err)
	}
	var auth sasl.Client
	user := acct.smtpUser()
	if acct.Auth == authPassword {
		pass := acct.smtpPass()
		if pass == "" {
			c.Close()
			return nil, userErr(401, "No password is saved for "+acct.Email+". Open Settings and enter it.")
		}
		if ok, _ := c.Extension("AUTH"); !ok {
			c.Close()
			return nil, userErr(502, host+" does not offer sign-in. Check the outgoing server and its port (usually 465 or 587).")
		}
		if c.SupportsAuth("PLAIN") {
			auth = sasl.NewPlainClient("", user, pass)
		} else {
			auth = sasl.NewLoginClient(user, pass)
		}
	} else {
		tok, err := a.accessToken(ctx, acct)
		if err != nil {
			c.Close()
			return nil, err
		}
		auth = &xoauth2{user: user, token: tok}
	}
	if err := c.Auth(auth); err != nil {
		c.Close()
		var se *smtp.SMTPError
		if errors.As(err, &se) && (se.Code == 535 || se.Code == 534 || se.Code == 530) {
			if acct.Auth != authPassword {
				return nil, userErr(401, fmt.Sprintf("%s refused the sign-in for %s. Sign in again in Settings; for Microsoft 365 your organization must allow SMTP sign-in.", host, acct.Email))
			}
			return nil, userErr(401, fmt.Sprintf("%s refused the user name or password (%s). %s", host, clip(se.Message, 160), authHint))
		}
		return nil, friendly(host, err)
	}
	return c, nil
}

// smtpSend sends a message file.
func (a *app) smtpSend(ctx context.Context, acct *Account, from string, rcpts []string, path string) error {
	c, err := a.dialSMTP(ctx, acct)
	if err != nil {
		return err
	}
	defer c.Close()
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	defer f.Close()
	done := make(chan struct{})
	defer close(done)
	go func() {
		select {
		case <-ctx.Done():
			c.Close()
		case <-done:
		}
	}()
	if err := c.SendMail(from, rcpts, stripBcc(f)); err != nil {
		var se *smtp.SMTPError
		if errors.As(err, &se) {
			if se.Code == 552 || se.Code == 523 {
				return userErr(413, acct.SMTP.Host+" refused the message because it is too large. Remove some attachments.")
			}
			return userErr(502, fmt.Sprintf("%s refused the message: %s", acct.SMTP.Host, clip(se.Message, 240)))
		}
		return friendly(acct.SMTP.Host, err)
	}
	_ = c.Quit()
	return nil
}

// appendFile stores a message file in a server folder and returns its UID
// when the server says (UIDPLUS).
func (a *app) appendFile(ctx context.Context, acct *Account, folder, path string, flags []imap.Flag) (uint32, error) {
	f, err := os.Open(path)
	if err != nil {
		return 0, err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return 0, err
	}
	var uid uint32
	err = a.pool.with(ctx, acct, func(ic *imapConn) error {
		if _, err := f.Seek(0, 0); err != nil {
			return err
		}
		cmd := ic.c.Append(folder, info.Size(), &imap.AppendOptions{Flags: flags, Time: time.Now()})
		if _, err := copyN(cmd, f, info.Size()); err != nil {
			cmd.Close()
			return err
		}
		if err := cmd.Close(); err != nil {
			return err
		}
		data, err := cmd.Wait()
		if err != nil {
			return err
		}
		uid = uint32(data.UID)
		if ic.selected == folder {
			ic.selected = "" // counts changed: select again next time
		}
		return nil
	})
	if err != nil {
		return 0, friendly(acct.IMAP.Host, err)
	}
	return uid, nil
}

func copyN(w interface{ Write([]byte) (int, error) }, f *os.File, n int64) (int64, error) {
	buf := make([]byte, 32<<10)
	var done int64
	for done < n {
		k, err := f.Read(buf)
		if k > 0 {
			if _, werr := w.Write(buf[:k]); werr != nil {
				return done, werr
			}
			done += int64(k)
		}
		if err != nil {
			if done == n {
				break
			}
			return done, err
		}
	}
	return done, nil
}

// findByMessageID looks a message up by its Message-ID (servers without
// UIDPLUS do not say what UID an appended message got).
func (a *app) findByMessageID(ctx context.Context, acct *Account, folder, msgID string) uint32 {
	var uid uint32
	_ = a.pool.with(ctx, acct, func(ic *imapConn) error {
		if _, _, err := ic.selectBox(folder); err != nil {
			return err
		}
		data, err := ic.c.UIDSearch(&imap.SearchCriteria{Header: []imap.SearchCriteriaHeaderField{{Key: "Message-ID", Value: msgID}}}, nil).Wait()
		if err != nil {
			return err
		}
		for _, u := range data.AllUIDs() {
			if uint32(u) > uid {
				uid = uint32(u)
			}
		}
		return nil
	})
	return uid
}

// ---- outbox ----------------------------------------------------------------

// OutboxItem is a message waiting on the device to be sent.
type OutboxItem struct {
	Format    int       `json:"format"`
	ID        string    `json:"id"`
	From      string    `json:"from"`
	Rcpts     []string  `json:"rcpts"`
	To        []string  `json:"to"`
	Subject   string    `json:"subject"`
	Created   time.Time `json:"created"`
	Tried     time.Time `json:"tried"`
	Error     string    `json:"error"`
	Attempts  int       `json:"attempts"`
	Reply     *MsgRef   `json:"reply,omitempty"`
	Forward   *MsgRef   `json:"forward,omitempty"`
	DraftUID  uint32    `json:"draftUid,omitempty"`
	MessageID string    `json:"messageId"`
	Size      int64     `json:"size"`
}

func (a *app) outboxDir(acct string) string { return filepath.Join(a.store.acctDir(acct), "outbox") }

func (a *app) outboxFile(acct, id string) (string, error) {
	if !validID(id) {
		return "", userErr(400, "Unknown Outbox message.")
	}
	p := filepath.Join(a.outboxDir(acct), id+".eml")
	if _, err := os.Stat(p); err != nil {
		return "", userErr(404, "That message is no longer in the Outbox.")
	}
	return p, nil
}

func (a *app) outbox(acct string) []OutboxItem {
	entries, _ := os.ReadDir(a.outboxDir(acct))
	out := []OutboxItem{}
	for _, e := range entries {
		if !strings.HasSuffix(e.Name(), ".json") {
			continue
		}
		raw, err := os.ReadFile(filepath.Join(a.outboxDir(acct), e.Name()))
		if err != nil {
			continue
		}
		var it OutboxItem
		if json.Unmarshal(raw, &it) == nil && validID(it.ID) {
			if _, err := os.Stat(filepath.Join(a.outboxDir(acct), it.ID+".eml")); err == nil {
				out = append(out, it)
			}
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Created.After(out[j].Created) })
	return out
}

func (a *app) removeOutbox(acct, id string) {
	if !validID(id) {
		return
	}
	_ = os.Remove(filepath.Join(a.outboxDir(acct), id+".json"))
	_ = os.Remove(filepath.Join(a.outboxDir(acct), id+".eml"))
	syncDir(a.outboxDir(acct))
}

// SendResult tells the page what happened to a message.
type SendResult struct {
	Status  string `json:"status"` // sent or outbox
	Error   string `json:"error,omitempty"`
	Warning string `json:"warning,omitempty"`
	ID      string `json:"id,omitempty"`
}

// send builds a message into the Outbox, then tries to send it. If sending
// fails it stays in the Outbox to retry or edit.
func (a *app) send(ctx context.Context, acct *Account, d *Draft) (*SendResult, error) {
	id := web.NewID()
	dir := a.outboxDir(acct.ID)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	b, err := a.buildMessage(ctx, acct, d, filepath.Join(dir, id+".eml"), true)
	if err != nil {
		return nil, err
	}
	it := OutboxItem{Format: dataFormat, ID: id, From: b.from, Rcpts: b.rcpts, To: d.To, Subject: d.Subject, Created: time.Now().UTC(),
		Reply: d.Reply, Forward: d.Forward, DraftUID: d.DraftUID, MessageID: "<" + b.msgID + ">", Size: b.size}
	if err := writeJSONFile(filepath.Join(dir, id+".json"), it); err != nil {
		_ = os.Remove(b.path)
		return nil, err
	}
	// The message is safe on the device: what it was built from can go.
	if d.OutboxID != "" && d.OutboxID != id {
		a.removeOutbox(acct.ID, d.OutboxID)
	}
	a.removeUploads(d.Attachments)
	var to []*mail.Address
	if lists, err := parseRecipients(d.To, d.Cc, d.Bcc); err == nil {
		for _, l := range lists {
			to = append(to, l...)
		}
	}
	a.store.addContacts(acct.ID, to)
	return a.deliver(ctx, acct, it), nil
}

// deliver sends an Outbox message and files it.
func (a *app) deliver(ctx context.Context, acct *Account, it OutboxItem) *SendResult {
	path := filepath.Join(a.outboxDir(acct.ID), it.ID+".eml")
	sctx, cancel := context.WithTimeout(ctx, 5*time.Minute)
	defer cancel()
	err := a.smtpSend(sctx, acct, it.From, it.Rcpts, path)
	if err != nil {
		it.Tried, it.Error, it.Attempts = time.Now().UTC(), err.Error(), it.Attempts+1
		_ = writeJSONFile(filepath.Join(a.outboxDir(acct.ID), it.ID+".json"), it)
		logf("send failed; message kept in Outbox")
		return &SendResult{Status: "outbox", Error: err.Error(), ID: it.ID}
	}
	res := &SendResult{Status: "sent"}
	// Sent: file a copy unless the server does it (Gmail, Microsoft).
	if !acct.SentCopy {
		sent, err := a.ensureRole(ctx, acct, "sent")
		if err == nil {
			_, err = a.appendFile(ctx, acct, sent, path, []imap.Flag{imap.FlagSeen})
		}
		if err != nil {
			res.Warning = "Sent, but the copy for your Sent folder could not be saved: " + err.Error()
		}
	}
	if it.Reply != nil {
		_ = a.setFlags(ctx, acct, it.Reply.Folder, []uint32{it.Reply.UID}, []imap.Flag{imap.FlagAnswered}, nil)
	}
	if it.Forward != nil {
		_ = a.setFlags(ctx, acct, it.Forward.Folder, []uint32{it.Forward.UID}, []imap.Flag{"$Forwarded"}, nil)
	}
	if it.DraftUID != 0 {
		if drafts, err := a.rolePath(ctx, acct, "drafts"); err == nil && drafts != "" {
			_ = a.expunge(ctx, acct, drafts, []uint32{it.DraftUID})
		}
	}
	a.removeOutbox(acct.ID, it.ID)
	return res
}

// retry sends an Outbox message again.
func (a *app) retry(ctx context.Context, acct *Account, id string) (*SendResult, error) {
	if _, err := a.outboxFile(acct.ID, id); err != nil {
		return nil, err
	}
	raw, err := os.ReadFile(filepath.Join(a.outboxDir(acct.ID), id+".json"))
	if err != nil {
		return nil, userErr(404, "That message is no longer in the Outbox.")
	}
	var it OutboxItem
	if err := json.Unmarshal(raw, &it); err != nil {
		return nil, err
	}
	return a.deliver(ctx, acct, it), nil
}

// saveDraft stores the draft in the server's Drafts folder, replacing the
// previous version. It returns the new UID and attachments pointing into
// the new draft.
func (a *app) saveDraft(ctx context.Context, acct *Account, d *Draft) (map[string]any, error) {
	drafts, err := a.ensureRole(ctx, acct, "drafts")
	if err != nil {
		return nil, err
	}
	id := web.NewID()
	path := filepath.Join(a.store.tmpDir(), "draft-"+id+".eml")
	defer os.Remove(path)
	b, err := a.buildMessage(ctx, acct, d, path, false)
	if err != nil {
		return nil, err
	}
	uid, err := a.appendFile(ctx, acct, drafts, path, []imap.Flag{imap.FlagDraft, imap.FlagSeen})
	if err != nil {
		return nil, err
	}
	if uid == 0 {
		uid = a.findByMessageID(ctx, acct, drafts, b.msgID)
	}
	if d.DraftUID != 0 && d.DraftUID != uid {
		_ = a.expunge(ctx, acct, drafts, []uint32{d.DraftUID})
	}
	if d.OutboxID != "" {
		a.removeOutbox(acct.ID, d.OutboxID)
	}
	// Uploads stay on the device until the message is sent, so it can still
	// be sent (or wait in the Outbox) when the server cannot be reached.
	// Other attachments now come from the new draft.
	atts := []AttRef{}
	for i, at := range d.Attachments {
		if at.Kind == "upload" {
			atts = append(atts, at)
			continue
		}
		atts = append(atts, AttRef{Kind: "imap", Folder: drafts, UID: uid, Part: strconv.Itoa(i + 2), Name: at.Name, Type: at.Type, Size: at.Size})
	}
	a.bodies.drop(acct.ID + "\x00" + drafts + "\x00")
	return map[string]any{"draftUid": uid, "folder": drafts, "attachments": atts}, nil
}
