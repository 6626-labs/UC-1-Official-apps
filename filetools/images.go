package main

import (
	"bytes"
	"encoding/binary"
	"errors"
	"fmt"
	"hash/crc32"
	"regexp"
	"strings"
)

var errDamaged = errors.New("the file is damaged or not what its name says")

// ---- JPEG -----------------------------------------------------------------

type jpegSeg struct {
	marker byte
	data   []byte // payload without marker and length
}

// splitJPEG returns the header segments up to and including the first SOS,
// the entropy-coded data up to and including EOI, and anything after EOI.
func splitJPEG(b []byte) (segs []jpegSeg, scan, trailer []byte, err error) {
	if len(b) < 4 || b[0] != 0xFF || b[1] != 0xD8 {
		return nil, nil, nil, errDamaged
	}
	p := 2
	for p+4 <= len(b) {
		if b[p] != 0xFF {
			return nil, nil, nil, errDamaged
		}
		m := b[p+1]
		if m == 0xFF { // fill byte
			p++
			continue
		}
		if m == 0x01 || (m >= 0xD0 && m <= 0xD7) {
			p += 2
			continue
		}
		n := int(binary.BigEndian.Uint16(b[p+2:]))
		if n < 2 || p+2+n > len(b) {
			return nil, nil, nil, errDamaged
		}
		segs = append(segs, jpegSeg{marker: m, data: b[p+4 : p+2+n]})
		p += 2 + n
		if m == 0xDA {
			// Entropy-coded data cannot contain an unescaped FF D9, so the
			// first one is the end of the image (progressive files carry
			// further scans and tables before it, all kept).
			end := -1
			for i := p; i+1 < len(b); i++ {
				if b[i] == 0xFF && b[i+1] == 0xD9 {
					end = i + 2
					break
				}
			}
			if end < 0 {
				return segs, b[p:], nil, nil
			}
			return segs, b[p:end], b[end:], nil
		}
	}
	return nil, nil, nil, errDamaged
}

var xmpFields = regexp.MustCompile(`(?s)<?(xmp:CreatorTool|photoshop:City|photoshop:Country|exif:GPSLatitude|exif:GPSLongitude|tiff:Model|tiff:Make|dc:creator|xmpMM:DocumentID|xmpMM:OriginalDocumentID|aux:SerialNumber|photoshop:AuthorsPosition|Iptc4xmpCore:Location)[ =>"]+([^<"]{1,200})`)

func inspectXMP(x []byte, r *report) {
	r.add("Metadata", "XMP", fmt.Sprintf("%d bytes of editing and author data", len(x)), true)
	for _, m := range xmpFields.FindAllSubmatch(x, 20) {
		v := strings.TrimSpace(string(m[2]))
		if v != "" {
			r.add("Metadata", "XMP "+string(m[1]), v, true)
		}
	}
	if bytes.Contains(x, []byte("stEvt:")) {
		r.add("Software", "Editing history", "the steps and programs used to edit the file", true)
	}
}

func jpegInspect(b []byte, r *report) (orientation int, err error) {
	segs, _, trailer, err := splitJPEG(b)
	if err != nil {
		return 1, err
	}
	orientation = 1
	for _, s := range segs {
		switch {
		case s.marker == 0xE1 && bytes.HasPrefix(s.data, []byte("Exif\x00\x00")):
			orientation = inspectEXIF(s.data[6:], r)
		case s.marker == 0xE1 && bytes.HasPrefix(s.data, []byte("http://ns.adobe.com/xap/1.0/")):
			inspectXMP(s.data, r)
		case s.marker == 0xE1:
			r.add("Metadata", "Extended XMP", "present", true)
		case s.marker == 0xED:
			r.add("Metadata", "IPTC / Photoshop", "captions, keywords, credits or location", true)
		case s.marker == 0xFE:
			r.add("Content", "Comment", printable(string(s.data)), true)
		case s.marker == 0xE2 && bytes.HasPrefix(s.data, []byte("MPF\x00")):
			r.add("Content", "Extra pictures", "multi-picture data (depth map, preview or burst frames)", true)
		case s.marker >= 0xE3 && s.marker <= 0xEF && s.marker != 0xEE:
			r.add("Metadata", fmt.Sprintf("APP%d block", s.marker-0xE0), "vendor data", true)
		}
	}
	if len(bytes.TrimRight(trailer, "\x00")) > 0 {
		r.add("Content", "Data after the picture", fmt.Sprintf("%d bytes (for example a motion-photo video or a hidden file)", len(trailer)), true)
	}
	return orientation, nil
}

func jpegScrub(b []byte) ([]byte, error) {
	var r report
	orientation, err := jpegInspect(b, &r)
	if err != nil {
		return nil, err
	}
	segs, scan, _, _ := splitJPEG(b)
	var out bytes.Buffer
	out.Write([]byte{0xFF, 0xD8})
	write := func(m byte, data []byte) {
		out.Write([]byte{0xFF, m})
		var n [2]byte
		binary.BigEndian.PutUint16(n[:], uint16(len(data)+2))
		out.Write(n[:])
		out.Write(data)
	}
	wroteOrientation := false
	for _, s := range segs {
		keep := false
		switch {
		case s.marker == 0xE0 && bytes.HasPrefix(s.data, []byte("JFIF\x00")):
			keep = true
		case s.marker == 0xE2 && bytes.HasPrefix(s.data, []byte("ICC_PROFILE\x00")):
			keep = true // colour profile: needed to show colours correctly
		case s.marker == 0xEE && bytes.HasPrefix(s.data, []byte("Adobe")):
			keep = true // colour transform flag for CMYK/YCCK files
		case s.marker >= 0xE0 && s.marker <= 0xEF, s.marker == 0xFE:
			keep = false
		default:
			keep = true // tables, frame and scan headers
		}
		if !keep {
			continue
		}
		if orientation != 1 && !wroteOrientation && s.marker != 0xE0 {
			write(0xE1, orientationEXIF(orientation))
			wroteOrientation = true
		}
		write(s.marker, s.data)
	}
	out.Write(scan)
	return out.Bytes(), nil
}

// ---- PNG ------------------------------------------------------------------

var pngSig = []byte("\x89PNG\r\n\x1a\n")

type pngChunk struct {
	typ  string
	data []byte
	raw  []byte // length + type + data + crc
}

func splitPNG(b []byte) ([]pngChunk, error) {
	if !bytes.HasPrefix(b, pngSig) {
		return nil, errDamaged
	}
	var out []pngChunk
	p := len(pngSig)
	for p+12 <= len(b) {
		n := int(binary.BigEndian.Uint32(b[p:]))
		if n < 0 || p+12+n > len(b) {
			return nil, errDamaged
		}
		c := pngChunk{typ: string(b[p+4 : p+8]), data: b[p+8 : p+8+n], raw: b[p : p+12+n]}
		out = append(out, c)
		p += 12 + n
		if c.typ == "IEND" {
			break
		}
	}
	if len(out) == 0 || out[0].typ != "IHDR" {
		return nil, errDamaged
	}
	return out, nil
}

var pngKeep = map[string]bool{
	"IHDR": true, "PLTE": true, "IDAT": true, "IEND": true, "tRNS": true, "gAMA": true,
	"cHRM": true, "sRGB": true, "iCCP": true, "sBIT": true, "pHYs": true, "bKGD": true,
	"acTL": true, "fcTL": true, "fdAT": true, "cICP": true, "mDCv": true, "cLLi": true,
}

func pngInspect(b []byte, r *report) error {
	chunks, err := splitPNG(b)
	if err != nil {
		return err
	}
	end := 0
	for _, c := range chunks {
		end += len(c.raw)
		switch c.typ {
		case "tEXt":
			k, v, _ := bytes.Cut(c.data, []byte{0})
			r.add("Metadata", "Text: "+printable(string(k)), printable(string(v)), true)
		case "zTXt":
			k, _, _ := bytes.Cut(c.data, []byte{0})
			r.add("Metadata", "Compressed text: "+printable(string(k)), "present", true)
		case "iTXt":
			k, rest, _ := bytes.Cut(c.data, []byte{0})
			if string(k) == "XML:com.adobe.xmp" {
				inspectXMP(rest, r)
			} else {
				r.add("Metadata", "Text: "+printable(string(k)), "present", true)
			}
		case "eXIf":
			inspectEXIF(c.data, r)
		case "tIME":
			if len(c.data) == 7 {
				r.add("Time", "Last modified", fmt.Sprintf("%04d-%02d-%02d %02d:%02d", binary.BigEndian.Uint16(c.data), c.data[2], c.data[3], c.data[4], c.data[5]), true)
			}
		default:
			if !pngKeep[c.typ] {
				r.add("Metadata", "Chunk "+printable(c.typ), fmt.Sprintf("%d bytes of extra data", len(c.data)), true)
			}
		}
	}
	if extra := len(b) - len(pngSig) - end; extra > 0 {
		r.add("Content", "Data after the picture", fmt.Sprintf("%d bytes", extra), true)
	}
	return nil
}

func pngScrub(b []byte) ([]byte, error) {
	chunks, err := splitPNG(b)
	if err != nil {
		return nil, err
	}
	var out bytes.Buffer
	out.Write(pngSig)
	for _, c := range chunks {
		if pngKeep[c.typ] {
			if crc32.ChecksumIEEE(c.raw[4:len(c.raw)-4]) != binary.BigEndian.Uint32(c.raw[len(c.raw)-4:]) {
				return nil, errDamaged
			}
			out.Write(c.raw)
		}
	}
	return out.Bytes(), nil
}

// ---- WebP -----------------------------------------------------------------

type riffChunk struct {
	id   string
	data []byte
}

func splitWebP(b []byte) ([]riffChunk, error) {
	if len(b) < 12 || string(b[:4]) != "RIFF" || string(b[8:12]) != "WEBP" {
		return nil, errDamaged
	}
	var out []riffChunk
	p := 12
	for p+8 <= len(b) {
		n := int(binary.LittleEndian.Uint32(b[p+4:]))
		if n < 0 || p+8+n > len(b) {
			return nil, errDamaged
		}
		out = append(out, riffChunk{id: string(b[p : p+4]), data: b[p+8 : p+8+n]})
		p += 8 + n + n%2
	}
	return out, nil
}

func webpInspect(b []byte, r *report) error {
	chunks, err := splitWebP(b)
	if err != nil {
		return err
	}
	for _, c := range chunks {
		switch c.id {
		case "EXIF":
			inspectEXIF(bytes.TrimPrefix(c.data, []byte("Exif\x00\x00")), r)
		case "XMP ":
			inspectXMP(c.data, r)
		}
	}
	return nil
}

func webpScrub(b []byte) ([]byte, error) {
	chunks, err := splitWebP(b)
	if err != nil {
		return nil, err
	}
	var body bytes.Buffer
	body.WriteString("WEBP")
	for _, c := range chunks {
		if c.id == "EXIF" || c.id == "XMP " {
			continue
		}
		data := c.data
		if c.id == "VP8X" && len(data) >= 1 {
			data = append([]byte(nil), data...)
			data[0] &^= 0x08 | 0x04 // EXIF and XMP flags
		}
		body.WriteString(c.id)
		var n [4]byte
		binary.LittleEndian.PutUint32(n[:], uint32(len(data)))
		body.Write(n[:])
		body.Write(data)
		if len(data)%2 == 1 {
			body.WriteByte(0)
		}
	}
	var out bytes.Buffer
	out.WriteString("RIFF")
	var n [4]byte
	binary.LittleEndian.PutUint32(n[:], uint32(body.Len()))
	out.Write(n[:])
	out.Write(body.Bytes())
	return out.Bytes(), nil
}

// ---- GIF ------------------------------------------------------------------

// walkGIF visits each block of a GIF. keep decides whether an extension
// block is copied; image data is always copied.
func walkGIF(b []byte, onExt func(label byte, app string, payload []byte) bool) ([]byte, error) {
	if len(b) < 13 || (string(b[:6]) != "GIF87a" && string(b[:6]) != "GIF89a") {
		return nil, errDamaged
	}
	var out bytes.Buffer
	p := 13
	if b[10]&0x80 != 0 {
		p += 3 << (b[10]&7 + 1)
	}
	if p > len(b) {
		return nil, errDamaged
	}
	out.Write(b[:p])
	subBlocks := func(p int) (int, []byte, error) {
		var payload []byte
		for {
			if p >= len(b) {
				return 0, nil, errDamaged
			}
			n := int(b[p])
			if n == 0 {
				return p + 1, payload, nil
			}
			if p+1+n > len(b) {
				return 0, nil, errDamaged
			}
			payload = append(payload, b[p+1:p+1+n]...)
			p += 1 + n
		}
	}
	for p < len(b) {
		switch b[p] {
		case 0x3B:
			out.WriteByte(0x3B)
			return out.Bytes(), nil
		case 0x2C:
			start := p
			if p+10 > len(b) {
				return nil, errDamaged
			}
			flags := b[p+9]
			p += 10
			if flags&0x80 != 0 {
				p += 3 << (flags&7 + 1)
			}
			p++ // LZW minimum code size
			end, _, err := subBlocks(p)
			if err != nil {
				return nil, err
			}
			out.Write(b[start:end])
			p = end
		case 0x21:
			if p+2 > len(b) {
				return nil, errDamaged
			}
			start, label := p, b[p+1]
			end, payload, err := subBlocks(p + 2)
			if err != nil {
				return nil, err
			}
			app := ""
			if label == 0xFF && len(payload) >= 11 {
				app = string(payload[:11])
			}
			if onExt(label, app, payload) {
				out.Write(b[start:end])
			}
			p = end
		default:
			return nil, errDamaged
		}
	}
	return out.Bytes(), nil
}

func gifInspect(b []byte, r *report) error {
	_, err := walkGIF(b, func(label byte, app string, payload []byte) bool {
		switch {
		case label == 0xFE:
			r.add("Content", "Comment", printable(string(payload)), true)
		case label == 0xFF && strings.HasPrefix(app, "XMP Data"):
			inspectXMP(payload, r)
		case label == 0xFF && app != "NETSCAPE2.0" && app != "ANIMEXTS1.0":
			r.add("Metadata", "Application data", printable(app), true)
		}
		return true
	})
	return err
}

func gifScrub(b []byte) ([]byte, error) {
	return walkGIF(b, func(label byte, app string, _ []byte) bool {
		switch label {
		case 0xFE:
			return false
		case 0xFF:
			return app == "NETSCAPE2.0" || app == "ANIMEXTS1.0" // looping
		}
		return true // graphic control, plain text
	})
}
