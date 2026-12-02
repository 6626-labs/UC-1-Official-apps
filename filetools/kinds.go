package main

import (
	"archive/zip"
	"bytes"
	"errors"
	"image"
	"image/draw"
	_ "image/gif"
	"image/jpeg"
	"image/png"
	"strings"

	_ "golang.org/x/image/webp"
)

type kind struct {
	Name    string
	Ext     string
	inspect func([]byte, *report) error
	scrub   func([]byte) ([]byte, error)
	image   bool // can be redacted as a picture
}

var (
	kindJPEG = &kind{Name: "JPEG image", Ext: ".jpg", inspect: func(b []byte, r *report) error { _, err := jpegInspect(b, r); return err }, scrub: jpegScrub, image: true}
	kindPNG  = &kind{Name: "PNG image", Ext: ".png", inspect: pngInspect, scrub: pngScrub, image: true}
	kindWebP = &kind{Name: "WebP image", Ext: ".webp", inspect: webpInspect, scrub: webpScrub, image: true}
	kindGIF  = &kind{Name: "GIF image", Ext: ".gif", inspect: gifInspect, scrub: gifScrub, image: true}
	kindPDF  = &kind{Name: "PDF document", Ext: ".pdf", inspect: pdfInspect, scrub: pdfScrub}
	kindDoc  = &kind{Name: "Office document", inspect: officeInspect, scrub: officeScrub}
	kindMP4  = &kind{Name: "Video (MP4 or QuickTime)", inspect: mp4Inspect, scrub: mp4Scrub}
)

var errUnsupported = errors.New("this kind of file is not supported yet")
var errHEIF = errors.New("HEIC and AVIF photos are not supported yet; export the photo as JPEG first (on an iPhone: Settings → Camera → Formats → Most Compatible)")

// detect identifies a file by its content, never by its name.
func detect(b []byte) (*kind, error) {
	switch {
	case len(b) >= 3 && b[0] == 0xFF && b[1] == 0xD8 && b[2] == 0xFF:
		return kindJPEG, nil
	case bytes.HasPrefix(b, pngSig):
		return kindPNG, nil
	case len(b) >= 12 && string(b[:4]) == "RIFF" && string(b[8:12]) == "WEBP":
		return kindWebP, nil
	case bytes.HasPrefix(b, []byte("GIF87a")) || bytes.HasPrefix(b, []byte("GIF89a")):
		return kindGIF, nil
	case isPDF(b):
		return kindPDF, nil
	case bytes.HasPrefix(b, []byte("PK\x03\x04")):
		zr, err := readZip(b)
		if err != nil {
			return nil, errDamaged
		}
		if t := odfType(zr); t != "" {
			return &kind{Name: "OpenDocument file", Ext: odfExt(t), inspect: officeInspect, scrub: officeScrub}, nil
		}
		if isOOXML(zr) {
			return &kind{Name: "Office document", Ext: ooxmlExt(zr), inspect: officeInspect, scrub: officeScrub}, nil
		}
		return nil, errors.New("ZIP archives are not supported; scrub the files inside one by one")
	case len(b) >= 12 && string(b[4:8]) == "ftyp":
		brand := string(b[8:12])
		switch brand {
		case "heic", "heix", "hevc", "heim", "heis", "mif1", "msf1", "avif", "avis":
			return nil, errHEIF
		}
		ext := ".mp4"
		if brand == "qt  " {
			ext = ".mov"
		}
		return &kind{Name: kindMP4.Name, Ext: ext, inspect: mp4Inspect, scrub: mp4Scrub}, nil
	case isMP4(b):
		return &kind{Name: kindMP4.Name, Ext: ".mov", inspect: mp4Inspect, scrub: mp4Scrub}, nil
	}
	return nil, errUnsupported
}

func odfExt(mime string) string {
	switch {
	case bytes.HasSuffix([]byte(mime), []byte("spreadsheet")):
		return ".ods"
	case bytes.HasSuffix([]byte(mime), []byte("presentation")):
		return ".odp"
	}
	return ".odt"
}

func ooxmlExt(zr *zip.Reader) string {
	for _, f := range zr.File {
		switch {
		case strings.HasPrefix(f.Name, "word/"):
			return ".docx"
		case strings.HasPrefix(f.Name, "xl/"):
			return ".xlsx"
		case strings.HasPrefix(f.Name, "ppt/"):
			return ".pptx"
		}
	}
	return ".zip"
}

// orient applies an EXIF orientation (1-8) to an image.
func orient(src image.Image, o int) image.Image {
	if o <= 1 || o > 8 {
		return src
	}
	b := src.Bounds()
	w, h := b.Dx(), b.Dy()
	dw, dh := w, h
	if o >= 5 {
		dw, dh = h, w
	}
	dst := image.NewRGBA(image.Rect(0, 0, dw, dh))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			var dx, dy int
			switch o {
			case 2:
				dx, dy = w-1-x, y
			case 3:
				dx, dy = w-1-x, h-1-y
			case 4:
				dx, dy = x, h-1-y
			case 5:
				dx, dy = y, x
			case 6:
				dx, dy = h-1-y, x
			case 7:
				dx, dy = h-1-y, w-1-x
			case 8:
				dx, dy = y, w-1-x
			}
			dst.Set(dx, dy, src.At(b.Min.X+x, b.Min.Y+y))
		}
	}
	return dst
}

// decodeOriented decodes a picture the right way up, refusing huge ones.
func decodeOriented(b []byte) (image.Image, string, error) {
	cfg, format, err := image.DecodeConfig(bytes.NewReader(b))
	if err != nil {
		return nil, "", errDamaged
	}
	if cfg.Width*cfg.Height > maxPixels {
		return nil, "", errors.New("the picture is too large (over 24 megapixels)")
	}
	img, _, err := image.Decode(bytes.NewReader(b))
	if err != nil {
		return nil, "", errDamaged
	}
	o := 1
	if format == "jpeg" {
		var r report
		o, _ = jpegInspect(b, &r)
	}
	return orient(img, o), format, nil
}

func toRGBA(img image.Image) *image.RGBA {
	if r, ok := img.(*image.RGBA); ok {
		return r
	}
	b := img.Bounds()
	out := image.NewRGBA(image.Rect(0, 0, b.Dx(), b.Dy()))
	draw.Draw(out, out.Bounds(), img, b.Min, draw.Src)
	return out
}

// scrubImageForPDF prepares a picture for a PDF page: upright and without
// metadata.
func scrubImageForPDF(b []byte) ([]byte, error) {
	k, err := detect(b)
	if err != nil || !k.image {
		return nil, errors.New("only JPEG, PNG, WebP and GIF pictures can be turned into a PDF")
	}
	img, format, err := decodeOriented(b)
	if err != nil {
		return nil, err
	}
	var out bytes.Buffer
	if format == "jpeg" {
		err = jpeg.Encode(&out, img, &jpeg.Options{Quality: 92})
	} else {
		err = png.Encode(&out, img)
	}
	return out.Bytes(), err
}
