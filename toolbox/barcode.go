// Barcodes are drawn and read on the device with gozxing (pure Go).
package main

import (
	"bytes"
	"encoding/base64"
	"errors"
	"fmt"
	"image"
	"image/color"
	_ "image/gif"
	_ "image/jpeg"
	"image/png"
	"strings"

	"github.com/makiuchi-d/gozxing"
	"github.com/makiuchi-d/gozxing/aztec"
	"github.com/makiuchi-d/gozxing/datamatrix"
	multiqr "github.com/makiuchi-d/gozxing/multi/qrcode"
	"github.com/makiuchi-d/gozxing/oned"
	"github.com/makiuchi-d/gozxing/qrcode"
)

var formats = map[string]struct {
	format gozxing.BarcodeFormat
	writer func() gozxing.Writer
	reader func() gozxing.Reader
}{
	"QR code":     {gozxing.BarcodeFormat_QR_CODE, func() gozxing.Writer { return qrcode.NewQRCodeWriter() }, qrcode.NewQRCodeReader},
	"Code 128":    {gozxing.BarcodeFormat_CODE_128, oned.NewCode128Writer, oned.NewCode128Reader},
	"Code 39":     {gozxing.BarcodeFormat_CODE_39, oned.NewCode39Writer, oned.NewCode39Reader},
	"EAN-13":      {gozxing.BarcodeFormat_EAN_13, oned.NewEAN13Writer, oned.NewEAN13Reader},
	"EAN-8":       {gozxing.BarcodeFormat_EAN_8, oned.NewEAN8Writer, oned.NewEAN8Reader},
	"UPC-A":       {gozxing.BarcodeFormat_UPC_A, oned.NewUPCAWriter, oned.NewUPCAReader},
	"ITF":         {gozxing.BarcodeFormat_ITF, oned.NewITFWriter, oned.NewITFReader},
	"Codabar":     {gozxing.BarcodeFormat_CODABAR, oned.NewCodaBarWriter, oned.NewCodaBarReader},
	"Data Matrix": {gozxing.BarcodeFormat_DATA_MATRIX, datamatrix.NewDataMatrixWriter, func() gozxing.Reader { return datamatrix.NewDataMatrixReader() }},
}

func barcodeMake(v values) (out string, err error) {
	f, ok := formats[v["format"]]
	if !ok {
		return "", errors.New("unknown barcode type")
	}
	if v["in"] == "" || len(v["in"]) > 2000 {
		return "", errors.New("enter 1 to 2000 characters")
	}
	// The library panics on some inputs it should refuse.
	defer func() {
		if recover() != nil {
			out, err = "", errors.New("that text does not fit this barcode type")
		}
	}()
	width, height := 400, 160
	if f.format == gozxing.BarcodeFormat_QR_CODE {
		height = 400
	} else if f.format == gozxing.BarcodeFormat_DATA_MATRIX {
		// Drawn at one pixel per module, then enlarged below.
		width, height = 1, 1
	}
	m, err := f.writer().Encode(v["in"], f.format, width, height, nil)
	if err != nil {
		return "", fmt.Errorf("cannot draw this: %w", err)
	}
	if m.GetWidth() > 4000 {
		return "", errors.New("the text is too long for this barcode type")
	}
	scale := 1
	if m.GetWidth() < 150 {
		scale = 8
	}
	const quiet = 20
	w, h := m.GetWidth()*scale+2*quiet, m.GetHeight()*scale+2*quiet
	if v["output"] == "SVG" {
		var path strings.Builder
		for y := range m.GetHeight() {
			for x := range m.GetWidth() {
				if m.Get(x, y) {
					fmt.Fprintf(&path, "M%d %dh%dv%dh-%dz", x*scale+quiet, y*scale+quiet, scale, scale, scale)
				}
			}
		}
		svg := fmt.Sprintf(`<svg xmlns="http://www.w3.org/2000/svg" width="%d" height="%d"><rect width="100%%" height="100%%" fill="#fff"/><path d="%s"/></svg>`, w, h, path.String())
		return "data:image/svg+xml;base64," + base64.StdEncoding.EncodeToString([]byte(svg)), nil
	}
	img := image.NewGray(image.Rect(0, 0, w, h))
	for i := range img.Pix {
		img.Pix[i] = 255
	}
	for y := range m.GetHeight() * scale {
		for x := range m.GetWidth() * scale {
			if m.Get(x/scale, y/scale) {
				img.SetGray(x+quiet, y+quiet, color.Gray{})
			}
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		return "", err
	}
	return "data:image/png;base64," + base64.StdEncoding.EncodeToString(buf.Bytes()), nil
}

// Keeps decoding well inside the app's memory limit.
const maxPixels = 4_000_000

func barcodeRead(v values) (out string, err error) {
	_, encoded, ok := strings.Cut(v["image"], ";base64,")
	if !ok {
		return "", errors.New("choose a PNG, JPEG or GIF picture")
	}
	raw, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil {
		return "", errors.New("the picture did not arrive intact")
	}
	cfg, _, err := image.DecodeConfig(bytes.NewReader(raw))
	if err != nil {
		return "", errors.New("choose a PNG, JPEG or GIF picture")
	}
	if int64(cfg.Width)*int64(cfg.Height) > maxPixels {
		return "", errors.New("the picture is over 4 megapixels; crop or shrink it")
	}
	img, _, err := image.Decode(bytes.NewReader(raw))
	if err != nil {
		return "", errors.New("the picture is damaged")
	}
	bmp, err := gozxing.NewBinaryBitmapFromImage(img)
	if err != nil {
		return "", err
	}
	defer func() {
		if recover() != nil {
			out, err = "", errors.New("no barcode could be read")
		}
	}()
	hints := map[gozxing.DecodeHintType]interface{}{gozxing.DecodeHintType_TRY_HARDER: true}
	// Several QR codes in one picture are all reported.
	if found, err := multiqr.NewQRCodeMultiReader().DecodeMultiple(bmp, hints); err == nil && len(found) > 1 {
		var all []string
		for _, r := range found {
			all = append(all, "QR code\n"+r.GetText())
		}
		return strings.Join(all, "\n\n"), nil
	}
	if res, err := aztec.NewAztecReader().Decode(bmp, hints); err == nil {
		return "Aztec\n" + res.GetText(), nil
	}
	for _, name := range []string{"QR code", "Data Matrix", "EAN-13", "UPC-A", "EAN-8", "Code 128", "Code 39", "ITF", "Codabar"} {
		if res, err := formats[name].reader().Decode(bmp, hints); err == nil {
			// UPC-A is printed as an EAN-13 that starts with 0.
			if text := res.GetText(); name == "EAN-13" && strings.HasPrefix(text, "0") {
				return "UPC-A\n" + text[1:], nil
			}
			return name + "\n" + res.GetText(), nil
		}
	}
	return "", errors.New("no barcode could be read")
}
