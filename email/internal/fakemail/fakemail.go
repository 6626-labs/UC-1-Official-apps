// Package fakemail runs an in-process IMAP and SMTP server with a seeded
// mailbox, for the Mail app's tests and its local dev helper. It is never
// part of the app image.
package fakemail

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"net"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/emersion/go-imap/v2"
	"github.com/emersion/go-imap/v2/imapserver"
	"github.com/emersion/go-imap/v2/imapserver/imapmemserver"
	"github.com/emersion/go-sasl"
	"github.com/emersion/go-smtp"
)

// Credentials of the seeded account.
const (
	User     = "me@example.test"
	Password = "secret"
)

// Sent is a message the SMTP server accepted.
type Sent struct {
	From string
	To   []string
	Data []byte
}

// Server is a running fake.
type Server struct {
	IMAPAddr, SMTPAddr string
	User               *imapmemserver.User

	// SMTPDown makes the SMTP server refuse connections (offline test).
	SMTPDown atomic.Bool

	mu   sync.Mutex
	sent []Sent

	imapLn, smtpLn net.Listener
	imapSrv        *imapserver.Server
	smtpSrv        *smtp.Server
}

// Folders seeded besides INBOX.
var Folders = []string{"Drafts", "Sent", "Archive", "Junk", "Trash", "Projects", "Projects/UC-1"}

// Start listens on loopback (addr "" picks free ports).
func Start(imapAddr, smtpAddr string) (*Server, error) {
	if imapAddr == "" {
		imapAddr = "127.0.0.1:0"
	}
	if smtpAddr == "" {
		smtpAddr = "127.0.0.1:0"
	}
	s := &Server{}
	mem := imapmemserver.New()
	s.User = imapmemserver.NewUser(User, Password)
	_ = s.User.Create("INBOX", nil)
	for _, f := range Folders {
		_ = s.User.Create(f, nil)
		_ = s.User.Subscribe(f)
	}
	mem.AddUser(s.User)
	s.imapSrv = imapserver.New(&imapserver.Options{
		NewSession: func(*imapserver.Conn) (imapserver.Session, *imapserver.GreetingData, error) {
			return mem.NewSession(), nil, nil
		},
		Caps:         imap.CapSet{imap.CapIMAP4rev1: {}, imap.CapUIDPlus: {}, imap.CapMove: {}, imap.CapListStatus: {}, imap.CapNamespace: {}},
		InsecureAuth: true,
		Logger:       quiet{},
	})
	var err error
	if s.imapLn, err = net.Listen("tcp", imapAddr); err != nil {
		return nil, err
	}
	go s.imapSrv.Serve(s.imapLn)

	s.smtpSrv = smtp.NewServer(backend{s})
	s.smtpSrv.Domain = "localhost"
	s.smtpSrv.AllowInsecureAuth = true
	s.smtpSrv.ReadTimeout = 30 * time.Second
	s.smtpSrv.WriteTimeout = 30 * time.Second
	s.smtpSrv.MaxMessageBytes = 40 << 20
	if s.smtpLn, err = net.Listen("tcp", smtpAddr); err != nil {
		s.imapLn.Close()
		return nil, err
	}
	go s.smtpSrv.Serve(&downListener{Listener: s.smtpLn, s: s})
	s.IMAPAddr, s.SMTPAddr = s.imapLn.Addr().String(), s.smtpLn.Addr().String()
	return s, nil
}

// Close stops both servers.
func (s *Server) Close() {
	s.imapSrv.Close()
	s.smtpSrv.Close()
}

// SentMessages returns what the SMTP server accepted.
func (s *Server) SentMessages() []Sent {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]Sent(nil), s.sent...)
}

// Append adds a raw message to a mailbox.
func (s *Server) Append(mailbox, raw string, flags ...imap.Flag) error {
	raw = strings.ReplaceAll(strings.ReplaceAll(raw, "\r\n", "\n"), "\n", "\r\n")
	_, err := s.User.Append(mailbox, literal{bytes.NewReader([]byte(raw)), int64(len(raw))}, &imap.AppendOptions{Flags: flags, Time: time.Now()})
	return err
}

type literal struct {
	*bytes.Reader
	n int64
}

func (l literal) Size() int64 { return l.n }

type quiet struct{}

func (quiet) Printf(string, ...interface{}) {}

type downListener struct {
	net.Listener
	s *Server
}

func (l *downListener) Accept() (net.Conn, error) {
	for {
		c, err := l.Listener.Accept()
		if err != nil {
			return nil, err
		}
		if l.s.SMTPDown.Load() {
			c.Close()
			continue
		}
		return c, nil
	}
}

type backend struct{ s *Server }

func (b backend) NewSession(*smtp.Conn) (smtp.Session, error) { return &session{s: b.s}, nil }

type session struct {
	s      *Server
	authed bool
	from   string
	to     []string
}

func (ss *session) AuthMechanisms() []string { return []string{sasl.Plain, sasl.Login} }

func (ss *session) Auth(mech string) (sasl.Server, error) {
	check := func(user, pass string) error {
		if user != User || pass != Password {
			return &smtp.SMTPError{Code: 535, EnhancedCode: smtp.EnhancedCode{5, 7, 8}, Message: "Authentication credentials invalid"}
		}
		ss.authed = true
		return nil
	}
	switch mech {
	case sasl.Plain:
		return sasl.NewPlainServer(func(_, user, pass string) error { return check(user, pass) }), nil
	case sasl.Login:
		return &loginServer{check: check}, nil
	}
	return nil, smtp.ErrAuthUnsupported
}

func (ss *session) Mail(from string, _ *smtp.MailOptions) error {
	if !ss.authed {
		return smtp.ErrAuthRequired
	}
	ss.from = from
	return nil
}

func (ss *session) Rcpt(to string, _ *smtp.RcptOptions) error {
	ss.to = append(ss.to, to)
	return nil
}

func (ss *session) Data(r io.Reader) error {
	data, err := io.ReadAll(r)
	if err != nil {
		return err
	}
	ss.s.mu.Lock()
	ss.s.sent = append(ss.s.sent, Sent{From: ss.from, To: ss.to, Data: data})
	ss.s.mu.Unlock()
	return nil
}

func (ss *session) Reset()        { ss.from, ss.to = "", nil }
func (ss *session) Logout() error { return nil }

// loginServer is the server side of AUTH LOGIN.
type loginServer struct {
	check      func(user, pass string) error
	user       string
	step       int
	gotInitial bool
}

func (l *loginServer) Next(resp []byte) ([]byte, bool, error) {
	switch l.step {
	case 0:
		l.step = 1
		if resp != nil {
			l.user = string(resp)
			l.step = 2
			return []byte("Password:"), false, nil
		}
		return []byte("Username:"), false, nil
	case 1:
		l.user = string(resp)
		l.step = 2
		return []byte("Password:"), false, nil
	case 2:
		return nil, true, l.check(l.user, string(resp))
	}
	return nil, false, errors.New("unexpected")
}

// Seed fills the mailbox with sample mail: n plain messages in INBOX plus
// a rich HTML one, one with an attachment, and a few in other folders.
func (s *Server) Seed(n int) error {
	base := time.Date(2026, 11, 1, 9, 0, 0, 0, time.UTC)
	people := []string{"Ada Lovelace <ada@example.org>", "Grace Hopper <grace@example.org>", "Linus <linus@example.net>", "Margaret Hamilton <margaret@example.com>"}
	for i := 1; i <= n; i++ {
		d := base.Add(time.Duration(i) * time.Hour)
		raw := fmt.Sprintf("From: %s\nTo: Me <%s>\nSubject: Message number %d\nDate: %s\nMessage-ID: <m%d@example.org>\nContent-Type: text/plain; charset=utf-8\n\nHello, this is message %d of the seeded inbox.\nIt has a second line, and a link: https://example.org/item/%d\n\n> A quoted line\n",
			people[i%len(people)], User, i, d.Format(time.RFC1123Z), i, i, i)
		var flags []imap.Flag
		if i%3 == 0 {
			flags = append(flags, imap.FlagSeen)
		}
		if i%10 == 0 {
			flags = append(flags, imap.FlagFlagged)
		}
		if err := s.Append("INBOX", raw, flags...); err != nil {
			return err
		}
	}
	if err := s.Append("INBOX", HTMLMessage); err != nil {
		return err
	}
	if err := s.Append("INBOX", AttachmentMessage); err != nil {
		return err
	}
	if err := s.Append("Archive", "From: Old <old@example.org>\nTo: "+User+"\nSubject: Archived note\nDate: Mon, 02 Nov 2026 10:00:00 +0000\nMessage-ID: <arch1@example.org>\n\nKept for later.\n", imap.FlagSeen); err != nil {
		return err
	}
	if err := s.Append("Projects/UC-1", "From: Félix <felix@example.org>\nTo: "+User+"\nSubject: =?utf-8?q?Prototype_r=C3=A9sum=C3=A9?=\nDate: Tue, 03 Nov 2026 10:00:00 +0000\nMessage-ID: <proj1@example.org>\nContent-Type: text/plain; charset=iso-8859-1\nContent-Transfer-Encoding: quoted-printable\n\nLe prototype est pr=EAt.\n"); err != nil {
		return err
	}
	return s.Append("Junk", "From: Prize <win@spam.example>\nTo: "+User+"\nSubject: You won\nDate: Tue, 03 Nov 2026 11:00:00 +0000\nMessage-ID: <spam1@spam.example>\n\nClaim now.\n")
}

// HTMLMessage has a remote image, a script, event handlers, a style
// element and an inline (cid:) picture.
const HTMLMessage = `From: Newsletter <news@shop.example>
To: me@example.test
Subject: Your weekly update
Date: Wed, 25 Nov 2026 08:00:00 +0000
Message-ID: <html1@shop.example>
MIME-Version: 1.0
Content-Type: multipart/related; boundary="rel"

--rel
Content-Type: multipart/alternative; boundary="alt"

--alt
Content-Type: text/plain; charset=utf-8

Plain version: This week at the shop.

--alt
Content-Type: text/html; charset=utf-8

<html><head><style>body{background:url(https://tracker.example/bg.png)}</style><script>alert(1)</script></head>
<body bgcolor="#fafafa"><h1 onclick="steal()">This week at the shop</h1>
<p style="color:#333;background-image:url(https://tracker.example/p.png)">New arrivals are in.</p>
<img src="https://tracker.example/pixel.gif" width="1" height="1" alt="">
<img src="cid:logo@shop" alt="Logo">
<a href="javascript:alert(2)">Bad link</a> <a href="https://shop.example/sale">See the sale</a>
<iframe src="https://evil.example"></iframe><form action="https://evil.example"><input name="x"></form>
</body></html>

--alt--

--rel
Content-Type: image/png
Content-ID: <logo@shop>
Content-Transfer-Encoding: base64
Content-Disposition: inline; filename="logo.png"

iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==

--rel--
`

// AttachmentMessage carries a small text attachment.
const AttachmentMessage = `From: Grace Hopper <grace@example.org>
To: me@example.test
Cc: Ada Lovelace <ada@example.org>
Subject: Notes attached
Date: Thu, 26 Nov 2026 08:00:00 +0000
Message-ID: <att1@example.org>
MIME-Version: 1.0
Content-Type: multipart/mixed; boundary="mix"

--mix
Content-Type: text/plain; charset=utf-8

Here are the notes from the meeting.

--mix
Content-Type: text/plain; name="notes.txt"
Content-Disposition: attachment; filename="notes.txt"
Content-Transfer-Encoding: base64

VGhlIGJ1ZyB3YXMgYSBtb3RoLgo=

--mix--
`
