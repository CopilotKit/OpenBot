package main

import (
	"context"
	"net"
	"net/netip"
	"time"

	"golang.org/x/net/dns/dnsmessage"
	"gvisor.dev/gvisor/pkg/tcpip/adapters/gonet"
	"gvisor.dev/gvisor/pkg/tcpip/transport/udp"
	"gvisor.dev/gvisor/pkg/waiter"
)

// A Bot's UDP, as its shell has it in Regular's computer container: DNS to the gateway is the
// carrier's own resolver, as over TCP; anything else goes out from this computer past the floor.

const (
	// A flow with no datagram either way for this long ends, and frees its slot.
	udpIdle = 30 * time.Second
	// The largest DNS answer a plain UDP client takes; a longer one says "truncated", and the
	// client asks again over TCP.
	dnsMaxUDP = 512
)

// startUDP runs in the stack's receive path: it takes the flow's first datagram, and the flow
// itself goes on in its own goroutine. False: the stack answers "port unreachable".
func startUDP(ctx context.Context, request *udp.ForwarderRequest, open *sessions, slots chan struct{}, up upstreams) bool {
	tuple := request.ID()
	destination, destOK := netip.AddrFromSlice(tuple.LocalAddress.AsSlice())
	source, sourceOK := netip.AddrFromSlice(tuple.RemoteAddress.AsSlice())
	if !destOK || !sourceOK || tuple.LocalPort == 0 || (source != guestV4 && source != guestV6) {
		return false
	}
	gateway := destination == gatewayV4 || destination == gatewayV6
	if gateway && (tuple.LocalPort != dnsPort || up.resolve == nil) {
		return false
	}
	if !gateway && up.dialUDP == nil {
		return false
	}
	select {
	case slots <- struct{}{}:
	default:
		return false
	}
	if !open.start() {
		<-slots
		return false
	}
	var notifications waiter.Queue
	incoming, failure := request.CreateEndpoint(&notifications)
	if failure != nil {
		open.wg.Done()
		<-slots
		return true
	}
	guest := gonet.NewUDPConn(&notifications, incoming)
	go func() {
		defer open.wg.Done()
		defer func() { <-slots }()
		defer guest.Close()
		if gateway {
			serveUDPDNS(ctx, guest, up.resolve)
			return
		}
		relayUDP(ctx, guest, netip.AddrPortFrom(destination, tuple.LocalPort), up.dialUDP)
	}()
	return true
}

func relayUDP(ctx context.Context, guest net.Conn, target netip.AddrPort, dial dialDestination) {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	upstream, err := dial(ctx, target)
	if err != nil {
		return
	}
	defer upstream.Close()
	stop := context.AfterFunc(ctx, func() {
		_ = guest.Close()
		_ = upstream.Close()
	})
	defer stop()
	finished := make(chan struct{})
	go func() {
		defer close(finished)
		defer cancel()
		copyDatagrams(guest, upstream)
	}()
	copyDatagrams(upstream, guest)
	cancel()
	<-finished
}

// copyDatagrams copies whole datagrams from `from` to `to` until either fails or `from` is idle.
func copyDatagrams(to, from net.Conn) {
	packet := make([]byte, 65535)
	for {
		if err := from.SetReadDeadline(time.Now().Add(udpIdle)); err != nil {
			return
		}
		size, err := from.Read(packet)
		if err != nil {
			return
		}
		if _, err := to.Write(packet[:size]); err != nil {
			return
		}
	}
}

func serveUDPDNS(ctx context.Context, guest net.Conn, resolve dnsResolver) {
	stop := context.AfterFunc(ctx, func() { _ = guest.Close() })
	defer stop()
	var packet [dnsMaxRequest]byte
	for {
		if err := guest.SetReadDeadline(time.Now().Add(2 * dnsTimeout)); err != nil {
			return
		}
		size, err := guest.Read(packet[:])
		if err != nil {
			return
		}
		reply := answerDNS(ctx, packet[:size], resolve)
		if len(reply) == 0 {
			continue
		}
		if len(reply) > dnsMaxUDP {
			reply = truncatedDNS(reply)
			if len(reply) == 0 {
				continue
			}
		}
		if _, err := guest.Write(reply); err != nil {
			return
		}
	}
}

// truncatedDNS is `reply` without its answers and marked truncated (RFC 1035 4.2.1).
func truncatedDNS(reply []byte) []byte {
	var message dnsmessage.Message
	if err := message.Unpack(reply); err != nil {
		return nil
	}
	message.Answers = nil
	message.Truncated = true
	wire, err := message.Pack()
	if err != nil || len(wire) > dnsMaxUDP {
		return nil
	}
	return wire
}
