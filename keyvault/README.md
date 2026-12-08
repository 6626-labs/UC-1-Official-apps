# Key Vault

One encrypted vault on the UC-1 for a developer's SSH keys and API keys,
tokens and other secrets: your keys live in your pocket, not on the laptop.
No network.

- **SSH keys**: generate Ed25519, ECDSA P-256 and RSA 3072/4096 keys on the
  device, or import OpenSSH and PEM private keys (passphrase-protected ones
  too: the passphrase is asked once and the key is kept decrypted inside the
  encrypted vault). Each key shows its public key (one-click copy and `.pub`
  download), SHA256 fingerprint, type, size and comment, with ready-to-copy
  `authorized_keys`, `~/.ssh/config`, Git commit-signing and
  `allowed_signers` snippets.
- **Private key export** only after typing the vault passphrase again, as an
  OpenSSH file encrypted with a passphrase you choose (default) or
  unencrypted, with a warning.
- **Secrets**: name, provider, one or more values, environment variable
  names, project, environment (Development, Staging, Production), tags,
  expiry date and notes. Presets with smart defaults for OpenAI, Anthropic,
  Google AI / Gemini, AWS (access key, secret, session token, region), Google
  Cloud service accounts, Azure, GitHub, GitLab, Stripe, Cloudflare, Twilio,
  SendGrid, Slack, Discord, Hugging Face, Vercel, Netlify, DigitalOcean,
  Supabase, Firebase, MongoDB Atlas, database URLs, and generic key,
  username + password and multi-value items. Tiles are coloured monograms,
  not the providers' logos.
- **Paste recognition**: pasting a key picks the provider and variable name
  from its prefix (`sk-ant-…`, `sk-proj-…`, `ghp_…`, `github_pat_…`,
  `AKIA…`, `xoxb-…`, `sk_live_…`/`sk_test_…`, `hf_…`, `SG.…`,
  `postgres://…` and more) and flags live and test keys.
- **Projects**: items grouped by project and environment; export a project
  or one environment as a `.env` file, shell `export` lines or JSON after a
  confirmation, and import a `.env` file with a preview (known groups such
  as the AWS or Stripe variables become one item).
- **Expiry**: items expiring within 30 days and expired ones are marked in
  the list and summed up at the top.
- **Activity log** inside the vault: created, changed, deleted, revealed,
  copied, exported, imported, with time and item. It can be cleared.
- **Settings**: auto-lock time, change passphrase, download an encrypted
  backup and restore it, erase the vault.
- Keyboard: Ctrl/⌘+F search, N (or Ctrl/⌘+N where the browser allows it)
  new secret, K new SSH key, C copy, E edit, Delete, arrows, Ctrl/⌘+S save,
  Ctrl/⌘+Shift+L lock. Right-click an item for its menu.

**Planned, not in this version:** an SSH agent / signing bridge so the host
computer can use keys without exporting them. It needs a helper on the host
computer.

## Security model

- The vault is one file, `vault.json`, encrypted with the shared
  `internal/vault` package: Argon2id (32 MiB, 2 passes) derives a key from
  the passphrase and the whole content is sealed with XChaCha20-Poly1305.
  The passphrase is separate from the dashboard login and is never stored.
- The vault is unlocked per browser session (an `HttpOnly`, `SameSite=Strict`
  cookie); the key is held in memory only. It locks after the auto-lock time
  without use (default 10 minutes, set in Settings), with the Lock button, or
  when the app restarts or the UC-1 is unplugged. Nothing runs in the
  background while it is locked.
- The page never contains secret values. Item details reach the page as
  JSON without them; a value is sent only on an explicit reveal or copy
  (`POST`), and each one is written to the activity log. Revealed values
  hide again after 30 seconds. Plain fields (an AWS access key ID, a region,
  a user name) are shown like other details.
- Private keys leave the device only through Export, which asks for the vault
  passphrase again. Failed passphrase attempts are throttled.
- Every response is `Cache-Control: no-store` except the app's script and
  style, which are public code served under a content hash. The CSP allows
  only the app's own script, no inline scripts, and `frame-ancestors 'self'`.
  Writes need a JSON body and are refused when the browser marks them
  cross-site. Nothing secret is logged.
- A backup is the vault file as it is on disk: still encrypted, useless
  without the passphrase it had when it was made.

## Environment

| Variable | Default in the image | Meaning |
| --- | --- | --- |
| `KEYVAULT_LISTEN` | `0.0.0.0:8080` | Listen address |
| `KEYVAULT_STATE` | `/data` | State directory (the `vault` volume) |
| `KEYVAULT_BASE` | `/apps/keyvault/` | Public path of the app (cookie path) |

## Run locally

```sh
go run ./keyvault -listen 127.0.0.1:8310 -state /tmp/keyvault -base /
```

Then open http://127.0.0.1:8310/.

## Data format

`vault.json` is the `internal/vault` envelope (`version`, `salt`, Argon2
parameters, `box`). The sealed content is JSON:

```json
{
  "app": "keyvault",
  "format": 1,
  "items": [
    { "id": "…", "kind": "secret", "name": "Deploy bot", "provider": "aws",
      "project": "shop", "environment": "production", "tags": ["ci"],
      "expires": "2027-01-15", "notes": "", "favourite": false,
      "fields": [ { "label": "Secret access key", "value": "…",
                    "envVar": "AWS_SECRET_ACCESS_KEY", "secret": true } ],
      "created": "…", "updated": "…" },
    { "id": "…", "kind": "ssh", "name": "GitHub",
      "ssh": { "type": "ed25519", "bits": 256, "private": "-----BEGIN OPENSSH PRIVATE KEY-----…",
               "public": "ssh-ed25519 AAAA…", "fingerprint": "SHA256:…", "comment": "me@laptop" } }
  ],
  "activity": [ { "time": "…", "action": "copied", "itemId": "…", "name": "…", "detail": "Secret key" } ],
  "settings": { "autoLockMinutes": 10 }
}
```

`app` tells a Key Vault vault from another app's vault on restore; a newer
`format` is refused rather than misread. Writes are atomic (temporary file,
fsync, rename); leftover `*.tmp` files are removed at start.

## Tests

```sh
go test ./keyvault/
node --test keyvault/jstest/*.test.js   # key recognition and .env parsing
```

## Limitations

- If the passphrase is lost, nothing in the vault can be recovered.
- Up to 2000 items, 12 values per item, 64 KB per value and about 5 MB in
  total (a restore must fit the platform's 8 MB request limit).
- Copying needs the browser to allow clipboard access; when it does not, the
  value can be revealed and copied by hand. Key Vault cannot clear the
  clipboard afterwards.
- Expiry dates are only reminders shown in the app; nothing is checked with
  the providers.
- The comment of an imported key is read from unencrypted OpenSSH files
  only; for other keys, type it in.
