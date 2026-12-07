package main

import (
	"context"
	"io"
	"net/http"
	netmail "net/mail"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/emersion/go-imap/v2"
	"github.com/emersion/go-imap/v2/imapclient"

	"github.com/6626-labs/UC-1-Official-apps/internal/hold"
	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

const opTimeout = 60 * time.Second

func (a *app) routes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/state", a.apiState)
	mux.HandleFunc("POST /api/accounts/test", a.apiTest)
	mux.HandleFunc("POST /api/accounts", a.apiAddAccount)
	mux.HandleFunc("POST /api/accounts/update", a.apiUpdateAccount)
	mux.HandleFunc("POST /api/accounts/delete", a.apiDeleteAccount)
	mux.HandleFunc("POST /api/accounts/order", a.apiOrder)
	mux.HandleFunc("POST /api/settings", a.apiSettings)
	mux.HandleFunc("POST /api/oauth/start", a.apiOAuthStart)
	mux.HandleFunc("POST /api/oauth/poll", a.apiOAuthPoll)
	mux.HandleFunc("POST /api/oauth/finish", a.apiOAuthFinish)
	mux.HandleFunc("GET /api/folders", a.apiFolders)
	mux.HandleFunc("GET /api/messages", a.apiMessages)
	mux.HandleFunc("GET /api/search", a.apiSearch)
	mux.HandleFunc("GET /api/status", a.apiStatus)
	mux.HandleFunc("GET /api/message", a.apiMessage)
	mux.HandleFunc("GET /api/body", a.apiBody)
	mux.HandleFunc("GET /api/part", a.apiPart)
	mux.HandleFunc("GET /api/raw", a.apiRaw)
	mux.HandleFunc("GET /api/headers", a.apiHeaders)
	mux.HandleFunc("POST /api/flags", a.apiFlags)
	mux.HandleFunc("POST /api/move", a.apiMove)
	mux.HandleFunc("POST /api/delete", a.apiDelete)
	mux.HandleFunc("GET /api/contacts", a.apiContacts)
	mux.HandleFunc("POST /api/upload", a.apiUpload)
	mux.HandleFunc("GET /api/compose", a.apiCompose)
	mux.HandleFunc("POST /api/send", a.apiSend)
	mux.HandleFunc("POST /api/draft", a.apiDraft)
	mux.HandleFunc("GET /api/outbox", a.apiOutbox)
	mux.HandleFunc("POST /api/outbox/retry", a.apiRetry)
	mux.HandleFunc("POST /api/outbox/delete", a.apiOutboxDelete)
	mux.HandleFunc("POST /api/save", a.apiSave)
	mux.HandleFunc("GET /api/saved", a.apiSaved)
	mux.HandleFunc("POST /api/saved/delete", a.apiSavedDelete)
}

func (a *app) account(w http.ResponseWriter, id string) (*Account, bool) {
	acct, err := a.store.get(id)
	if err != nil {
		writeErr(w, err)
		return nil, false
	}
	return acct, true
}

func opCtx(r *http.Request) (context.Context, context.CancelFunc) {
	return context.WithTimeout(r.Context(), opTimeout)
}

// ---- state and settings ----------------------------------------------------

func (a *app) state() map[string]any {
	accts := []PublicAccount{}
	for _, ac := range a.store.list() {
		accts = append(accts, ac.Public())
	}
	st := a.store.getSettings()
	c := a.oauthClients()
	collapsed := st.CollapsedAcct
	if collapsed == nil {
		collapsed = []string{}
	}
	return map[string]any{
		"accounts":  accts,
		"providers": providers,
		"custom":    customProvider,
		"settings": map[string]any{
			"markRead": st.markRead(), "remoteImages": st.RemoteImages, "collapsed": collapsed,
			"googleClientId": st.GoogleClient, "msClientId": st.MSClient, "googleSecretSet": st.GoogleSecret != "",
		},
		"oauth": map[string]any{
			"google": c.GoogleID != "", "microsoft": c.MSID != "",
			"googleEnv": os.Getenv("EMAIL_GOOGLE_CLIENT_ID") != "", "microsoftEnv": os.Getenv("EMAIL_MS_CLIENT_ID") != "",
		},
		"limits": map[string]any{"attachTotal": maxAttachTotal, "chunk": maxUploadChunk},
	}
}

func (a *app) apiState(w http.ResponseWriter, _ *http.Request) { writeJSON(w, 200, a.state()) }

func (a *app) apiSettings(w http.ResponseWriter, r *http.Request) {
	var req struct {
		MarkRead     *bool    `json:"markRead"`
		RemoteImages *bool    `json:"remoteImages"`
		Collapsed    []string `json:"collapsed"`
		GoogleID     *string  `json:"googleClientId"`
		GoogleSecret *string  `json:"googleClientSecret"`
		MSID         *string  `json:"msClientId"`
	}
	if !readJSON(w, r, &req) {
		return
	}
	clean := func(s string) string { return clip(strings.TrimSpace(s), 256) }
	err := a.store.updateSettings(func(st *Settings) {
		if req.MarkRead != nil {
			v := *req.MarkRead
			st.MarkRead = &v
		}
		if req.RemoteImages != nil {
			st.RemoteImages = *req.RemoteImages
		}
		if req.Collapsed != nil {
			var c []string
			for _, id := range req.Collapsed {
				if validID(id) && len(c) < 200 {
					c = append(c, id)
				}
			}
			st.CollapsedAcct = c
		}
		if req.GoogleID != nil {
			st.GoogleClient = clean(*req.GoogleID)
		}
		if req.GoogleSecret != nil && *req.GoogleSecret != "" {
			st.GoogleSecret = clean(*req.GoogleSecret)
		}
		if req.GoogleID != nil && *req.GoogleID == "" {
			st.GoogleSecret = ""
		}
		if req.MSID != nil {
			st.MSClient = clean(*req.MSID)
		}
	})
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, 200, a.state())
}

// ---- accounts --------------------------------------------------------------

type acctReq struct {
	ID           string   `json:"id"`
	Provider     string   `json:"provider"`
	Label        string   `json:"label"`
	Name         string   `json:"name"`
	Email        string   `json:"email"`
	Aliases      []string `json:"aliases"`
	Signature    string   `json:"signature"`
	IMAP         Server   `json:"imap"`
	SMTP         Server   `json:"smtp"`
	Auth         string   `json:"auth"`
	SentCopy     *bool    `json:"sentCopy"`
	Password     string   `json:"password"`
	SMTPPassword string   `json:"smtpPassword"`
	OAuthFlow    string   `json:"oauthFlow"`
	SkipTest     bool     `json:"skipTest"`
}

func (req *acctReq) apply(acct *Account, a *app) (warning string, err error) {
	acct.Provider, acct.Label, acct.Name, acct.Email = req.Provider, req.Label, req.Name, req.Email
	acct.Aliases, acct.Signature, acct.IMAP, acct.SMTP, acct.Auth = req.Aliases, req.Signature, req.IMAP, req.SMTP, req.Auth
	if p, ok := providerByID(req.Provider); ok && p.Supported == false {
		return "", userErr(400, p.Name+" does not let other mail apps in. "+p.Why)
	}
	if req.SentCopy != nil {
		acct.SentCopy = *req.SentCopy
	} else if p, ok := providerByID(req.Provider); ok {
		acct.SentCopy = p.SentCopy
	}
	if err := acct.validate(); err != nil {
		return "", err
	}
	if acct.Auth == authPassword {
		if req.Password != "" {
			acct.Secrets.IMAPPassword = clip(req.Password, 1024)
		}
		if req.SMTPPassword != "" {
			acct.Secrets.SMTPPassword = clip(req.SMTPPassword, 1024)
		}
		acct.Secrets.RefreshToken, acct.Secrets.AccessToken = "", ""
		if acct.Secrets.IMAPPassword == "" {
			return "", userErr(400, "Enter the password.")
		}
		return "", nil
	}
	if req.OAuthFlow != "" {
		prov := "google"
		if acct.Auth == authMicrosoft {
			prov = "microsoft"
		}
		tok, ok := a.flows.take(req.OAuthFlow, prov)
		if !ok {
			return "", userErr(400, "The sign-in is not finished or has expired. Sign in again.")
		}
		acct.Secrets = Secrets{RefreshToken: tok.Refresh, AccessToken: tok.Access, Expiry: tok.Expiry}
		if tok.Email != "" && !strings.EqualFold(tok.Email, acct.Email) {
			warning = "You signed in as " + tok.Email + ", not " + acct.Email + ". Mail uses the account you signed in with."
		}
	}
	if acct.Secrets.RefreshToken == "" && acct.Secrets.AccessToken == "" {
		return "", userErr(400, "Sign in first.")
	}
	return warning, nil
}

// TestResult is the connection check shown when adding an account.
type TestResult struct {
	IMAP    string `json:"imap"` // "" when it worked
	SMTP    string `json:"smtp"`
	OK      bool   `json:"ok"`
	Fixed   string `json:"fixed,omitempty"` // a user name that worked instead
	Warning string `json:"warning,omitempty"`
}

// testAccount signs in to both servers.
func (a *app) testAccount(ctx context.Context, acct *Account) TestResult {
	var res TestResult
	c, err := a.dialIMAP(ctx, acct)
	if err != nil && acct.IMAP.Username != "" && !strings.EqualFold(acct.IMAP.Username, acct.Email) && strings.Contains(err.Error(), "refused") {
		// iCloud and others: some accounts need the whole address.
		if c2, err2 := a.dialIMAPAs(ctx, acct, acct.Email); err2 == nil {
			c, err = c2, nil
			res.Fixed = acct.Email
		}
	}
	if err != nil {
		res.IMAP = err.Error()
	} else {
		_ = c.Logout().Wait()
		c.Close()
	}
	sc, err := a.dialSMTP(ctx, acct)
	if err != nil {
		res.SMTP = err.Error()
	} else {
		_ = sc.Quit()
		sc.Close()
	}
	res.OK = res.IMAP == "" && res.SMTP == ""
	return res
}

func (a *app) apiTest(w http.ResponseWriter, r *http.Request) {
	var req acctReq
	if !readJSON(w, r, &req) {
		return
	}
	acct := &Account{}
	if req.ID != "" {
		old, err := a.store.get(req.ID)
		if err != nil {
			writeErr(w, err)
			return
		}
		acct = old
	}
	if req.OAuthFlow != "" {
		writeErr(w, userErr(400, "Save the account to check a sign-in."))
		return
	}
	if _, err := req.apply(acct, a); err != nil {
		writeErr(w, err)
		return
	}
	ctx, cancel := opCtx(r)
	defer cancel()
	writeJSON(w, 200, a.testAccount(ctx, acct))
}

func (a *app) apiAddAccount(w http.ResponseWriter, r *http.Request) {
	var req acctReq
	if !readJSON(w, r, &req) {
		return
	}
	if len(a.store.list()) >= 100 {
		writeErr(w, userErr(400, "This UC-1 already has 100 mail accounts."))
		return
	}
	acct := &Account{}
	warning, err := req.apply(acct, a)
	if err != nil {
		writeErr(w, err)
		return
	}
	if !req.SkipTest {
		ctx, cancel := opCtx(r)
		defer cancel()
		res := a.testAccount(ctx, acct)
		if !res.OK {
			writeJSON(w, 422, map[string]any{"error": "The account could not sign in.", "test": res})
			return
		}
		if res.Fixed != "" {
			acct.IMAP.Username = res.Fixed
		}
	}
	if err := a.store.add(acct); err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, 200, map[string]any{"account": acct.Public(), "warning": warning, "state": a.state()})
}

func (a *app) apiUpdateAccount(w http.ResponseWriter, r *http.Request) {
	var req acctReq
	if !readJSON(w, r, &req) {
		return
	}
	var warning string
	acct, err := a.store.update(req.ID, func(acct *Account) error {
		var err error
		warning, err = req.apply(acct, a)
		return err
	})
	if err != nil {
		writeErr(w, err)
		return
	}
	a.pool.reset(acct.ID)
	a.bodies.drop(acct.ID + "\x00")
	writeJSON(w, 200, map[string]any{"account": acct.Public(), "warning": warning, "state": a.state()})
}

func (a *app) apiDeleteAccount(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ID string `json:"id"`
	}
	if !readJSON(w, r, &req) {
		return
	}
	a.pool.reset(req.ID)
	if err := a.store.remove(req.ID); err != nil {
		writeErr(w, err)
		return
	}
	a.bodies.drop(req.ID + "\x00")
	writeJSON(w, 200, a.state())
}

func (a *app) apiOrder(w http.ResponseWriter, r *http.Request) {
	var req struct {
		IDs []string `json:"ids"`
	}
	if !readJSON(w, r, &req) {
		return
	}
	var ids []string
	for _, id := range req.IDs {
		if validID(id) && len(ids) < 200 {
			ids = append(ids, id)
		}
	}
	if err := a.store.updateSettings(func(st *Settings) { st.Order = ids }); err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, 200, a.state())
}

// ---- OAuth -----------------------------------------------------------------

func (a *app) apiOAuthStart(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Provider string `json:"provider"`
		Email    string `json:"email"`
	}
	if !readJSON(w, r, &req) {
		return
	}
	switch req.Provider {
	case "google":
		fl, u, err := a.startGoogle(strings.TrimSpace(req.Email))
		if err != nil {
			writeErr(w, err)
			return
		}
		writeJSON(w, 200, map[string]any{"flow": fl.id, "url": u})
	case "microsoft":
		_, info, err := a.startMicrosoft()
		if err != nil {
			writeErr(w, err)
			return
		}
		writeJSON(w, 200, info)
	default:
		writeErr(w, userErr(400, "Unknown sign-in service."))
	}
}

func (a *app) apiOAuthPoll(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Flow string `json:"flow"`
	}
	if !readJSON(w, r, &req) {
		return
	}
	status, err := a.pollMicrosoft(req.Flow)
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, 200, map[string]any{"status": status})
}

func (a *app) apiOAuthFinish(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Flow string `json:"flow"`
		URL  string `json:"url"`
	}
	if !readJSON(w, r, &req) {
		return
	}
	if err := a.finishGoogle(req.Flow, req.URL); err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, 200, map[string]any{"status": "done"})
}

// ---- folders and lists -----------------------------------------------------

func (a *app) apiFolders(w http.ResponseWriter, r *http.Request) {
	acct, ok := a.account(w, r.URL.Query().Get("acct"))
	if !ok {
		return
	}
	ctx, cancel := opCtx(r)
	defer cancel()
	tree, err := a.folders(ctx, acct)
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, 200, map[string]any{"folders": tree, "outbox": len(a.outbox(acct.ID)), "saved": len(a.savedList(acct.ID, ""))})
}

func folderParam(w http.ResponseWriter, r *http.Request) (string, bool) {
	f := r.URL.Query().Get("folder")
	if f == "" || len(f) > 1000 || strings.ContainsAny(f, "\r\n\x00") {
		writeErr(w, userErr(400, "Choose a folder."))
		return "", false
	}
	return f, true
}

func (a *app) apiMessages(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	acct, ok := a.account(w, q.Get("acct"))
	if !ok {
		return
	}
	folder, ok := folderParam(w, r)
	if !ok {
		return
	}
	offset, _ := strconv.Atoi(q.Get("offset"))
	if q.Get("cache") == "1" {
		if p := a.readCache(acct.ID, folder); p != nil {
			writeJSON(w, 200, p)
			return
		}
		writeJSON(w, 200, map[string]any{"cached": false, "items": nil})
		return
	}
	ctx, cancel := opCtx(r)
	defer cancel()
	p, err := a.listPage(ctx, acct, folder, offset, pageSize)
	if err != nil {
		writeErr(w, err)
		return
	}
	if offset == 0 {
		a.writeCache(acct.ID, folder, p)
	}
	writeJSON(w, 200, p)
}

func (a *app) apiSearch(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	acct, ok := a.account(w, q.Get("acct"))
	if !ok {
		return
	}
	folder, ok := folderParam(w, r)
	if !ok {
		return
	}
	query := strings.TrimSpace(q.Get("q"))
	if query == "" || len(query) > 200 {
		writeErr(w, userErr(400, "Type what to search for (up to 200 characters)."))
		return
	}
	offset, _ := strconv.Atoi(q.Get("offset"))
	ctx, cancel := opCtx(r)
	defer cancel()
	var p *Page
	var err error
	if folder == "*" {
		p, err = a.searchAccount(ctx, acct, query)
	} else {
		p, err = a.search(ctx, acct, folder, query, offset)
	}
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, 200, p)
}

func (a *app) apiStatus(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	acct, ok := a.account(w, q.Get("acct"))
	if !ok {
		return
	}
	paths := q["path"]
	if len(paths) > 10 {
		paths = paths[:10]
	}
	ctx, cancel := opCtx(r)
	defer cancel()
	st, err := a.states(ctx, acct, paths)
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, 200, map[string]any{"folders": st, "outbox": len(a.outbox(acct.ID))})
}

// ---- reading ---------------------------------------------------------------

// source resolves ?src= (imap, outbox or saved) to a loaded message.
func (a *app) source(w http.ResponseWriter, r *http.Request) (*Account, *loaded, *SavedMeta, bool) {
	q := r.URL.Query()
	acct, ok := a.account(w, q.Get("acct"))
	if !ok {
		return nil, nil, nil, false
	}
	ctx, cancel := opCtx(r)
	defer cancel()
	switch q.Get("src") {
	case "saved":
		l, m, err := a.loadSaved(ctx, acct.ID, q.Get("id"))
		if err != nil {
			writeErr(w, err)
			return nil, nil, nil, false
		}
		return acct, l, m, true
	case "outbox":
		file, err := a.outboxFile(acct.ID, q.Get("id"))
		if err != nil {
			writeErr(w, err)
			return nil, nil, nil, false
		}
		l, err := loadFile(ctx, file, "")
		if err != nil {
			writeErr(w, err)
			return nil, nil, nil, false
		}
		l.view.Folder = "local:outbox"
		return acct, l, nil, true
	}
	folder, ok := folderParam(w, r)
	if !ok {
		return nil, nil, nil, false
	}
	uid, _ := strconv.ParseUint(q.Get("uid"), 10, 32)
	if uid == 0 {
		writeErr(w, userErr(400, "Choose a message."))
		return nil, nil, nil, false
	}
	l, err := a.loadMessage(ctx, acct, folder, uint32(uid))
	if err != nil {
		writeErr(w, err)
		return nil, nil, nil, false
	}
	return acct, l, nil, true
}

func (a *app) apiMessage(w http.ResponseWriter, r *http.Request) {
	acct, l, m, ok := a.source(w, r)
	if !ok {
		return
	}
	if r.URL.Query().Get("src") == "" && len(l.view.From) > 0 {
		f := l.view.From[0]
		a.store.addContacts(acct.ID, []*netmail.Address{{Name: f.Name, Address: f.Addr}})
	}
	out := map[string]any{"message": l.view}
	if m != nil {
		out["saved"] = m
	}
	writeJSON(w, 200, out)
}

func (a *app) apiBody(w http.ResponseWriter, r *http.Request) {
	acct, l, m, ok := a.source(w, r)
	if !ok {
		return
	}
	q := r.URL.Query()
	remote := q.Get("images") == "1"
	var remap func(string) string
	if m != nil {
		remap = a.savedRemap(acct.ID, m)
		remote = false
	}
	ctx, cancel := opCtx(r)
	defer cancel()
	doc, err := render(ctx, l, remote, q.Get("plain") == "1", remap)
	if err != nil {
		web.Headers(w, bodyCSP(false))
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.WriteHeader(502)
		_, _ = io.WriteString(w, mailDoc(`<p style="color:#d70015">`+escapeText(err.Error())+`</p>`, "", true))
		return
	}
	web.Headers(w, bodyCSP(remote))
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	_, _ = io.WriteString(w, doc)
}

func escapeText(s string) string {
	r := strings.NewReplacer("&", "&amp;", "<", "&lt;", ">", "&gt;", `"`, "&quot;")
	return r.Replace(s)
}

// apiPart downloads one part of a message (an attachment), streamed.
func (a *app) apiPart(w http.ResponseWriter, r *http.Request) {
	acct, l, _, ok := a.source(w, r)
	if !ok {
		return
	}
	part := r.URL.Query().Get("part")
	var info *partInfo
	for i := range l.parts {
		if l.parts[i].section() == part {
			info = &l.parts[i]
		}
	}
	if info == nil {
		writeErr(w, userErr(404, "That attachment was not found."))
		return
	}
	_ = acct
	started := false
	err := l.src.read(r.Context(), *info, 0, func(rd io.Reader) error {
		web.Headers(w, web.NoScript)
		w.Header().Set("Content-Type", "application/octet-stream")
		w.Header().Set("Content-Disposition", hold.Attachment(nameOr(*info)))
		started = true
		_, err := io.Copy(w, rd)
		return err
	})
	if err != nil && !started {
		writeErr(w, err)
	}
}

// apiRaw downloads the whole message as an .eml file.
func (a *app) apiRaw(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	acct, ok := a.account(w, q.Get("acct"))
	if !ok {
		return
	}
	var file string
	var err error
	switch q.Get("src") {
	case "saved":
		file, err = a.savedFile(acct.ID, q.Get("id"))
	case "outbox":
		file, err = a.outboxFile(acct.ID, q.Get("id"))
	default:
		a.streamRaw(w, r, acct)
		return
	}
	if err != nil {
		writeErr(w, err)
		return
	}
	name := "message.eml"
	if l, err := loadFile(r.Context(), file, ""); err == nil && l.view.Subject != "" {
		name = safeFileName(l.view.Subject) + ".eml"
	}
	f, err := os.Open(file)
	if err != nil {
		writeErr(w, err)
		return
	}
	defer f.Close()
	web.Headers(w, web.NoScript)
	w.Header().Set("Content-Type", "message/rfc822")
	w.Header().Set("Content-Disposition", hold.Attachment(name))
	_, _ = io.Copy(w, f)
}

func (a *app) streamRaw(w http.ResponseWriter, r *http.Request, acct *Account) {
	folder, ok := folderParam(w, r)
	if !ok {
		return
	}
	uid, _ := strconv.ParseUint(r.URL.Query().Get("uid"), 10, 32)
	started := false
	err := a.pool.with(r.Context(), acct, func(ic *imapConn) error {
		if _, _, err := ic.selectBox(folder); err != nil {
			return err
		}
		var set imap.UIDSet
		set.AddNum(imap.UID(uid))
		cmd := ic.c.Fetch(set, &imap.FetchOptions{UID: true, Envelope: true, BodySection: []*imap.FetchItemBodySection{{Peek: true}}})
		defer cmd.Close()
		name := "message.eml"
		for msg := cmd.Next(); msg != nil; msg = cmd.Next() {
			for item := msg.Next(); item != nil; item = msg.Next() {
				switch it := item.(type) {
				case imapclient.FetchItemDataEnvelope:
					if it.Envelope != nil && it.Envelope.Subject != "" {
						name = safeFileName(it.Envelope.Subject) + ".eml"
					}
				case imapclient.FetchItemDataBodySection:
					if it.Literal == nil || started {
						continue
					}
					web.Headers(w, web.NoScript)
					w.Header().Set("Content-Type", "message/rfc822")
					w.Header().Set("Content-Disposition", hold.Attachment(name))
					w.Header().Set("Content-Length", strconv.FormatInt(it.Literal.Size(), 10))
					started = true
					if _, err := io.Copy(w, it.Literal); err != nil {
						return err
					}
				}
			}
		}
		if err := cmd.Close(); err != nil {
			return err
		}
		if !started {
			return errGone
		}
		return nil
	})
	if err != nil && !started {
		writeErr(w, friendly(acct.IMAP.Host, err))
	}
}

// apiHeaders returns the raw header block for "Show all headers".
func (a *app) apiHeaders(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	acct, ok := a.account(w, q.Get("acct"))
	if !ok {
		return
	}
	var text string
	if src := q.Get("src"); src == "saved" || src == "outbox" {
		var file string
		var err error
		if src == "saved" {
			file, err = a.savedFile(acct.ID, q.Get("id"))
		} else {
			file, err = a.outboxFile(acct.ID, q.Get("id"))
		}
		if err != nil {
			writeErr(w, err)
			return
		}
		f, err := os.Open(file)
		if err != nil {
			writeErr(w, err)
			return
		}
		buf := make([]byte, 64<<10)
		n, _ := io.ReadFull(f, buf)
		f.Close()
		text = string(buf[:n])
		if i := strings.Index(text, "\r\n\r\n"); i >= 0 {
			text = text[:i]
		} else if i := strings.Index(text, "\n\n"); i >= 0 {
			text = text[:i]
		}
	} else {
		folder, ok := folderParam(w, r)
		if !ok {
			return
		}
		uid, _ := strconv.ParseUint(q.Get("uid"), 10, 32)
		ctx, cancel := opCtx(r)
		defer cancel()
		err := a.pool.with(ctx, acct, func(ic *imapConn) error {
			if _, _, err := ic.selectBox(folder); err != nil {
				return err
			}
			var set imap.UIDSet
			set.AddNum(imap.UID(uid))
			sec := &imap.FetchItemBodySection{Specifier: imap.PartSpecifierHeader, Peek: true, Partial: &imap.SectionPartial{Size: 64 << 10}}
			msgs, err := ic.c.Fetch(set, &imap.FetchOptions{UID: true, BodySection: []*imap.FetchItemBodySection{sec}}).Collect()
			if err != nil {
				return err
			}
			for _, m := range msgs {
				for _, b := range m.BodySection {
					text = string(b.Bytes)
				}
			}
			return nil
		})
		if err != nil {
			writeErr(w, friendly(acct.IMAP.Host, err))
			return
		}
	}
	writeJSON(w, 200, map[string]string{"headers": strings.ToValidUTF8(strings.TrimRight(text, "\r\n"), "�")})
}

// ---- actions ---------------------------------------------------------------

type actionReq struct {
	Acct      string   `json:"acct"`
	Folder    string   `json:"folder"`
	UIDs      []uint32 `json:"uids"`
	Add       []string `json:"add"`
	Remove    []string `json:"remove"`
	To        string   `json:"to"`
	Role      string   `json:"role"`
	Permanent bool     `json:"permanent"`
	All       bool     `json:"all"` // every message of the folder (mark all as read)
}

func (req *actionReq) check(w http.ResponseWriter) bool {
	if req.All && req.Folder != "" {
		return true
	}
	if req.Folder == "" || len(req.UIDs) == 0 || len(req.UIDs) > 1000 {
		writeErr(w, userErr(400, "Choose one or more messages."))
		return false
	}
	return true
}

var flagNames = map[string]imap.Flag{"seen": imap.FlagSeen, "flagged": imap.FlagFlagged, "answered": imap.FlagAnswered, "junk": "$Junk", "notjunk": "$NotJunk"}

func toFlags(names []string) []imap.Flag {
	var out []imap.Flag
	for _, n := range names {
		if f, ok := flagNames[n]; ok {
			out = append(out, f)
		}
	}
	return out
}

func (a *app) afterChange(acct, folder string) {
	a.bodies.drop(acct + "\x00" + folder + "\x00")
}

func (a *app) apiFlags(w http.ResponseWriter, r *http.Request) {
	var req actionReq
	if !readJSON(w, r, &req) || !req.check(w) {
		return
	}
	acct, ok := a.account(w, req.Acct)
	if !ok {
		return
	}
	ctx, cancel := opCtx(r)
	defer cancel()
	var err error
	if req.All {
		err = a.setFlagsAll(ctx, acct, req.Folder, toFlags(req.Add), toFlags(req.Remove))
	} else {
		err = a.setFlags(ctx, acct, req.Folder, req.UIDs, toFlags(req.Add), toFlags(req.Remove))
	}
	if err != nil {
		writeErr(w, err)
		return
	}
	a.afterChange(acct.ID, req.Folder)
	writeJSON(w, 200, map[string]bool{"ok": true})
}

func (a *app) apiMove(w http.ResponseWriter, r *http.Request) {
	var req actionReq
	if !readJSON(w, r, &req) || req.All || !req.check(w) {
		return
	}
	acct, ok := a.account(w, req.Acct)
	if !ok {
		return
	}
	ctx, cancel := opCtx(r)
	defer cancel()
	to := req.To
	note := ""
	if req.Role != "" {
		switch req.Role {
		case "archive":
			before, _ := a.rolePath(ctx, acct, "archive")
			p, err := a.ensureRole(ctx, acct, "archive")
			if err != nil {
				writeErr(w, err)
				return
			}
			if before == "" {
				note = "Mail made an Archive folder for this account."
			}
			to = p
		case "junk", "inbox":
			p, err := a.rolePath(ctx, acct, req.Role)
			if err != nil {
				writeErr(w, err)
				return
			}
			if p == "" {
				writeErr(w, userErr(404, "This account has no Junk folder."))
				return
			}
			to = p
			if req.Role == "junk" {
				_ = a.setFlags(ctx, acct, req.Folder, req.UIDs, []imap.Flag{"$Junk"}, []imap.Flag{"$NotJunk"})
			} else {
				_ = a.setFlags(ctx, acct, req.Folder, req.UIDs, []imap.Flag{"$NotJunk"}, []imap.Flag{"$Junk"})
			}
		default:
			writeErr(w, userErr(400, "Unknown folder."))
			return
		}
	}
	if to == "" || len(to) > 1000 {
		writeErr(w, userErr(400, "Choose where to move the messages."))
		return
	}
	if err := a.move(ctx, acct, req.Folder, req.UIDs, to); err != nil {
		writeErr(w, err)
		return
	}
	a.afterChange(acct.ID, req.Folder)
	writeJSON(w, 200, map[string]any{"ok": true, "to": to, "note": note})
}

func (a *app) apiDelete(w http.ResponseWriter, r *http.Request) {
	var req actionReq
	if !readJSON(w, r, &req) || req.All || !req.check(w) {
		return
	}
	acct, ok := a.account(w, req.Acct)
	if !ok {
		return
	}
	ctx, cancel := opCtx(r)
	defer cancel()
	trash, err := a.rolePath(ctx, acct, "trash")
	if err != nil {
		writeErr(w, err)
		return
	}
	if trash == "" || trash == req.Folder || req.Permanent {
		if !req.Permanent {
			writeJSON(w, 409, map[string]any{"error": "These messages will be deleted for good.", "confirm": true})
			return
		}
		if err := a.expunge(ctx, acct, req.Folder, req.UIDs); err != nil {
			writeErr(w, err)
			return
		}
		a.afterChange(acct.ID, req.Folder)
		writeJSON(w, 200, map[string]any{"ok": true, "permanent": true})
		return
	}
	if err := a.move(ctx, acct, req.Folder, req.UIDs, trash); err != nil {
		writeErr(w, err)
		return
	}
	a.afterChange(acct.ID, req.Folder)
	writeJSON(w, 200, map[string]any{"ok": true, "to": trash})
}

func (a *app) apiContacts(w http.ResponseWriter, r *http.Request) {
	acct, ok := a.account(w, r.URL.Query().Get("acct"))
	if !ok {
		return
	}
	list := a.store.contacts(acct.ID)
	if list == nil {
		list = []Contact{}
	}
	writeJSON(w, 200, list)
}

// ---- compose ---------------------------------------------------------------

func (a *app) apiCompose(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	mode := q.Get("mode")
	acct, l, _, ok := a.source(w, r)
	if !ok {
		return
	}
	src := q.Get("src")
	uid, _ := strconv.ParseUint(q.Get("uid"), 10, 32)
	ref := MsgRef{Folder: q.Get("folder"), UID: uint32(uid)}
	var d *Draft
	switch {
	case mode == "edit" && src == "outbox":
		d = editDraft(acct, l, "outbox", ref, q.Get("id"))
	case mode == "edit" && src == "":
		d = editDraft(acct, l, "imap", ref, "")
	case mode == "reply" || mode == "replyall" || mode == "forward":
		if src != "" {
			ref = MsgRef{}
		}
		d = prefill(acct, l, mode, ref)
		if src != "" {
			d.Reply, d.Forward = nil, nil
			if mode == "forward" {
				d.Attachments = []AttRef{}
				for _, at := range l.view.Attachments {
					if !at.Inline {
						d.Attachments = append(d.Attachments, AttRef{Kind: src, ID: q.Get("id"), Part: at.Part, Name: at.Name, Type: at.Type, Size: at.Size})
					}
				}
			}
		}
	default:
		writeErr(w, userErr(400, "Unknown compose mode."))
		return
	}
	if d.To == nil {
		d.To = []string{}
	}
	if d.Cc == nil {
		d.Cc = []string{}
	}
	if d.Bcc == nil {
		d.Bcc = []string{}
	}
	writeJSON(w, 200, d)
}

func (a *app) apiSend(w http.ResponseWriter, r *http.Request) {
	var d Draft
	if !readJSON(w, r, &d) {
		return
	}
	acct, ok := a.account(w, d.Account)
	if !ok {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 6*time.Minute)
	defer cancel()
	res, err := a.send(ctx, acct, &d)
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, 200, res)
}

func (a *app) apiDraft(w http.ResponseWriter, r *http.Request) {
	var d Draft
	if !readJSON(w, r, &d) {
		return
	}
	acct, ok := a.account(w, d.Account)
	if !ok {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 3*time.Minute)
	defer cancel()
	res, err := a.saveDraft(ctx, acct, &d)
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, 200, res)
}

func (a *app) apiOutbox(w http.ResponseWriter, r *http.Request) {
	acct, ok := a.account(w, r.URL.Query().Get("acct"))
	if !ok {
		return
	}
	writeJSON(w, 200, a.outbox(acct.ID))
}

type localReq struct {
	Acct string `json:"acct"`
	ID   string `json:"id"`
}

func (a *app) apiRetry(w http.ResponseWriter, r *http.Request) {
	var req localReq
	if !readJSON(w, r, &req) {
		return
	}
	acct, ok := a.account(w, req.Acct)
	if !ok {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 6*time.Minute)
	defer cancel()
	res, err := a.retry(ctx, acct, req.ID)
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, 200, res)
}

func (a *app) apiOutboxDelete(w http.ResponseWriter, r *http.Request) {
	var req localReq
	if !readJSON(w, r, &req) {
		return
	}
	acct, ok := a.account(w, req.Acct)
	if !ok {
		return
	}
	if _, err := a.outboxFile(acct.ID, req.ID); err != nil {
		writeErr(w, err)
		return
	}
	a.removeOutbox(acct.ID, req.ID)
	writeJSON(w, 200, map[string]bool{"ok": true})
}

// ---- saved -----------------------------------------------------------------

func (a *app) apiSave(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Acct        string `json:"acct"`
		Folder      string `json:"folder"`
		UID         uint32 `json:"uid"`
		Attachments bool   `json:"attachments"`
		Media       bool   `json:"media"`
	}
	if !readJSON(w, r, &req) {
		return
	}
	acct, ok := a.account(w, req.Acct)
	if !ok {
		return
	}
	if req.Folder == "" || req.UID == 0 {
		writeErr(w, userErr(400, "Choose a message to save."))
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 3*time.Minute)
	defer cancel()
	m, err := a.saveMessage(ctx, acct, req.Folder, req.UID, req.Attachments, req.Media)
	if err != nil {
		writeErr(w, err)
		return
	}
	m.Text, m.Remote = "", nil
	writeJSON(w, 200, m)
}

func (a *app) apiSaved(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	acct, ok := a.account(w, q.Get("acct"))
	if !ok {
		return
	}
	writeJSON(w, 200, a.savedList(acct.ID, clip(q.Get("q"), 200)))
}

func (a *app) apiSavedDelete(w http.ResponseWriter, r *http.Request) {
	var req localReq
	if !readJSON(w, r, &req) {
		return
	}
	acct, ok := a.account(w, req.Acct)
	if !ok {
		return
	}
	if err := a.deleteSaved(acct.ID, req.ID); err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, 200, map[string]bool{"ok": true})
}
