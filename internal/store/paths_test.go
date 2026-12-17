package store

import (
	"os"
	"path/filepath"
	"testing"
)

func TestRealPathsMatchThroughSymlinksAndForMissingFiles(t *testing.T) {
	t.Parallel()
	target := t.TempDir()
	link := filepath.Join(t.TempDir(), "link")
	err := os.Symlink(target, link)
	if err != nil {
		t.Fatal(err)
	}
	cases := []struct {
		file, dir string
		want      bool
	}{
		{filepath.Join(link, "sub", "new.html"), target, true},
		{filepath.Join(target, "new.html"), link, true},
		{target, target, true},
		{filepath.Join(target, "..", "elsewhere.html"), target, false},
		{filepath.Join(target+"-sibling", "x.html"), target, false},
	}
	for _, tc := range cases {
		got := isUnder(realPath(tc.file), realPath(tc.dir))
		if got != tc.want {
			t.Errorf("%s under %s = %v, want %v", tc.file, tc.dir, got, tc.want)
		}
	}
}
