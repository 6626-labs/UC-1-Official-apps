package main

import (
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"mime"
	"net"
	"strconv"
	"sync"
	"time"

	"github.com/emersion/go-imap/v2"
	"github.com/emersion/go-imap/v2/imapclient"
	"github.com/emersion/go-message/charset"
)

// IMAP connections are opened when the person uses an account and closed
// after idleTimeout without use: nothing stays connected (or polls) while
// nobody has Mail open.

const (
	maxConnsPerAccount = 2
	dialTimeout        = 20 * time.Second
)

var idleTimeout = 3 * time.Minute

type imapConn struct {
	c        *imapclient.Client
	acct     string
	gen      int
	selected string
	timer    *time.Timer
}

func (ic *imapConn) dead() bool {
	select {
	case <-ic.c.Closed():
		return true
	default:
		return false
	}
}

// selectBox selects a mailbox (read-write) and returns its message count
// and UID validity. Re-selecting the selected one only asks for news.
func (ic *imapConn) selectBox(name string) (uint32, uint32, error) {
	if ic.selected == name {
		if err := ic.c.Noop().Wait(); err == nil {
			if mb := ic.c.Mailbox(); mb != nil && mb.Name == name {
				return mb.NumMessages, ic.uidValidity(name), nil
			}
		} else {
			return 0, 0, err
		}
	}
	ic.selected = ""
	data, err := ic.c.Select(name, nil).Wait()
	if err != nil {
		return 0, 0, err
	}
	ic.selected = name
	validityMu.Lock()
	validity[ic.acct+"\x00"+name] = data.UIDValidity
	validityMu.Unlock()
	return data.NumMessages, data.UIDValidity, nil
}

var validityMu sync.Mutex

// validity remembers UIDVALIDITY per account and mailbox (guarded by the
// connection being held, plus validityMu for the map itself).
var validity = map[string]uint32{}

func (ic *imapConn) uidValidity(name string) uint32 {
	validityMu.Lock()
	defer validityMu.Unlock()
	return validity[ic.acct+"\x00"+name]
}

type pool struct {
	mu   sync.Mutex
	idle map[string][]*imapConn
	sem  map[string]chan struct{}
	gen  map[string]int
	dial func(ctx context.Context, acct *Account) (*imapclient.Client, error)
}

func newPool(dial func(context.Context, *Account) (*imapclient.Client, error)) *pool {
	return &pool{idle: map[string][]*imapConn{}, sem: map[string]chan struct{}{}, gen: map[string]int{}, dial: dial}
}

func (p *pool) slot(acct string) chan struct{} {
	p.mu.Lock()
	defer p.mu.Unlock()
	s, ok := p.sem[acct]
	if !ok {
		s = make(chan struct{}, maxConnsPerAccount)
		p.sem[acct] = s
	}
	return s
}

// with runs f on a connection to acct. A reused connection that turns out
// to be closed by the server is replaced once.
func (p *pool) with(ctx context.Context, acct *Account, f func(*imapConn) error) error {
	sem := p.slot(acct.ID)
	select {
	case sem <- struct{}{}:
	case <-ctx.Done():
		return userErr(504, "The server is busy with another request for this account. Try again in a moment.")
	}
	defer func() { <-sem }()
	for attempt := 0; ; attempt++ {
		ic, reused, err := p.get(ctx, acct)
		if err != nil {
			return err
		}
		// Close the connection if the request is abandoned, so a stuck
		// server cannot hold the slot.
		done := make(chan struct{})
		go func() {
			select {
			case <-ctx.Done():
				ic.c.Close()
			case <-done:
			}
		}()
		err = f(ic)
		close(done)
		if ic.dead() {
			ic.c.Close()
			if reused && attempt == 0 && err != nil && ctx.Err() == nil {
				continue
			}
			if ctx.Err() != nil && err != nil {
				return userErr(504, "The mail server did not answer in time. Try again.")
			}
			return err
		}
		p.put(ic)
		return err
	}
}

func (p *pool) get(ctx context.Context, acct *Account) (*imapConn, bool, error) {
	p.mu.Lock()
	gen := p.gen[acct.ID]
	for len(p.idle[acct.ID]) > 0 {
		list := p.idle[acct.ID]
		ic := list[len(list)-1]
		p.idle[acct.ID] = list[:len(list)-1]
		if ic.timer != nil {
			ic.timer.Stop()
		}
		if ic.dead() || ic.gen != gen {
			ic.c.Close()
			continue
		}
		p.mu.Unlock()
		return ic, true, nil
	}
	p.mu.Unlock()
	c, err := p.dial(ctx, acct)
	if err != nil {
		return nil, false, err
	}
	return &imapConn{c: c, acct: acct.ID, gen: gen}, false, nil
}

func (p *pool) put(ic *imapConn) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if ic.gen != p.gen[ic.acct] {
		go ic.c.Logout()
		return
	}
	p.idle[ic.acct] = append(p.idle[ic.acct], ic)
	ic.timer = time.AfterFunc(idleTimeout, func() { p.expire(ic) })
}

func (p *pool) expire(ic *imapConn) {
	p.mu.Lock()
	list := p.idle[ic.acct]
	for i, o := range list {
		if o == ic {
			p.idle[ic.acct] = append(list[:i:i], list[i+1:]...)
			p.mu.Unlock()
			_ = ic.c.Logout().Wait()
			ic.c.Close()
			return
		}
	}
	p.mu.Unlock()
}

// reset closes every idle connection of acct and makes busy ones close when
// they come back (after the account's settings changed).
func (p *pool) reset(acct string) {
	p.mu.Lock()
	p.gen[acct]++
	list := p.idle[acct]
	delete(p.idle, acct)
	p.mu.Unlock()
	for _, ic := range list {
		if ic.timer != nil {
			ic.timer.Stop()
		}
		ic.c.Close()
	}
}

// closeAll closes every idle connection (shutdown, tests).
func (p *pool) closeAll() {
	p.mu.Lock()
	ids := make([]string, 0, len(p.idle))
	for id := range p.idle {
		ids = append(ids, id)
	}
	p.mu.Unlock()
	for _, id := range ids {
		p.reset(id)
	}
}

// count reports open idle connections (tests).
func (p *pool) count() int {
	p.mu.Lock()
	defer p.mu.Unlock()
	n := 0
	for _, l := range p.idle {
		n += len(l)
	}
	return n
}

// dialIMAP connects and signs in.
func (a *app) dialIMAP(ctx context.Context, acct *Account) (*imapclient.Client, error) {
	return a.dialIMAPAs(ctx, acct, acct.imapUser())
}

func (a *app) dialIMAPAs(ctx context.Context, acct *Account, user string) (*imapclient.Client, error) {
	host := acct.IMAP.Host
	addr := net.JoinHostPort(host, strconv.Itoa(acct.IMAP.Port))
	opts := &imapclient.Options{
		TLSConfig:   &tls.Config{ServerName: host, MinVersion: tls.VersionTLS12},
		WordDecoder: &mime.WordDecoder{CharsetReader: charset.Reader},
		Dialer:      &net.Dialer{Timeout: dialTimeout},
	}
	var c *imapclient.Client
	var err error
	switch acct.IMAP.Security {
	case "tls":
		c, err = imapclient.DialTLS(addr, opts)
	case "starttls":
		c, err = imapclient.DialStartTLS(addr, opts)
	default:
		c, err = imapclient.DialInsecure(addr, opts)
	}
	if err != nil {
		return nil, friendly(host, err)
	}
	if err := c.WaitGreeting(); err != nil {
		c.Close()
		return nil, friendly(host, err)
	}
	if acct.Auth == authPassword {
		if acct.Secrets.IMAPPassword == "" {
			c.Close()
			return nil, userErr(401, "No password is saved for "+acct.Email+". Open Settings and enter it.")
		}
		err = c.Login(user, acct.Secrets.IMAPPassword).Wait()
	} else {
		var tok string
		tok, err = a.accessToken(ctx, acct)
		if err != nil {
			c.Close()
			return nil, err
		}
		err = c.Authenticate(&xoauth2{user: user, token: tok})
	}
	if err != nil {
		c.Close()
		var ie *imap.Error
		if errors.As(err, &ie) || isAuthError(err.Error()) {
			if acct.Auth != authPassword {
				return nil, userErr(401, fmt.Sprintf("%s refused the sign-in for %s. Sign in again in Settings, and check that IMAP is turned on for the account.", host, acct.Email))
			}
			text := ""
			if ie != nil && ie.Text != "" {
				text = " (" + clip(ie.Text, 160) + ")"
			}
			return nil, userErr(401, fmt.Sprintf("%s refused the user name or password%s. %s", host, text, authHint))
		}
		return nil, friendly(host, err)
	}
	return c, nil
}
