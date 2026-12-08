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
	"github.com/makiuchi-d/gozxing/oned"
	"github.com/makiuchi-d/gozxing/qrcode"
)

var formats = map[string]struct {
	format gozxing.BarcodeFormat
	writer func() gozxing.Writer
	reader func() gozxing.Reader
}{
	"QR code":  {gozxing.BarcodeFormat_QR_CODE, func() gozxing.Writer { return qrcode.NewQRCodeWriter() }, qrcode.NewQRCodeReader},
	"Code 128": {gozxing.BarcodeFormat_CODE_128, oned.NewCode128Writer, oned.NewCode128Reader},
	"Code 39":  {gozxing.BarcodeFormat_CODE_39, oned.NewCode39Writer, oned.NewCode39Reader},
	"EAN-13":   {gozxing.BarcodeFormat_EAN_13, oned.NewEAN13Writer, oned.NewEAN13Reader},
	"EAN-8":    {gozxing.BarcodeFormat_EAN_8, oned.NewEAN8Writer, oned.NewEAN8Reader},
	"UPC-A":    {gozxing.BarcodeFormat_UPC_A, oned.NewUPCAWriter, oned.NewUPCAReader},
	"ITF":      {gozxing.BarcodeFormat_ITF, oned.NewITFWriter, oned.NewITFReader},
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
	}
	m, err := f.writer().Encode(v["in"], f.format, width, height, nil)
	if err != nil {
		return "", fmt.Errorf("cannot draw this: %w", err)
	}
	if m.GetWidth() > 4000 {
		return "", errors.New("the text is too long for this barcode type")
	}
	const quiet = 20
	img := image.NewGray(image.Rect(0, 0, m.GetWidth()+2*quiet, m.GetHeight()+2*quiet))
	for i := range img.Pix {
		img.Pix[i] = 255
	}
	for y := range m.GetHeight() {
		for x := range m.GetWidth() {
			if m.Get(x, y) {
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
	hints := map[gozxing.DecodeHintType]any{gozxing.DecodeHintType_TRY_HARDER: true}
	for _, name := range []string{"QR code", "EAN-13", "UPC-A", "EAN-8", "Code 128", "Code 39", "ITF"} {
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
