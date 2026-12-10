# UC-1 official apps

## UI rules (mandatory)

Read [UI.md](UI.md) before changing anything a user can see: templates, CSS,
page scripts, labels or empty states. It is the approved design.

- Never deviate from UI.md, even when a request seems to call for it. Say which
  rule it conflicts with and ask.
- A pattern UI.md does not cover needs a mockup and the owner's approval before
  any code. Add the approved pattern to UI.md in the same change.
- Use the tokens and shared classes in `internal/web`. No new fonts, literal
  colours, hover movement or page titles.
- Colour schemes (UI.md "Colour schemes"): dark mode and fonts come from the
  scheme on `<html data-scheme>`, never from `prefers-color-scheme` or a
  literal font. A new colour token must be set in every scheme in
  `internal/web/schemes.go`; the test enforces it. Never add a scheme without
  a mockup and the owner's approval.
- No title under the top bar. Toolbar: search left, main button last. Empty
  screen: icon, "No <things> here yet.", main button first.
- Never edit `internal/uicheck/baseline.json` to make a failing check pass.
  Fix the UI. Lower a number when you remove an exception.
- A new app follows UI.md from its first commit.
- Before reporting UI work done: run `go test ./...`, run the app, and look at
  screenshots of it empty and with content.

## Other

- An app merge request must include the app's `manifest.json` with a pushed
  image digest (never the all-zero placeholder), the regenerated
  `catalog.json`, and `build.sh` plus the release workflow's app list when the
  app is new. Do not open or merge an app MR without them.
- Rebuild a bundled app's `static/` after changing its `editor/` or `ui/`
  sources (`npm run build`); CI checks this.
- This repository is public.
