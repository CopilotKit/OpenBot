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

func serve(ctx context.Context, link *net.UnixConn, admission <-chan struct{}, dial dialDestination, resolve dnsResolver, linked func() error) error {
    ctx, cancel := context.WithCancel(ctx)
    defer cancel()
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
    if resolve != nil {
        if err := installDNS(ctx, network, resolve); err != nil {
            cancel()
            network.Close()
            network.Wait()
            return err
        }
    }
    open := sessions{ctx: ctx}
    limits := make(chan struct{}, maxSessions)
    forwarder := tcp.NewForwarder(network, 0, maxSessions, func(request *tcp.ForwarderRequest) {
        select {
        case limits <- struct{}{}:
            defer func() { <-limits }()
        default:
            request.Complete(true)
            return
        }
        if !open.start() {
            request.Complete(true)
            return
        }
        defer open.wg.Done()
        forwardTCP(ctx, request, dial, resolve)
    })
    network.SetTransportProtocolHandler(tcp.ProtocolNumber, forwarder.HandlePacket)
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
    readErr := readFrames(link, endpoint, admission)
    cancel()
    network.Close()
    open.wait()
    network.Wait()
    writeErr := <-writeResult
    return errors.Join(linkError(readErr), linkError(writeErr))
}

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

func forwardTCP(ctx context.Context, request *tcp.ForwarderRequest, dial dialDestination, resolve dnsResolver) {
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
        if guest := acceptTCP(ctx, request); guest != nil {
            serveTCPDNS(ctx, guest, resolve)
        }
        return
    }
    upstream, err := dial(ctx, netip.AddrPortFrom(destination, tuple.LocalPort))
    if err != nil {
        // Do not complete the guest handshake when the real destination failed.
        request.Complete(true)
        return
    }
    defer upstream.Close()
    stopUpstream := context.AfterFunc(ctx, func() { _ = upstream.Close() })
    defer stopUpstream()

    guest := acceptTCP(ctx, request)
    if guest == nil {
        return
    }
    defer guest.Close()
    stopGuest := context.AfterFunc(ctx, func() { _ = guest.Close() })
    defer stopGuest()
    finished := make(chan struct{})
    go func() {
        defer close(finished)
        _, _ = io.Copy(upstream, guest)
        if half, ok := upstream.(interface{ CloseWrite() error }); ok {
            _ = half.CloseWrite()
        }
    }()
    _, _ = io.Copy(guest, upstream)
    _ = guest.CloseWrite()
    <-finished
}

func acceptTCP(ctx context.Context, request *tcp.ForwarderRequest) *gonet.TCPConn {
    if ctx.Err() != nil {
        request.Complete(true)
        return nil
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
        return nil
    }
    if ctx.Err() != nil {
        incoming.Abort()
        return nil
    }
    return gonet.NewTCPConn(&notifications, incoming)
}

func readFrames(link io.Reader, endpoint *channel.Endpoint, admission <-chan struct{}) error {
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
            if !guestFrame(frame) {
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
        if target != gatewayMAC || len(payload) < header.IPv4MinimumSize || !bytes.Equal(payload[12:16], guestV4.AsSlice()) {
            return false
        }
        if payload[9] == byte(tcp.ProtocolNumber) {
            return true
        }
        offset := int(payload[0]&0x0f) * 4
        return payload[9] == byte(udp.ProtocolNumber) && offset >= header.IPv4MinimumSize &&
            bytes.Equal(payload[16:20], gatewayV4.AsSlice()) && isDNSPort(payload, offset)
    case uint16(ipv6.ProtocolNumber):
        if len(payload) < header.IPv6MinimumSize || !bytes.Equal(payload[8:24], guestV6.AsSlice()) {
            return false
        }
        if payload[6] == byte(tcp.ProtocolNumber) {
            return target == gatewayMAC
        }
        if payload[6] == byte(udp.ProtocolNumber) {
            return target == gatewayMAC && bytes.Equal(payload[24:40], gatewayV6.AsSlice()) && isDNSPort(payload, header.IPv6MinimumSize)
        }
        // Only guest neighbor discovery for the gateway is needed on this link.
        return payload[6] == 58 && len(payload) >= 64 && payload[40] == 135 &&
            bytes.Equal(payload[48:64], gatewayV6.AsSlice())
    default:
        return false
    }
}

func isDNSPort(packet []byte, offset int) bool {
    return len(packet) >= offset+8 && binary.BigEndian.Uint16(packet[offset+2:offset+4]) == dnsPort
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
