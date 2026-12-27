package main

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"net"
	"net/netip"
	"time"

	"gvisor.dev/gvisor/pkg/buffer"
	"gvisor.dev/gvisor/pkg/tcpip"
	"gvisor.dev/gvisor/pkg/tcpip/adapters/gonet"
	"gvisor.dev/gvisor/pkg/tcpip/header"
	"gvisor.dev/gvisor/pkg/tcpip/link/channel"
	"gvisor.dev/gvisor/pkg/tcpip/link/ethernet"
	"gvisor.dev/gvisor/pkg/tcpip/network/arp"
	"gvisor.dev/gvisor/pkg/tcpip/network/ipv4"
	"gvisor.dev/gvisor/pkg/tcpip/network/ipv6"
	"gvisor.dev/gvisor/pkg/tcpip/stack"
	"gvisor.dev/gvisor/pkg/tcpip/transport/tcp"
	"gvisor.dev/gvisor/pkg/tcpip/transport/udp"
	"gvisor.dev/gvisor/pkg/waiter"
)

const (
	nicID       = 1
	maxFrame    = 1514
	maxSessions = 64
	guestMAC    = "\x52\x54\x00\x51\x13\xfa"
	gatewayMAC  = "\x52\x54\x00\x51\x13\xbb"
)

var (
	guestV4   = netip.MustParseAddr("192.0.2.15")
	gatewayV4 = netip.MustParseAddr("192.0.2.1")
	guestV6   = netip.MustParseAddr("2001:db8:1::15")
	gatewayV6 = netip.MustParseAddr("2001:db8:1::1")
)

// Where guest traffic goes on this computer. Every destination meets the floor.
type upstreams struct {
	dial    dialDestination
	resolve dnsResolver
	// A Bot's UDP (DNS-style and general) and ICMP echo, as its shell has them in Regular.
	dialUDP dialDestination
	ping    pinger
}

func serve(ctx context.Context, link net.Conn, admission <-chan struct{}, up upstreams, linked func() error) error {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	dial, resolve := up.dial, up.resolve
	endpoint := channel.New(maxSessions, maxFrame, tcpip.LinkAddress(gatewayMAC))
	network := stack.New(stack.Options{
		NetworkProtocols:   []stack.NetworkProtocolFactory{arp.NewProtocol, ipv4.NewProtocol, ipv6.NewProtocol},
		TransportProtocols: []stack.TransportProtocolFactory{tcp.NewProtocol, udp.NewProtocol},
	})
	if err := configureNetwork(network, endpoint); err != nil {
		network.Close()
		network.Wait()
		return err
	}
	open := sessions{ctx: ctx}
	// The guest's other connections share `general`. A connection to one of Desktop's relays
	// (token_relay.go) takes no slot here and counts only against its own relay's pool, so neither
	// the guest's other connections nor the other relay can cut the engine off from its relay.
	general := make(chan struct{}, maxSessions)
	// Handshakes in flight: the shared slots, and every relay connection beside them, so dials that
	// hang in the shared slots can't hold up a relay's handshake. `general` still caps the shared ones.
	inFlight := maxSessions + maxTokenRelays*maxRelayConnections
	forwarder := tcp.NewForwarder(network, 0, inFlight, func(request *tcp.ForwarderRequest) {
		relay := relaySession(request.ID())
		if !relay {
			select {
			case general <- struct{}{}:
				defer func() { <-general }()
			default:
				request.Complete(true)
				return
			}
		}
		if !open.start() {
			request.Complete(true)
			return
		}
		defer open.wg.Done()
		forwardTCP(ctx, request, dial, resolve, relay)
	})
	network.SetTransportProtocolHandler(tcp.ProtocolNumber, forwarder.HandlePacket)
	datagrams := make(chan struct{}, maxSessions)
	network.SetTransportProtocolHandler(udp.ProtocolNumber, udp.NewForwarder(network, func(request *udp.ForwarderRequest) bool {
		return startUDP(ctx, request, &open, datagrams, up)
	}).HandlePacket)
	echoes := make(chan struct{}, maxEchoes)
	echo := func(frame []byte) bool {
		return answerEcho(ctx, frame, endpoint, &open, echoes, up.ping)
	}
	if err := linked(); err != nil {
		cancel()
		network.Close()
		network.Wait()
		return err
	}

	writeResult := make(chan error, 1)
	go func() {
		writeResult <- writeFrames(ctx, link, endpoint)
		_ = link.Close()
	}()
	readErr := readFrames(link, endpoint, admission, echo)
	cancel()
	// A terminal read does not release a backpressured writer.
	_ = link.Close()
	network.Close()
	open.wait()
	network.Wait()
	writeErr := <-writeResult
	return errors.Join(linkError(readErr), linkError(writeErr))
}

// relaySession: a guest connection to the alias at a port Desktop named a relay for. It counts
// against that relay's own pool (token_relay.go), not the guest's shared slots.
func relaySession(tuple stack.TransportEndpointID) bool {
	destination, ok := netip.AddrFromSlice(tuple.LocalAddress.AsSlice())
	if !ok || destination != hostAliasV4 {
		return false
	}
	_, _, named := tokenRelayRouteFor(tuple.LocalPort)
	return named
}

// How long the guest may keep sending on a relay connection once Desktop has ended its side. Past it
// the carrier closes both, so a guest that never ends its own side can't hold the relay's slot.
const afterUpstreamEnds = 2 * time.Second

func linkError(err error) error {
	if errors.Is(err, net.ErrClosed) || errors.Is(err, io.EOF) {
		return nil
	}
	return err
}

func configureNetwork(network *stack.Stack, endpoint *channel.Endpoint) error {
	if err := network.CreateNIC(nicID, ethernet.New(endpoint)); err != nil {
		return fmt.Errorf("create QEMU Ethernet: %s", err)
	}
	addresses := []tcpip.ProtocolAddress{
		{Protocol: ipv4.ProtocolNumber, AddressWithPrefix: tcpip.AddressWithPrefix{Address: tcpip.AddrFromSlice(gatewayV4.AsSlice()), PrefixLen: 24}},
		{Protocol: ipv6.ProtocolNumber, AddressWithPrefix: tcpip.AddressWithPrefix{Address: tcpip.AddrFromSlice(gatewayV6.AsSlice()), PrefixLen: 64}},
	}
	for _, address := range addresses {
		if err := network.AddProtocolAddress(nicID, address, stack.AddressProperties{}); err != nil {
			return fmt.Errorf("set QEMU gateway address: %s", err)
		}
	}
	if err := network.SetSpoofing(nicID, true); err != nil {
		return fmt.Errorf("retain original reply address: %s", err)
	}
	if err := network.SetPromiscuousMode(nicID, true); err != nil {
		return fmt.Errorf("receive routed QEMU frames: %s", err)
	}
	for _, address := range []struct {
		protocol tcpip.NetworkProtocolNumber
		ip       netip.Addr
	}{{ipv4.ProtocolNumber, guestV4}, {ipv6.ProtocolNumber, guestV6}} {
		if err := network.AddStaticNeighbor(nicID, address.protocol, tcpip.AddrFromSlice(address.ip.AsSlice()), tcpip.LinkAddress(guestMAC)); err != nil {
			return fmt.Errorf("set QEMU guest neighbor: %s", err)
		}
	}
	network.SetRouteTable([]tcpip.Route{
		{Destination: header.IPv4EmptySubnet, NIC: nicID},
		{Destination: header.IPv6EmptySubnet, NIC: nicID},
	})
	return nil
}

// `relay`: a connection to one of Desktop's relays, closed soon after Desktop ends its side. Every
// other connection keeps carrying the guest's data after the upstream half-closes.
func forwardTCP(ctx context.Context, request *tcp.ForwarderRequest, dial dialDestination, resolve dnsResolver, relay bool) {
	tuple := request.ID()
	destination, destOK := netip.AddrFromSlice(tuple.LocalAddress.AsSlice())
	source, sourceOK := netip.AddrFromSlice(tuple.RemoteAddress.AsSlice())
	if !destOK || !sourceOK || tuple.LocalPort == 0 || (source != guestV4 && source != guestV6) {
		request.Complete(true)
		return
	}
	if destination == gatewayV4 || destination == gatewayV6 {
		if tuple.LocalPort != dnsPort || resolve == nil {
			request.Complete(true)
			return
		}
		if guest, endpoint := acceptTCP(ctx, request); guest != nil {
			serveTCPDNS(ctx, guest, resolve)
			drainGuest(ctx, endpoint)
		}
		return
	}
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	upstream, err := dial(ctx, netip.AddrPortFrom(destination, tuple.LocalPort))
	if err != nil {
		// Do not complete the guest handshake when the real destination failed.
		request.Complete(true)
		return
	}
	defer upstream.Close()
	stopUpstream := context.AfterFunc(ctx, func() { _ = upstream.Close() })
	defer stopUpstream()

	guest, endpoint := acceptTCP(ctx, request)
	if guest == nil {
		return
	}
	defer guest.Close()
	// Last, before the session slot is released: the guest-side endpoint is finished.
	defer drainGuest(ctx, endpoint)
	stopGuest := context.AfterFunc(ctx, func() { _ = guest.Close() })
	defer stopGuest()
	finished := make(chan struct{})
	go func() {
		defer close(finished)
		if _, err := io.Copy(upstream, guest); err != nil {
			cancel()
			return
		}
		if half, ok := upstream.(interface{ CloseWrite() error }); ok {
			_ = half.CloseWrite()
		}
	}()
	if _, err := io.Copy(guest, upstream); err != nil {
		cancel()
	} else {
		_ = guest.CloseWrite()
	}
	if !relay {
		<-finished
		return
	}
	select {
	case <-finished:
	case <-time.After(afterUpstreamEnds):
		cancel()
		<-finished
	}
}

// How long a finished session may wait for the guest to take what is still queued for it. A guest
// that keeps its window shut (and answers every probe) would otherwise keep the endpoint and its
// send buffer in memory for as long as it likes, after its session slot was released.
var guestDrainTimeout = 30 * time.Second

// drainGuest returns once the guest-side endpoint is finished: closed, timed-wait or failed. Past
// guestDrainTimeout, or once the carrier stops, it aborts the endpoint, which frees its buffers.
// The caller holds its session slot until then, so at most maxSessions endpoints exist at once.
func drainGuest(ctx context.Context, endpoint tcpip.Endpoint) {
	deadline := time.NewTimer(guestDrainTimeout)
	defer deadline.Stop()
	poll := time.NewTicker(20 * time.Millisecond)
	defer poll.Stop()
	for {
		switch tcp.EndpointState(endpoint.State()) {
		case tcp.StateClose, tcp.StateTimeWait, tcp.StateError:
			return
		}
		select {
		case <-ctx.Done():
			endpoint.Abort()
			return
		case <-deadline.C:
			endpoint.Abort()
			return
		case <-poll.C:
		}
	}
}

func acceptTCP(ctx context.Context, request *tcp.ForwarderRequest) (*gonet.TCPConn, tcpip.Endpoint) {
	if ctx.Err() != nil {
		request.Complete(true)
		return nil, nil
	}
	var notifications waiter.Queue
	handshakeDone := make(chan struct{})
	stopWakeup := context.AfterFunc(ctx, func() {
		// CreateEndpoint registers its waiter internally and has no context.
		// Repeat only during shutdown in case cancellation precedes registration.
		wakeup := time.NewTicker(10 * time.Millisecond)
		defer wakeup.Stop()
		for {
			notifications.Notify(waiter.WritableEvents)
			select {
			case <-handshakeDone:
				return
			case <-wakeup.C:
			}
		}
	})
	incoming, failure := request.CreateEndpoint(&notifications)
	close(handshakeDone)
	stopWakeup()
	request.Complete(failure != nil)
	if failure != nil {
		return nil, nil
	}
	if ctx.Err() != nil {
		incoming.Abort()
		return nil, nil
	}
	return gonet.NewTCPConn(&notifications, incoming), incoming
}

// `echo` takes a guest echo request itself (true), before the stack could answer it for any address.
func readFrames(link io.Reader, endpoint *channel.Endpoint, admission <-chan struct{}, echo func([]byte) bool) error {
	var prefix [4]byte
	for {
		if _, err := io.ReadFull(link, prefix[:]); err != nil {
			return err
		}
		size := binary.BigEndian.Uint32(prefix[:])
		if size < header.EthernetMinimumSize || size > maxFrame {
			return fmt.Errorf("invalid QEMU Ethernet frame size %d", size)
		}
		frame := make([]byte, size)
		if _, err := io.ReadFull(link, frame); err != nil {
			return err
		}
		select {
		case <-admission:
			if !guestFrame(frame) || (echo != nil && echo(frame)) {
				continue
			}
		default:
			continue
		}
		packet := stack.NewPacketBuffer(stack.PacketBufferOptions{Payload: buffer.MakeWithData(frame)})
		endpoint.InjectInbound(0, packet)
		packet.DecRef()
	}
}

func guestFrame(frame []byte) bool {
	if len(frame) < header.EthernetMinimumSize || string(frame[6:12]) != guestMAC {
		return false
	}
	target := string(frame[:6])
	payload := frame[header.EthernetMinimumSize:]
	switch binary.BigEndian.Uint16(frame[12:14]) {
	case uint16(arp.ProtocolNumber):
		return len(payload) >= 28 && (target == gatewayMAC || target == "\xff\xff\xff\xff\xff\xff") &&
			string(payload[8:14]) == guestMAC && bytes.Equal(payload[14:18], guestV4.AsSlice()) &&
			bytes.Equal(payload[24:28], gatewayV4.AsSlice())
	case uint16(ipv4.ProtocolNumber):
		// TCP, UDP, and ICMP, of which `answerEcho` takes only an echo request and the rest is dropped.
		return target == gatewayMAC && len(payload) >= header.IPv4MinimumSize &&
			(payload[9] == byte(tcp.ProtocolNumber) || payload[9] == byte(udp.ProtocolNumber) || payload[9] == icmpV4) &&
			bytes.Equal(payload[12:16], guestV4.AsSlice())
	case uint16(ipv6.ProtocolNumber):
		if len(payload) < header.IPv6MinimumSize || !bytes.Equal(payload[8:24], guestV6.AsSlice()) {
			return false
		}
		if payload[6] == byte(tcp.ProtocolNumber) || payload[6] == byte(udp.ProtocolNumber) {
			return target == gatewayMAC
		}
		if payload[6] == icmpV6 && len(payload) > header.IPv6MinimumSize && payload[40] == icmpV6EchoRequest {
			return target == gatewayMAC
		}
		// Only guest neighbor discovery for the gateway is needed on this link.
		return payload[6] == 58 && len(payload) >= 64 && payload[40] == 135 &&
			bytes.Equal(payload[48:64], gatewayV6.AsSlice())
	default:
		return false
	}
}

func writeFrames(ctx context.Context, link io.Writer, endpoint *channel.Endpoint) error {
	for {
		packet := endpoint.ReadContext(ctx)
		if packet == nil {
			return nil
		}
		frame := packet.ToView()
		packet.DecRef()
		var prefix [4]byte
		binary.BigEndian.PutUint32(prefix[:], uint32(frame.Size()))
		out := net.Buffers{prefix[:], frame.AsSlice()}
		_, err := out.WriteTo(link)
		frame.Release()
		if err != nil {
			return err
		}
	}
}
