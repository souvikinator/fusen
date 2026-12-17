package address_test

import (
	"testing"

	"github.com/souvikinator/fusen/internal/address"
)

func TestBaseIsFusenLocalhostOnThePort(t *testing.T) {
	t.Parallel()
	base := address.Base(4747)
	if base != "http://fusen.localhost:4747" {
		t.Errorf("base: %s", base)
	}
}
