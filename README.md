# UC-1 official apps

The apps 6626 Labs ships for the UC-1, a portable USB Linux computer
(Orange Pi Zero 2W, arm64, 512 MB RAM). Each app runs as one container on the
device and is opened from the UC-1 dashboard in the host computer's browser.

| App | What it does | Memory limit | Network |
| --- | --- | --- | --- |
| [Authenticator](authenticator/) | Two-factor codes (TOTP/HOTP) from secrets kept encrypted on the device | 128 MiB | No |
| [PGP](pgp/) | OpenPGP keys that stay on the device: encrypt, decrypt, sign, verify | 160 MiB | No |
| [Code](code/) | Lightweight code editor; editing runs in the browser, files stay on the device | 64 MiB | No |
| [Git](git/) | Private Git repositories: browse in the browser, clone and push over HTTP | 192 MiB | Yes (USB host, Wi-Fi) for imports |
| [File Tools](filetools/) | See and strip file metadata, redact PDFs and pictures, hash files, merge/split PDFs | 256 MiB | No |
| [Notepad](notepad/) | Plain-text pads: write, search, upload and download .txt | 32 MiB | No |
| [To-do](todo/) | To-do lists with due dates, notes and All/Active/Done filters | 32 MiB | No |
| [Files](files/) | File storage on the device: folders, upload and download | 32 MiB | No |
| [Markup](markup/) | Markdown and LaTeX documents with code, side-by-side and preview views | 48 MiB | No |
| [Key Vault](keyvault/) | SSH keys and API keys in one encrypted vault; `.env` export per project | 64 MiB | No |
| [Mail](email/) | Email for any number of separate accounts (IMAP/SMTP, OAuth), with Saved copies kept on the device | 96 MiB | Yes (USB host, Wi-Fi) |
| [Docs](docs/) | Word processor with page layout, track changes, comments and .docx import/export | 64 MiB | No |
| [Sheets](sheets/) | Spreadsheet with 435 functions, charts, pivot tables and .xlsx import/export | 48 MiB | No |
| [Slides](slides/) | Presentations with themes, animations, presenter view and .pptx import/export | 64 MiB | No |
| [Audio Editor](audioeditor/) | Waveform editing, restoration, loudness (EBU R128) and speech tools; audio work runs in the browser | 64 MiB | No |
| [Vector Editor](vectoreditor/) | Vector drawing: pen, shapes, booleans, type, symbols; SVG, PDF and DXF files | 64 MiB | No |
| [Pixel Editor](pixeleditor/) | Pixel art with frames, layers and animation export to GIF, APNG and sprite sheets | 64 MiB | No |
| [Database](database/) | Browse SQLite databases kept on the device: tables, structure, sorting and filters, pictures and JSON in cells | 64 MiB | No |
| [Math Desk](mathdesk/) | Technical computing: matrices, scripts, plots, Octave-style language; calculations run in the browser | 64 MiB | No |
| [Journal](journal/) | Private daily journal: encrypted entries with photos, layouts for each weekday, moods, habits, scales, prompts and statistics | 64 MiB | No |

## Layout

```
<app>/                 one folder per app: Go package main, manifest.json,
                       icon.svg, Containerfile, README.md
internal/              code shared by the apps (web helpers, vault, ...)
schema/app-manifest-v1.json
                       copy of the platform SDK's manifest schema; keep it in
                       sync with the SDK (tests validate every manifest.json
                       against it)
catalog.json           generated app catalog the UC-1 reads (see Catalog)
internal/cmd/catalog/  its generator
build.sh               builds (and pushes) the images
.github/workflows/     CI and the manual release workflow
```

All apps share one Go module (`github.com/6626-labs/UC-1-Official-apps`).
Each app binary is `/app` in its image and answers `/app --health`.

## Run an app locally

Needs Go (the version in `go.mod`).

```sh
go run ./pgp -listen 127.0.0.1:8302 -state /tmp/pgp
```

Then open http://127.0.0.1:8302/. Every app takes `-listen`; the others
take `-state` (or `-tmp` for File Tools) and, for Authenticator and Git,
`-base`. Flags default to the environment variables listed in each app's
README. Git needs `git` installed; File Tools needs `pdftoppm` and
`pdftotext` (poppler-utils) for redaction.

## Test

```sh
go vet ./...
go test ./...
```

File Tools tests skip the PDF rendering cases when poppler-utils is not
installed. CI also checks that `code/static/editor.js` matches a fresh build
of `code/editor` (`cd code/editor && npm ci && npm run build`).

## Build

```sh
./build.sh pgp          # one app
./build.sh all          # all of them
./build.sh git --push   # push and write the digest into git/manifest.json
```

Released images are multi-arch: linux/arm64 for devices and linux/amd64 for
the platform's x86-64 development VM, so apps can be installed and opened
there too. They are built with podman from the repo root and tagged
`ghcr.io/6626-labs/uc1-<app>:<manifest version>`; the manifest pins the
multi-arch index digest. A local build without `--push` builds arm64 only.
Building for the other architecture needs qemu-user-static.

## Release

Run the **Release image** workflow in GitHub Actions and pick the app. It
builds the arm64 and amd64 images, pushes them to `ghcr.io/6626-labs/uc1-<app>`, and
prints the digest. Put that digest in the app's `manifest.json`, regenerate
`catalog.json`, and open a pull request with both. Image signing (cosign) is pending the platform's signing decision.

Base images are not pinned by digest yet; pin them before the first signed
release.

## Catalog

`catalog.json` is the one file the UC-1 fetches to list and install
official apps. The device reads it from the `main` branch over HTTPS
(`https://raw.githubusercontent.com/6626-labs/UC-1-Official-apps/main/catalog.json`).
Each entry holds an app's `manifest.json` verbatim, its icon as a `data:`
URL (64 KiB cap) and a link to its folder here.

It is generated, never edited by hand. Regenerate it after any manifest or
icon change:

```sh
go run ./internal/cmd/catalog
```

CI fails if it is stale (`go run ./internal/cmd/catalog -check`);
`./build.sh <app> --push` regenerates it for you.

**The repository and the GHCR packages (`ghcr.io/6626-labs/uc1-*`) must be
public** for devices to fetch the catalog and pull the images anonymously.
The repository is private today, so devices cannot use it yet.

Entries whose image digest is all zeros are shown by the device as "not
released yet".

## Known platform limitations

- **8 MB request limit.** The platform proxy caps request bodies at 8 MB
  (`client_max_body_size`). This limits uploads in File Tools and PGP, and
  the size of a single git push.
- **Git from a terminal needs the session cookie.** The proxy strips the
  `Authorization` header, so `git clone`/`git push` over HTTP must send the
  `platform_session` cookie until the platform offers access tokens.
- **Placeholder digests.** The image digests in the manifests are all zeros
  until the first release.
- **No shared files between apps.** Code and Git cannot see each other's
  files yet; the platform has no cross-app storage.

## License

Not chosen yet. A license will be added by the owner.
