package main

import (
	"bytes"
	"context"
	"encoding/binary"
	"io"
	"net"
	"net/netip"
	"testing"
	"time"

	"golang.org/x/net/dns/dnsmessage"
	"gvisor.dev/gvisor/pkg/buffer"
	"gvisor.dev/gvisor/pkg/tcpip"
	"gvisor.dev/gvisor/pkg/tcpip/adapters/gonet"
	"gvisor.dev/gvisor/pkg/tcpip/header"
	"gvisor.dev/gvisor/pkg/tcpip/link/channel"
	"gvisor.dev/gvisor/pkg/tcpip/link/ethernet"
	"gvisor.dev/gvisor/pkg/tcpip/network/arp"
	"gvisor.dev/gvisor/pkg/tcpip/network/ipv4"
	"gvisor.dev/gvisor/pkg/tcpip/stack"
	"gvisor.dev/gvisor/pkg/tcpip/transport/tcp"
	"gvisor.dev/gvisor/pkg/tcpip/transport/udp"
)

// The guest's side of the carrier link: a real TCP/IP stack with the guest's MAC and address, as
// the guest kernel has them on `openbot-egress`, its frames carried over the carrier's own framing.
type guestSide struct {
	stack    *stack.Stack
	endpoint *channel.Endpoint
	link     net.Conn
	echoes   chan []byte
}

func startGuest(t *testing.T, up upstreams) *guestSide {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	carrierEnd, guestEnd := net.Pipe()
	admitted := make(chan struct{})
	close(admitted)
	served := make(chan error, 1)
	go func() { served <- serve(ctx, carrierEnd, admitted, up, func() error { return nil }) }()

	endpoint := channel.New(64, maxFrame, tcpip.LinkAddress(guestMAC))
	guest := stack.New(stack.Options{
		NetworkProtocols:   []stack.NetworkProtocolFactory{arp.NewProtocol, ipv4.NewProtocol},
		TransportProtocols: []stack.TransportProtocolFactory{tcp.NewProtocol, udp.NewProtocol},
	})
	if err := guest.CreateNIC(1, ethernet.New(endpoint)); err != nil {
		t.Fatal(err)
	}
	if err := guest.AddProtocolAddress(1, tcpip.ProtocolAddress{Protocol: ipv4.ProtocolNumber,
		AddressWithPrefix: tcpip.AddressWithPrefix{Address: tcpipAddress(guestV4), PrefixLen: 24}}, stack.AddressProperties{}); err != nil {
		t.Fatal(err)
	}
	if err := guest.AddStaticNeighbor(1, ipv4.ProtocolNumber, tcpipAddress(gatewayV4), tcpip.LinkAddress(gatewayMAC)); err != nil {
		t.Fatal(err)
	}
	guest.SetRouteTable([]tcpip.Route{{Destination: header.IPv4EmptySubnet, Gateway: tcpipAddress(gatewayV4), NIC: 1}})
	side := &guestSide{stack: guest, endpoint: endpoint, link: guestEnd, echoes: make(chan []byte, 4)}
	// Guest to carrier.
	go func() {
		for {
			packet := endpoint.ReadContext(ctx)
			if packet == nil {
				return
			}
			frame := packet.ToView()
			packet.DecRef()
			var prefix [4]byte
			binary.BigEndian.PutUint32(prefix[:], uint32(frame.Size()))
			if _, err := (&net.Buffers{prefix[:], frame.AsSlice()}).WriteTo(guestEnd); err != nil {
				return
			}
		}
	}()
	// Carrier to guest; echo replies are kept for the test, as the guest's raw socket reads them.
	go func() {
		var prefix [4]byte
		for {
			if _, err := io.ReadFull(guestEnd, prefix[:]); err != nil {
				return
			}
			frame := make([]byte, binary.BigEndian.Uint32(prefix[:]))
			if _, err := io.ReadFull(guestEnd, frame); err != nil {
				return
			}
			if len(frame) > ethernetHeaderSize+header.IPv4MinimumSize && frame[ethernetHeaderSize+9] == icmpV4 {
				side.echoes <- frame
				continue
			}
			packet := stack.NewPacketBuffer(stack.PacketBufferOptions{Payload: buffer.MakeWithData(frame)})
			endpoint.InjectInbound(0, packet)
			packet.DecRef()
		}
	}()
	t.Cleanup(func() {
		cancel()
		_ = guestEnd.Close()
		<-served
		guest.Close()
		guest.Wait()
	})
	return side
}

func noDial(context.Context, netip.AddrPort) (net.Conn, error) {
	return nil, io.ErrClosedPipe
}

// `dig` and `nslookup` ask the resolver over UDP; the carrier answers at the gateway, as over TCP.
func TestGuestDNSOverUDP(t *testing.T) {
	resolve := func(_ context.Context, name string) ([]netip.Addr, error) {
		if name != "example.com." {
			t.Errorf("resolved %q", name)
		}
		return []netip.Addr{netip.MustParseAddr("203.0.113.7")}, nil
	}
	guest := startGuest(t, upstreams{dial: noDial, resolve: resolve, dialUDP: noDial})
	connection, err := gonet.DialUDP(guest.stack, nil, &tcpip.FullAddress{NIC: 1, Addr: tcpipAddress(gatewayV4), Port: dnsPort}, ipv4.ProtocolNumber)
	if err != nil {
		t.Fatal(err)
	}
	defer connection.Close()
	name := dnsmessage.MustNewName("example.com.")
	query, err := (&dnsmessage.Message{Header: dnsmessage.Header{ID: 77, RecursionDesired: true},
		Questions: []dnsmessage.Question{{Name: name, Type: dnsmessage.TypeA, Class: dnsmessage.ClassINET}}}).Pack()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := connection.Write(query); err != nil {
		t.Fatal(err)
	}
	_ = connection.SetReadDeadline(time.Now().Add(3 * time.Second))
	answer := make([]byte, 1500)
	size, err := connection.Read(answer)
	if err != nil {
		t.Fatalf("no DNS answer over UDP: %v", err)
	}
	var reply dnsmessage.Message
	if err := reply.Unpack(answer[:size]); err != nil {
		t.Fatal(err)
	}
	if reply.ID != 77 || len(reply.Answers) != 1 || reply.Answers[0].Body.(*dnsmessage.AResource).A != [4]byte{203, 0, 113, 7} {
		t.Fatalf("unexpected DNS answer %+v", reply)
	}
}

// Any other UDP goes out from this computer, and its replies come back to the guest's socket.
func TestGuestUDPRelay(t *testing.T) {
	target := netip.MustParseAddrPort("198.51.100.9:9999")
	dialUDP := func(_ context.Context, destination netip.AddrPort) (net.Conn, error) {
		if destination != target {
			t.Errorf("dialed %s", destination)
		}
		carrier, remote := net.Pipe()
		go func() {
			defer remote.Close()
			datagram := make([]byte, 1500)
			size, err := remote.Read(datagram)
			if err != nil {
				return
			}
			_, _ = remote.Write(append([]byte("pong:"), datagram[:size]...))
		}()
		return carrier, nil
	}
	guest := startGuest(t, upstreams{dial: noDial, dialUDP: dialUDP})
	connection, err := gonet.DialUDP(guest.stack, nil, &tcpip.FullAddress{NIC: 1, Addr: tcpipAddress(target.Addr()), Port: target.Port()}, ipv4.ProtocolNumber)
	if err != nil {
		t.Fatal(err)
	}
	defer connection.Close()
	if _, err := connection.Write([]byte("ping")); err != nil {
		t.Fatal(err)
	}
	_ = connection.SetReadDeadline(time.Now().Add(3 * time.Second))
	answer := make([]byte, 1500)
	size, err := connection.Read(answer)
	if err != nil || string(answer[:size]) != "pong:ping" {
		t.Fatalf("UDP relay answered %q, %v", answer[:size], err)
	}
}

// A guest echo request goes out as a real echo; the reply carries its identifier, sequence and data.
func TestGuestEcho(t *testing.T) {
	target := netip.MustParseAddr("203.0.113.5")
	ping := func(_ context.Context, destination netip.Addr, data []byte) ([]byte, error) {
		if destination != target {
			t.Errorf("pinged %s", destination)
		}
		return data, nil
	}
	guest := startGuest(t, upstreams{dial: noDial, ping: ping})
	request := echoRequest{target: target, id: 0x1234, seq: 7, data: []byte("abcdefgh")}
	sendEcho(t, guest, request)
	select {
	case reply := <-guest.echoes:
		ip := header.IPv4(reply[ethernetHeaderSize:])
		message := header.ICMPv4(reply[ethernetHeaderSize+header.IPv4MinimumSize:])
		if !ip.IsChecksumValid() || ip.SourceAddress() != tcpipAddress(target) || ip.DestinationAddress() != tcpipAddress(guestV4) ||
			message.Type() != icmpV4EchoReply || message.Ident() != 0x1234 || message.Sequence() != 7 ||
			!bytes.Equal(message.Payload(), request.data) || checksum(message) != 0xffff {
			t.Fatalf("unexpected echo reply % x", reply)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("no echo reply")
	}
}

// The guest's echo request is the carrier's reply turned around: build it the same way.
func sendEcho(t *testing.T, guest *guestSide, request echoRequest) {
	t.Helper()
	target := request.target
	frame := echoReply(request, request.data)
	copy(frame[0:6], gatewayMAC)
	copy(frame[6:12], guestMAC)
	ip := header.IPv4(frame[ethernetHeaderSize:])
	ip.SetSourceAddress(tcpipAddress(guestV4))
	ip.SetDestinationAddress(tcpipAddress(target))
	ip.SetChecksum(0)
	ip.SetChecksum(^ip.CalculateChecksum())
	message := header.ICMPv4(frame[ethernetHeaderSize+header.IPv4MinimumSize:])
	message.SetType(icmpV4EchoRequest)
	message.SetChecksum(0)
	message.SetChecksum(^checksum(message))
	var prefix [4]byte
	binary.BigEndian.PutUint32(prefix[:], uint32(len(frame)))
	if _, err := (&net.Buffers{prefix[:], frame}).WriteTo(guest.link); err != nil {
		t.Fatal(err)
	}
}

// This computer's own IPv4 addresses and the broadcast and network addresses of its IPv4 networks:
// what the floor keeps from the guest beside loopback.
func thisComputersEdges(t *testing.T) (own, edges []netip.Addr) {
	t.Helper()
	local, err := net.InterfaceAddrs()
	if err != nil {
		t.Fatal(err)
	}
	for _, address := range local {
		network, ok := address.(*net.IPNet)
		if !ok || network.IP.To4() == nil || network.IP.IsLoopback() {
			continue
		}
		ones, _ := network.Mask.Size()
		ip, _ := netip.AddrFromSlice(network.IP.To4())
		own = append(own, ip)
		if ones == 0 || ones > 30 {
			continue
		}
		prefix := netip.PrefixFrom(ip, ones).Masked()
		top := prefix.Addr().As4()
		for index := ones; index < 32; index++ {
			top[index/8] |= 1 << (7 - index%8)
		}
		edges = append(edges, prefix.Addr(), netip.AddrFrom4(top))
	}
	return own, edges
}

// Regression: a Bot's UDP met the floor only in the guest; the carrier's own dial must refuse this
// computer's loopback, its own addresses, and its networks' broadcast and network addresses.
func TestGuestUDPMeetsTheFloor(t *testing.T) {
	own, edges := thisComputersEdges(t)
	refused := append([]netip.Addr{netip.MustParseAddr("127.0.0.1"), netip.MustParseAddr("255.255.255.255"),
		netip.MustParseAddr("169.254.169.254"), netip.MustParseAddr("::1")}, own...)
	refused = append(refused, edges...)
	for _, address := range refused {
		if connection, err := literalDialUDP(context.Background(), netip.AddrPortFrom(address, 9)); err == nil {
			_ = connection.Close()
			t.Errorf("a Bot's UDP reached %s", address)
		}
	}
	if len(edges) == 0 {
		t.Log("this computer has no IPv4 network of /30 or shorter; its broadcast is covered by TestBroadcastNeverPassesTheFloor")
	}
}

// Regression: the floor admitted a LAN's broadcast and network address (192.168.1.255, .0).
func TestBroadcastNeverPassesTheFloor(t *testing.T) {
	_, lan, _ := net.ParseCIDR("192.168.1.20/24")
	lan.IP = net.ParseIP("192.168.1.20")
	_, point, _ := net.ParseCIDR("10.9.9.0/31")
	point.IP = net.ParseIP("10.9.9.0")
	local := []net.Addr{lan, point}
	for _, address := range []string{"192.168.1.255", "192.168.1.0", "192.168.1.20"} {
		if permittedAddress(netip.MustParseAddr(address), local) {
			t.Errorf("admitted %s", address)
		}
	}
	// Another machine on the LAN, as by TCP, and both ends of a /31, which has no broadcast.
	for _, address := range []string{"192.168.1.21", "192.168.1.254", "10.9.9.1", "203.0.113.255"} {
		if !permittedAddress(netip.MustParseAddr(address), local) {
			t.Errorf("refused %s", address)
		}
	}
}

// Regression: a guest echo to this computer went out as a real ping. The floor refuses it, and the
// guest gets no reply.
func TestGuestEchoMeetsTheFloor(t *testing.T) {
	own, edges := thisComputersEdges(t)
	pinged := make(chan netip.Addr, 16)
	ping := func(_ context.Context, destination netip.Addr, data []byte) ([]byte, error) {
		pinged <- destination
		return data, nil
	}
	guest := startGuest(t, upstreams{dial: noDial, ping: ping})
	refused := append([]netip.Addr{netip.MustParseAddr("127.0.0.1"), netip.MustParseAddr("169.254.169.254")}, own...)
	refused = append(refused, edges...)
	for index, address := range refused {
		sendEcho(t, guest, echoRequest{target: address, id: 0x4242, seq: uint16(index), data: []byte("floor")})
	}
	select {
	case destination := <-pinged:
		t.Fatalf("a guest echo to %s went out", destination)
	case reply := <-guest.echoes:
		t.Fatalf("the guest got an echo reply % x", reply)
	case <-time.After(500 * time.Millisecond):
	}
}

// Only port 53 answers at the gateway; a datagram to any other gateway port goes nowhere.
func TestGuestUDPToTheGatewayIsOnlyDNS(t *testing.T) {
	dialed := make(chan netip.AddrPort, 8)
	dialUDP := func(_ context.Context, destination netip.AddrPort) (net.Conn, error) {
		select {
		case dialed <- destination:
		default:
		}
		return nil, io.ErrClosedPipe
	}
	guest := startGuest(t, upstreams{dial: noDial, dialUDP: dialUDP})
	for _, port := range []uint16{9, 123, 4100, 5353} {
		connection, err := gonet.DialUDP(guest.stack, nil, &tcpip.FullAddress{NIC: 1, Addr: tcpipAddress(gatewayV4), Port: port}, ipv4.ProtocolNumber)
		if err != nil {
			t.Fatal(err)
		}
		_, _ = connection.Write([]byte("hello"))
		_ = connection.SetReadDeadline(time.Now().Add(300 * time.Millisecond))
		if size, err := connection.Read(make([]byte, 64)); err == nil {
			t.Errorf("gateway port %d answered %d bytes", port, size)
		}
		_ = connection.Close()
	}
	select {
	case destination := <-dialed:
		t.Fatalf("gateway UDP went out to %s", destination)
	default:
	}
}
