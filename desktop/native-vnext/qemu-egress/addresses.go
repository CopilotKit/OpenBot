package main

import (
	"context"
	"fmt"
	"net"
	"net/netip"
	"time"
)

type dialDestination func(context.Context, netip.AddrPort) (net.Conn, error)

var forbidden = []netip.Prefix{
	netip.MustParsePrefix("0.0.0.0/8"),
	netip.MustParsePrefix("100.100.100.200/32"),
	netip.MustParsePrefix("::/96"),
	netip.MustParsePrefix("64:ff9b::/96"),
	netip.MustParsePrefix("64:ff9b:1::/48"),
	netip.MustParsePrefix("fd00:ec2::254/128"),
	netip.MustParsePrefix("fd20:ce::254/128"),
}

func permittedAddress(ip netip.Addr, local []net.Addr) bool {
	if !ip.IsValid() || ip.Is4In6() || ip.Zone() != "" || !ip.IsGlobalUnicast() {
		return false
	}
	for _, prefix := range forbidden {
		if prefix.Contains(ip) {
			return false
		}
	}
	for _, address := range local {
		var localIP net.IP
		switch candidate := address.(type) {
		case *net.IPNet:
			localIP = candidate.IP
			if networkEdge(ip, candidate) {
				return false
			}
		case *net.IPAddr:
			localIP = candidate.IP
		}
		onMac, valid := netip.AddrFromSlice(localIP)
		if !valid {
			// An unexpected host address representation must not weaken the local floor.
			return false
		}
		if onMac.Unmap() == ip {
			return false
		}
	}
	return true
}

// The all-zeros and all-ones address of one of this computer's IPv4 networks of /30 or shorter:
// a broadcast there would reach this computer's own listeners and every machine on that network.
func networkEdge(ip netip.Addr, network *net.IPNet) bool {
	ones, bits := network.Mask.Size()
	base, valid := netip.AddrFromSlice(network.IP)
	if !valid || !ip.Is4() || !base.Unmap().Is4() || bits != 32 || ones == 0 || ones > 30 {
		return false
	}
	prefix := netip.PrefixFrom(base.Unmap(), ones).Masked()
	if !prefix.Contains(ip) {
		return false
	}
	address := ip.As4()
	host := uint32(address[0])<<24 | uint32(address[1])<<16 | uint32(address[2])<<8 | uint32(address[3])
	hostMask := uint32(1)<<(32-ones) - 1
	return host&hostMask == 0 || host&hostMask == hostMask
}

func literalDial(ctx context.Context, target netip.AddrPort) (net.Conn, error) {
	local, err := net.InterfaceAddrs()
	if err != nil {
		return nil, fmt.Errorf("read Mac interface addresses: %w", err)
	}
	if target.Port() == 0 || !permittedAddress(target.Addr(), local) {
		return nil, fmt.Errorf("destination is unavailable to the guest")
	}
	timeout := net.Dialer{Timeout: 2 * time.Second}
	// Keep the same address family and literal chosen by stock Computer.
	if target.Addr().Is4() {
		return timeout.DialContext(ctx, "tcp4", target.String())
	}
	return timeout.DialContext(ctx, "tcp6", target.String())
}

// A Bot's UDP, as its shell sends it in Regular's computer container: the same floor as TCP.
func literalDialUDP(ctx context.Context, target netip.AddrPort) (net.Conn, error) {
	if err := floor(target.Addr()); err != nil || target.Port() == 0 {
		return nil, fmt.Errorf("destination is unavailable to the guest")
	}
	var dialer net.Dialer
	if target.Addr().Is4() {
		return dialer.DialContext(ctx, "udp4", target.String())
	}
	return dialer.DialContext(ctx, "udp6", target.String())
}

// The floor every guest destination meets, read against this computer's addresses now.
func floor(ip netip.Addr) error {
	local, err := net.InterfaceAddrs()
	if err != nil {
		return fmt.Errorf("read Mac interface addresses: %w", err)
	}
	if !permittedAddress(ip, local) {
		return fmt.Errorf("destination is unavailable to the guest")
	}
	return nil
}
