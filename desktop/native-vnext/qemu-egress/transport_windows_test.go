package main

import (
	"net"
	"net/netip"
	"os"
	"strings"
	"testing"
)

func TestPrivateQEMUPeer(t *testing.T) {
	t.Parallel()
	listener, ready, err := openLink()
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	if !strings.HasPrefix(ready, "READY ") || len(ready) != len("READY 00000") {
		t.Fatalf("readiness line %q is not fixed width", ready)
	}
	client, err := net.Dial("tcp4", listener.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()
	connection, err := listener.Accept()
	if err != nil {
		t.Fatal(err)
	}
	defer connection.Close()
	if validPeer(connection, os.Getppid()) {
		t.Fatal("connection from a different process was accepted as the owned QEMU")
	}
	if !validPeer(connection, os.Getpid()) {
		t.Fatal("exact loopback peer failed the owner check")
	}
}

func TestWindowsDestinationFloor(t *testing.T) {
	t.Parallel()
	local, err := net.InterfaceAddrs()
	if err != nil {
		t.Fatal(err)
	}
	for _, ip := range []string{"127.0.0.1", "169.254.169.254", "0.1.2.3", "100.100.100.200", "::1", "fd00:ec2::254"} {
		if permittedAddress(netip.MustParseAddr(ip), local) {
			t.Errorf("admitted disallowed destination %s", ip)
		}
	}
	for _, address := range local {
		if network, ok := address.(*net.IPNet); ok {
			if host, valid := netip.AddrFromSlice(network.IP); valid && permittedAddress(host.Unmap(), local) {
				t.Errorf("admitted the host's own address %s", host)
			}
		}
	}
	if !permittedAddress(netip.MustParseAddr("203.0.113.1"), local) {
		t.Error("refused an ordinary destination")
	}
}
