package main

import (
	"context"
	"io"
	"net"
	"net/netip"
	"os"
	"sync"
	"testing"
	"time"

	"gvisor.dev/gvisor/pkg/tcpip"
	"gvisor.dev/gvisor/pkg/tcpip/adapters/gonet"
	"gvisor.dev/gvisor/pkg/tcpip/network/ipv4"
)

// Each relay has its own pool of 32, apart from the guest's 64 shared slots, so idle connections
// from a Bot's shell, to the Recorder's relay or the internet, leave the engine's relay (3001) room.

// guestConnect opens a TCP connection from the guest's own stack, as its shell does.
func guestConnect(guest *guestSide, address netip.Addr, port uint16) (net.Conn, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	return gonet.DialContextTCP(ctx, guest.stack, tcpip.FullAddress{NIC: 1, Addr: tcpipAddress(address), Port: port}, ipv4.ProtocolNumber)
}

// A service somewhere on the internet that takes connections and holds them, saying nothing.
func holdIdle(t *testing.T) string {
	t.Helper()
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	var mu sync.Mutex
	var held []net.Conn
	t.Cleanup(func() {
		_ = listener.Close()
		mu.Lock()
		defer mu.Unlock()
		for _, connection := range held {
			_ = connection.Close()
		}
	})
	go func() {
		for {
			connection, err := listener.Accept()
			if err != nil {
				return
			}
			mu.Lock()
			held = append(held, connection)
			mu.Unlock()
		}
	}()
	return listener.Addr().String()
}

// The guest's internet goes to `elsewhere`; the alias goes through the carrier's real relays.
func internetAt(elsewhere string) dialDestination {
	return func(ctx context.Context, target netip.AddrPort) (net.Conn, error) {
		if target.Addr() == hostAliasV4 {
			return literalDial(ctx, target)
		}
		var dialer net.Dialer
		return dialer.DialContext(ctx, "tcp4", elsewhere)
	}
}

var somewhereOnTheInternet = netip.MustParseAddr("203.0.113.9")

// The shell holds idle connections to the Recorder's relay up to its limit, and to the internet until
// the carrier refuses one. The engine's relay still answers: it has its own pool, outside the guest's.
func TestIdleShellConnectionsLeaveTheEngineRelayItsOwnPool(t *testing.T) {
	recorder := listenAsDesktop(t, "the Recorder", nil)
	engine := listenAsDesktop(t, "the engine", nil)
	turnOnTokenRelays(t, os.Getpid(),
		tokenRelayRoute{Port: 17648, Target: recorder.port, Token: testToken},
		tokenRelayRoute{Port: 3001, Target: engine.port, Token: testToken})
	guest := startGuest(t, upstreams{dial: internetAt(holdIdle(t))})
	var mu sync.Mutex
	var open []net.Conn
	t.Cleanup(func() {
		mu.Lock()
		defer mu.Unlock()
		for _, connection := range open {
			_ = connection.Close()
		}
	})

	var wait sync.WaitGroup
	failures := make(chan error, maxRelayConnections)
	for range maxRelayConnections {
		wait.Add(1)
		go func() {
			defer wait.Done()
			connection, err := guestConnect(guest, thisMac, 17648)
			if err != nil {
				failures <- err
				return
			}
			mu.Lock()
			open = append(open, connection)
			mu.Unlock()
		}()
	}
	wait.Wait()
	close(failures)
	for err := range failures {
		t.Fatalf("an idle connection to the Recorder's relay within its limit was refused: %v", err)
	}
	if connection, err := guestConnect(guest, thisMac, 17648); err == nil {
		_ = connection.Close()
		t.Fatal("the Recorder's relay took a connection past its limit")
	}

	shell := 0
	for shell <= maxSessions {
		connection, err := guestConnect(guest, somewhereOnTheInternet, 80)
		if err != nil {
			break
		}
		mu.Lock()
		open = append(open, connection)
		mu.Unlock()
		shell++
	}
	if shell > maxSessions {
		t.Fatalf("the guest held %d idle connections to the internet; its pool has no limit", shell)
	}

	connection, err := guestConnect(guest, thisMac, 3001)
	if err != nil {
		t.Fatalf("the engine's relay was refused while the shell held %d idle Recorder and %d idle internet connections: %v",
			maxRelayConnections, shell, err)
	}
	defer connection.Close()
	if _, err := connection.Write([]byte("guest")); err != nil {
		t.Fatal(err)
	}
	_ = connection.SetReadDeadline(time.Now().Add(10 * time.Second))
	said, _ := io.ReadAll(connection)
	if string(said) != "the engine" {
		t.Fatalf("the engine's relay answered %q", said)
	}
	if got := engine.said(); len(got) != 1 || got[0] != testToken+"\nguest" {
		t.Fatalf("the engine's listener read %q", got)
	}
}

// The shell keeps the guest's every shared slot in a dial that never ends, to addresses that never
// answer. A connection to the engine's relay still goes through at once: the carrier's handshakes in
// flight leave room for every relay connection beside the shared ones.
func TestHangingDialsLeaveTheEngineRelayRoomToConnect(t *testing.T) {
	engine := listenAsDesktop(t, "the engine", nil)
	turnOnTokenRelays(t, os.Getpid(), tokenRelayRoute{Port: 3001, Target: engine.port, Token: testToken})
	hanging := make(chan struct{}, maxSessions)
	dial := func(ctx context.Context, target netip.AddrPort) (net.Conn, error) {
		if target.Addr() == hostAliasV4 {
			return literalDial(ctx, target)
		}
		hanging <- struct{}{}
		<-ctx.Done()
		return nil, ctx.Err()
	}
	guest := startGuest(t, upstreams{dial: dial})
	shell, stop := context.WithCancel(context.Background())
	t.Cleanup(stop)
	for index := range maxSessions {
		dead := netip.AddrFrom4([4]byte{203, 0, 113, byte(10 + index)})
		go func() {
			connection, err := gonet.DialContextTCP(shell, guest.stack, tcpip.FullAddress{NIC: 1, Addr: tcpipAddress(dead), Port: 80}, ipv4.ProtocolNumber)
			if err == nil {
				_ = connection.Close()
			}
		}()
	}
	for count := range maxSessions {
		select {
		case <-hanging:
		case <-time.After(20 * time.Second):
			t.Fatalf("only %d of the shell's dials reached the carrier", count)
		}
	}
	started := time.Now()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	connection, err := gonet.DialContextTCP(ctx, guest.stack, tcpip.FullAddress{NIC: 1, Addr: tcpipAddress(thisMac), Port: 3001}, ipv4.ProtocolNumber)
	if err != nil {
		t.Fatalf("the engine's relay did not connect while the shell held %d hanging dials: %v after %v", maxSessions, err, time.Since(started))
	}
	defer connection.Close()
	if _, err := connection.Write([]byte("guest")); err != nil {
		t.Fatal(err)
	}
	_ = connection.SetReadDeadline(time.Now().Add(10 * time.Second))
	said, _ := io.ReadAll(connection)
	if string(said) != "the engine" {
		t.Fatalf("the engine's relay answered %q", said)
	}
}

// A service that answers "bye", ends its side, and goes on reading, as a half-closed peer does,
// until the other side ends too; then `ended` closes, holding everything it read.
type halfCloser struct {
	port  uint16
	ended chan struct{}
	mu    sync.Mutex
	read  []byte
}

func halfClosingService(t *testing.T) *halfCloser {
	t.Helper()
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = listener.Close() })
	service := &halfCloser{port: uint16(listener.Addr().(*net.TCPAddr).Port), ended: make(chan struct{})}
	go func() {
		connection, err := listener.Accept()
		if err != nil {
			return
		}
		defer connection.Close()
		_, _ = connection.Write([]byte("bye"))
		_ = connection.(*net.TCPConn).CloseWrite()
		chunk := make([]byte, 512)
		for {
			size, err := connection.Read(chunk)
			service.mu.Lock()
			service.read = append(service.read, chunk[:size]...)
			service.mu.Unlock()
			if err != nil {
				break
			}
		}
		close(service.ended)
	}()
	return service
}

func (service *halfCloser) received() string {
	service.mu.Lock()
	defer service.mu.Unlock()
	return string(service.read)
}

func readBye(t *testing.T, connection net.Conn) {
	t.Helper()
	_ = connection.SetReadDeadline(time.Now().Add(5 * time.Second))
	said, err := io.ReadAll(connection)
	if err != nil || string(said) != "bye" {
		t.Fatalf("the guest read %q, %v", said, err)
	}
}

// An ordinary connection: the upstream ends its side and goes on reading, and the
// guest's data still reaches it long after, until the guest ends its own side.
func TestAnOrdinaryConnectionKeepsCarryingTheGuestsDataAfterTheUpstreamHalfCloses(t *testing.T) {
	service := halfClosingService(t)
	guest := startGuest(t, upstreams{dial: internetAt(netip.AddrPortFrom(macLoopbackV4, service.port).String())})
	connection, err := guestConnect(guest, somewhereOnTheInternet, 80)
	if err != nil {
		t.Fatal(err)
	}
	defer connection.Close()
	readBye(t, connection)
	// Past any grace a relay connection gets.
	time.Sleep(3 * time.Second)
	if _, err := connection.Write([]byte("still here")); err != nil {
		t.Fatalf("the guest's side was closed after the upstream half-closed: %v", err)
	}
	if err := connection.(*gonet.TCPConn).CloseWrite(); err != nil {
		t.Fatal(err)
	}
	select {
	case <-service.ended:
	case <-time.After(5 * time.Second):
		t.Fatal("the guest's end never reached the upstream")
	}
	if got := service.received(); got != "still here" {
		t.Fatalf("the upstream read %q after it half-closed", got)
	}
}

// A relay connection: Desktop answers and ends its side; the guest's shell never ends its own. The
// carrier closes both within a bounded time, so the connection gives its relay slot back.
func TestTheGuestSideOfARelayClosesSoonAfterDesktopEnds(t *testing.T) {
	service := halfClosingService(t)
	turnOnTokenRelays(t, os.Getpid(), tokenRelayRoute{Port: 17648, Target: service.port, Token: testToken})
	guest := startGuest(t, upstreams{dial: literalDial})
	connection, err := guestConnect(guest, thisMac, 17648)
	if err != nil {
		t.Fatal(err)
	}
	defer connection.Close()
	readBye(t, connection)
	ended := service.ended
	// The carrier's grace after the upstream ends is two seconds; allow three more.
	bound := 5 * time.Second
	select {
	case <-ended:
	case <-time.After(bound):
		t.Fatalf("the carrier held the connection open %v after the upstream ended", bound)
	}
	deadline := time.Now().Add(3 * time.Second)
	for {
		_ = connection.SetWriteDeadline(time.Now().Add(time.Second))
		if _, err := connection.Write([]byte("x")); err != nil {
			return
		}
		if time.Now().After(deadline) {
			t.Fatal("the guest's side is still open after the carrier closed the upstream")
		}
		time.Sleep(50 * time.Millisecond)
	}
}
