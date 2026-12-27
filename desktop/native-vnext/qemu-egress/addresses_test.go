package main

import (
	"net"
	"net/netip"
	"testing"
)

// Tailscale's service addresses and Azure's host agent address are answered on or for this
// computer, so the guest never reaches them, in any form it can write them. Ordinary LAN and
// internet destinations are unchanged.
func TestServiceAddressesOfTheHostAreRefused(t *testing.T) {
	t.Parallel()
	local := []net.Addr{&net.IPNet{IP: net.ParseIP("192.168.0.22"), Mask: net.CIDRMask(24, 32)}}
	for _, ip := range []string{
		"100.100.100.100", "::ffff:100.100.100.100", "::ffff:6464:6464",
		"fd7a:115c:a1e0::53",
		"168.63.129.16", "::ffff:168.63.129.16", "::ffff:a83f:8110",
	} {
		if permittedAddress(netip.MustParseAddr(ip), local) {
			t.Errorf("admitted the host service address %s", ip)
		}
	}
	for _, ip := range []string{"100.100.100.99", "100.100.100.101", "168.63.129.15", "168.63.129.17",
		"fd7a:115c:a1e0::54", "192.168.0.23", "10.0.0.5", "203.0.113.1"} {
		if !permittedAddress(netip.MustParseAddr(ip), local) {
			t.Errorf("refused the ordinary destination %s", ip)
		}
	}
}
