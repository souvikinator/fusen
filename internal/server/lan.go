package server

import (
	"errors"
	"fmt"
	"net"
	"strings"
)

// ErrNoWifi means this machine has no address on a local network to share on.
var ErrNoWifi = errors.New("this machine isn't on a local network (wifi or ethernet) right now")

var virtualInterface = []string{"docker", "br-", "veth", "vboxnet", "vmnet", "utun", "tun", "tap", "bridge", "llw", "awdl"}

// LANAddress is this machine's private IPv4 address on the local network, or ErrNoWifi.
func LANAddress() (net.IP, error) {
	interfaces, err := net.Interfaces()
	if err != nil {
		return nil, fmt.Errorf("list network interfaces: %w", err)
	}
	var best net.IP
	bestRank := -1
	for i := range interfaces {
		for _, ip := range privateAddresses(&interfaces[i]) {
			rank := rankAddress(interfaces[i].Name, ip)
			if rank > bestRank {
				best, bestRank = ip, rank
			}
		}
	}
	if best == nil {
		return nil, ErrNoWifi
	}
	return best, nil
}

func privateAddresses(iface *net.Interface) []net.IP {
	if iface.Flags&net.FlagUp == 0 || iface.Flags&net.FlagLoopback != 0 {
		return nil
	}
	addrs, err := iface.Addrs()
	if err != nil {
		return nil
	}
	var ips []net.IP
	for _, addr := range addrs {
		ip := ipv4Of(addr)
		if ip != nil && ip.IsPrivate() {
			ips = append(ips, ip)
		}
	}
	return ips
}

func ipv4Of(addr net.Addr) net.IP {
	prefix, ok := addr.(*net.IPNet)
	if !ok {
		return nil
	}
	return prefix.IP.To4()
}

func rankAddress(name string, ip net.IP) int {
	rank := 0
	if !isVirtual(name) {
		rank += 2
	}
	if ip[0] != 172 {
		rank++
	}
	return rank
}

func isVirtual(name string) bool {
	for _, prefix := range virtualInterface {
		if strings.HasPrefix(name, prefix) {
			return true
		}
	}
	return false
}

func networkOf(ip net.IP) (string, error) {
	interfaces, err := net.Interfaces()
	if err != nil {
		return "", fmt.Errorf("list network interfaces: %w", err)
	}
	for i := range interfaces {
		addrs, err := interfaces[i].Addrs()
		if err != nil {
			continue
		}
		for _, addr := range addrs {
			prefix, ok := addr.(*net.IPNet)
			if ok && prefix.Contains(ip) {
				return (&net.IPNet{IP: prefix.IP.Mask(prefix.Mask), Mask: prefix.Mask}).String(), nil
			}
		}
	}
	return "", nil
}

func onNetwork(network string, ip net.IP) bool {
	_, prefix, err := net.ParseCIDR(network)
	return err == nil && ip != nil && prefix.Contains(ip)
}
