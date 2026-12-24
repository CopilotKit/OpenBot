package main

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/netip"
	"os"
	"strings"
	"sync"
	"testing"
	"time"
)

// The guest's Recorder and engine relays reach Desktop through the carrier (token_relay.go): these
// tests show each listed port reaches only Desktop's own listener, with its token first, and that
// the relays and the person's services have separate pools.

const testToken = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"

// Desktop's relay listener: every connection's first line, and what follows it.
type relayListener struct {
	port     uint16
	mu       sync.Mutex
	received []string
}

func listenAsDesktop(t *testing.T, answer string, hold <-chan struct{}) *relayListener {
	t.Helper()
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = listener.Close() })
	relay := &relayListener{port: uint16(listener.Addr().(*net.TCPAddr).Port)}
	first := true
	go func() {
		for {
			connection, err := listener.Accept()
			if err != nil {
				return
			}
			slow := first && hold != nil
			first = false
			go func() {
				defer connection.Close()
				if slow {
					<-hold
					return
				}
				reader := bufio.NewReader(connection)
				line, _ := reader.ReadString('\n')
				rest := make([]byte, 5)
				_, _ = io.ReadFull(reader, rest)
				relay.mu.Lock()
				relay.received = append(relay.received, line+string(rest))
				relay.mu.Unlock()
				_, _ = connection.Write([]byte(answer))
			}()
		}
	}()
	return relay
}

func (relay *relayListener) said() []string {
	relay.mu.Lock()
	defer relay.mu.Unlock()
	return append([]string(nil), relay.received...)
}

func turnOnTokenRelays(t *testing.T, owner int, routes ...tokenRelayRoute) {
	t.Helper()
	relays, err := newTokenRelays(owner, routes)
	if err != nil {
		t.Fatalf("the relays refused a valid setting: %v", err)
	}
	tokenRelaysOn.Store(relays)
	t.Cleanup(func() { tokenRelaysOn.Store(nil) })
}

// The guest's connection to the alias at a listed port reaches only Desktop's own loopback port for
// it, never the person's service on the same port number, and the token arrives before the guest's
// first byte.
func TestAListedPortReachesItsOwnLoopbackPortWithTheTokenFirst(t *testing.T) {
	persons := listenHere(t, "the person's service")
	desktop := listenAsDesktop(t, "Desktop's relay", nil)
	turnOnRelay(t, otherProcess(t), openBotFolder(t), 1)
	turnOnTokenRelays(t, os.Getpid(), tokenRelayRoute{Port: persons, Target: desktop.port, Token: testToken})
	upstream, err := literalDial(context.Background(), netip.AddrPortFrom(thisMac, persons))
	if err != nil {
		t.Fatalf("the listed port is unreachable: %v", err)
	}
	defer upstream.Close()
	if _, err := upstream.Write([]byte("guest")); err != nil {
		t.Fatal(err)
	}
	said, _ := io.ReadAll(upstream)
	if string(said) != "Desktop's relay" {
		t.Fatalf("the listed port reached %q", said)
	}
	if got := desktop.said(); len(got) != 1 || got[0] != testToken+"\nguest" {
		t.Fatalf("Desktop's listener read %q", got)
	}
}

// Nothing else of Desktop's answers on the alias: its relay's own loopback port, asked for directly,
// is refused (it is Desktop's), and with no relays named the listed port is the person's again.
func TestAnUnlistedPortOfDesktopsIsRefused(t *testing.T) {
	desktop := listenAsDesktop(t, "Desktop's relay", nil)
	turnOnRelay(t, os.Getpid(), openBotFolder(t), 1)
	turnOnTokenRelays(t, os.Getpid(), tokenRelayRoute{Port: 17648, Target: desktop.port, Token: testToken})
	if upstream, err := literalDial(context.Background(), netip.AddrPortFrom(thisMac, desktop.port)); err == nil {
		upstream.Close()
		t.Fatal("Desktop's relay port answers at the alias without its route")
	}
	if got := desktop.said(); len(got) != 0 {
		t.Fatalf("Desktop's listener was reached: %q", got)
	}
}

// A loopback port Desktop doesn't hold (its relay gone, and somebody else listening there) is
// refused, and the token never leaves.
func TestARelayPortSomebodyElseHoldsGetsNoToken(t *testing.T) {
	squatter := listenAsDesktop(t, "not Desktop", nil)
	turnOnTokenRelays(t, otherProcess(t), tokenRelayRoute{Port: 17648, Target: squatter.port, Token: testToken})
	if upstream, err := literalDial(context.Background(), netip.AddrPortFrom(thisMac, 17648)); err == nil {
		upstream.Close()
		t.Fatal("a relay port held by another process was relayed")
	}
	time.Sleep(200 * time.Millisecond)
	for _, said := range squatter.said() {
		if strings.Contains(said, testToken) {
			t.Fatal("the token reached a listener that is not Desktop's")
		}
	}
}

// The relays' pool is their own: 32 open relay connections refuse the 33rd but leave the person's
// services their eight, and eight open to the person's services leave the relays theirs.
func TestTheRelaysAndThePersonsServicesHaveSeparatePools(t *testing.T) {
	hold := make(chan struct{})
	t.Cleanup(func() { close(hold) })
	desktop := listenAsDesktop(t, "Desktop's relay", nil)
	persons := listenHere(t, "the person's service")
	turnOnRelay(t, otherProcess(t), openBotFolder(t), 1)
	turnOnTokenRelays(t, os.Getpid(), tokenRelayRoute{Port: 17648, Target: desktop.port, Token: testToken})
	var open []net.Conn
	t.Cleanup(func() {
		for _, connection := range open {
			_ = connection.Close()
		}
	})
	for range maxRelayConnections {
		upstream, err := literalDial(context.Background(), netip.AddrPortFrom(thisMac, 17648))
		if err != nil {
			t.Fatalf("relay connection %d: %v", len(open)+1, err)
		}
		open = append(open, upstream)
	}
	if upstream, err := literalDial(context.Background(), netip.AddrPortFrom(thisMac, 17648)); err == nil {
		upstream.Close()
		t.Fatal("a 33rd concurrent relay connection went through")
	}
	for range maxHostConnections {
		upstream, err := literalDial(context.Background(), netip.AddrPortFrom(thisMac, persons))
		if err != nil {
			t.Fatalf("the person's service is unreachable while the relays are full: %v", err)
		}
		open = append(open, upstream)
	}
	_ = open[0].Close()
	upstream, err := literalDial(context.Background(), netip.AddrPortFrom(thisMac, 17648))
	if err != nil {
		t.Fatalf("a closed relay connection did not free its slot while the person's eight are open: %v", err)
	}
	open[0] = upstream
}

// A relay connection Desktop is slow to answer holds only its own slot: the next one is answered at
// once.
func TestASlowRelayConnectionDoesNotHoldTheOthers(t *testing.T) {
	hold := make(chan struct{})
	t.Cleanup(func() { close(hold) })
	desktop := listenAsDesktop(t, "Desktop's relay", hold)
	turnOnTokenRelays(t, os.Getpid(), tokenRelayRoute{Port: 3001, Target: desktop.port, Token: testToken})
	slow, err := literalDial(context.Background(), netip.AddrPortFrom(thisMac, 3001))
	if err != nil {
		t.Fatal(err)
	}
	defer slow.Close()
	started := time.Now()
	quick, err := literalDial(context.Background(), netip.AddrPortFrom(thisMac, 3001))
	if err != nil {
		t.Fatal(err)
	}
	defer quick.Close()
	_, _ = quick.Write([]byte("guest"))
	said, _ := io.ReadAll(quick)
	if string(said) != "Desktop's relay" || time.Since(started) > 2*time.Second {
		t.Fatalf("the second connection read %q after %v", said, time.Since(started))
	}
}

func TestBadRelaySettingsAreRefused(t *testing.T) {
	good := tokenRelayRoute{Port: 17648, Target: 40000, Token: testToken}
	for name, routes := range map[string][]tokenRelayRoute{
		"none":            nil,
		"five":            {good, {Port: 1, Target: 1, Token: testToken}, {Port: 2, Target: 2, Token: testToken}, {Port: 3, Target: 3, Token: testToken}, {Port: 4, Target: 4, Token: testToken}},
		"a short token":   {{Port: 17648, Target: 40000, Token: "abc"}},
		"an upper token":  {{Port: 17648, Target: 40000, Token: strings.ToUpper(testToken)}},
		"no target":       {{Port: 17648, Token: testToken}},
		"the guest's DNS": {{Port: 53, Target: 40000, Token: testToken}},
		"a port twice":    {good, good},
	} {
		if _, err := newTokenRelays(os.Getpid(), routes); err == nil {
			t.Errorf("%s was taken", name)
		}
	}
	if _, err := newTokenRelays(1, []tokenRelayRoute{good}); err == nil {
		t.Error("an owner of 1 was taken")
	}
}

// Desktop asked for relays: the carrier says RELAYS before anything else once it took them, and
// stops (so the Start fails) when they are not valid or not from its own parent.
func TestTheCarrierAcknowledgesRelaysOrStops(t *testing.T) {
	t.Cleanup(func() { tokenRelaysOn.Store(nil); hostRelayOn.Store(nil) })
	run := func(message launcherControl) (string, error) {
		line, _ := json.Marshal(message)
		var out strings.Builder
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		expected := make(chan int, 1)
		err := readControl(ctx, strings.NewReader(string(line)+"\n"), expected, make(chan struct{}), make(chan struct{}), &out)
		return out.String(), err
	}
	good := []tokenRelayRoute{{Port: 17648, Target: 40000, Token: testToken}}
	said, err := run(launcherControl{Operation: "expect", PID: 4242, Owner: os.Getppid(), Relays: good})
	if err != nil || said != "RELAYS\n" {
		t.Fatalf("valid relays: said %q, %v", said, err)
	}
	if tokenRelaysOn.Load() == nil {
		t.Fatal("valid relays were not turned on")
	}
	tokenRelaysOn.Store(nil)
	for name, message := range map[string]launcherControl{
		"a bad token":     {Operation: "expect", PID: 4242, Owner: os.Getppid(), Relays: []tokenRelayRoute{{Port: 17648, Target: 40000, Token: "x"}}},
		"another owner":   {Operation: "expect", PID: 4242, Owner: os.Getpid(), Relays: good},
		"no owner at all": {Operation: "expect", PID: 4242, Relays: good},
	} {
		said, err := run(message)
		if err == nil || strings.Contains(said, "RELAYS") || tokenRelaysOn.Load() != nil {
			t.Errorf("%s: said %q, %v", name, said, err)
		}
	}
	// No relays asked for: nothing more is said, as before.
	said, err = run(launcherControl{Operation: "expect", PID: 4242})
	if err != nil || said != "" {
		t.Fatalf("no relays: said %q, %v", said, err)
	}
}

func init() {
	// The listed ports in these tests are fixed; make sure none of them is refused outright.
	for _, port := range []uint16{17648, 3001} {
		if refusedHostPorts[port] {
			panic(fmt.Sprintf("port %d is refused outright", port))
		}
	}
}
