package main

import (
	"context"
	"encoding/binary"
	"net/netip"
	"time"

	"gvisor.dev/gvisor/pkg/buffer"
	"gvisor.dev/gvisor/pkg/tcpip"
	tcpipchecksum "gvisor.dev/gvisor/pkg/tcpip/checksum"
	"gvisor.dev/gvisor/pkg/tcpip/header"
	"gvisor.dev/gvisor/pkg/tcpip/link/channel"
	"gvisor.dev/gvisor/pkg/tcpip/stack"
)

// A Bot's `ping` in Regular's computer container reaches the internet with CAP_NET_RAW. Here the
// carrier sends the same echo from this computer (`pinger`) and answers the guest with the real
// reply, or with nothing, as a lost echo looks. It never answers for an address itself.

const (
	icmpV4             = 1
	icmpV6             = 58
	icmpV4EchoRequest  = 8
	icmpV4EchoReply    = 0
	icmpV6EchoRequest  = 128
	icmpV6EchoReply    = 129
	echoTimeout        = 2 * time.Second
	maxEchoes          = 16
	ethernetHeaderSize = header.EthernetMinimumSize
)

// pinger sends one echo with `data` to `target` and returns the data the reply carried.
type pinger func(ctx context.Context, target netip.Addr, data []byte) ([]byte, error)

// An echo request the guest sent: where to, and its identifier, sequence and data.
type echoRequest struct {
	target   netip.Addr
	id, seq  uint16
	data     []byte
	version6 bool
}

// parseEcho reads a guest frame's ICMP echo request. `icmp` is false for anything not ICMP,
// which the stack handles; an ICMP frame that is not a well-formed echo request is dropped.
func parseEcho(frame []byte) (request echoRequest, icmp, ok bool) {
	if len(frame) < ethernetHeaderSize {
		return request, false, false
	}
	payload := frame[ethernetHeaderSize:]
	switch binary.BigEndian.Uint16(frame[12:14]) {
	case uint16(header.IPv4ProtocolNumber):
		if len(payload) < header.IPv4MinimumSize || payload[9] != icmpV4 {
			return request, false, false
		}
		ip := header.IPv4(payload)
		size := int(ip.HeaderLength())
		total := int(ip.TotalLength())
		// No options, no fragments: a plain echo as `ping` sends it.
		if size != header.IPv4MinimumSize || total < size+header.ICMPv4MinimumSize || total > len(payload) ||
			ip.More() || ip.FragmentOffset() != 0 {
			return request, true, false
		}
		message := header.ICMPv4(payload[size:total])
		if message.Type() != icmpV4EchoRequest || message.Code() != 0 {
			return request, true, false
		}
		target := netip.AddrFrom4([4]byte(ip.DestinationAddressSlice()))
		return echoRequest{target: target, id: message.Ident(), seq: message.Sequence(),
			data: append([]byte(nil), message.Payload()...)}, true, true
	case uint16(header.IPv6ProtocolNumber):
		if len(payload) < header.IPv6MinimumSize || payload[6] != icmpV6 {
			return request, false, false
		}
		ip := header.IPv6(payload)
		end := header.IPv6MinimumSize + int(ip.PayloadLength())
		if end > len(payload) || end < header.IPv6MinimumSize+header.ICMPv6EchoMinimumSize {
			return request, true, false
		}
		message := header.ICMPv6(payload[header.IPv6MinimumSize:end])
		if message.Type() != icmpV6EchoRequest {
			// Neighbor discovery is the stack's.
			return request, false, false
		}
		if message.Code() != 0 {
			return request, true, false
		}
		target := netip.AddrFrom16([16]byte(ip.DestinationAddressSlice()))
		return echoRequest{target: target, id: message.Ident(), seq: message.Sequence(),
			data: append([]byte(nil), message.Payload()...), version6: true}, true, true
	}
	return request, false, false
}

// echoReply is the frame that answers `request` from its target with `data`.
func echoReply(request echoRequest, data []byte) []byte {
	if !request.version6 {
		frame := make([]byte, ethernetHeaderSize+header.IPv4MinimumSize+header.ICMPv4MinimumSize+len(data))
		ethernetHeader(frame, header.IPv4ProtocolNumber)
		ip := header.IPv4(frame[ethernetHeaderSize:])
		ip.Encode(&header.IPv4Fields{
			TotalLength: uint16(len(frame) - ethernetHeaderSize), TTL: 64, Protocol: icmpV4,
			SrcAddr: tcpipAddress(request.target), DstAddr: tcpipAddress(guestV4),
		})
		ip.SetChecksum(^ip.CalculateChecksum())
		message := header.ICMPv4(frame[ethernetHeaderSize+header.IPv4MinimumSize:])
		message.SetType(icmpV4EchoReply)
		message.SetIdent(request.id)
		message.SetSequence(request.seq)
		copy(message.Payload(), data)
		message.SetChecksum(0)
		message.SetChecksum(^checksum(message))
		return frame
	}
	frame := make([]byte, ethernetHeaderSize+header.IPv6MinimumSize+header.ICMPv6EchoMinimumSize+len(data))
	ethernetHeader(frame, header.IPv6ProtocolNumber)
	ip := header.IPv6(frame[ethernetHeaderSize:])
	size := len(frame) - ethernetHeaderSize - header.IPv6MinimumSize
	ip.Encode(&header.IPv6Fields{
		PayloadLength: uint16(size), TransportProtocol: icmpV6, HopLimit: 64,
		SrcAddr: tcpipAddress(request.target), DstAddr: tcpipAddress(guestV6),
	})
	message := header.ICMPv6(frame[ethernetHeaderSize+header.IPv6MinimumSize:])
	message.SetType(icmpV6EchoReply)
	message.SetIdent(request.id)
	message.SetSequence(request.seq)
	copy(message.Payload(), data)
	message.SetChecksum(header.ICMPv6Checksum(header.ICMPv6ChecksumParams{
		Header: message, Src: tcpipAddress(request.target), Dst: tcpipAddress(guestV6),
	}))
	return frame
}

func ethernetHeader(frame []byte, protocol tcpip.NetworkProtocolNumber) {
	copy(frame[0:6], guestMAC)
	copy(frame[6:12], gatewayMAC)
	binary.BigEndian.PutUint16(frame[12:14], uint16(protocol))
}

func checksum(data []byte) uint16 {
	return tcpipchecksum.Checksum(data, 0)
}

func tcpipAddress(ip netip.Addr) tcpip.Address {
	return tcpip.AddrFromSlice(ip.AsSlice())
}

// answerEcho takes every guest ICMP frame but neighbor discovery (true). An echo request to a
// destination past the floor goes out from this computer; its reply is queued to the guest.
func answerEcho(ctx context.Context, frame []byte, endpoint *channel.Endpoint, open *sessions, slots chan struct{}, ping pinger) bool {
	request, icmp, ok := parseEcho(frame)
	if !icmp {
		return false
	}
	if !ok || ping == nil || request.target == gatewayV4 || request.target == gatewayV6 {
		return true
	}
	select {
	case slots <- struct{}{}:
	default:
		return true
	}
	if !open.start() {
		<-slots
		return true
	}
	go func() {
		defer open.wg.Done()
		defer func() { <-slots }()
		if floor(request.target) != nil {
			return
		}
		ctx, cancel := context.WithTimeout(ctx, echoTimeout)
		defer cancel()
		data, err := ping(ctx, request.target, request.data)
		if err != nil || ctx.Err() != nil {
			return
		}
		var packets stack.PacketBufferList
		packets.PushBack(stack.NewPacketBuffer(stack.PacketBufferOptions{Payload: buffer.MakeWithData(echoReply(request, data))}))
		_, _ = endpoint.WritePackets(packets)
		packets.DecRef()
	}()
	return true
}
