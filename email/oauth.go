package main

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

// OAuth 2.0 sign-in for Gmail (installed-app flow with PKCE) and Microsoft
// (device-code flow with a public client). 6626 Labs registers the client
// IDs; until then the owner can enter their own in Settings or the image's
// environment (EMAIL_GOOGLE_CLIENT_ID, EMAIL_GOOGLE_CLIENT_SECRET,
// EMAIL_MS_CLIENT_ID). Tokens are kept with the account on the device.

// Endpoints, variables so tests can point them at a fake.
var (
	googleAuthURL  = "https://accounts.google.com/o/oauth2/v2/auth"
	googleTokenURL = "https://oauth2.googleapis.com/token"
	msAuthority    = "https://login.microsoftonline.com/common/oauth2/v2.0"
)

const (
	googleScope = "https://mail.google.com/ openid email"
	msScope     = "https://outlook.office.com/IMAP.AccessAsUser.All https://outlook.office.com/SMTP.Send offline_access openid email"
	// The Google redirect goes to the computer's loopback, where nothing
	// listens: the browser shows an error page, and the person copies its
	// address back into Mail. Desktop clients may use any loopback port.
	googleRedirect = "http://127.0.0.1:53682/"
	flowTTL        = 20 * time.Minute
)

var oauthHTTP = &http.Client{Timeout: 20 * time.Second}

type oauthClients struct {
	GoogleID, GoogleSecret, MSID string
}

func (a *app) oauthClients() oauthClients {
	st := a.store.getSettings()
	c := oauthClients{GoogleID: st.GoogleClient, GoogleSecret: st.GoogleSecret, MSID: st.MSClient}
	if c.GoogleID == "" {
		c.GoogleID, c.GoogleSecret = os.Getenv("EMAIL_GOOGLE_CLIENT_ID"), os.Getenv("EMAIL_GOOGLE_CLIENT_SECRET")
	}
	if c.MSID == "" {
		c.MSID = os.Getenv("EMAIL_MS_CLIENT_ID")
	}
	return c
}

type oauthFlow struct {
	id       string
	provider string // google, microsoft
	created  time.Time

	verifier, state string // google

	deviceCode string // microsoft
	interval   time.Duration
	nextPoll   time.Time
	expires    time.Time

	done   bool
	err    string
	tokens tokenSet
}

type tokenSet struct {
	Access, Refresh string
	Expiry          time.Time
	Email           string // from the ID token, when the service sends one
}

type oauthFlows struct {
	mu sync.Mutex
	m  map[string]*oauthFlow
}

func (f *oauthFlows) put(fl *oauthFlow) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.m == nil {
		f.m = map[string]*oauthFlow{}
	}
	for id, o := range f.m {
		if time.Since(o.created) > flowTTL {
			delete(f.m, id)
		}
	}
	if len(f.m) > 16 { // a handful of sign-ins at once is plenty
		for id := range f.m {
			delete(f.m, id)
			break
		}
	}
	f.m[fl.id] = fl
}

func (f *oauthFlows) get(id string) (*oauthFlow, bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	fl, ok := f.m[id]
	if ok && time.Since(fl.created) > flowTTL {
		delete(f.m, id)
		return nil, false
	}
	return fl, ok
}

// take removes a finished flow and returns its tokens.
func (f *oauthFlows) take(id, provider string) (tokenSet, bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	fl, ok := f.m[id]
	if !ok || !fl.done || fl.err != "" || fl.provider != provider {
		return tokenSet{}, false
	}
	delete(f.m, id)
	return fl.tokens, true
}

func randomString(n int) string {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		panic(err)
	}
	return base64.RawURLEncoding.EncodeToString(b)
}

// startGoogle begins an installed-app sign-in and returns the address to
// open in a new tab.
func (a *app) startGoogle(email string) (*oauthFlow, string, error) {
	c := a.oauthClients()
	if c.GoogleID == "" {
		return nil, "", errNoGoogleClient
	}
	fl := &oauthFlow{id: web.NewID(), provider: "google", created: time.Now(), verifier: randomString(48), state: randomString(18)}
	sum := sha256.Sum256([]byte(fl.verifier))
	q := url.Values{
		"client_id":             {c.GoogleID},
		"redirect_uri":          {googleRedirect},
		"response_type":         {"code"},
		"scope":                 {googleScope},
		"code_challenge":        {base64.RawURLEncoding.EncodeToString(sum[:])},
		"code_challenge_method": {"S256"},
		"state":                 {fl.state},
		"access_type":           {"offline"},
		"prompt":                {"consent"},
	}
	if email != "" {
		q.Set("login_hint", email)
	}
	a.flows.put(fl)
	return fl, googleAuthURL + "?" + q.Encode(), nil
}

var (
	errNoGoogleClient = userErr(409, "Sign in with Google needs a Google OAuth client ID, which this UC-1 does not have yet. Add one in Settings under Sign-in apps, or use an app password (turn on 2-Step Verification, then create one at myaccount.google.com/apppasswords).")
	errNoMSClient     = userErr(409, "Sign in with Microsoft needs a Microsoft app (client) ID, which this UC-1 does not have yet. Add one in Settings under Sign-in apps. Outlook.com no longer accepts passwords in mail apps, so the account cannot be added without it.")
)

// finishGoogle takes the address the browser ended on after consent.
func (a *app) finishGoogle(id, pasted string) error {
	fl, ok := a.flows.get(id)
	if !ok || fl.provider != "google" {
		return userErr(410, "This sign-in has expired. Start again.")
	}
	u, err := url.Parse(strings.TrimSpace(pasted))
	if err != nil {
		return userErr(400, "Paste the whole address from the browser's address bar, starting with http://127.0.0.1.")
	}
	q := u.Query()
	if e := q.Get("error"); e != "" {
		return userErr(403, "Google did not allow the sign-in ("+clip(e, 80)+"). Start again and choose Allow.")
	}
	code := q.Get("code")
	if code == "" {
		return userErr(400, "That address has no sign-in code. Paste the whole address from the browser's address bar, starting with http://127.0.0.1.")
	}
	if q.Get("state") != fl.state {
		return userErr(400, "That address belongs to another sign-in. Start again.")
	}
	c := a.oauthClients()
	form := url.Values{
		"grant_type":    {"authorization_code"},
		"code":          {code},
		"client_id":     {c.GoogleID},
		"redirect_uri":  {googleRedirect},
		"code_verifier": {fl.verifier},
	}
	if c.GoogleSecret != "" {
		form.Set("client_secret", c.GoogleSecret)
	}
	tok, err := tokenRequest(googleTokenURL, form)
	if err != nil {
		return err
	}
	a.flows.mu.Lock()
	fl.done, fl.tokens = true, tok
	a.flows.mu.Unlock()
	return nil
}

// startMicrosoft begins a device-code sign-in.
func (a *app) startMicrosoft() (*oauthFlow, map[string]any, error) {
	c := a.oauthClients()
	if c.MSID == "" {
		return nil, nil, errNoMSClient
	}
	res, err := oauthHTTP.PostForm(msAuthority+"/devicecode", url.Values{"client_id": {c.MSID}, "scope": {msScope}})
	if err != nil {
		return nil, nil, friendly("login.microsoftonline.com", err)
	}
	defer res.Body.Close()
	var dc struct {
		DeviceCode      string `json:"device_code"`
		UserCode        string `json:"user_code"`
		VerificationURI string `json:"verification_uri"`
		ExpiresIn       int    `json:"expires_in"`
		Interval        int    `json:"interval"`
		Error           string `json:"error"`
		Description     string `json:"error_description"`
	}
	if err := json.NewDecoder(io.LimitReader(res.Body, 64<<10)).Decode(&dc); err != nil {
		return nil, nil, userErr(502, "Microsoft sent an answer Mail could not read. Try again.")
	}
	if dc.Error != "" || dc.DeviceCode == "" {
		return nil, nil, userErr(502, "Microsoft refused to start the sign-in: "+clip(firstLine(dc.Description), 200))
	}
	if dc.Interval < 1 {
		dc.Interval = 5
	}
	fl := &oauthFlow{id: web.NewID(), provider: "microsoft", created: time.Now(), deviceCode: dc.DeviceCode,
		interval: time.Duration(dc.Interval) * time.Second, expires: time.Now().Add(time.Duration(dc.ExpiresIn) * time.Second)}
	a.flows.put(fl)
	return fl, map[string]any{"flow": fl.id, "userCode": dc.UserCode, "verificationUri": dc.VerificationURI, "interval": dc.Interval}, nil
}

// pollMicrosoft asks once whether the person has finished signing in. The
// page calls it every few seconds while the sheet is open: nothing polls
// in the background.
func (a *app) pollMicrosoft(id string) (string, error) {
	fl, ok := a.flows.get(id)
	if !ok || fl.provider != "microsoft" {
		return "", userErr(410, "This sign-in has expired. Start again.")
	}
	a.flows.mu.Lock()
	if fl.done {
		a.flows.mu.Unlock()
		if fl.err != "" {
			return "", userErr(403, fl.err)
		}
		return "done", nil
	}
	if time.Now().Before(fl.nextPoll) {
		a.flows.mu.Unlock()
		return "pending", nil
	}
	fl.nextPoll = time.Now().Add(fl.interval)
	a.flows.mu.Unlock()
	if time.Now().After(fl.expires) {
		return "", userErr(410, "The code has expired. Start the sign-in again.")
	}
	tok, err := tokenRequest(msAuthority+"/token", url.Values{
		"grant_type":  {"urn:ietf:params:oauth:grant-type:device_code"},
		"client_id":   {a.oauthClients().MSID},
		"device_code": {fl.deviceCode},
	})
	var te *tokenErr
	if errors.As(err, &te) {
		switch te.code {
		case "authorization_pending":
			return "pending", nil
		case "slow_down":
			a.flows.mu.Lock()
			fl.interval += 5 * time.Second
			a.flows.mu.Unlock()
			return "pending", nil
		case "authorization_declined":
			err = userErr(403, "The sign-in was declined. Start again and choose Accept.")
		case "expired_token":
			err = userErr(410, "The code has expired. Start the sign-in again.")
		}
	}
	a.flows.mu.Lock()
	defer a.flows.mu.Unlock()
	fl.done = true
	if err != nil {
		fl.err = err.Error()
		return "", err
	}
	fl.tokens = tok
	return "done", nil
}

type tokenErr struct{ code, desc string }

func (e *tokenErr) Error() string {
	return "The sign-in service refused: " + e.code + " " + clip(firstLine(e.desc), 200)
}

func firstLine(s string) string {
	if i := strings.IndexAny(s, "\r\n"); i >= 0 {
		return s[:i]
	}
	return s
}

func tokenRequest(endpoint string, form url.Values) (tokenSet, error) {
	res, err := oauthHTTP.PostForm(endpoint, form)
	if err != nil {
		u, _ := url.Parse(endpoint)
		host := endpoint
		if u != nil {
			host = u.Host
		}
		return tokenSet{}, friendly(host, err)
	}
	defer res.Body.Close()
	var t struct {
		AccessToken  string `json:"access_token"`
		RefreshToken string `json:"refresh_token"`
		ExpiresIn    int    `json:"expires_in"`
		IDToken      string `json:"id_token"`
		Error        string `json:"error"`
		Description  string `json:"error_description"`
	}
	if err := json.NewDecoder(io.LimitReader(res.Body, 256<<10)).Decode(&t); err != nil {
		return tokenSet{}, userErr(502, "The sign-in service sent an answer Mail could not read. Try again.")
	}
	if t.Error != "" {
		return tokenSet{}, &tokenErr{code: t.Error, desc: t.Description}
	}
	if t.AccessToken == "" {
		return tokenSet{}, userErr(502, "The sign-in service sent no access token. Try again.")
	}
	if t.ExpiresIn <= 0 {
		t.ExpiresIn = 3600
	}
	return tokenSet{Access: t.AccessToken, Refresh: t.RefreshToken, Expiry: time.Now().Add(time.Duration(t.ExpiresIn) * time.Second), Email: idTokenEmail(t.IDToken)}, nil
}

// idTokenEmail reads the address from an ID token. The token came straight
// from the provider over TLS, so its signature is not checked: it is only
// used to warn about a different address.
func idTokenEmail(tok string) string {
	parts := strings.Split(tok, ".")
	if len(parts) != 3 {
		return ""
	}
	raw, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return ""
	}
	var c struct {
		Email     string `json:"email"`
		Preferred string `json:"preferred_username"`
	}
	if json.Unmarshal(raw, &c) != nil {
		return ""
	}
	if c.Email != "" {
		return c.Email
	}
	return c.Preferred
}

var refreshMu sync.Mutex

// accessToken returns a current access token for an OAuth account,
// refreshing (and storing a rotated refresh token) when needed.
func (a *app) accessToken(ctx context.Context, acct *Account) (string, error) {
	refreshMu.Lock()
	defer refreshMu.Unlock()
	cur, err := a.store.get(acct.ID)
	if err == nil {
		acct = cur
	}
	if acct.Secrets.AccessToken != "" && time.Until(acct.Secrets.Expiry) > 2*time.Minute {
		return acct.Secrets.AccessToken, nil
	}
	if acct.Secrets.RefreshToken == "" {
		return "", userErr(401, "This account is signed out. Open Settings and sign in again.")
	}
	c := a.oauthClients()
	var endpoint string
	form := url.Values{"grant_type": {"refresh_token"}, "refresh_token": {acct.Secrets.RefreshToken}}
	switch acct.Auth {
	case authGoogle:
		if c.GoogleID == "" {
			return "", errNoGoogleClient
		}
		endpoint = googleTokenURL
		form.Set("client_id", c.GoogleID)
		if c.GoogleSecret != "" {
			form.Set("client_secret", c.GoogleSecret)
		}
	case authMicrosoft:
		if c.MSID == "" {
			return "", errNoMSClient
		}
		endpoint = msAuthority + "/token"
		form.Set("client_id", c.MSID)
		form.Set("scope", msScope)
	default:
		return "", fmt.Errorf("account %s does not use OAuth", acct.ID)
	}
	tok, err := tokenRequest(endpoint, form)
	var te *tokenErr
	if errors.As(err, &te) && te.code == "invalid_grant" {
		return "", userErr(401, "The sign-in for "+acct.Email+" has expired or was revoked. Open Settings and sign in again.")
	}
	if err != nil {
		return "", err
	}
	_, err = a.store.update(acct.ID, func(s *Account) error {
		s.Secrets.AccessToken, s.Secrets.Expiry = tok.Access, tok.Expiry
		if tok.Refresh != "" {
			s.Secrets.RefreshToken = tok.Refresh
		}
		return nil
	})
	return tok.Access, err
}

// xoauth2 is the SASL XOAUTH2 mechanism used by Gmail and Outlook.
type xoauth2 struct{ user, token string }

func (x *xoauth2) Start() (string, []byte, error) {
	return "XOAUTH2", []byte("user=" + x.user + "\x01auth=Bearer " + x.token + "\x01\x01"), nil
}

// Next answers the error challenge with an empty response so the server
// finishes with its error.
func (x *xoauth2) Next([]byte) ([]byte, error) { return []byte{}, nil }
