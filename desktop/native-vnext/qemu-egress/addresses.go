package main

import (
	"context"
	"fmt"
	"net"
	"net/netip"
	"sync/atomic"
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

// THIS MAC, AS REGULAR'S COMPUTER REACHES IT. Regular's Computer container has
// `host.docker.internal` (docker-compose.yml `extra_hosts: host-gateway`), and Docker and
// Podman relay it to the Mac's own loopback, so a Bot can open a service the person runs on
// this Mac. The guest gets the same name (answered by the carrier's DNS) at this address,
// and the carrier relays it to the Mac's loopback. The address is in TEST-NET-2
// (RFC 5737), which is never a real destination, and outside the guest's on-link
// 192.0.2.0/24, so the guest routes it through the gateway like any other address.
// Every other loopback, link-local and Mac-own address stays refused below.
//
// NOT OPENBOT'S OWN PORTS. OpenBot's own services on this Mac (the server, the front, the
// engine, native Platform, the Recorder, every Bot's VM control and forwarded ports, Desktop's
// own listeners) see a relayed call as coming from 127.0.0.1, the same as the person's own
// Desktop. So the relay refuses any port whose listener is the launching Desktop or one of its
// descendants, checked against the live listener both before and after the connection is
// made, so a port opened after the VM started is refused too. The relay is off until Desktop
// names itself in the control channel (`owner`), and off on any error reading the listeners.
var hostAliasV4 = netip.MustParseAddr("198.51.100.254")

const hostAliasName = "host.docker.internal."

var macLoopbackV4 = netip.MustParseAddr("127.0.0.1")

// The launching Desktop's PID, set once from the control channel; 0 keeps the relay off.
var relayOwner atomic.Int64

// Ports refused through the name whoever listens: SSH.
var refusedHostPorts = map[uint16]bool{22: true}

func dialThisMac(ctx context.Context, port uint16) (net.Conn, error) {
	owner := int(relayOwner.Load())
	if owner < 2 || port == 0 || refusedHostPorts[port] {
		return nil, fmt.Errorf("destination is unavailable to the guest")
	}
	if err := refuseOpenBotListener(ctx, owner, port); err != nil {
		return nil, err
	}
	timeout := net.Dialer{Timeout: 2 * time.Second}
	upstream, err := timeout.DialContext(ctx, "tcp4", netip.AddrPortFrom(macLoopbackV4, port).String())
	if err != nil {
		return nil, err
	}
	// The listener may have changed between the check and the connection.
	if err := refuseOpenBotListener(ctx, owner, port); err != nil {
		_ = upstream.Close()
		return nil, err
	}
	return upstream, nil
}

func literalDial(ctx context.Context, target netip.AddrPort) (net.Conn, error) {
	if target.Addr() == hostAliasV4 {
		return dialThisMac(ctx, target.Port())
	}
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
