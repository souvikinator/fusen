package update_test

import (
	"testing"

	"github.com/souvikinator/fusen/internal/update"
)

func TestIsRelease(t *testing.T) {
	t.Parallel()
	tests := map[string]bool{
		"v1.2.3":                    true,
		"v0.0.1":                    true,
		"v10.20.30":                 true,
		"":                          false,
		"dev":                       false,
		"dev-abc1234":               false,
		"1.2.3":                     false,
		"v1.2":                      false,
		"v1.2.3.4":                  false,
		"v1.2.3-rc1":                false,
		"v1.2.3+build":              false,
		"v 1.2.3":                   false,
		"v1.2.3\n":                  false,
		"v1.2.x":                    false,
		"v99999999999999999999.0.0": false,
	}
	for version, want := range tests {
		got := update.IsRelease(version)
		if got != want {
			t.Errorf("IsRelease(%q) = %v, want %v", version, got, want)
		}
	}
}

func TestIsNewer(t *testing.T) {
	t.Parallel()
	tests := []struct {
		latest, current string
		want            bool
	}{
		{"v1.0.1", "v1.0.0", true},
		{"v1.1.0", "v1.0.9", true},
		{"v2.0.0", "v1.9.9", true},
		{"v1.10.0", "v1.9.0", true},
		{"v1.0.0", "v1.0.0", false},
		{"v1.0.0", "v1.0.1", false},
		{"v1.9.0", "v1.10.0", false},
		{"v1.0.0", "dev", false},
		{"v1.0.0", "dev-abc1234-20261211101500", false},
		{"v1.0.0", "", false},
		{"dev", "v1.0.0", false},
		{"", "v1.0.0", false},
	}
	for _, test := range tests {
		got := update.IsNewer(test.latest, test.current)
		if got != test.want {
			t.Errorf("IsNewer(%q, %q) = %v, want %v", test.latest, test.current, got, test.want)
		}
	}
}
