package main

import (
	"encoding/binary"
	"fmt"
	"strings"
)

// A small reader for the EXIF (TIFF) structure: enough to show people what
// a photo gives away. It never needs to write EXIF beyond orientation.

var exifNames = map[uint16]struct {
	name, group string
	risk        bool
}{
	0x010e: {"Description", "Content", true},
	0x010f: {"Camera maker", "Device", true},
	0x0110: {"Camera model", "Device", true},
	0x0112: {"Orientation", "Image", false},
	0x0131: {"Software", "Software", true},
	0x0132: {"Modified", "Time", true},
	0x013b: {"Artist", "Person", true},
	0x8298: {"Copyright", "Person", true},
	0x9003: {"Taken", "Time", true},
	0x9004: {"Digitized", "Time", true},
	0x9010: {"Time zone", "Time", true},
	0x9286: {"User comment", "Content", true},
	0xa420: {"Unique image ID", "Device", true},
	0xa430: {"Camera owner", "Person", true},
	0xa431: {"Camera serial number", "Device", true},
	0xa433: {"Lens maker", "Device", true},
	0xa434: {"Lens model", "Device", true},
	0xa435: {"Lens serial number", "Device", true},
	0x927c: {"Maker notes", "Device", true},
	0x9c9b: {"Title (Windows)", "Content", true},
	0x9c9c: {"Comment (Windows)", "Content", true},
	0x9c9d: {"Author (Windows)", "Person", true},
}

type tiff struct {
	b  []byte
	bo binary.ByteOrder
}

type ifdEntry struct {
	tag, typ uint16
	count    uint32
	value    []byte
}

func parseTIFF(b []byte) (*tiff, uint32, bool) {
	if len(b) < 8 {
		return nil, 0, false
	}
	t := &tiff{b: b}
	switch string(b[:2]) {
	case "II":
		t.bo = binary.LittleEndian
	case "MM":
		t.bo = binary.BigEndian
	default:
		return nil, 0, false
	}
	if t.bo.Uint16(b[2:]) != 42 {
		return nil, 0, false
	}
	return t, t.bo.Uint32(b[4:]), true
}

var typeSize = map[uint16]uint32{1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 9: 4, 10: 8}

func (t *tiff) ifd(off uint32) []ifdEntry {
	if off == 0 || int(off)+2 > len(t.b) {
		return nil
	}
	n := int(t.bo.Uint16(t.b[off:]))
	var out []ifdEntry
	for i := 0; i < n && i < 512; i++ {
		p := int(off) + 2 + i*12
		if p+12 > len(t.b) {
			break
		}
		e := ifdEntry{tag: t.bo.Uint16(t.b[p:]), typ: t.bo.Uint16(t.b[p+2:]), count: t.bo.Uint32(t.b[p+4:])}
		size := typeSize[e.typ] * e.count
		if typeSize[e.typ] == 0 || e.count > 1<<20 {
			continue
		}
		if size <= 4 {
			e.value = t.b[p+8 : p+8+int(size)]
		} else {
			vo := t.bo.Uint32(t.b[p+8:])
			if int(vo)+int(size) > len(t.b) {
				continue
			}
			e.value = t.b[vo : vo+size]
		}
		out = append(out, e)
	}
	return out
}

func (t *tiff) u32(e ifdEntry) uint32 {
	switch {
	case e.typ == 3 && len(e.value) >= 2:
		return uint32(t.bo.Uint16(e.value))
	case e.typ == 4 && len(e.value) >= 4:
		return t.bo.Uint32(e.value)
	}
	return 0
}

func (t *tiff) str(e ifdEntry) string {
	switch e.typ {
	case 2, 7:
		s := strings.TrimRight(string(e.value), "\x00 ")
		if e.tag == 0x9286 && len(s) >= 8 { // charset prefix
			s = strings.TrimRight(s[8:], "\x00 ")
		}
		if e.tag >= 0x9c9b && e.tag <= 0x9c9d { // UTF-16LE
			r := make([]rune, 0, len(e.value)/2)
			for i := 0; i+1 < len(e.value); i += 2 {
				c := rune(binary.LittleEndian.Uint16(e.value[i:]))
				if c == 0 {
					break
				}
				r = append(r, c)
			}
			return string(r)
		}
		if e.tag == 0x927c {
			return fmt.Sprintf("%d bytes of vendor data", len(e.value))
		}
		return printable(s)
	case 1:
		if e.tag >= 0x9c9b && e.tag <= 0x9c9d {
			return t.str(ifdEntry{tag: e.tag, typ: 2, value: e.value})
		}
		return fmt.Sprintf("%d bytes", len(e.value))
	case 3, 4:
		return fmt.Sprint(t.u32(e))
	}
	return ""
}

func (t *tiff) rationals(e ifdEntry) []float64 {
	if e.typ != 5 {
		return nil
	}
	var out []float64
	for i := 0; i+8 <= len(e.value); i += 8 {
		n, d := t.bo.Uint32(e.value[i:]), t.bo.Uint32(e.value[i+4:])
		if d == 0 {
			out = append(out, 0)
			continue
		}
		out = append(out, float64(n)/float64(d))
	}
	return out
}

func printable(s string) string {
	return strings.Map(func(r rune) rune {
		if r < 0x20 && r != '\t' {
			return -1
		}
		return r
	}, s)
}

// inspectEXIF adds what an EXIF block reveals to r and returns the
// orientation (1 when absent).
func inspectEXIF(b []byte, r *report) int {
	t, off, ok := parseTIFF(b)
	if !ok {
		r.add("Metadata", "EXIF", "present but unreadable", true)
		return 1
	}
	orientation := 1
	var exifOff, gpsOff uint32
	seen := map[uint16]bool{}
	visit := func(entries []ifdEntry) {
		for _, e := range entries {
			switch e.tag {
			case 0x8769:
				exifOff = t.u32(e)
				continue
			case 0x8825:
				gpsOff = t.u32(e)
				continue
			case 0x0112:
				if v := int(t.u32(e)); v >= 1 && v <= 8 {
					orientation = v
				}
			}
			if info, ok := exifNames[e.tag]; ok && !seen[e.tag] {
				seen[e.tag] = true
				r.add(info.group, info.name, t.str(e), info.risk)
			}
		}
	}
	ifd0 := t.ifd(off)
	visit(ifd0)
	if exifOff != 0 {
		visit(t.ifd(exifOff))
	}
	// IFD1 is the embedded thumbnail, which can show the photo before it
	// was cropped or edited.
	if int(off)+2 <= len(t.b) {
		n := int(t.bo.Uint16(t.b[off:]))
		if p := int(off) + 2 + n*12; p+4 <= len(t.b) && t.bo.Uint32(t.b[p:]) != 0 {
			r.add("Content", "Embedded thumbnail", "a small copy of the picture, possibly from before it was edited or cropped", true)
		}
	}
	if gpsOff != 0 {
		var lat, lon []float64
		var latRef, lonRef string
		for _, e := range t.ifd(gpsOff) {
			switch e.tag {
			case 1:
				latRef = t.str(e)
			case 2:
				lat = t.rationals(e)
			case 3:
				lonRef = t.str(e)
			case 4:
				lon = t.rationals(e)
			}
		}
		if len(lat) == 3 && len(lon) == 3 {
			la := lat[0] + lat[1]/60 + lat[2]/3600
			lo := lon[0] + lon[1]/60 + lon[2]/3600
			if latRef == "S" {
				la = -la
			}
			if lonRef == "W" {
				lo = -lo
			}
			r.add("Location", "GPS position", fmt.Sprintf("%.5f, %.5f", la, lo), true)
		} else {
			r.add("Location", "GPS data", "present", true)
		}
	}
	return orientation
}

// orientationEXIF builds a minimal EXIF block holding only the orientation,
// so a scrubbed photo still displays the right way up.
func orientationEXIF(o int) []byte {
	b := []byte("Exif\x00\x00II*\x00\x08\x00\x00\x00")
	b = append(b, 1, 0)                         // one entry
	b = append(b, 0x12, 0x01, 3, 0, 1, 0, 0, 0) // tag 0x0112, SHORT, count 1
	b = append(b, byte(o), 0, 0, 0)
	b = append(b, 0, 0, 0, 0) // no next IFD
	return b
}
