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

// 6to4 and Teredo carry an IPv4 address inside, which can be a private or metadata one where the
// network still routes them; the rest of AWS's local range, Oracle's old metadata address and the
// old site-local range are reachable only from inside, so none is a destination a guest needs.
func TestTunnelsAndCloudLocalRangesAreRefused(t *testing.T) {
	t.Parallel()
	for _, ip := range []string{
		"2002:a9fe:a9fe::1", "2001:0:4136:e378:8000:63bf:3fff:fdd2",
		"fd00:ec2::1", "fd00:ec2:ffff::23",
		"192.0.0.192",
		"fec0::1", "feff:ffff::1",
	} {
		if permittedAddress(netip.MustParseAddr(ip), nil) {
			t.Errorf("admitted %s", ip)
		}
	}
	for _, ip := range []string{"2001:db8::1", "2003::1", "2600:1f18::1", "192.0.0.193"} {
		if !permittedAddress(netip.MustParseAddr(ip), nil) {
			t.Errorf("refused the ordinary destination %s", ip)
		}
	}
}
