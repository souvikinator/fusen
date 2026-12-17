package people

import (
	"reflect"
	"testing"
)

func TestSeenLeavesOutTheViewerAndRepeats(t *testing.T) {
	t.Parallel()
	ana := Guest("g1", "Ana", AtWifi)
	raj := Guest("g2", "Raj", AtCloudflare)
	here := []Person{Owner(AtLaptop), ana}
	there := []Person{raj, Owner(AtPhone), ana}

	got := Seen(ana.Key, here, there)
	want := []Person{Owner(AtLaptop), raj}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("Ana sees %+v, want %+v", got, want)
	}
	got = Seen(OwnerKey, here, there)
	want = []Person{ana, raj}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("the owner sees %+v, want %+v", got, want)
	}
	got = Seen(OwnerKey)
	if got == nil || len(got) != 0 {
		t.Errorf("nobody here = %#v, want an empty list", got)
	}
}

func TestAKeyIsStableAndHidesTheID(t *testing.T) {
	t.Parallel()
	key := KeyOf("4f1c2a9b0d3e5f60")
	if key != KeyOf("4f1c2a9b0d3e5f60") || key == KeyOf("4f1c2a9b0d3e5f61") {
		t.Error("a key isn't stable per id")
	}
	if key == "4f1c2a9b0d3e" || len(key) != 2*keyBytes {
		t.Errorf("key %q gives the id away or has the wrong length", key)
	}
}
