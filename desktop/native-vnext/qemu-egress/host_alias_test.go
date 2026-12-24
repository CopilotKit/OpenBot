package main

import (
	"bufio"
	"context"
	"fmt"
	"io"
	"net"
	"net/netip"
	"os"
	"os/exec"
	"strconv"
	"testing"

	"golang.org/x/net/dns/dnsmessage"
)

// FOUND IN THE SCv1/SCv2 PARITY AUDIT. Regular's Computer reaches a service on the Mac at
// host.docker.internal; the native guest had no such name and the carrier refused the Mac's
// loopback, so a Bot could not open the person's own local services. OpenBot's own services
// on the Mac stay refused through it: they take a loopback caller for the person's Desktop.

var thisMac = netip.MustParseAddr("198.51.100.254")

func TestGuestNamesThisMacAsRegularDoes(t *testing.T) {
	resolve := func(context.Context, string) ([]netip.Addr, error) {
		t.Fatal("this Mac's name reached the system resolver")
		return nil, nil
	}
	var reply dnsmessage.Message
	if err := reply.Unpack(answerDNS(context.Background(), packDNSQuestion(t, dnsmessage.TypeA, "host.docker.internal."), resolve)); err != nil {
		t.Fatal(err)
	}
	if reply.RCode != dnsmessage.RCodeSuccess || len(reply.Answers) != 1 {
		t.Fatalf("host.docker.internal not answered: %+v", reply)
	}
	if got := netip.AddrFrom4(reply.Answers[0].Body.(*dnsmessage.AResource).A); got != thisMac {
		t.Fatalf("host.docker.internal answered %v", got)
	}
}

// The person's own service: a listener that is not in the launching Desktop's process tree.
func TestGuestReachesThePersonsOwnServiceOnThisMac(t *testing.T) {
	port := listenHere(t, "on this Mac")
	desktop := otherProcess(t)
	relayOwner.Store(int64(desktop))
	defer relayOwner.Store(0)
	upstream, err := literalDial(context.Background(), netip.AddrPortFrom(thisMac, port))
	if err != nil {
		t.Fatalf("the person's own service is unreachable through host.docker.internal: %v", err)
	}
	defer upstream.Close()
	said, err := io.ReadAll(upstream)
	if err != nil || string(said) != "on this Mac" {
		t.Fatalf("read %q, %v", said, err)
	}
}

// OpenBot's own ports: the launching Desktop's listeners and its children's, including one
// opened after the relay was turned on.
func TestGuestCannotReachOpenBotsOwnPortsThroughTheName(t *testing.T) {
	relayOwner.Store(int64(os.Getpid()))
	defer relayOwner.Store(0)
	desktopOwn := listenHere(t, "Desktop's own listener")
	childPort := listenInChild(t)
	for name, port := range map[string]uint16{"Desktop's own port": desktopOwn, "a child's port opened after the VM": childPort} {
		if upstream, err := literalDial(context.Background(), netip.AddrPortFrom(thisMac, port)); err == nil {
			upstream.Close()
			t.Errorf("%s (%d) is reachable through host.docker.internal", name, port)
		}
	}
}

func TestTheRelayIsOffUntilDesktopNamesItself(t *testing.T) {
	port := listenHere(t, "on this Mac")
	relayOwner.Store(0)
	if upstream, err := literalDial(context.Background(), netip.AddrPortFrom(thisMac, port)); err == nil {
		upstream.Close()
		t.Fatal("the relay is on with no Desktop named")
	}
}

func TestLoopbackLinkLocalAndSSHStayRefused(t *testing.T) {
	port := listenHere(t, "on this Mac")
	relayOwner.Store(int64(otherProcess(t)))
	defer relayOwner.Store(0)
	for _, target := range []netip.AddrPort{
		netip.AddrPortFrom(netip.MustParseAddr("127.0.0.1"), port),
		netip.AddrPortFrom(netip.MustParseAddr("169.254.169.254"), 80),
		netip.AddrPortFrom(netip.MustParseAddr("fd20:ce::254"), 80),
		netip.AddrPortFrom(thisMac, 22),
	} {
		if upstream, err := literalDial(context.Background(), target); err == nil {
			upstream.Close()
			t.Errorf("%v is reachable", target)
		}
	}
	addresses, err := net.InterfaceAddrs()
	if err != nil {
		t.Fatal(err)
	}
	for _, address := range addresses {
		network, ok := address.(*net.IPNet)
		if !ok || network.IP.To4() == nil || network.IP.IsLoopback() {
			continue
		}
		lan, _ := netip.AddrFromSlice(network.IP.To4())
		if upstream, err := literalDial(context.Background(), netip.AddrPortFrom(lan, port)); err == nil {
			upstream.Close()
			t.Errorf("the Mac's own address %v is reachable", lan)
		}
	}
}

func listenHere(t *testing.T, greeting string) uint16 {
	t.Helper()
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = listener.Close() })
	go func() {
		for {
			connection, err := listener.Accept()
			if err != nil {
				return
			}
			_, _ = connection.Write([]byte(greeting))
			_ = connection.Close()
		}
	}()
	return uint16(listener.Addr().(*net.TCPAddr).Port)
}

// A process outside this one's tree stands in for the launching Desktop.
func otherProcess(t *testing.T) int {
	t.Helper()
	sleeper := exec.Command("/bin/sleep", "60")
	if err := sleeper.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = sleeper.Process.Kill(); _ = sleeper.Wait() })
	return sleeper.Process.Pid
}

// A child of this process listening on the Mac's loopback, as an OpenBot service would.
func listenInChild(t *testing.T) uint16 {
	t.Helper()
	child := exec.Command(os.Args[0], "-test.run=^TestHelperListener$")
	child.Env = append(os.Environ(), "QEMU_EGRESS_HELPER_LISTEN=1")
	output, err := child.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := child.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = child.Process.Kill(); _ = child.Wait() })
	line, err := bufio.NewReader(output).ReadString('\n')
	if err != nil {
		t.Fatal(err)
	}
	port, err := strconv.ParseUint(line[:len(line)-1], 10, 16)
	if err != nil {
		t.Fatalf("helper said %q", line)
	}
	return uint16(port)
}

func TestHelperListener(t *testing.T) {
	if os.Getenv("QEMU_EGRESS_HELPER_LISTEN") != "1" {
		t.Skip("helper process only")
	}
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		os.Exit(1)
	}
	fmt.Println(listener.Addr().(*net.TCPAddr).Port)
	for {
		connection, err := listener.Accept()
		if err != nil {
			os.Exit(0)
		}
		_ = connection.Close()
	}
}
