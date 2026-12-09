package main

import (
	"crypto/ed25519"
	"crypto/rand"
	"errors"
	"io"
	"net"
	"strconv"
	"strings"
	"testing"

	"golang.org/x/crypto/ssh"
)

// startSSHServer runs an SSH host on this computer that accepts one password
// and forwards TCP channels, as a bastion does. It returns its port and host key.
func startSSHServer(t *testing.T, password string) (int, ssh.PublicKey) {
	t.Helper()
	_, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	signer, err := ssh.NewSignerFromKey(priv)
	if err != nil {
		t.Fatal(err)
	}
	cfg := &ssh.ServerConfig{
		PasswordCallback: func(c ssh.ConnMetadata, pw []byte) (*ssh.Permissions, error) {
			if c.User() == "tunnel" && string(pw) == password {
				return nil, nil
			}
			return nil, errors.New("denied")
		},
	}
	cfg.AddHostKey(signer)
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { ln.Close() })
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			go serveSSH(c, cfg)
		}
	}()
	return ln.Addr().(*net.TCPAddr).Port, signer.PublicKey()
}

func serveSSH(c net.Conn, cfg *ssh.ServerConfig) {
	sc, chans, reqs, err := ssh.NewServerConn(c, cfg)
	if err != nil {
		c.Close()
		return
	}
	defer sc.Close()
	go ssh.DiscardRequests(reqs)
	for nc := range chans {
		if nc.ChannelType() != "direct-tcpip" {
			_ = nc.Reject(ssh.UnknownChannelType, "only forwarding")
			continue
		}
		var req struct {
			Host       string
			Port       uint32
			OriginHost string
			OriginPort uint32
		}
		if err := ssh.Unmarshal(nc.ExtraData(), &req); err != nil {
			_ = nc.Reject(ssh.ConnectionFailed, "bad request")
			continue
		}
		target, err := net.Dial("tcp", net.JoinHostPort(req.Host, strconv.Itoa(int(req.Port))))
		if err != nil {
			_ = nc.Reject(ssh.ConnectionFailed, "no route")
			continue
		}
		ch, chReqs, err := nc.Accept()
		if err != nil {
			target.Close()
			continue
		}
		go ssh.DiscardRequests(chReqs)
		go func() { _, _ = io.Copy(ch, target); ch.Close() }()
		go func() { _, _ = io.Copy(target, ch); target.Close() }()
	}
}

// tunnelOf is the SSH settings for the test host.
func tunnelOf(port int, password string) map[string]any {
	return map[string]any{"host": "127.0.0.1", "port": port, "user": "tunnel", "password": password}
}

func TestSSHTunnelPinsTheHostKey(t *testing.T) {
	fx := pgFixture(t)
	port, hostKey := startSSHServer(t, "tunnel-pass")
	fp := ssh.FingerprintSHA256(hostKey)
	a, cookie := serverApp(t)

	// The far side is the PostgreSQL of the fixture, reached through the tunnel.
	req := func(pin string) map[string]any {
		s := tunnelOf(port, "tunnel-pass")
		if pin != "" {
			s["hostKey"] = pin
		}
		return map[string]any{"name": "via bastion", "engine": "postgres", "host": fx.Host, "port": fx.Port, "database": fx.Database, "user": fx.User, "password": fx.Password, "tls": "off", "ssh": s}
	}
	// Not trusted yet: the test names the step and offers the fingerprint.
	var out map[string]any
	withCookie(t, a, cookie, "owner", "POST", "/api/connections/test", req(""), &out)
	if out["ok"] != false || out["step"] != "hostkey" || out["hostKey"] != fp || out["hostKeyChanged"] != false {
		t.Fatalf("unpinned host: %v", out)
	}
	// Trusted: the test passes.
	out = nil
	withCookie(t, a, cookie, "owner", "POST", "/api/connections/test", req(fp), &out)
	if out["ok"] != true {
		t.Fatalf("pinned host: %v", out)
	}
	// Saved with the pin, the tunnel carries the pages.
	var saved connView
	withCookie(t, a, cookie, "owner", "POST", "/api/connections", req(fp), &saved)
	if saved.SSH == nil || saved.SSH.HostKey != fp || !saved.SSH.HasPassword {
		t.Fatalf("saved tunnel: %+v", saved.SSH)
	}
	var schema schemaRes
	if code := sget(t, a, cookie, "GET", "/api/db/"+saved.ID+"/schema", nil, &schema); code != 200 {
		t.Fatalf("schema through the tunnel: %d", code)
	}
	found := false
	for _, o := range schema.Tables {
		found = found || o.Name == "customers"
	}
	if !found {
		t.Errorf("tables through the tunnel: %+v", schema.Tables)
	}
}

func TestSSHChangedHostKeyBlocks(t *testing.T) {
	fx := pgFixture(t)
	port, hostKey := startSSHServer(t, "tunnel-pass")
	fp := ssh.FingerprintSHA256(hostKey)
	a, cookie := serverApp(t)
	s := tunnelOf(port, "tunnel-pass")
	s["hostKey"] = "SHA256:not-the-host-key-at-all"
	body := map[string]any{"name": "moved", "engine": "postgres", "host": fx.Host, "port": fx.Port, "database": fx.Database, "user": fx.User, "password": fx.Password, "tls": "off", "ssh": s}
	var out map[string]any
	withCookie(t, a, cookie, "owner", "POST", "/api/connections/test", body, &out)
	if out["ok"] != false || out["step"] != "hostkey" || out["hostKeyChanged"] != true || out["hostKey"] != fp {
		t.Fatalf("a changed host key must block and say so: %v", out)
	}
	// The connection cannot be used at all with the wrong pin.
	var saved connView
	withCookie(t, a, cookie, "owner", "POST", "/api/connections", body, &saved)
	if code := sget(t, a, cookie, "GET", "/api/db/"+saved.ID+"/schema", nil, nil); code != 502 {
		t.Fatalf("schema with a changed host key: %d", code)
	}
}

func TestSSHBadPasswordFailsAtSSH(t *testing.T) {
	fx := pgFixture(t)
	port, hostKey := startSSHServer(t, "tunnel-pass")
	a, cookie := serverApp(t)
	s := tunnelOf(port, "wrong-pass")
	s["hostKey"] = ssh.FingerprintSHA256(hostKey)
	body := map[string]any{"name": "wrong", "engine": "postgres", "host": fx.Host, "port": fx.Port, "database": fx.Database, "user": fx.User, "password": fx.Password, "tls": "off", "ssh": s}
	var out map[string]any
	withCookie(t, a, cookie, "owner", "POST", "/api/connections/test", body, &out)
	if out["ok"] != false || out["step"] != "ssh" {
		t.Fatalf("bad SSH password: %v", out)
	}
	if strings.Contains(out["message"].(string), "wrong-pass") {
		t.Errorf("the message names the password: %v", out["message"])
	}
}

func TestSSHHostOnThisComputerIsRefusedByDevicePolicy(t *testing.T) {
	fx := pgFixture(t)
	port, hostKey := startSSHServer(t, "tunnel-pass")
	a := newTestApp(t) // the device's own policy
	cookie := unlockAs(t, a, "owner", "long enough pass")
	s := tunnelOf(port, "tunnel-pass")
	s["hostKey"] = ssh.FingerprintSHA256(hostKey)
	body := map[string]any{"name": "local bastion", "engine": "postgres", "host": fx.Host, "port": fx.Port, "database": fx.Database, "user": fx.User, "password": fx.Password, "tls": "off", "ssh": s}
	var out map[string]any
	withCookie(t, a, cookie, "owner", "POST", "/api/connections/test", body, &out)
	if out["ok"] != false || out["step"] != "address" {
		t.Fatalf("a bastion on this computer must be refused: %v", out)
	}
}
