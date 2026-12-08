# Mail

Mail for the UC-1: any number of mail accounts (Gmail, Outlook.com,
Microsoft 365, iCloud, Yahoo, AOL, Fastmail and any IMAP/SMTP server) in a
three-pane page like Apple Mail. Each account is completely separate: there
is no unified inbox and no search across accounts. Passwords, sign-ins and
saved messages stay on the device; the browser never gets a password back.

App id `email` (the older platform app `mail` is a different app).

## What it does

- **Accounts**: an Add account sheet with the five main providers as
  tiles, a "More providers" row that opens a fixed-height scrolling list of
  the others, and Custom mail server settings at the bottom. Each provider
  has a preset (servers, ports, TLS or STARTTLS, user name form, sign-in
  method, help text); the server settings stay editable under "Server
  settings". Adding an account signs in to IMAP and SMTP first and shows a
  readable error for each server, with "Save anyway" for later.
- **Providers that do not allow mail apps** (Proton Mail, Tuta, MySudo,
  Aster Mail, HEY) are listed but open an explanation of why and what to do
  instead. Plan limits (mail.com Premium, Mailfence, Fastmail Basic, Lycos
  Mail Plus, Mail2World Premium, Hushmail, Zoho free plan) are shown before
  signing in.
- **Sign-in with OAuth 2.0** (XOAUTH2) for Gmail (installed-app flow with
  PKCE) and Microsoft (device-code flow, which needs no redirect). Without a
  client ID, Gmail works with an app password; Outlook.com needs OAuth.
- **Sidebar**: a tree of accounts, each with Inbox, Drafts, Sent, Outbox,
  Saved, Archive, Junk, Trash and its other folders (nested). Special
  folders come from IMAP SPECIAL-USE, then from common names. Unread counts;
  collapsed accounts are remembered.
- **Message list**: newest first, fetched 50 at a time as you scroll, in a
  virtual list (sender, subject, preview, date, unread dot, flag, attachment
  clip). Server-side search in this folder or in every folder of the
  account. Multi-select with Shift/Ctrl/⌘-click.
- **Reading**: HTML mail is rebuilt from an allowlist and shown in a
  sandboxed frame with a strict CSP (no scripts, no forms, no remote
  content). Remote pictures are blocked with a "Load images" bar. Inline
  (cid:) pictures are shown. Plain-text alternative, all headers, download
  as .eml, attachments streamed as downloads.
- **Actions**: reply, reply all, forward (with the attachments), mark
  read/unread, flag, move (folder picker with search), archive (creates an
  Archive folder when the account has none), junk / not junk, delete to
  Trash (and for good from Trash, after asking). Right-click menus.
- **Compose**: From (the account's address and aliases), To/Cc/Bcc with
  completion from the account's recent correspondents, a rich-text editor
  (bold, italic, underline, lists, quote, links, clean paste) or plain text,
  attachments by button or drag and drop (uploaded in 4 MB pieces, 25 MB in
  total), per-account signature, replies with In-Reply-To and References.
  Drafts are saved to the server's Drafts folder (every 30 s while you
  type, and on request). Sending uses SMTP and files a copy in Sent, except
  for servers that do it themselves (Gmail, Microsoft; a setting).
- **Outbox**: every message is written to the device first. If sending
  fails (offline, server error) it stays in the account's Outbox to send
  again, edit or delete.
- **Saved**: "Save" keeps a copy of a message on the UC-1, readable offline
  and after it is deleted from the server. Options: also save attachments;
  also save images and media (inline pictures, and remote pictures
  downloaded once from public addresses only). Saved messages are listed
  under the account's Saved folder, searchable, exportable as .eml and
  deletable.
- **Keyboard**: N new, R reply, A reply all, F forward, E archive, J junk,
  Delete/Backspace delete, S flag, U read/unread, M move, Shift+S save,
  / search, ↑/↓ next/previous (Shift extends the selection), Shift+R refresh, Ctrl/⌘+Enter send,
  Ctrl/⌘+S save draft, Ctrl/⌘+K link, Ctrl/⌘+, settings.

## Efficiency

- IMAP connections are opened when the page asks for something, at most two
  per account, and closed after 3 minutes without use. Nothing polls while
  no page is open; an open, visible page asks for the counts of the open
  folder and the inbox once a minute (`STATUS`).
- Bodies are fetched on demand, part by part (text parts capped at 2 MB,
  inline pictures at 3 MB each); attachments, .eml downloads, saves, Sent
  copies and SMTP submissions are streamed. A few recently opened messages
  stay in memory (at most 6 or 6 MB).
- Each folder's newest 50 rows are cached on the device (at most 40 folders
  per account) so a folder shows at once while the server answers.
- Measured: about 19 MB RSS idle, about 20 MB after paging 150 messages,
  opening 50 and searching, and 20.5 MB peak while sending, downloading and
  saving a 27 MB message. The container limit is 96 MiB with
  `GOMEMLIMIT=64MiB`.

## Environment

| Variable | Default in the image | Meaning |
| --- | --- | --- |
| `EMAIL_LISTEN` | `0.0.0.0:8080` | Listen address |
| `EMAIL_STATE` | `/data` | Data directory (the `mail` volume) |
| `EMAIL_GOOGLE_CLIENT_ID` | unset | Google OAuth client ID (a "Desktop app" client) |
| `EMAIL_GOOGLE_CLIENT_SECRET` | unset | Its client secret (Google issues one to desktop clients; it is not confidential) |
| `EMAIL_MS_CLIENT_ID` | unset | Microsoft Entra application (client) ID |

The owner can also enter client IDs in Settings → Sign-in apps; those win
over the environment.

### Registering the OAuth clients

- **Google**: in Google Cloud, enable the Gmail API, configure the consent
  screen with the scope `https://mail.google.com/` (plus `openid email`),
  and create an OAuth client of type *Desktop app*. Mail sends the browser
  to Google, which then redirects to `http://127.0.0.1:53682/`; nothing
  answers there, and the person pastes that address back into Mail, which
  finishes the PKCE exchange. Google treats `https://mail.google.com/` as a
  restricted scope: a public app needs Google's verification and security
  assessment.
- **Microsoft**: register an app in Microsoft Entra for "Accounts in any
  organizational directory and personal Microsoft accounts", enable *Allow
  public client flows*, and add the delegated permissions
  `IMAP.AccessAsUser.All`, `SMTP.Send` (Office 365 Exchange Online) and
  `offline_access`. Mail uses the device-code flow at
  `login.microsoftonline.com/common`.

Refresh tokens are stored with the account; access tokens are refreshed
when they have less than two minutes left, and a rotated refresh token is
saved.

## Provider presets

Checked against each provider's documentation in December 2026.

| Provider | IMAP | SMTP | Sign-in | Notes |
| --- | --- | --- | --- | --- |
| Gmail | imap.gmail.com:993 TLS | smtp.gmail.com:465 TLS | OAuth or app password | Server files Sent |
| Outlook.com | outlook.office365.com:993 TLS | smtp-mail.outlook.com:587 STARTTLS | OAuth (required) | Server files Sent |
| Microsoft 365 | outlook.office365.com:993 TLS | smtp.office365.com:587 STARTTLS | OAuth | Org must allow IMAP/SMTP AUTH |
| iCloud Mail | imap.mail.me.com:993 TLS | smtp.mail.me.com:587 STARTTLS | App-specific password | IMAP user = name part, SMTP user = full address (falls back automatically) |
| Yahoo Mail | imap.mail.yahoo.com:993 TLS | smtp.mail.yahoo.com:465 TLS | App password | |
| AOL Mail | imap.aol.com:993 TLS | smtp.aol.com:465 TLS | App password | |
| GMX | imap.gmx.com:993 TLS | mail.gmx.com:587 STARTTLS | Password | Turn on IMAP in settings; gmx.de/.net/.at/.ch use imap.gmx.net / mail.gmx.net |
| mail.com | imap.mail.com:993 TLS | smtp.mail.com:587 STARTTLS | Password | Premium only |
| Mail2World | imap.mail2world.com:993 TLS | smtp.mail2world.com:465 TLS | Password | Premium only |
| Hushmail | imap.hushmail.com:993 TLS | smtp.hushmail.com:465 TLS | Password | Plan with mail-app access |
| Mailfence | imap.mailfence.com:993 TLS | smtp.mailfence.com:465 TLS | Password | Paid plans; user name without domain |
| Kolab Now | imap.kolabnow.com:993 TLS | smtp.kolabnow.com:587 STARTTLS | Password | |
| Fastmail | imap.fastmail.com:993 TLS | smtp.fastmail.com:465 TLS | App password | Not on the Basic plan |
| Zoho Mail | imap.zoho.com:993 TLS | smtp.zoho.com:465 TLS | Password / app password | Turn on IMAP; custom domains use imappro/smtppro, other regions zoho.eu etc. |
| Lycos Mail | imap.lycos.com:993 TLS | smtp.lycos.com:465 TLS | Password | Mail Plus only |
| Proton Mail | — | — | — | Only through Proton Mail Bridge on a computer, which the UC-1 cannot reach |
| Tuta | — | — | — | No IMAP/SMTP by design |
| MySudo | — | — | — | No IMAP/POP |
| Aster Mail | — | — | — | Only through Aster Bridge on a computer |
| HEY | — | — | — | No IMAP/POP |

## Run locally

```sh
go run ./email/devmail &                                  # fake IMAP :1143, SMTP :1025
go run ./email -listen 127.0.0.1:8311 -state /tmp/email
```

Open http://127.0.0.1:8311/, choose Add account → Custom mail server
settings: `me@example.test`, password `secret`, both servers `127.0.0.1`
with security "None" (ports 1143 and 1025). The fake mailbox has 150
messages plus an HTML newsletter (remote and inline pictures) and a message
with an attachment. `devmail` and `internal/fakemail` are development and
test helpers only; the image builds `./email` alone.

## Browser bundle

`static/app.js` and `static/app.css` (about 80 KB and 22 KB, 28 KB and
5 KB gzipped) are built from `ui/` (vanilla JavaScript, no runtime
dependencies) and committed:

```sh
cd email/ui && npm ci && npm run build
npm test            # node --test for the pure helpers (address lists, completion…)
```

They are served with a content hash in the URL and `immutable` caching.
Licences of what the binary contains are served at `LICENSES.txt`.

## Data

Everything is in `EMAIL_STATE` (the `mail` volume), files mode 0600,
written atomically (temporary file, fsync, rename, fsync of the folder):

```
settings.json                      format, account order, collapsed accounts, client IDs, options
accounts/<id>/account.json         servers, identities, signature, and secrets (passwords or OAuth tokens)
accounts/<id>/contacts.json        up to 500 recent correspondents (address completion)
accounts/<id>/cache/<hash>.json    newest 50 rows of a folder (at most 40 files)
accounts/<id>/outbox/<id>.eml/.json messages waiting to be sent
accounts/<id>/saved/<id>/          message.eml, meta.json, parts/r<n> (downloaded remote pictures)
tmp/                               uploads and drafts being built; emptied at start
```

Every JSON file carries `"format": 1`; a newer format is refused at start
instead of being misread. Leftover `*.tmp` files are removed at start.
Removing an account removes its folder (Outbox and Saved included); mail on
the server is not touched.

## Security

- Secrets never leave the device and are never sent back to the browser
  (`/api/state` returns accounts without them). The data volume is encrypted
  by the platform.
- Mail HTML is rebuilt from an allowlist (no scripts, styles elements,
  event handlers, forms, frames, SVG, `javascript:` or remote URLs unless
  allowed; inline styles filtered) and shown from a response whose CSP has
  `sandbox` without `allow-same-origin` or `allow-scripts`, `default-src
  'none'` and images only from `data:` (plus `https:` after "Load images").
  Links open in a new tab without a referrer.
- Saving "images and media" fetches only http(s) addresses on public IPs
  (private, loopback and link-local addresses are refused at connect time),
  with size and count limits.
- JSON writes need `Content-Type: application/json`, uploads
  `application/octet-stream`; cross-site writes are refused (`web.Guard`).
- TLS 1.2 or newer, certificates verified against the image's CA bundle.
  "None" (no encryption) is offered for local servers with a warning.

## Limitations

- No IMAP IDLE push: the platform proxy buffers responses and forwards no
  WebSockets, so the open page checks once a minute instead.
- No POP3 (IMAP only), no threading/conversation view, no S/MIME or PGP
  (the PGP app does that), no server-side filters or vacation replies.
- Account-wide search lists the 100 newest matches from up to 40 folders.
- Message bodies over 2 MB per text part are cut (download the .eml).
- Saved copies without attachments replace them with a short note in the
  stored .eml.
- The OAuth client IDs are not registered by 6626 Labs yet (see above).
