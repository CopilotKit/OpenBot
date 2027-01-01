package main

import (
	"context"
	"encoding/binary"
	"io"
	"net"
	"net/netip"
	"os"
	"sync"
	"testing"
	"time"

	"gvisor.dev/gvisor/pkg/tcpip"
	"gvisor.dev/gvisor/pkg/tcpip/header"
	"gvisor.dev/gvisor/pkg/tcpip/network/ipv4"
	"gvisor.dev/gvisor/pkg/tcpip/transport/tcp"
)

// The carrier's own session limit keeps room for Desktop's relays: with the guest's other TCP
// connections at the limit, the next one is refused, and a connection to the engine's relay is
// still answered.
func TestTheRelaysKeepRoomAtTheCarriersSessionLimit(t *testing.T) {
	desktop := listenAsDesktop(t, "Desktop's relay", nil)
	turnOnTokenRelays(t, os.Getpid(), tokenRelayRoute{Port: 3001, Target: desktop.port, Token: testToken})
	var held sync.Mutex
	var farEnds []net.Conn
	t.Cleanup(func() {
		held.Lock()
		defer held.Unlock()
		for _, end := range farEnds {
			_ = end.Close()
		}
	})
	// Every other destination answers and stays open, as a long download or a websocket does.
	dial := func(ctx context.Context, target netip.AddrPort) (net.Conn, error) {
		if target.Addr() == hostAliasV4 {
			return literalDial(ctx, target)
		}
		carrierEnd, farEnd := net.Pipe()
		held.Lock()
		farEnds = append(farEnds, farEnd)
		held.Unlock()
		return carrierEnd, nil
	}
	guest := startSessionGuest(t, upstreams{dial: dial})
	elsewhere := netip.MustParseAddr("203.0.113.10")
	for opened := range maxSessions {
		if !guest.open(t, elsewhere, 443) {
			t.Fatalf("general connection %d was refused", opened+1)
		}
	}
	if guest.open(t, elsewhere, 443) {
		t.Fatal("a general connection past the carrier's limit was accepted")
	}
	if !guest.open(t, hostAliasV4, 3001) {
		t.Fatal("the engine's relay was refused with the guest's other connections at the carrier's limit")
	}
}

// The guest's side of a running carrier that opens real TCP connections: SYN, the carrier's
// answer, then the guest's ACK, so each connection stays established.
type sessionGuest struct {
	link    net.Conn
	mu      sync.Mutex
	answers map[uint16]chan header.TCP
	source  uint16
}

func startSessionGuest(t *testing.T, up upstreams) *sessionGuest {
	t.Helper()
	carrierSide, guestSide := net.Pipe()
	admitted := make(chan struct{})
	close(admitted)
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		defer close(done)
		_ = serve(ctx, carrierSide, admitted, up, func() error { return nil })
	}()
	t.Cleanup(func() { cancel(); _ = guestSide.Close(); <-done })
	guest := &sessionGuest{link: guestSide, answers: map[uint16]chan header.TCP{}, source: 41000}
	go guest.read()
	return guest
}

func (guest *sessionGuest) read() {
	var prefix [4]byte
	for {
		if _, err := io.ReadFull(guest.link, prefix[:]); err != nil {
			return
		}
		frame := make([]byte, binary.BigEndian.Uint32(prefix[:]))
		if _, err := io.ReadFull(guest.link, frame); err != nil {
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
		segment := header.TCP(packet.Payload())
		guest.mu.Lock()
		answers := guest.answers[segment.DestinationPort()]
		guest.mu.Unlock()
		if answers == nil {
			continue
		}
		// A retransmitted answer is dropped rather than holding up the link.
		select {
		case answers <- segment:
		default:
		}
	}
}

// open connects from a fresh source port and reports whether the carrier accepted the connection.
func (guest *sessionGuest) open(t *testing.T, destination netip.Addr, port uint16) bool {
	t.Helper()
	guest.source++
	source := guest.source
	answers := make(chan header.TCP, 8)
	guest.mu.Lock()
	guest.answers[source] = answers
	guest.mu.Unlock()
	guest.send(t, destination, source, port, 1, 0, header.TCPFlagSyn)
	select {
	case answer := <-answers:
		if answer.Flags()&header.TCPFlagRst != 0 {
			return false
		}
		if answer.Flags()&(header.TCPFlagSyn|header.TCPFlagAck) != header.TCPFlagSyn|header.TCPFlagAck {
			t.Fatalf("the carrier answered a SYN to %s:%d with %v", destination, port, answer.Flags())
		}
		guest.send(t, destination, source, port, 2, answer.SequenceNumber()+1, header.TCPFlagAck)
		return true
	case <-time.After(10 * time.Second):
		t.Logf("the carrier never answered a SYN to %s:%d", destination, port)
		return false
	}
}

func (guest *sessionGuest) send(t *testing.T, destination netip.Addr, sourcePort, port uint16, seq, ack uint32, flags header.TCPFlags) {
	t.Helper()
	const ipLength, tcpLength = header.IPv4MinimumSize, header.TCPMinimumSize
	frame := make([]byte, header.EthernetMinimumSize+ipLength+tcpLength)
	header.Ethernet(frame).Encode(&header.EthernetFields{
		SrcAddr: tcpip.LinkAddress(guestMAC), DstAddr: tcpip.LinkAddress(gatewayMAC), Type: ipv4.ProtocolNumber,
	})
	from, to := tcpip.AddrFromSlice(guestV4.AsSlice()), tcpip.AddrFromSlice(destination.AsSlice())
	packet := header.IPv4(frame[header.EthernetMinimumSize:])
	packet.Encode(&header.IPv4Fields{
		TotalLength: ipLength + tcpLength, TTL: 64, Protocol: uint8(tcp.ProtocolNumber),
		SrcAddr: from, DstAddr: to,
	})
	packet.SetChecksum(^packet.CalculateChecksum())
	segment := header.TCP(frame[header.EthernetMinimumSize+ipLength:])
	segment.Encode(&header.TCPFields{
		SrcPort: sourcePort, DstPort: port, SeqNum: seq, AckNum: ack, DataOffset: tcpLength,
		Flags: flags, WindowSize: 65535,
	})
	segment.SetChecksum(^segment.CalculateChecksum(header.PseudoHeaderChecksum(tcp.ProtocolNumber, from, to, tcpLength)))
	var prefix [4]byte
	binary.BigEndian.PutUint32(prefix[:], uint32(len(frame)))
	if _, err := guest.link.Write(append(prefix[:], frame...)); err != nil {
		t.Fatal(err)
	}
}
