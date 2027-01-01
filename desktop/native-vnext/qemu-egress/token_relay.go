package main

import (
	"context"
	"fmt"
	"net"
	"net/netip"
	"sync"
	"sync/atomic"
	"time"
)

// DESKTOP'S OWN GUEST RELAYS, ON WINDOWS. Windows QEMU can't run a guestfwd `cmd:` (libslirp hands
// the helper a Winsock socket where GLib's spawn helper wants a C runtime descriptor), so the guest's
// Recorder (17648) and the picked engine's relay (3001) reach Desktop through this carrier instead:
// the guest connects to the alias at a fixed port, and the carrier connects to the one loopback port
// Desktop named for it, random per start.
//
// - Each listed guest port goes to exactly its own loopback port, never to the person's services.
// - The carrier sends that relay's per-start token, and a newline, before the guest's first byte, so
//   the guest never holds it; Desktop's listener checks it and forwards nothing without it.
// - Every listener on the loopback port must be the launching Desktop's own process: a port taken by
//   anyone else is refused, and the token never leaves.
// - Each relay has its own pool, apart from the other relay's, the person's services and the guest's
//   shared TCP pool (transport.go), so a Bot's shell holding idle connections to the Recorder or the
//   internet never takes the engine relay's slots. The carrier's session limit (transport.go) gives
//   a relay connection no shared slot: it counts only against its own relay's pool. Each connection
//   is its own flow, so a slow one holds only its own slot.
//
// Desktop names them on `expect` (`relays`); the carrier says RELAYS before LINKED once it took
// them, so a Desktop that asked for them and never reads the line fails its Start.

type tokenRelayRoute struct {
	Port   uint16 `json:"port"`
	Target uint16 `json:"target"`
	Token  string `json:"token"`
}

type tokenRelays struct {
	owner  int
	routes map[uint16]tokenRelayRoute
	// Each guest port's own pool of open connections.
	pools map[uint16]chan struct{}
}

var tokenRelaysOn atomic.Pointer[tokenRelays]

const (
	maxTokenRelays = 4
	tokenLength    = 64
	// Open connections per relay, each relay apart.
	maxRelayConnections  = 32
	relayAcknowledgement = "RELAYS"
)

// newTokenRelays checks what Desktop named: its own PID, one to four routes, each a distinct guest
// port that is not refused outright, a loopback port, and a 64-digit lowercase hex token.
func newTokenRelays(owner int, routes []tokenRelayRoute) (*tokenRelays, error) {
	if owner < 2 || len(routes) == 0 || len(routes) > maxTokenRelays {
		return nil, fmt.Errorf("invalid guest relays")
	}
	named := map[uint16]tokenRelayRoute{}
	pools := map[uint16]chan struct{}{}
	for _, route := range routes {
		if route.Port == 0 || route.Target == 0 || refusedHostPorts[route.Port] || !validToken(route.Token) {
			return nil, fmt.Errorf("invalid guest relays")
		}
		if _, twice := named[route.Port]; twice {
			return nil, fmt.Errorf("invalid guest relays")
		}
		named[route.Port] = route
		pools[route.Port] = make(chan struct{}, maxRelayConnections)
	}
	return &tokenRelays{owner: owner, routes: named, pools: pools}, nil
}

func validToken(token string) bool {
	if len(token) != tokenLength {
		return false
	}
	for _, character := range []byte(token) {
		if !(character >= '0' && character <= '9' || character >= 'a' && character <= 'f') {
			return false
		}
	}
	return true
}

// tokenRelayRouteFor: the route for a guest connection to the alias at `port`, if Desktop named one.
func tokenRelayRouteFor(port uint16) (*tokenRelays, tokenRelayRoute, bool) {
	relays := tokenRelaysOn.Load()
	if relays == nil {
		return nil, tokenRelayRoute{}, false
	}
	route, ok := relays.routes[port]
	return relays, route, ok
}

// relayConnection gives its slot back to its relay's pool when it closes, once.
type relayConnection struct {
	*net.TCPConn
	pool    chan struct{}
	release sync.Once
}

func (connection *relayConnection) Close() error {
	err := connection.TCPConn.Close()
	connection.release.Do(func() { <-connection.pool })
	return err
}

func dialTokenRelay(ctx context.Context, relays *tokenRelays, route tokenRelayRoute) (net.Conn, error) {
	pool := relays.pools[route.Port]
	select {
	case pool <- struct{}{}:
	default:
		return nil, fmt.Errorf("destination is unavailable to the guest: too many relay connections")
	}
	upstream, err := dialTokenRelayHolding(ctx, relays, route)
	if err != nil {
		<-pool
		return nil, err
	}
	return &relayConnection{TCPConn: upstream, pool: pool}, nil
}

func dialTokenRelayHolding(ctx context.Context, relays *tokenRelays, route tokenRelayRoute) (*net.TCPConn, error) {
	timeout := net.Dialer{Timeout: 2 * time.Second}
	dialed, err := timeout.DialContext(ctx, "tcp4", netip.AddrPortFrom(macLoopbackV4, route.Target).String())
	if err != nil {
		return nil, err
	}
	upstream := dialed.(*net.TCPConn)
	if err := desktopListens(ctx, relays.owner, route.Target); err != nil {
		_ = upstream.Close()
		return nil, err
	}
	_ = upstream.SetWriteDeadline(time.Now().Add(2 * time.Second))
	if _, err := upstream.Write([]byte(route.Token + "\n")); err != nil {
		_ = upstream.Close()
		return nil, err
	}
	_ = upstream.SetWriteDeadline(time.Time{})
	return upstream, nil
}

// desktopListens: somebody listens on `port`, and every listener there is the launching Desktop.
func desktopListens(ctx context.Context, owner int, port uint16) error {
	listeners, err := portListeners(ctx, port)
	if err != nil {
		return fmt.Errorf("destination is unavailable to the guest: %w", err)
	}
	if len(listeners) == 0 {
		return fmt.Errorf("destination is unavailable to the guest: its listener can't be read")
	}
	for _, pid := range listeners {
		if pid != owner {
			return fmt.Errorf("destination is unavailable to the guest: the relay's port is not Desktop's")
		}
	}
	return nil
}
