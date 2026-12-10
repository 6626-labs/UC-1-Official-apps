# Journal

A private daily journal on the UC-1. One entry a day, with the text, moods,
pictures and numbers you choose. Everything is sealed with a passphrase on
this device, and nothing leaves it unless you export it. No network, no AI.

## What it does

- **Layouts.** A layout picks the blocks a day shows and their order. Seven
  start-ups are included (Free writing, Guided prompts, Gratitude and
  highlight, Daily tracker, Photo diary, Weekly review, Everything). Copy,
  edit, reorder or delete them in Settings, then choose a layout for each
  weekday, or for one day when you write it.
- **Blocks.** Title, Mood, Weather, Energy, Sleep, Water, Scales (your own
  1-to-N ratings), Habits (your own yes-or-no list), Gratitude (three lines),
  Highlight, Prompts (your own questions, each with an answer box), Journal
  (free writing with a word count), Photos, Tags, Place and Favourite day.
- **Moods and weather** are emoji lists you edit: add, rename, reorder or
  delete. Each mood scores 1 to 5 for the statistics.
- **Pictures** are JPEG, PNG, GIF or WebP, up to 10 MB each and 30 per day.
  Each one is sealed on its own.
- **Find.** Entries list with search across the text, tag, mood and
  favourites. A month calendar shades each day by its mood.
- **Statistics.** Entries, words, current and longest streak, mood average
  and spread, energy, water and sleep averages, habit completion and streaks,
  and tags.
- **Export and backup.** Markdown or ZIP with pictures (not encrypted, the
  page says so) and an encrypted backup that restores on any UC-1 with this
  app and its passphrase.
- **Passphrase.** Change it at any time. Everything is re-sealed with the
  new one.

## Security model

- The journal is one encrypted vault file (`journal.vault`) plus one sealed
  file per picture (`photos/<id>.bin`). The key comes from the passphrase
  with Argon2id; the data is sealed with XChaCha20-Poly1305. The passphrase
  and the key are never written to disk.
- The unlocked key is held in memory for one browser session and ends after
  10 minutes without a request, on Lock, or when the app restarts.
- A wrong passphrase waits two seconds before the next attempt.
- Pages are served with a strict content policy and no scripts at all: every
  button is a form post. Form posts from another site are refused.
- Pictures are decrypted only when a page of this journal asks for them, and
  are never cached.
- Uploads are read in memory. Nothing is written to a temporary file.
- A forgotten passphrase cannot be recovered. Erase starts again.

## Environment

| Variable | Default in the image | Meaning |
| --- | --- | --- |
| `JOURNAL_LISTEN` | `0.0.0.0:8080` | Listen address |
| `JOURNAL_STATE` | `/data` | Journal directory (the `journal` volume) |
| `JOURNAL_BASE` | `/apps/journal/` | Public path of the app |

## Limitations

- A journal holds about 30 pictures a day; a restore is limited to 2 GB.
- Times and days follow the device's clock and time zone.
- Changing the passphrase or restoring a backup rewrites the vault and each
  picture in turn. A power cut in the middle of either can leave the journal
  unreadable, so export an encrypted backup first.
- The layouts follow the approved UI standard. Mood and weather emoji are
  content you choose, not interface icons.
