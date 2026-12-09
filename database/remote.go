package main

import (
	"context"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"strconv"
	"strings"
	"time"

	"github.com/go-sql-driver/mysql"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"golang.org/x/crypto/ssh"
)

// A server connection is opened when it is used and kept a few minutes
// after the last use, at most two at a time. Every address is checked
// before it is dialled, and the connection is dialled at the address that
// was checked, so a name cannot be changed to a refused address in between.

const (
	remoteIdle  = 5 * time.Minute
	maxRemotes  = 2
	dialTimeout = 10 * time.Second
	sshTimeout  = 15 * time.Second
)

// addressPolicy decides whether a resolved address may be used.
type addressPolicy func(ip net.IP) error

var errRefusedAddress = errors.New("refused address")

// deviceAddressPolicy refuses this computer, the unspecified address and
// link-local addresses. Private LAN addresses are allowed.
func deviceAddressPolicy(ip net.IP) error {
	if refusedAddress(ip) {
		return errRefusedAddress
	}
	return nil
}

// stepError names the step of a connection that failed: dns, address, tcp,
// ssh, hostkey, tls, login or database.
type stepError struct {
	step string
	err  error
}

func (e *stepError) Error() string { return e.step + ": " + e.err.Error() }
func (e *stepError) Unwrap() error { return e.err }

// hostKeyError is an SSH host key that is not the pinned one, or not pinned yet.
type hostKeyError struct {
	fingerprint string
	changed     bool
}

func (e *hostKeyError) Error() string { return "host key " + e.fingerprint }

// remote is one open server connection.
type remote struct {
	timer  *time.Timer // closes the connection once it has been idle
	engine string
	schema string // PostgreSQL schema the page shows; the database name for MySQL
	link   link
	tunnel *ssh.Client
	sig    [32]byte // digest of the settings it was opened with
	used   time.Time
}

func (r *remote) close() {
	if r == nil {
		return
	}
	if r.timer != nil {
		r.timer.Stop()
	}
	if r.link != nil {
		r.link.Close()
	}
	if r.tunnel != nil {
		r.tunnel.Close()
	}
}

// signature digests the settings that decide a connection, secrets included,
// so an edit closes the open connection. It is kept in memory only.
func signature(c connection) [32]byte {
	raw, _ := json.Marshal(c)
	return sha256.Sum256(raw)
}

// dialChecked resolves addr, keeps the addresses the policy allows and dials
// one of them.
func dialChecked(ctx context.Context, addr string, pol addressPolicy) (net.Conn, error) {
	host, port, err := net.SplitHostPort(addr)
	if err != nil {
		return nil, &stepError{"dns", err}
	}
	ips, err := net.DefaultResolver.LookupIP(ctx, "ip", host)
	if err != nil || len(ips) == 0 {
		return nil, &stepError{"dns", errors.New("no address for the host")}
	}
	var allowed []net.IP
	for _, ip := range ips {
		if pol(ip) == nil {
			allowed = append(allowed, ip)
		}
	}
	if len(allowed) == 0 {
		return nil, &stepError{"address", errRefusedAddress}
	}
	var last error
	d := net.Dialer{Timeout: dialTimeout}
	for _, ip := range allowed {
		conn, err := d.DialContext(ctx, "tcp", net.JoinHostPort(ip.String(), port))
		if err == nil {
			return conn, nil
		}
		last = err
	}
	return nil, &stepError{"tcp", last}
}

// dialSSH opens the tunnel's SSH connection. The host key must be the pinned
// one; an unknown or changed key stops here with hostKeyError.
func dialSSH(ctx context.Context, s *sshTunnel, pol addressPolicy) (*ssh.Client, error) {
	addr := net.JoinHostPort(s.Host, strconv.Itoa(s.Port))
	conn, err := dialChecked(ctx, addr, pol)
	if err != nil {
		return nil, err
	}
	var auth []ssh.AuthMethod
	if s.Key != "" {
		signer, err := ssh.ParsePrivateKey([]byte(s.Key))
		if err != nil {
			conn.Close()
			return nil, &stepError{"ssh", errors.New("the key cannot be read")}
		}
		auth = append(auth, ssh.PublicKeys(signer))
	}
	if s.Password != "" {
		auth = append(auth, ssh.Password(s.Password))
	}
	cfg := &ssh.ClientConfig{
		User:            s.User,
		Auth:            auth,
		HostKeyCallback: pinnedHostKey(s.HostKey),
		Timeout:         sshTimeout,
	}
	_ = conn.SetDeadline(time.Now().Add(sshTimeout))
	c, chans, reqs, err := ssh.NewClientConn(conn, addr, cfg)
	if err != nil {
		conn.Close()
		var hk *hostKeyError
		if errors.As(err, &hk) {
			return nil, &stepError{"hostkey", hk}
		}
		return nil, &stepError{"ssh", err}
	}
	_ = conn.SetDeadline(time.Time{})
	return ssh.NewClient(c, chans, reqs), nil
}

func pinnedHostKey(pinned string) ssh.HostKeyCallback {
	return func(_ string, _ net.Addr, key ssh.PublicKey) error {
		fp := ssh.FingerprintSHA256(key)
		if pinned == "" {
			return &hostKeyError{fingerprint: fp}
		}
		if fp != pinned {
			return &hostKeyError{fingerprint: fp, changed: true}
		}
		return nil
	}
}

// tlsFor builds the TLS setting of a connection. The default verifies the
// certificate chain and the host name; the weaker choices are named and the
// page shows a warning for them.
func tlsFor(c connection) (*tls.Config, error) {
	if c.TLS == "off" {
		return nil, nil
	}
	pool, err := x509.SystemCertPool()
	if err != nil || pool == nil {
		pool = x509.NewCertPool()
	}
	if c.CA != "" {
		pool = x509.NewCertPool()
		if !pool.AppendCertsFromPEM([]byte(c.CA)) {
			return nil, errors.New("the certificate authority file cannot be read")
		}
	}
	cfg := &tls.Config{MinVersion: tls.VersionTLS12, RootCAs: pool}
	switch c.TLS {
	case "verify-full", "":
		cfg.ServerName = c.Host
	case "verify-ca":
		// The chain is checked against the authority; the host name is not.
		cfg.InsecureSkipVerify = true
		cfg.VerifyConnection = func(cs tls.ConnectionState) error {
			if len(cs.PeerCertificates) == 0 {
				return errors.New("no certificate from the server")
			}
			opts := x509.VerifyOptions{Roots: pool, Intermediates: x509.NewCertPool()}
			for _, cert := range cs.PeerCertificates[1:] {
				opts.Intermediates.AddCert(cert)
			}
			_, err := cs.PeerCertificates[0].Verify(opts)
			return err
		}
	case "require":
		// Encrypted but not checked: the page says so.
		cfg.InsecureSkipVerify = true
	default:
		return nil, errors.New("unknown TLS setting")
	}
	return cfg, nil
}

// dsnValue quotes one value of a PostgreSQL keyword connection string.
func dsnValue(v string) string {
	return "'" + strings.NewReplacer(`\`, `\\`, `'`, `\'`).Replace(v) + "'"
}

// openEngine connects to the server with dial and returns the link. The
// connection is made and logged in before it returns.
func openEngine(ctx context.Context, c connection, dial func(context.Context, string, string) (net.Conn, error)) (link, string, error) {
	tlsCfg, err := tlsFor(c)
	if err != nil {
		return nil, "", &stepError{"tls", err}
	}
	switch c.Engine {
	case "postgres":
		// The keyword string sets every field, so the environment cannot
		// change the host; sslmode is replaced by the TLS setting below.
		cfg, err := pgx.ParseConfig(fmt.Sprintf("host=%s port=%d dbname=%s user=%s password=%s sslmode=disable connect_timeout=10",
			dsnValue(c.Host), c.Port, dsnValue(c.Database), dsnValue(c.User), dsnValue(c.Password)))
		if err != nil {
			return nil, "", err
		}
		cfg.DialFunc = dial
		cfg.TLSConfig = tlsCfg
		cfg.Fallbacks = nil // no plain retry when encryption fails
		conn, err := pgx.ConnectConfig(ctx, cfg)
		if err != nil {
			return nil, "", err
		}
		return &pgLink{conn: conn}, "public", nil
	case "mysql":
		cfg := mysql.NewConfig()
		cfg.User = c.User
		cfg.Passwd = c.Password
		cfg.Net = "tcp"
		cfg.Addr = net.JoinHostPort(c.Host, strconv.Itoa(c.Port))
		cfg.DBName = c.Database
		cfg.DialFunc = dial
		cfg.TLS = tlsCfg
		cfg.Timeout = dialTimeout
		cfg.AllowAllFiles = false // LOAD DATA LOCAL stays off
		conn, err := mysql.NewConnector(cfg)
		if err != nil {
			return nil, "", err
		}
		db := sql.OpenDB(conn)
		db.SetMaxOpenConns(2)
		db.SetMaxIdleConns(1)
		db.SetConnMaxIdleTime(remoteIdle)
		if err := db.PingContext(ctx); err != nil {
			db.Close()
			return nil, "", err
		}
		return sqlLink{db: db}, c.Database, nil
	}
	return nil, "", fmt.Errorf("%w: unknown engine", errBadInput)
}

// dialRemote opens a connection and proves it can log in.
func dialRemote(ctx context.Context, c connection, pol addressPolicy) (*remote, error) {
	r := &remote{engine: c.Engine, sig: signature(c), used: time.Now()}
	dial := func(ctx context.Context, network, addr string) (net.Conn, error) {
		return dialChecked(ctx, addr, pol)
	}
	if c.SSH != nil {
		tunnel, err := dialSSH(ctx, c.SSH, pol)
		if err != nil {
			return nil, err
		}
		r.tunnel = tunnel
		// The server's own name is resolved on the far side of the tunnel.
		dial = func(ctx context.Context, network, addr string) (net.Conn, error) {
			return tunnel.DialContext(ctx, network, addr)
		}
	}
	l, schema, err := openEngine(ctx, c, dial)
	if err != nil {
		r.close()
		return nil, classify(err)
	}
	r.link, r.schema = l, schema
	return r, nil
}

// classify turns a driver error into a step and a sentence that names no
// host, user or password.
func classify(err error) error {
	var step *stepError
	if errors.As(err, &step) {
		return step
	}
	var pg *pgconn.PgError
	if errors.As(err, &pg) {
		switch pg.Code {
		case "28P01", "28000":
			return &stepError{"login", err}
		case "3D000":
			return &stepError{"database", err}
		}
	}
	var my *mysql.MySQLError
	if errors.As(err, &my) {
		switch my.Number {
		case 1045, 1044:
			return &stepError{"login", err}
		case 1049:
			return &stepError{"database", err}
		}
	}
	var tlsErr *tls.CertificateVerificationError
	var x509Err x509.UnknownAuthorityError
	if errors.As(err, &tlsErr) || errors.As(err, &x509Err) || strings.Contains(err.Error(), "tls") || strings.Contains(err.Error(), "SSL") || strings.Contains(err.Error(), "certificate") {
		return &stepError{"tls", err}
	}
	return &stepError{"login", err}
}

// stepMessages are the sentences the page shows for a failed step.
var stepMessages = map[string]string{
	"dns":      "The host name could not be found.",
	"address":  "That address is on this computer or is not a server address, so the device will not connect to it.",
	"tcp":      "Could not reach the port. Check the host, the port and any firewall.",
	"ssh":      "The SSH host did not accept the connection or the login.",
	"hostkey":  "The SSH host key is not the one trusted for this connection.",
	"tls":      "The secure connection failed. Check the TLS setting and the certificate.",
	"login":    "The server did not accept the user name or password.",
	"database": "That database does not exist, or the user cannot use it.",
}

// stepOf returns the step name and message for err.
func stepOf(err error) (string, string) {
	var step *stepError
	if errors.As(err, &step) {
		return step.step, stepMessages[step.step]
	}
	return "login", stepMessages["login"]
}

// remote returns the open connection for an item, opening it if needed. A
// connection whose settings changed, or that has been idle too long, is
// closed first.
func (a *app) remoteFor(ctx context.Context, id string, c connection) (*remote, error) {
	a.rmu.Lock()
	defer a.rmu.Unlock()
	if a.remotes == nil {
		a.remotes = map[string]*remote{}
	}
	sig := signature(c)
	for k, r := range a.remotes {
		if time.Since(r.used) > remoteIdle || (k == id && r.sig != sig) {
			r.close()
			delete(a.remotes, k)
		}
	}
	if r := a.remotes[id]; r != nil {
		r.used = time.Now()
		return r, nil
	}
	for len(a.remotes) >= maxRemotes {
		var oldestKey string
		var oldest time.Time
		for k, r := range a.remotes {
			if oldestKey == "" || r.used.Before(oldest) {
				oldestKey, oldest = k, r.used
			}
		}
		a.remotes[oldestKey].close()
		delete(a.remotes, oldestKey)
	}
	r, err := dialRemote(ctx, c, a.policy)
	if err != nil {
		return nil, err
	}
	a.remotes[id] = r
	// One timer per open connection, armed now: it closes the connection
	// once the last use is remoteIdle ago, and then it is not armed again.
	var arm func(d time.Duration)
	arm = func(d time.Duration) {
		r.timer = time.AfterFunc(d, func() {
			a.rmu.Lock()
			defer a.rmu.Unlock()
			if a.remotes[id] != r {
				return
			}
			if left := remoteIdle - time.Since(r.used); left > 0 {
				arm(left)
				return
			}
			r.close()
			delete(a.remotes, id)
		})
	}
	arm(remoteIdle)
	return r, nil
}

// forgetRemote closes the open connection of an item, if any.
func (a *app) forgetRemote(id string) {
	a.rmu.Lock()
	defer a.rmu.Unlock()
	if r := a.remotes[id]; r != nil {
		r.close()
		delete(a.remotes, id)
	}
}

// closeRemotes closes every open connection, on shutdown or when the vault locks.
func (a *app) closeRemotes() {
	a.rmu.Lock()
	defer a.rmu.Unlock()
	for k, r := range a.remotes {
		r.close()
		delete(a.remotes, k)
	}
}
