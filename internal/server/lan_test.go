package server

import (
	"net"
	"testing"
)

func TestRealNetworksRankAboveVirtualOnes(t *testing.T) {
	t.Parallel()
	home, docker := net.IPv4(192, 168, 1, 20).To4(), net.IPv4(172, 17, 0, 1).To4()
	ranked := []struct {
		name string
		ip   net.IP
	}{
		{"docker0", docker},
		{"utun3", home},
		{"en7", docker},
		{"en0", home},
	}
	for i := 1; i < len(ranked); i++ {
		lower, higher := ranked[i-1], ranked[i]
		if rankAddress(lower.name, lower.ip) >= rankAddress(higher.name, higher.ip) {
			t.Errorf("%s %v should rank below %s %v", lower.name, lower.ip, higher.name, higher.ip)
		}
	}
}

func TestALinkWorksOnlyOnItsNetwork(t *testing.T) {
	t.Parallel()
	here := net.IPv4(192, 168, 1, 20)
	for network, want := range map[string]bool{
		"192.168.1.0/24": true,
		"10.0.0.0/8":     false,
		"not a network":  false,
		"":               false,
	} {
		got := onNetwork(network, here)
		if got != want {
			t.Errorf("onNetwork(%q) = %v, want %v", network, got, want)
		}
	}
	if onNetwork("192.168.1.0/24", nil) {
		t.Error("a machine with no address is on no network")
	}
}
