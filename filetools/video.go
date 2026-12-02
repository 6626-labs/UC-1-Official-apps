package main

import (
	"bytes"
	"encoding/binary"
	"fmt"
	"regexp"
	"time"
)

// MP4 and QuickTime files are trees of boxes. Phones put the location,
// device model, software and dates in udta/meta boxes and in the movie,
// track and media headers. The scrubber works in place: metadata boxes are
// renamed to "free" and blanked, and header dates are zeroed, so no byte
// moves and the sample offsets stay valid without rewriting the file.

type box struct {
	typ        string
	start, end int // whole box
	body       int // payload start
}

func boxes(b []byte, from, to int) []box {
	var out []box
	p := from
	for p+8 <= to {
		size := int(binary.BigEndian.Uint32(b[p:]))
		typ := string(b[p+4 : p+8])
		body := p + 8
		switch size {
		case 0:
			size = to - p
		case 1:
			if p+16 > to {
				return out
			}
			big := binary.BigEndian.Uint64(b[p+8:])
			if big > uint64(to-p) {
				return out
			}
			size = int(big)
			body = p + 16
		}
		if size < body-p || p+size > to {
			return out
		}
		out = append(out, box{typ: typ, start: p, end: p + size, body: body})
		p += size
	}
	return out
}

func isMP4(b []byte) bool {
	if len(b) < 12 {
		return false
	}
	t := string(b[4:8])
	return t == "ftyp" || t == "moov" || t == "mdat" || t == "wide" || t == "free"
}

var mp4Containers = map[string]bool{"moov": true, "trak": true, "mdia": true, "minf": true, "edts": true}

var iso6709 = regexp.MustCompile(`[+-]\d{1,2}\.\d+[+-]\d{1,3}\.\d+`)

var mac1904 = time.Date(1904, 1, 1, 0, 0, 0, 0, time.UTC)

func headerTime(b []byte, bx box) (time.Time, int, int) {
	// version/flags then creation and modification times.
	if bx.body+4 > bx.end {
		return time.Time{}, 0, 0
	}
	if b[bx.body] == 1 {
		if bx.body+20 > bx.end {
			return time.Time{}, 0, 0
		}
		secs := binary.BigEndian.Uint64(b[bx.body+4:])
		return mac1904.Add(time.Duration(secs) * time.Second), bx.body + 4, 16
	}
	if bx.body+12 > bx.end {
		return time.Time{}, 0, 0
	}
	secs := binary.BigEndian.Uint32(b[bx.body+4:])
	return mac1904.Add(time.Duration(secs) * time.Second), bx.body + 4, 8
}

func describeMeta(payload []byte, r *report) {
	if m := iso6709.Find(payload); m != nil {
		r.add("Location", "GPS position", string(m), true)
	} else if bytes.Contains(payload, []byte("location")) || bytes.Contains(payload, []byte("\xa9xyz")) {
		r.add("Location", "GPS data", "present", true)
	}
	for _, f := range []struct{ key, label, group string }{
		{"com.apple.quicktime.make", "Camera maker", "Device"},
		{"com.apple.quicktime.model", "Camera model", "Device"},
		{"com.apple.quicktime.software", "Software", "Software"},
		{"com.apple.quicktime.creationdate", "Recorded", "Time"},
		{"\xa9mak", "Camera maker", "Device"},
		{"\xa9mod", "Camera model", "Device"},
		{"\xa9swr", "Software", "Software"},
		{"\xa9day", "Recorded", "Time"},
		{"\xa9too", "Encoder", "Software"},
	} {
		if bytes.Contains(payload, []byte(f.key)) {
			r.add(f.group, f.label, "present", true)
		}
	}
}

// walkMP4 inspects (and when scrub is true, cleans) b in place.
func walkMP4(b []byte, r *report, scrub bool) error {
	top := boxes(b, 0, len(b))
	if len(top) == 0 {
		return errDamaged
	}
	var visit func(list []box, depth int)
	visit = func(list []box, depth int) {
		for _, bx := range list {
			switch {
			case bx.typ == "udta" || bx.typ == "meta" || (bx.typ == "uuid" && depth == 0):
				describeMeta(b[bx.body:bx.end], r)
				if bx.typ == "uuid" && bytes.Contains(b[bx.body:bx.end], []byte("x:xmpmeta")) {
					inspectXMP(b[bx.body:bx.end], r)
				}
				if bx.typ != "uuid" {
					r.add("Metadata", "Box "+bx.typ, fmt.Sprintf("%d bytes", bx.end-bx.start), true)
				}
				if scrub && (bx.typ != "uuid" || bytes.Contains(b[bx.body:bx.end], []byte("x:xmpmeta"))) {
					copy(b[bx.start+4:], "free")
					clear(b[bx.body:bx.end])
				}
			case bx.typ == "mvhd" || bx.typ == "tkhd" || bx.typ == "mdhd":
				t, off, n := headerTime(b, bx)
				if n > 0 && t.After(mac1904) && bx.typ == "mvhd" {
					r.add("Time", "Recorded", t.Format("2006-01-02 15:04:05 UTC"), true)
				}
				if scrub && n > 0 {
					clear(b[off : off+n])
				}
			case mp4Containers[bx.typ]:
				visit(boxes(b, bx.body, bx.end), depth+1)
			}
		}
	}
	visit(top, 0)
	return nil
}

func mp4Inspect(b []byte, r *report) error {
	return walkMP4(b, r, false)
}

func mp4Scrub(b []byte) ([]byte, error) {
	out := append([]byte(nil), b...)
	var r report
	if err := walkMP4(out, &r, true); err != nil {
		return nil, err
	}
	return out, nil
}
