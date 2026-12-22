package server

import (
	"strings"
	"testing"
)

func TestQRRowsAreASquareOfModules(t *testing.T) {
	t.Parallel()
	rows := qrRows(quietLogger(), "http://192.168.1.20:4748/s/abc/")
	if len(rows) == 0 {
		t.Fatal("no QR code for a short link")
	}
	for y, row := range rows {
		if len(row) != len(rows) || strings.Trim(row, "01") != "" {
			t.Fatalf("row %d is %q, want %d modules of 0 and 1", y, row, len(rows))
		}
	}
	if !strings.HasPrefix(rows[0], "1111111") {
		t.Errorf("the top row starts %q, want the finder pattern", rows[0][:7])
	}
}

func TestALinkTooLongForAQRCodeHasNone(t *testing.T) {
	t.Parallel()
	rows := qrRows(quietLogger(), "http://example.com/"+strings.Repeat("x", 4000))
	if rows != nil {
		t.Errorf("got %d rows for a link no QR code holds", len(rows))
	}
}
