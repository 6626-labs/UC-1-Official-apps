# Authenticator

Two-factor codes (TOTP and HOTP) from secrets kept encrypted on the UC-1.
Add accounts from `otpauth://` links, QR code images, or a Google
Authenticator export (`otpauth-migration://`). No network.

## Security model

- Secrets are encrypted with a key derived by Argon2id from a passphrase and
  sealed with XChaCha20-Poly1305. The passphrase is separate from the
  dashboard login and is never written to disk.
- The host browser only ever receives the current codes, never the secrets.
- The vault locks after 10 minutes without use.
- Exporting secrets asks for the passphrase again.
- The Zero 2W has no battery-backed clock. Codes use the device clock once it
  is plausible; until then they use the host browser's clock, and the page
  says so.

## Environment

| Variable | Default in the image | Meaning |
| --- | --- | --- |
| `AUTH_LISTEN` | `0.0.0.0:8080` | Listen address |
| `AUTH_STATE` | `/data` | State directory (the `vault` volume) |
| `AUTH_BASE` | `/apps/authenticator/` | Public path of the app |

## Limitations

- If the passphrase is lost, the secrets cannot be recovered.
- Codes can be wrong while neither the device clock nor the browser's clock
  is set correctly.
