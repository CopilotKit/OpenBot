package main

import (
	"context"
	"fmt"
	"net"
	"net/netip"
	"path/filepath"
	"sync"
	"sync/atomic"
	"time"
)

type dialDestination func(context.Context, netip.AddrPort) (net.Conn, error)

var forbidden = []netip.Prefix{
	netip.MustParsePrefix("0.0.0.0/8"),
	// Tailscale's service address and its IPv6 DNS address, answered by the Tailscale program on
	// the person's own computer (DNS, a web page, Taildrive).
	netip.MustParsePrefix("100.100.100.100/32"),
	netip.MustParsePrefix("fd7a:115c:a1e0::53/128"),
	netip.MustParsePrefix("100.100.100.200/32"),
	// Azure's host agent (WireServer), a metadata-type service when the desktop is an Azure VM.
	netip.MustParsePrefix("168.63.129.16/32"),
	netip.MustParsePrefix("::/96"),
	netip.MustParsePrefix("64:ff9b::/96"),
	netip.MustParsePrefix("64:ff9b:1::/48"),
	netip.MustParsePrefix("fd00:ec2::/32"),
	netip.MustParsePrefix("fd20:ce::254/128"),
	// Oracle's old metadata address.
	netip.MustParsePrefix("192.0.0.192/32"),
	// 6to4 and Teredo, which carry an IPv4 address (a private or metadata one among them) inside.
	netip.MustParsePrefix("2002::/16"),
	netip.MustParsePrefix("2001::/32"),
	// The old site-local range.
	netip.MustParsePrefix("fec0::/10"),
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

// THIS MAC. The guest reaches the person's own services on this Mac through the name
// `host.docker.internal`, which the carrier's DNS answers with this address; the carrier
// relays a connection to it to the Mac. The address is in TEST-NET-2 (RFC 5737), which is
// never a real destination, and outside the guest's on-link 192.0.2.0/24, so the guest routes
// it through the gateway like any other address. Every other host, link-local and Mac-own
// address is not offered (below).
//
// OPENBOT'S OWN SERVICES ARE NOT OFFERED THERE (the server, the front, the engine, native
// Platform, the Recorder, every Bot's VM control and forwarded ports, Desktop's own listeners,
// PostgreSQL). The relay connects a port only when its listener is neither the launching
// Desktop nor one of its descendants, and its program does not lie in one of OpenBot's folders
// (its app, its data and runtime), whoever its parent is: so PostgreSQL started through pg_ctl
// and a server, VM or database from an earlier run are not offered either. It reads the live
// listener both before and after the connection is made, so a port opened after the VM started
// is handled the same way, and a listener it can't read is not offered.
//
// THE NAMED APP PORT. The OpenBot ports Desktop names (`ports`, one to four, fixed for the
// launch: the native front's app port) are offered, so the Bot's browser opens the app. Only
// through this address. Whatever in the guest sends, an OpenBot port Desktop did not name is
// not offered.
//
// The relay is off until Desktop names itself, its folders and its ports on `expect`; the guest
// starts either way.
var hostAliasV4 = netip.MustParseAddr("198.51.100.254")

const hostAliasName = "host.docker.internal."

var macLoopbackV4 = netip.MustParseAddr("127.0.0.1")

// What Desktop named on `expect`, set once. Nil keeps the relay off.
type hostRelay struct {
	owner   int
	folders []string
	ports   map[uint16]bool
}

var hostRelayOn atomic.Pointer[hostRelay]

// Ports refused through the name whoever listens and whatever Desktop names: SSH, and the
// guest's own DNS and engine ports.
var refusedHostPorts = map[uint16]bool{22: true, 53: true, 4100: true}

const maxNamedPorts = 4

// newHostRelay checks what Desktop named: its PID, at least one absolute folder, and one to four
// ports, none refused outright. Anything else keeps the relay off.
func newHostRelay(owner int, folders []string, ports []uint16) (*hostRelay, bool) {
	if owner < 2 || len(folders) == 0 || len(ports) == 0 || len(ports) > maxNamedPorts {
		return nil, false
	}
	for _, folder := range folders {
		if !filepath.IsAbs(folder) || filepath.Clean(folder) != folder || filepath.Dir(folder) == folder {
			return nil, false
		}
	}
	named := map[uint16]bool{}
	for _, port := range ports {
		if port == 0 || refusedHostPorts[port] {
			return nil, false
		}
		named[port] = true
	}
	return &hostRelay{owner: owner, folders: append([]string(nil), folders...), ports: named}, true
}

// The relay's own limit on open connections, named ports and the person's services together,
// so one Bot can't use up the front's connections and lock the person out of the app (and its
// Stop button). A slot is taken before the listener check and held until the connection closes;
// past the limit a connection is refused.
const maxHostConnections = 8

var hostConnections = make(chan struct{}, maxHostConnections)

// hostConnection gives its slot back when it closes, once.
type hostConnection struct {
	*net.TCPConn
	release sync.Once
}

func (connection *hostConnection) Close() error {
	err := connection.TCPConn.Close()
	connection.release.Do(func() { <-hostConnections })
	return err
}

func dialThisMac(ctx context.Context, port uint16) (net.Conn, error) {
	relay := hostRelayOn.Load()
	if relay == nil || port == 0 || refusedHostPorts[port] {
		return nil, fmt.Errorf("destination is unavailable to the guest")
	}
	select {
	case hostConnections <- struct{}{}:
	default:
		return nil, fmt.Errorf("destination is unavailable to the guest: too many connections to this computer")
	}
	upstream, err := dialThisMacHolding(ctx, relay, port)
	if err != nil {
		<-hostConnections
		return nil, err
	}
	return &hostConnection{TCPConn: upstream}, nil
}

func dialThisMacHolding(ctx context.Context, relay *hostRelay, port uint16) (*net.TCPConn, error) {
	check := func(connected bool) error {
		if relay.ports[port] {
			return nil
		}
		return refuseOpenBotListener(ctx, relay.owner, relay.folders, port, connected)
	}
	if err := check(false); err != nil {
		return nil, err
	}
	timeout := net.Dialer{Timeout: 2 * time.Second}
	dialed, err := timeout.DialContext(ctx, "tcp4", netip.AddrPortFrom(macLoopbackV4, port).String())
	if err != nil {
		return nil, err
	}
	upstream := dialed.(*net.TCPConn)
	// The listener may have changed between the check and the connection, and now one must be seen.
	if err := check(true); err != nil {
		_ = upstream.Close()
		return nil, err
	}
	return upstream, nil
}

func literalDial(ctx context.Context, target netip.AddrPort) (net.Conn, error) {
	if target.Addr() == hostAliasV4 {
		// Desktop's own relays first: a listed port goes to its own loopback port alone.
		if relays, route, ok := tokenRelayRouteFor(target.Port()); ok {
			return dialTokenRelay(ctx, relays, route)
		}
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
