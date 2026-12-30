package main

import (
	"context"
	"fmt"
	"net"
	"net/netip"
	"os"
	"path/filepath"
	"strconv"
	"testing"
	"time"
)

func TestPrivateQEMUPeer(t *testing.T) {
	t.Parallel()
	directory, err := os.MkdirTemp(".", ".peer-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.Remove(directory)
	listener, err := net.ListenUnix("unix", &net.UnixAddr{
		Name: filepath.Join(directory, "link"),
		Net:  "unix",
	})
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	client, err := net.Dial("unix", listener.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()
	connection, err := listener.AcceptUnix()
	if err != nil {
		t.Fatal(err)
	}
	defer connection.Close()
	if validPeer(connection, os.Getppid()) {
		t.Fatal("connection from a different process was accepted as parent")
	}
	if !validPeer(connection, os.Getpid()) {
		t.Fatal("exact Unix peer failed credential check")
	}
}

func TestMacDestinationFloor(t *testing.T) {
	t.Parallel()
	local := []net.Addr{
		&net.IPNet{IP: net.ParseIP("192.168.0.22"), Mask: net.CIDRMask(24, 32)},
		&net.IPAddr{IP: net.ParseIP("fd00::22"), Zone: "utun0"},
	}
	blocked := []string{
		"0.1.2.3", "127.0.0.1", "169.254.169.254", "100.100.100.200", "224.0.0.1",
		"192.168.0.22", "::1", "::ffff:192.168.0.23", "64:ff9b::7f00:1",
		"fe80::1", "ff02::1", "fd00:ec2::254", "fd20:ce::254", "fd00::22",
	}
	for _, ip := range blocked {
		if permittedAddress(netip.MustParseAddr(ip), local) {
			t.Errorf("admitted disallowed destination %s", ip)
		}
	}
	for _, ip := range []string{"192.168.0.23", "fd00::23", "203.0.113.1", "2001:db8:2::1"} {
		if !permittedAddress(netip.MustParseAddr(ip), local) {
			t.Errorf("refused ordinary destination %s", ip)
		}
	}
}

// The Mac's own unprivileged echo, to a destination named in OPENBOT_QEMU_CARRIER_PING.
func TestSystemPingLive(t *testing.T) {
	target, ok := os.LookupEnv("OPENBOT_QEMU_CARRIER_PING")
	if !ok {
		t.Skip("requires a reachable echo destination")
	}
	ctx, cancel := context.WithTimeout(context.Background(), echoTimeout)
	defer cancel()
	data := []byte("openbot-echo")
	reply, err := systemPing(ctx, netip.MustParseAddr(target), data)
	if err != nil || string(reply) != string(data) {
		t.Fatalf("echo to %s: %q, %v", target, reply, err)
	}
}

func TestCarrierFixture(t *testing.T) {
	good, ok := os.LookupEnv("OPENBOT_QEMU_CARRIER_GOOD")
	if !ok {
		t.Skip("requires isolated real QEMU fixture")
	}
	bad := os.Getenv("OPENBOT_QEMU_CARRIER_BAD")
	for _, port := range []string{good, bad} {
		number, err := strconv.ParseUint(port, 10, 16)
		if err != nil || number == 0 {
			t.Fatal("invalid owned fixture listener port")
		}
	}
	fixture := map[netip.AddrPort]string{
		netip.MustParseAddrPort("198.51.100.21:18080"):    bad,
		netip.MustParseAddrPort("198.51.100.22:18080"):    good,
		netip.MustParseAddrPort("[2001:db8:2::21]:18080"): bad,
		netip.MustParseAddrPort("[2001:db8:2::22]:18080"): good,
	}
	dial := func(ctx context.Context, target netip.AddrPort) (net.Conn, error) {
		port, allowed := fixture[target]
		if !allowed {
			return nil, fmt.Errorf("outside the owned fixture")
		}
		fmt.Fprintln(os.Stderr, "DIAL", target)
		dialer := net.Dialer{Timeout: 2 * time.Second}
		upstream, err := dialer.DialContext(ctx, "tcp4", net.JoinHostPort("127.0.0.1", port))
		if err != nil {
			fmt.Fprintln(os.Stderr, "REFUSE", target)
		} else {
			fmt.Fprintln(os.Stderr, "ACCEPT", target)
			if os.Getenv("OPENBOT_QEMU_CARRIER_CANCEL") == "during-dial" {
				fmt.Fprintln(os.Stderr, "OWNED_DIAL_COMPLETE_WAITING_FOR_CONTROL_EOF")
				<-ctx.Done()
				time.Sleep(250 * time.Millisecond)
				fmt.Fprintln(os.Stderr, "OWNED_DIAL_RETURNED_AFTER_CONTROL_EOF")
			}
		}
		return upstream, err
	}
	if err := launch(context.Background(), os.Stdin, os.Stdout, dial, nil); err != nil {
		t.Fatal(err)
	}
}
