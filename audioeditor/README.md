# Audio Editor

A waveform editor with restoration, loudness and speech tools. All audio work
happens in the browser; the device stores projects, the imported original
(never changed) and the audio that edits and effects render, plus the last 20
saved versions. No network, no AI.

## What is in it

- **Files:** opens WAV (8 to 32-bit integer, 32 and 64-bit float, BWF), AIFF
  and AIFC, FLAC, MP3, Ogg Vorbis, Opus, M4A/AAC and the sound of MP4 and
  WebM video (whatever this browser decodes), raw PCM with a chosen format.
  Reads RIFF INFO, BWF `bext`, ID3v2 and Vorbis comments. Writes WAV, AIFF
  and FLAC (16 and 24-bit, our own encoder), with dither (TPDF or noise
  shaped), sample rate and channel conversion, a loudness target, and the
  details written or left out. Each range marker can be exported as its own
  file in a ZIP.
- **Editing:** a non-destructive edit list over the original, so cut, copy,
  paste and delete are instant at any length. Five clipboards, mix paste
  (insert, overlap, replace, modulate, copies, edge crossfades), crop,
  silence, insert silence, delete silence, reverse, invert, fades in five
  shapes, bleep, zero-crossing and marker snapping, new file from selection,
  append a file, convert sample type, undo to any point.
- **Effects (38):** amplify, normalise, hard limiter, channel mixer, fade and
  gain envelopes; compressor, expander, gate, limiter, speech volume
  leveller, de-esser; parametric, graphic (10/20/30 bands), Butterworth,
  notch and FFT filters; noise print reduction, adaptive noise reduction,
  hiss reduction, de-hummer, click and pop removal, declipper, DC offset;
  delay, echo, chorus, flanger, phaser, studio reverb; stereo width, centre
  channel, phase shift; stretch and pitch, varispeed; distortion. Every
  effect has a looping live preview, bypass, wet/dry, built-in and saved
  presets. An effects rack chains up to 16 and saves or shares them as files.
- **Spectral view** with log or linear frequency, three resolutions, and a
  frequency box that can be attenuated or deleted.
- **Measure:** peak and RMS meters with hold and clip lights, live momentary
  and short-term loudness, integrated loudness, true peak and loudness range
  after BS.1770-4 / EBU R128 with broadcast and podcast targets and Match,
  amplitude statistics, frequency analysis (live, selection, hold), finders
  for clicks, clipping and silence with one-click repair.
- **Speech:** playback from 0.5× to 3× keeping pitch, rewind on resume,
  remappable keys (foot pedals that type keys work).
- **Evidence:** SHA-256 of the original on import and of each export, a full
  edit log, an unsigned edit report. Times come from the computer's clock;
  the UC-1 has no trusted clock and the report says so.
- **Markers:** cue, range, chapter and subclip markers with descriptions,
  CSV export, keyboard jumps.

## Not built

Recording (browsers block the microphone over plain HTTP; needs HTTPS on the
UC-1), multitrack sessions, the mixer and automation, MP3, Ogg, Opus and AAC
export, convolution reverb, surround, video preview, take lanes, batch
processing of many files, signed reports, spectral lasso and brush tools,
spot healing, pitch correction, dereverb, the guitar and mastering suites,
tempo detection, effects kept re-editable on the timeline, control surfaces,
OMF/EDL interchange, editing one channel of a stereo file on its own, sample
pencil.

Simpler than the usual: effects render the selection and the preview renders
up to 20 seconds; all processing runs on the main thread in slices (with a
progress bar and Cancel), not in workers; MP3 and AAC lengths depend on the
browser's decoder; true peak uses a 48-tap 4× oversampler of our own, not the
filter in BS.1770 Annex 2.

## Limits

The whole file is held in this browser's memory as 32-bit float: about 11 MB
per channel-minute at 48 kHz. Edits and effects add rendered audio, uploaded
to the UC-1 as raw float in 4 MB parts. Nothing has been measured on UC-1
hardware.

    go test ./audioeditor && (cd audioeditor && node --test model.test.mjs)

The FLAC encoder was checked lossless against FFmpeg's decoder, not against
the reference encoder.
