package main

import (
	"bytes"
	"context"
	"net"
	"net/netip"
	"time"

	"golang.org/x/net/icmp"
	"golang.org/x/net/ipv4"
	"golang.org/x/net/ipv6"
)

// systemPing sends one echo from this Mac with an unprivileged ICMP datagram socket, as macOS's
// own `ping` may, and returns the data its reply carried.
func systemPing(ctx context.Context, target netip.Addr, data []byte) ([]byte, error) {
	network, address, protocol := "udp4", "0.0.0.0", 1
	var request, reply icmp.Type = ipv4.ICMPTypeEcho, ipv4.ICMPTypeEchoReply
	if target.Is6() {
		network, address, protocol = "udp6", "::", 58
		request, reply = ipv6.ICMPTypeEchoRequest, ipv6.ICMPTypeEchoReply
	}
	connection, err := icmp.ListenPacket(network, address)
	if err != nil {
		return nil, err
	}
	defer connection.Close()
	stop := context.AfterFunc(ctx, func() { _ = connection.Close() })
	defer stop()
	deadline, ok := ctx.Deadline()
	if !ok {
		deadline = time.Now().Add(echoTimeout)
	}
	if err := connection.SetDeadline(deadline); err != nil {
		return nil, err
	}
	// A fixed identifier: the kernel keys an ICMP datagram socket's replies to the socket itself.
	sequence := int(time.Now().UnixNano() & 0xffff)
	wire, err := (&icmp.Message{Type: request, Body: &icmp.Echo{ID: 0x4f42, Seq: sequence, Data: data}}).Marshal(nil)
	if err != nil {
		return nil, err
	}
	peer := &net.UDPAddr{IP: target.AsSlice()}
	if _, err := connection.WriteTo(wire, peer); err != nil {
		return nil, err
	}
	buffer := make([]byte, 65535)
	for {
		size, from, err := connection.ReadFrom(buffer)
		if err != nil {
			return nil, err
		}
		answered, ok := from.(*net.UDPAddr)
		if !ok || !answered.IP.Equal(peer.IP) {
			continue
		}
		message, err := icmp.ParseMessage(protocol, buffer[:size])
		if err != nil || message.Type != reply {
			continue
		}
		echo, ok := message.Body.(*icmp.Echo)
		if !ok || echo.Seq != sequence || !bytes.Equal(echo.Data, data) {
			continue
		}
		return echo.Data, nil
	}
}
