package main

import (
	"bytes"
	"errors"
	"image"
	_ "image/gif"
	_ "image/jpeg"
	_ "image/png"
	"io"

	"github.com/makiuchi-d/gozxing"
	"github.com/makiuchi-d/gozxing/qrcode"
	_ "golang.org/x/image/webp"
)

// maxPixels bounds decoded image size: a 12 MP RGBA image is 48 MB, well
// inside the container's memory limit.
const maxPixels = 12_000_000

// readQR decodes the first QR code in an uploaded screenshot or photo.
func readQR(r io.Reader) (string, error) {
	raw, err := io.ReadAll(io.LimitReader(r, 8<<20))
	if err != nil {
		return "", err
	}
	cfg, _, err := image.DecodeConfig(bytes.NewReader(raw))
	if err != nil {
		return "", errors.New("that file is not a PNG, JPEG, GIF or WebP image")
	}
	if cfg.Width*cfg.Height > maxPixels {
		return "", errors.New("the image is too large; crop it to the QR code")
	}
	img, _, err := image.Decode(bytes.NewReader(raw))
	if err != nil {
		return "", errors.New("the image could not be read")
	}
	bmp, err := gozxing.NewBinaryBitmapFromImage(img)
	if err != nil {
		return "", errors.New("the image could not be read")
	}
	hints := map[gozxing.DecodeHintType]any{gozxing.DecodeHintType_TRY_HARDER: true}
	res, err := qrcode.NewQRCodeReader().Decode(bmp, hints)
	if err != nil {
		return "", errors.New("no QR code was found in the image")
	}
	return res.GetText(), nil
}
