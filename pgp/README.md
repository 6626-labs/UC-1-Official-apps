# PGP

OpenPGP keys that never leave the UC-1. Create or import keys, then encrypt,
decrypt, sign and verify text and files from any browser. Built on
gopenpgp v3. No network.

## Security model

- Private keys are stored locked with their own passphrase; decrypting and
  signing happen on the device, so private keys never reach the host.
- New keys use Curve25519 by default; RSA 4096 is available for old
  software.
- Results offered as files are one-time downloads that expire after
  5 minutes.

## Environment

| Variable | Default in the image | Meaning |
| --- | --- | --- |
| `PGP_LISTEN` | `0.0.0.0:8080` | Listen address |
| `PGP_STATE` | `/data` | Keyring directory (the `keys` volume) |

## Limitations

- Uploads are limited by the platform proxy's 8 MB request cap.
- A lost key passphrase cannot be recovered.
