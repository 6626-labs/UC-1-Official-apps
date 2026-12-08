package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestBarcodeRoundTrip(t *testing.T) {
	for format, text := range map[string]string{
		"QR code": "https://example.test/é", "Code 128": "UC1-0042", "Code 39": "ABC123",
		"EAN-13": "4006381333931", "Data Matrix": "UC-1 data", "Codabar": "40156", "EAN-8": "96385074", "UPC-A": "036000291452", "ITF": "12345678",
	} {
		img, err := barcodeMake(values{"in": text, "format": format})
		if err != nil {
			t.Errorf("%s: make: %v", format, err)
			continue
		}
		got, err := barcodeRead(values{"image": img})
		if err != nil || !strings.HasSuffix(got, "\n"+text) {
			t.Errorf("%s: read %q, %v", format, got, err)
		}
	}
	if _, err := barcodeMake(values{"in": "abc", "format": "EAN-13"}); err == nil {
		t.Error("letters accepted in EAN-13")
	}
	if _, err := barcodeRead(values{"image": "data:text/plain;base64,aGk="}); err == nil {
		t.Error("text accepted as a picture")
	}
}

func TestFavourites(t *testing.T) {
	h := handler(t.TempDir())
	do := func(method, body string) (int, string) {
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(method, "/favourites", strings.NewReader(body)))
		return rec.Code, rec.Body.String()
	}
	if _, body := do(http.MethodGet, ""); body != "[]" {
		t.Fatal(body)
	}
	if code, _ := do(http.MethodPut, `["hash","barcode"]`); code != http.StatusNoContent {
		t.Fatal(code)
	}
	if _, body := do(http.MethodGet, ""); body != `["hash","barcode"]` {
		t.Fatal(body)
	}
	if code, _ := do(http.MethodPut, `["<script>"]`); code != http.StatusBadRequest {
		t.Fatal(code)
	}
}
