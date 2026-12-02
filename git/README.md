# Git

Private Git repositories on the UC-1. Browse files, history and diffs from
any browser, download a ZIP of any revision, and clone or push over HTTP.
Public repositories can be imported over https when the UC-1 has a network
(USB host or Wi-Fi).

## Security model

- Repositories are bare repositories in the `repos` volume.
- Clone and push go through `git http-backend` behind the platform's login.
- Imports accept https URLs only; `file:` and `ext::` URLs are refused.
- Network access is limited to the USB host and Wi-Fi, and is only used for
  imports.

## Environment

| Variable | Default in the image | Meaning |
| --- | --- | --- |
| `GIT_LISTEN` | `0.0.0.0:8080` | Listen address |
| `GIT_STATE` | `/data` | State directory (the `repos` volume) |
| `GIT_BASE` | `/apps/git/` | Public path of the app |

The image is Alpine with the `git` package; `git http-backend` comes from
`/usr/libexec/git-core`.

## Limitations

- From a terminal, git must send the `platform_session` cookie, because the
  platform proxy strips the `Authorization` header. Access tokens are
  planned on the platform side.
- A single push is limited by the platform proxy's 8 MB request cap.
- The Code app cannot open these repositories yet (no cross-app storage).
