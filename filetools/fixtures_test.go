package main

import (
	"archive/zip"
	"bytes"
	"encoding/binary"
	"fmt"
	"hash/crc32"
	"image"
	"image/color"
	"image/gif"
	"image/jpeg"
	"image/png"
	"strings"
)

func testImage(w, h int) image.Image {
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			img.Set(x, y, color.RGBA{uint8(x * 4), uint8(y * 4), 200, 255})
		}
	}
	return img
}

// exifBlock builds "Exif\0\0" + a little-endian TIFF with Make, Orientation
// and a GPS position.
func exifBlock(orientation uint16) []byte {
	le := binary.LittleEndian
	var t bytes.Buffer
	t.WriteString("II*\x00")
	binary.Write(&t, le, uint32(8))
	make_ := "SpyCam Inc\x00"
	// IFD0 at 8: 3 entries.
	ifd0 := 8
	entries := 3
	ifd0Size := 2 + entries*12 + 4
	makeOff := ifd0 + ifd0Size
	gpsOff := makeOff + len(make_)
	binary.Write(&t, le, uint16(entries))
	binary.Write(&t, le, []uint16{0x010f, 2})
	binary.Write(&t, le, uint32(len(make_)))
	binary.Write(&t, le, uint32(makeOff))
	binary.Write(&t, le, []uint16{0x0112, 3})
	binary.Write(&t, le, uint32(1))
	binary.Write(&t, le, []uint16{orientation, 0})
	binary.Write(&t, le, []uint16{0x8825, 4})
	binary.Write(&t, le, uint32(1))
	binary.Write(&t, le, uint32(gpsOff))
	binary.Write(&t, le, uint32(0))
	t.WriteString(make_)
	// GPS IFD: 4 entries, then rationals.
	gEntries := 4
	ratOff := gpsOff + 2 + gEntries*12 + 4
	binary.Write(&t, le, uint16(gEntries))
	binary.Write(&t, le, []uint16{1, 2})
	binary.Write(&t, le, uint32(2))
	t.WriteString("N\x00\x00\x00")
	binary.Write(&t, le, []uint16{2, 5})
	binary.Write(&t, le, uint32(3))
	binary.Write(&t, le, uint32(ratOff))
	binary.Write(&t, le, []uint16{3, 2})
	binary.Write(&t, le, uint32(2))
	t.WriteString("W\x00\x00\x00")
	binary.Write(&t, le, []uint16{4, 5})
	binary.Write(&t, le, uint32(3))
	binary.Write(&t, le, uint32(ratOff+24))
	binary.Write(&t, le, uint32(0))
	for _, v := range []uint32{40, 1, 42, 1, 46, 1, 74, 1, 0, 1, 21, 1} {
		binary.Write(&t, le, v)
	}
	return append([]byte("Exif\x00\x00"), t.Bytes()...)
}

func jpegWithMetadata() []byte {
	var raw bytes.Buffer
	_ = jpeg.Encode(&raw, testImage(40, 20), &jpeg.Options{Quality: 90})
	b := raw.Bytes()
	seg := func(m byte, data []byte) []byte {
		out := []byte{0xFF, m, 0, 0}
		binary.BigEndian.PutUint16(out[2:], uint16(len(data)+2))
		return append(out, data...)
	}
	var out bytes.Buffer
	out.Write(b[:2])
	out.Write(seg(0xE1, exifBlock(6)))
	out.Write(seg(0xE1, []byte("http://ns.adobe.com/xap/1.0/\x00<x:xmpmeta><xmp:CreatorTool>SecretEditor</xmp:CreatorTool></x:xmpmeta>")))
	out.Write(seg(0xFE, []byte("shot from the balcony")))
	out.Write(b[2:])
	out.WriteString("MOTIONPHOTO-VIDEO-DATA")
	return out.Bytes()
}

func mkPNGChunk(typ string, data []byte) []byte {
	var c bytes.Buffer
	binary.Write(&c, binary.BigEndian, uint32(len(data)))
	c.WriteString(typ)
	c.Write(data)
	binary.Write(&c, binary.BigEndian, crc32.ChecksumIEEE(append([]byte(typ), data...)))
	return c.Bytes()
}

func pngWithMetadata() []byte {
	var raw bytes.Buffer
	_ = png.Encode(&raw, testImage(20, 20))
	b := raw.Bytes()
	iend := bytes.LastIndex(b, []byte("IEND")) - 4
	var out bytes.Buffer
	out.Write(b[:iend])
	out.Write(mkPNGChunk("tEXt", []byte("Author\x00Jane Secret")))
	out.Write(mkPNGChunk("eXIf", exifBlock(1)[6:]))
	out.Write(b[iend:])
	return out.Bytes()
}

func gifWithComment() []byte {
	var raw bytes.Buffer
	pal := image.NewPaletted(image.Rect(0, 0, 4, 4), color.Palette{color.Black, color.White})
	_ = gif.EncodeAll(&raw, &gif.GIF{Image: []*image.Paletted{pal, pal}, Delay: []int{10, 10}, LoopCount: 0})
	b := raw.Bytes()
	// Insert a comment extension just before the trailer.
	comment := append([]byte{0x21, 0xFE, byte(len("Jane Secret"))}, []byte("Jane Secret")...)
	comment = append(comment, 0)
	return append(append(append([]byte{}, b[:len(b)-1]...), comment...), 0x3B)
}

func docxWithMetadata() []byte {
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	add := func(name, body string) {
		w, _ := zw.Create(name)
		w.Write([]byte(body))
	}
	add("[Content_Types].xml", `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>`)
	add("docProps/core.xml", `<cp:coreProperties xmlns:cp="x" xmlns:dc="y"><dc:creator>Jane Secret</dc:creator><cp:lastModifiedBy>Jane Secret</cp:lastModifiedBy></cp:coreProperties>`)
	add("docProps/app.xml", `<Properties><Company>Acme Leaks Ltd</Company><Application>Microsoft Office Word</Application><TotalTime>42</TotalTime></Properties>`)
	add("word/document.xml", `<w:document><w:body><w:p w:rsidR="00AB12CD"><w:ins w:id="1" w:author="Jane Secret" w:date="2026-11-01T10:00:00Z"><w:r><w:t>hello</w:t></w:r></w:ins></w:p></w:body></w:document>`)
	add("word/settings.xml", `<w:settings><w:rsids><w:rsidRoot w:val="00AB12CD"/></w:rsids></w:settings>`)
	add("word/fontTable.xml", `<w:fonts><w:font w:name="Calibri"/></w:fonts>`)
	add("word/comments.xml", `<w:comments><w:comment w:id="0" w:author="Jane Secret" w:initials="JS"><w:p/></w:comment></w:comments>`)
	zw.Close()
	return buf.Bytes()
}

func mp4WithMetadata() []byte {
	box := func(typ string, payload ...[]byte) []byte {
		body := bytes.Join(payload, nil)
		out := make([]byte, 8, 8+len(body))
		binary.BigEndian.PutUint32(out, uint32(8+len(body)))
		copy(out[4:], typ)
		return append(out, body...)
	}
	mvhd := make([]byte, 100)
	binary.BigEndian.PutUint32(mvhd[4:], 3_900_000_000) // creation time, 2027
	binary.BigEndian.PutUint32(mvhd[8:], 3_900_000_000)
	xyz := append([]byte{0, 18, 0x15, 0xc7}, []byte("+40.7128-074.0060/")...)
	udta := box("udta", box("\xa9xyz", xyz), box("\xa9mod", []byte{0, 9, 0, 0, 'i', 'P', 'h', 'o', 'n', 'e', ' ', '1', '7'}))
	moov := box("moov", box("mvhd", mvhd), box("trak", box("tkhd", make([]byte, 84))), udta)
	return bytes.Join([][]byte{box("ftyp", []byte("isom\x00\x00\x02\x00isomiso2mp41")), moov, box("mdat", []byte("VIDEO-SAMPLES"))}, nil)
}

// pdfWithText writes a small PDF with a text page, an information
// dictionary, an XMP stream and an incremental update.
func pdfWithText(lines ...string) []byte {
	var b bytes.Buffer
	var offs []int
	obj := func(s string) {
		offs = append(offs, b.Len())
		fmt.Fprintf(&b, "%d 0 obj\n%s\nendobj\n", len(offs), s)
	}
	b.WriteString("%PDF-1.4\n")
	xmp := `<x:xmpmeta xmlns:x="adobe:ns:meta/"><dc:creator>Jane Secret</dc:creator></x:xmpmeta>`
	var content strings.Builder
	content.WriteString("BT /F1 18 Tf 72 700 Td ")
	for _, l := range lines {
		fmt.Fprintf(&content, "(%s) Tj 0 -30 Td ", l)
	}
	content.WriteString("ET")
	obj("<< /Type /Catalog /Pages 2 0 R /Metadata 6 0 R >>")
	obj("<< /Type /Pages /Kids [3 0 R] /Count 1 >>")
	obj("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>")
	obj("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>")
	obj(fmt.Sprintf("<< /Length %d >>\nstream\n%s\nendstream", content.Len(), content.String()))
	obj(fmt.Sprintf("<< /Type /Metadata /Subtype /XML /Length %d >>\nstream\n%s\nendstream", len(xmp), xmp))
	obj("<< /Author (Jane Secret) /Creator (SecretWriter 9) /Producer (LeakyPDF) /CreationDate (D:20261101100000Z) >>")
	xref := b.Len()
	fmt.Fprintf(&b, "xref\n0 %d\n0000000000 65535 f \n", len(offs)+1)
	for _, o := range offs {
		fmt.Fprintf(&b, "%010d 00000 n \n", o)
	}
	fmt.Fprintf(&b, "trailer\n<< /Size %d /Root 1 0 R /Info 7 0 R /ID [<0011223344556677> <0011223344556677>] >>\nstartxref\n%d\n%%%%EOF\n", len(offs)+1, xref)
	return b.Bytes()
}
