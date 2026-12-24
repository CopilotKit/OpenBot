package main

import (
	"bufio"
	"context"
	"encoding/binary"
	"fmt"
	"io"
	"net"
	"net/netip"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"

	"golang.org/x/net/dns/dnsmessage"
	"gvisor.dev/gvisor/pkg/tcpip"
	"gvisor.dev/gvisor/pkg/tcpip/header"
	"gvisor.dev/gvisor/pkg/tcpip/network/ipv4"
	"gvisor.dev/gvisor/pkg/tcpip/transport/tcp"
)

// FOUND IN THE SCv1/SCv2 PARITY AUDIT. Regular's Computer reaches a service on the Mac at
// host.docker.internal; the native guest had no such name and the carrier refused the Mac's
// loopback, so a Bot could not open the person's own local services. OpenBot's own services
// on the Mac stay refused through it, but for the app port Desktop names: they take a loopback
// caller for the person's Desktop.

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

// The person's own service: a listener outside the launching Desktop's process tree and
// outside OpenBot's folders.
func TestGuestReachesThePersonsOwnServiceOnThisMac(t *testing.T) {
	port := listenHere(t, "on this Mac")
	turnOnRelay(t, otherProcess(t), openBotFolder(t), 1)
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
	turnOnRelay(t, os.Getpid(), openBotFolder(t), 1)
	desktopOwn := listenHere(t, "Desktop's own listener")
	childPort := listenInChild(t, os.Args[0], false)
	for name, port := range map[string]uint16{"Desktop's own port": desktopOwn, "a child's port opened after the VM": childPort} {
		if upstream, err := literalDial(context.Background(), netip.AddrPortFrom(thisMac, port)); err == nil {
			upstream.Close()
			t.Errorf("%s (%d) is reachable through host.docker.internal", name, port)
		}
	}
}

// PostgreSQL started through pg_ctl leaves Desktop's tree: its parent is launchd. A program in
// OpenBot's folders stays refused whoever its parent is.
func TestADetachedOpenBotProgramStaysRefused(t *testing.T) {
	folder := openBotFolder(t)
	turnOnRelay(t, os.Getpid(), folder, 1)
	port := listenInChild(t, copyIntoFolder(t, folder), true)
	if upstream, err := literalDial(context.Background(), netip.AddrPortFrom(thisMac, port)); err == nil {
		upstream.Close()
		t.Fatalf("a detached program in OpenBot's runtime folder (%d) is reachable", port)
	}
}

// A server, VM or database left over from an earlier run: not this Desktop's descendant.
func TestALeftoverFromAnEarlierRunStaysRefused(t *testing.T) {
	folder := openBotFolder(t)
	port := listenInChild(t, copyIntoFolder(t, folder), false)
	turnOnRelay(t, otherProcess(t), folder, 1)
	if upstream, err := literalDial(context.Background(), netip.AddrPortFrom(thisMac, port)); err == nil {
		upstream.Close()
		t.Fatalf("a leftover program in OpenBot's data folder (%d) is reachable", port)
	}
}

// The one exception: the app port Desktop names, as Regular's Computer reaches the app. Another
// of OpenBot's ports stays refused.
func TestOnlyTheNamedAppPortOfOpenBotsIsReachable(t *testing.T) {
	app := listenHere(t, "the app")
	other := listenHere(t, "the server")
	turnOnRelay(t, os.Getpid(), openBotFolder(t), app)
	upstream, err := literalDial(context.Background(), netip.AddrPortFrom(thisMac, app))
	if err != nil {
		t.Fatalf("the named app port is unreachable: %v", err)
	}
	said, _ := io.ReadAll(upstream)
	upstream.Close()
	if string(said) != "the app" {
		t.Fatalf("read %q", said)
	}
	if upstream, err := literalDial(context.Background(), netip.AddrPortFrom(thisMac, other)); err == nil {
		upstream.Close()
		t.Fatal("an OpenBot port Desktop did not name is reachable")
	}
}

// Whatever in the guest sends it (a raw SYN needs no owner process), a connection to an OpenBot
// port Desktop did not name is refused at the carrier, while the named one is answered.
func TestARawSYNFromTheGuestReachesOnlyTheNamedPort(t *testing.T) {
	app := listenHere(t, "the app")
	other := listenHere(t, "the server")
	turnOnRelay(t, os.Getpid(), openBotFolder(t), app)
	guest := startCarrier(t)
	if flags := guest.syn(t, other); flags&header.TCPFlagRst == 0 || flags&header.TCPFlagSyn != 0 {
		t.Fatalf("an unnamed OpenBot port answered a raw SYN with %v", flags)
	}
	if flags := guest.syn(t, app); flags&(header.TCPFlagSyn|header.TCPFlagAck) != header.TCPFlagSyn|header.TCPFlagAck {
		t.Fatalf("the named app port answered %v", flags)
	}
}

// One Bot can't use up the front's connections through the relay: past eight open ones the next
// is refused, the person still reaches the app, and a closed connection frees its slot.
func TestTheRelayHoldsAtMostEightConnectionsAndThePersonKeepsTheApp(t *testing.T) {
	app := listenHere(t, "the app")
	turnOnRelay(t, os.Getpid(), openBotFolder(t), app)
	var open []net.Conn
	t.Cleanup(func() {
		for _, connection := range open {
			_ = connection.Close()
		}
	})
	for range maxHostConnections {
		upstream, err := literalDial(context.Background(), netip.AddrPortFrom(thisMac, app))
		if err != nil {
			t.Fatalf("connection %d through the relay: %v", len(open)+1, err)
		}
		open = append(open, upstream)
	}
	if upstream, err := literalDial(context.Background(), netip.AddrPortFrom(thisMac, app)); err == nil {
		upstream.Close()
		t.Fatal("a ninth concurrent connection went through the relay")
	}
	person, err := net.DialTimeout("tcp4", net.JoinHostPort("127.0.0.1", fmt.Sprint(app)), 2*time.Second)
	if err != nil {
		t.Fatalf("the person can't reach the app while the relay is full: %v", err)
	}
	said, _ := io.ReadAll(person)
	person.Close()
	if string(said) != "the app" {
		t.Fatalf("the person read %q", said)
	}
	_ = open[0].Close()
	upstream, err := literalDial(context.Background(), netip.AddrPortFrom(thisMac, app))
	if err != nil {
		t.Fatalf("a closed connection did not free its slot: %v", err)
	}
	open[0] = upstream
}

// After a connection succeeded somebody listens, so a listener this user can't see (another
// account's, root's) is refused rather than taken for the person's own. The port here has no
// listener this user can see.
func TestAListenerThatCantBeSeenIsRefusedOnceConnected(t *testing.T) {
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	unseen := uint16(listener.Addr().(*net.TCPAddr).Port)
	_ = listener.Close()
	folder := openBotFolder(t)
	if err := refuseOpenBotListener(context.Background(), os.Getpid(), []string{folder}, unseen, false); err != nil {
		t.Fatalf("before a connection, no listener refused: %v", err)
	}
	if err := refuseOpenBotListener(context.Background(), os.Getpid(), []string{folder}, unseen, true); err == nil {
		t.Fatal("a connected port with no listener in sight passed")
	}
}

// Folders and programs compare without case: a Mac's usual volume and Windows open either.
func TestOpenBotsFoldersMatchWhateverTheCase(t *testing.T) {
	folder := filepath.Join(string(filepath.Separator), "Users", "Person", "OpenBot")
	program := filepath.Join(string(filepath.Separator), "USERS", "PERSON", "OPENBOT", "runtime", "postgres")
	if !insideFolders(program, []string{folder}) {
		t.Fatal("a program in OpenBot's folder, spelled in another case, was taken for the person's own")
	}
	if insideFolders(filepath.Join(string(filepath.Separator), "Users", "Person", "OpenBotty", "x"), []string{folder}) {
		t.Fatal("a sibling folder matched")
	}
}

func TestTheRelayIsOffUntilDesktopNamesItsFoldersAndPorts(t *testing.T) {
	port := listenHere(t, "on this Mac")
	desktop := otherProcess(t)
	folder := openBotFolder(t)
	for name, named := range map[string]func() (*hostRelay, bool){
		"nothing":            func() (*hostRelay, bool) { return nil, false },
		"no folders":         func() (*hostRelay, bool) { return newHostRelay(desktop, nil, []uint16{1}) },
		"no ports":           func() (*hostRelay, bool) { return newHostRelay(desktop, []string{folder}, nil) },
		"a relative folder":  func() (*hostRelay, bool) { return newHostRelay(desktop, []string{"relative"}, []uint16{1}) },
		"five ports":         func() (*hostRelay, bool) { return newHostRelay(desktop, []string{folder}, []uint16{1, 2, 3, 4, 5}) },
		"the engine's port":  func() (*hostRelay, bool) { return newHostRelay(desktop, []string{folder}, []uint16{4100}) },
		"the guest's DNS":    func() (*hostRelay, bool) { return newHostRelay(desktop, []string{folder}, []uint16{53}) },
		"the root as folder": func() (*hostRelay, bool) { return newHostRelay(desktop, []string{"/"}, []uint16{1}) },
	} {
		relay, ok := named()
		if ok {
			t.Errorf("%s turned the relay on", name)
			continue
		}
		hostRelayOn.Store(relay)
		if upstream, err := literalDial(context.Background(), netip.AddrPortFrom(thisMac, port)); err == nil {
			upstream.Close()
			t.Errorf("the relay is on with %s named", name)
		}
	}
	hostRelayOn.Store(nil)
}

func TestLoopbackLinkLocalAndSSHStayRefused(t *testing.T) {
	port := listenHere(t, "on this Mac")
	turnOnRelay(t, otherProcess(t), openBotFolder(t), 1)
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

func turnOnRelay(t *testing.T, owner int, folder string, ports ...uint16) {
	t.Helper()
	relay, ok := newHostRelay(owner, []string{folder}, ports)
	if !ok {
		t.Fatal("the relay refused a valid setting")
	}
	hostRelayOn.Store(relay)
	t.Cleanup(func() { hostRelayOn.Store(nil) })
}

// One of OpenBot's folders, as the system names it (lsof and Windows give real paths).
func openBotFolder(t *testing.T) string {
	t.Helper()
	folder, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	return folder
}

// A copy of this test program inside `folder`, standing in for an OpenBot program there.
func copyIntoFolder(t *testing.T, folder string) string {
	t.Helper()
	program, err := os.ReadFile(os.Args[0])
	if err != nil {
		t.Fatal(err)
	}
	name := filepath.Join(folder, "runtime", filepath.Base(os.Args[0]))
	if err := os.MkdirAll(filepath.Dir(name), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(name, program, 0o700); err != nil {
		t.Fatal(err)
	}
	return name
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
	sleeper := exec.Command(os.Args[0], "-test.run=^TestHelperListener$")
	sleeper.Env = append(os.Environ(), "QEMU_EGRESS_HELPER=sleep")
	if err := sleeper.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = sleeper.Process.Kill(); _ = sleeper.Wait() })
	return sleeper.Process.Pid
}

// `program` listening on the loopback, as an OpenBot service would: a child of this process, or
// `detached`, the child of a parent that has exited.
func listenInChild(t *testing.T, program string, detached bool) uint16 {
	t.Helper()
	mode := "listen"
	if detached {
		mode = "detach"
	}
	portFile := filepath.Join(t.TempDir(), "port")
	child := exec.Command(program, "-test.run=^TestHelperListener$")
	child.Env = append(os.Environ(), "QEMU_EGRESS_HELPER="+mode, "QEMU_EGRESS_HELPER_PORT_FILE="+portFile)
	if err := child.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = child.Process.Kill(); _ = child.Wait() })
	deadline := time.Now().Add(10 * time.Second)
	for time.Now().Before(deadline) {
		said, err := os.ReadFile(portFile)
		if err == nil && len(said) > 0 && said[len(said)-1] == '\n' {
			fields := string(said[:len(said)-1])
			var pid int
			var port uint64
			if _, err := fmt.Sscanf(fields, "%d %d", &pid, &port); err != nil {
				t.Fatalf("helper said %q", said)
			}
			t.Cleanup(func() {
				if process, err := os.FindProcess(pid); err == nil {
					_ = process.Kill()
				}
			})
			return uint16(port)
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatal("the helper never listened")
	return 0
}

func TestHelperListener(t *testing.T) {
	switch os.Getenv("QEMU_EGRESS_HELPER") {
	case "sleep":
		time.Sleep(time.Minute)
		os.Exit(0)
	case "detach":
		// Start the listener and exit, so its parent is gone (launchd's child on a Mac).
		grandchild := exec.Command(os.Args[0], "-test.run=^TestHelperListener$")
		grandchild.Env = append(os.Environ(), "QEMU_EGRESS_HELPER=listen")
		if grandchild.Start() != nil {
			os.Exit(1)
		}
		os.Exit(0)
	case "listen":
	default:
		t.Skip("helper process only")
	}
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		os.Exit(1)
	}
	said := fmt.Sprintf("%d %d\n", os.Getpid(), listener.Addr().(*net.TCPAddr).Port)
	if os.WriteFile(os.Getenv("QEMU_EGRESS_HELPER_PORT_FILE"), []byte(said), 0o600) != nil {
		os.Exit(1)
	}
	go func() {
		time.Sleep(time.Minute)
		os.Exit(0)
	}()
	for {
		connection, err := listener.Accept()
		if err != nil {
			os.Exit(0)
		}
		_ = connection.Close()
	}
}

// The guest's side of a running carrier: Ethernet frames in and out of serve, as QEMU sends them.
type guestLink struct {
	link    net.Conn
	replies chan header.TCPFlags
	source  uint16
}

func startCarrier(t *testing.T) *guestLink {
	t.Helper()
	carrierSide, guestSide := net.Pipe()
	admitted := make(chan struct{})
	close(admitted)
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		defer close(done)
		_ = serve(ctx, carrierSide, admitted, upstreams{dial: literalDial}, func() error { return nil })
	}()
	t.Cleanup(func() { cancel(); _ = guestSide.Close(); <-done })
	guest := &guestLink{link: guestSide, replies: make(chan header.TCPFlags, 16), source: 40000}
	go func() {
		reader := bufio.NewReader(guestSide)
		var prefix [4]byte
		for {
			if _, err := io.ReadFull(reader, prefix[:]); err != nil {
				return
			}
			frame := make([]byte, binary.BigEndian.Uint32(prefix[:]))
			if _, err := io.ReadFull(reader, frame); err != nil {
				return
			}
			if len(frame) < header.EthernetMinimumSize+header.IPv4MinimumSize+header.TCPMinimumSize ||
				header.Ethernet(frame).Type() != ipv4.ProtocolNumber {
				continue
			}
			packet := header.IPv4(frame[header.EthernetMinimumSize:])
			if packet.TransportProtocol() != tcp.ProtocolNumber {
				continue
			}
			guest.replies <- header.TCP(packet.Payload()).Flags()
		}
	}()
	return guest
}

// syn sends a bare SYN from the guest's address to this Mac's name and port, and returns the
// flags of the carrier's answer.
func (guest *guestLink) syn(t *testing.T, port uint16) header.TCPFlags {
	t.Helper()
	guest.source++
	const ipLength, tcpLength = header.IPv4MinimumSize, header.TCPMinimumSize
	frame := make([]byte, header.EthernetMinimumSize+ipLength+tcpLength)
	header.Ethernet(frame).Encode(&header.EthernetFields{
		SrcAddr: tcpip.LinkAddress(guestMAC), DstAddr: tcpip.LinkAddress(gatewayMAC), Type: ipv4.ProtocolNumber,
	})
	source, destination := tcpip.AddrFromSlice(guestV4.AsSlice()), tcpip.AddrFromSlice(thisMac.AsSlice())
	packet := header.IPv4(frame[header.EthernetMinimumSize:])
	packet.Encode(&header.IPv4Fields{
		TotalLength: ipLength + tcpLength, TTL: 64, Protocol: uint8(tcp.ProtocolNumber),
		SrcAddr: source, DstAddr: destination,
	})
	packet.SetChecksum(^packet.CalculateChecksum())
	segment := header.TCP(frame[header.EthernetMinimumSize+ipLength:])
	segment.Encode(&header.TCPFields{
		SrcPort: guest.source, DstPort: port, SeqNum: 1, DataOffset: tcpLength,
		Flags: header.TCPFlagSyn, WindowSize: 65535,
	})
	segment.SetChecksum(^segment.CalculateChecksum(header.PseudoHeaderChecksum(tcp.ProtocolNumber, source, destination, tcpLength)))
	var prefix [4]byte
	binary.BigEndian.PutUint32(prefix[:], uint32(len(frame)))
	if _, err := guest.link.Write(append(prefix[:], frame...)); err != nil {
		t.Fatal(err)
	}
	select {
	case flags := <-guest.replies:
		return flags
	case <-time.After(15 * time.Second):
		t.Fatalf("the carrier never answered a SYN to %d", port)
		return 0
	}
}
