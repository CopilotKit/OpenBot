package main

import (
	"context"
	"encoding/binary"
	"io"
	"net"
	"net/netip"
	"runtime"
	"testing"
	"time"

	"gvisor.dev/gvisor/pkg/buffer"
	"gvisor.dev/gvisor/pkg/tcpip"
	"gvisor.dev/gvisor/pkg/tcpip/header"
	"gvisor.dev/gvisor/pkg/tcpip/link/channel"
	"gvisor.dev/gvisor/pkg/tcpip/link/ethernet"
	"gvisor.dev/gvisor/pkg/tcpip/network/arp"
	"gvisor.dev/gvisor/pkg/tcpip/network/ipv4"
	"gvisor.dev/gvisor/pkg/tcpip/stack"
	"gvisor.dev/gvisor/pkg/tcpip/transport/tcp"
	"gvisor.dev/gvisor/pkg/waiter"
)

// A hostile guest on the carrier's real link: its own gVisor stack, behind the framed QEMU stream.
type hostileGuest struct {
	network  *stack.Stack
	endpoint *channel.Endpoint
}

func newHostileGuest(t *testing.T, ctx context.Context, link net.Conn) *hostileGuest {
	t.Helper()
	endpoint := channel.New(1024, maxFrame, tcpip.LinkAddress(guestMAC))
	network := stack.New(stack.Options{
		NetworkProtocols:   []stack.NetworkProtocolFactory{arp.NewProtocol, ipv4.NewProtocol},
		TransportProtocols: []stack.TransportProtocolFactory{tcp.NewProtocol},
	})
	if err := network.CreateNIC(nicID, ethernet.New(endpoint)); err != nil {
		t.Fatal(err)
	}
	address := tcpip.ProtocolAddress{Protocol: ipv4.ProtocolNumber,
		AddressWithPrefix: tcpip.AddressWithPrefix{Address: tcpip.AddrFromSlice(guestV4.AsSlice()), PrefixLen: 24}}
	if err := network.AddProtocolAddress(nicID, address, stack.AddressProperties{}); err != nil {
		t.Fatal(err)
	}
	gateway := tcpip.AddrFromSlice(gatewayV4.AsSlice())
	if err := network.AddStaticNeighbor(nicID, ipv4.ProtocolNumber, gateway, tcpip.LinkAddress(gatewayMAC)); err != nil {
		t.Fatal(err)
	}
	network.SetRouteTable([]tcpip.Route{{Destination: header.IPv4EmptySubnet, Gateway: gateway, NIC: nicID}})
	// Frames out of the guest, onto the link, length-prefixed as QEMU's stream netdev sends them.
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
			out := net.Buffers{prefix[:], frame.AsSlice()}
			_, err := out.WriteTo(link)
			frame.Release()
			if err != nil {
				return
			}
		}
	}()
	// Frames from the carrier, into the guest.
	go func() {
		var prefix [4]byte
		for {
			if _, err := io.ReadFull(link, prefix[:]); err != nil {
				return
			}
			frame := make([]byte, binary.BigEndian.Uint32(prefix[:]))
			if _, err := io.ReadFull(link, frame); err != nil {
				return
			}
			packet := stack.NewPacketBuffer(stack.PacketBufferOptions{Payload: buffer.MakeWithData(frame)})
			endpoint.InjectInbound(0, packet)
			packet.DecRef()
		}
	}()
	return &hostileGuest{network: network, endpoint: endpoint}
}

// Open a connection, keep the receive window shut (a tiny buffer it never reads), and send its
// own FIN at once: the carrier's copy towards the guest lands in the carrier's send buffer, and the
// guest answers every zero-window probe, so the carrier's endpoint never finishes by itself.
func (guest *hostileGuest) openFillAndClose(t *testing.T, destination netip.AddrPort) (tcpip.Endpoint, bool) {
	var queue waiter.Queue
	endpoint, err := guest.network.NewEndpoint(tcp.ProtocolNumber, ipv4.ProtocolNumber, &queue)
	if err != nil {
		t.Fatal(err)
	}
	endpoint.SocketOptions().SetReceiveBufferSize(1, true)
	entry, events := waiter.NewChannelEntry(waiter.WritableEvents | waiter.EventErr | waiter.EventHUp)
	queue.EventRegister(&entry)
	defer queue.EventUnregister(&entry)
	switch err := endpoint.Connect(tcpip.FullAddress{NIC: nicID, Addr: tcpip.AddrFromSlice(destination.Addr().AsSlice()),
		Port: destination.Port()}); err.(type) {
	case nil, *tcpip.ErrConnectStarted:
	default:
		endpoint.Close()
		return nil, false
	}
	select {
	case <-events:
	case <-time.After(5 * time.Second):
		endpoint.Abort()
		return nil, false
	}
	if endpoint.LastError() != nil || tcp.EndpointState(endpoint.State()) != tcp.StateEstablished {
		endpoint.Abort()
		return nil, false
	}
	if err := endpoint.Shutdown(tcpip.ShutdownWrite); err != nil {
		t.Fatal(err)
	}
	return endpoint, true
}

func heapInUse() uint64 {
	runtime.GC()
	runtime.GC()
	var stats runtime.MemStats
	runtime.ReadMemStats(&stats)
	return stats.HeapAlloc
}

// A closed connection with unsent data keeps its session slot until the guest-side endpoint is
// finished (or aborted after a deadline), so at most 64 such connections are in the carrier's
// memory at once, however many the guest opens, fills and closes.
func TestAGuestCannotGrowCarrierMemoryWithClosedUnsentConnections(t *testing.T) {
	const (
		connections = 400
		payload     = 512 * 1024
	)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	carrier, guest := startHostileGuest(t, ctx, payload)
	before := heapInUse()
	var kept []tcpip.Endpoint
	opened := 0
	for i := 0; i < connections; i++ {
		if endpoint, ok := guest.openFillAndClose(t, destination(i)); ok {
			kept = append(kept, endpoint)
			opened++
		}
	}
	// Let the carrier's copies land in its send buffers.
	time.Sleep(2 * time.Second)
	grown := int64(heapInUse()) - int64(before)
	t.Logf("guest opened %d of %d connections; carrier heap grew %d MiB", opened, connections, grown>>20)
	// Unbounded, this is about connections x payload (200 MiB); bounded, at most maxSessions x
	// payload (32 MiB) plus the stacks themselves.
	if limit := int64(maxSessions*payload) + 32<<20; grown > limit {
		t.Fatalf("carrier memory grew %d MiB, over the %d MiB a 64-session limit allows", grown>>20, limit>>20)
	}
	for _, endpoint := range kept {
		endpoint.Abort()
	}
	carrier.stop()
}

// Past the drain deadline the carrier aborts a guest-side endpoint that never finishes, and its
// session slot is free again: a guest that holds them all only waits, it does not lock itself out.
func TestAStuckGuestEndpointIsAbortedAfterTheDrainDeadline(t *testing.T) {
	saved := guestDrainTimeout
	guestDrainTimeout = 300 * time.Millisecond
	defer func() { guestDrainTimeout = saved }()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	carrier, guest := startHostileGuest(t, ctx, 64*1024)
	var kept []tcpip.Endpoint
	for i := 0; i < maxSessions; i++ {
		endpoint, ok := guest.openFillAndClose(t, destination(i))
		if !ok {
			t.Fatalf("connection %d of the first %d was refused", i, maxSessions)
		}
		kept = append(kept, endpoint)
	}
	time.Sleep(time.Second)
	for i := maxSessions; i < 2*maxSessions; i++ {
		endpoint, ok := guest.openFillAndClose(t, destination(i))
		if !ok {
			t.Fatalf("connection %d was refused after the drain deadline freed every slot", i)
		}
		kept = append(kept, endpoint)
	}
	for _, endpoint := range kept {
		endpoint.Abort()
	}
	carrier.stop()
}

func destination(i int) netip.AddrPort {
	return netip.AddrPortFrom(netip.AddrFrom4([4]byte{203, 0, 113, byte(1 + i%200)}), uint16(20000+i))
}

type runningCarrier struct {
	cancel func()
	links  []net.Conn
	served chan error
	guest  *hostileGuest
}

func (carrier *runningCarrier) stop() {
	carrier.cancel()
	for _, link := range carrier.links {
		_ = link.Close()
	}
	<-carrier.served
	carrier.guest.network.Close()
	carrier.guest.network.Wait()
}

// The real carrier (serve) on one end of the link and a hostile guest on the other. Every
// destination answers with `payload` bytes, then closes, as a server sending a file does.
func startHostileGuest(t *testing.T, ctx context.Context, payload int) (*runningCarrier, *hostileGuest) {
	ctx, cancel := context.WithCancel(ctx)
	carrierSide, guestSide := net.Pipe()
	admission := make(chan struct{})
	close(admission)
	data := make([]byte, payload)
	dial := func(ctx context.Context, _ netip.AddrPort) (net.Conn, error) {
		upstream, server := net.Pipe()
		go func() {
			defer server.Close()
			go func() { _, _ = io.Copy(io.Discard, server) }()
			_, _ = server.Write(data)
		}()
		return upstream, nil
	}
	served := make(chan error, 1)
	go func() {
		served <- serve(ctx, carrierSide, admission, upstreams{dial: dial}, func() error { return nil })
	}()

	guest := newHostileGuest(t, ctx, guestSide)
	return &runningCarrier{cancel: cancel, links: []net.Conn{carrierSide, guestSide}, served: served, guest: guest}, guest
}
