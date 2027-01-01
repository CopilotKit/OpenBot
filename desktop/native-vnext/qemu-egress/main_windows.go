//go:build windows && amd64

package main

import (
	"encoding/binary"
	"fmt"
	"net"
	"net/netip"
	"unsafe"

	"golang.org/x/sys/windows"
)

// Windows QEMU's stream netdev reaches the carrier over loopback TCP (the same 4-byte length
// framing as the Mac's Unix socket). Loopback is open to every local process, so only the
// connection the kernel attributes to the launcher's owned QEMU PID is kept.

const (
	tcpTableOwnerPIDAll = 5
	tcpStateEstablished = 5
	tcpRowBytes         = 24
	maxTCPTableBytes    = 16 * 1024 * 1024
)

var getExtendedTCPTable = windows.NewLazySystemDLL("iphlpapi.dll").NewProc("GetExtendedTcpTable")

// openLink listens on an ephemeral loopback port and reports it on the readiness line.
func openLink() (net.Listener, string, error) {
	listener, err := net.ListenTCP("tcp4", &net.TCPAddr{IP: net.IPv4(127, 0, 0, 1), Port: 0})
	if err != nil {
		return nil, "", fmt.Errorf("listen for QEMU Ethernet: %w", err)
	}
	port := listener.Addr().(*net.TCPAddr).Port
	if port < 1 || port > 65535 {
		_ = listener.Close()
		return nil, "", fmt.Errorf("invalid QEMU link port")
	}
	// Fixed width, so the launcher reads an exact frame.
	return listener, fmt.Sprintf("READY %05d", port), nil
}

func validPeer(conn net.Conn, expected int) bool {
	local, localOK := conn.LocalAddr().(*net.TCPAddr)
	remote, remoteOK := conn.RemoteAddr().(*net.TCPAddr)
	if !localOK || !remoteOK || expected < 2 {
		return false
	}
	ours, oursOK := netip.AddrFromSlice(local.IP.To4())
	peer, peerOK := netip.AddrFromSlice(remote.IP.To4())
	loopback := netip.MustParseAddr("127.0.0.1")
	if !oursOK || !peerOK || ours != loopback || peer != loopback {
		return false
	}
	rows, err := tcpRows()
	if err != nil {
		return false
	}
	// The peer's own row: its local end is our remote end, and its remote end is our listener.
	return ownsConnection(rows, uint32(expected),
		netip.AddrPortFrom(peer, uint16(remote.Port)),
		netip.AddrPortFrom(ours, uint16(local.Port)))
}

type tcpRow struct {
	state  uint32
	local  netip.AddrPort
	remote netip.AddrPort
	pid    uint32
}

func ownsConnection(rows []tcpRow, pid uint32, local, remote netip.AddrPort) bool {
	matches := 0
	owned := false
	for _, row := range rows {
		if row.state == tcpStateEstablished && row.local == local && row.remote == remote {
			matches++
			owned = row.pid == pid
		}
	}
	return matches == 1 && owned
}

func tcpRows() ([]tcpRow, error) {
	var size uint32
	for attempt := 0; attempt < 3; attempt++ {
		buffer := make([]byte, size)
		var pointer unsafe.Pointer
		if len(buffer) > 0 {
			pointer = unsafe.Pointer(&buffer[0])
		}
		status, _, _ := getExtendedTCPTable.Call(uintptr(pointer), uintptr(unsafe.Pointer(&size)), 0,
			windows.AF_INET, tcpTableOwnerPIDAll, 0)
		if windows.Errno(status) == windows.ERROR_INSUFFICIENT_BUFFER && size >= 4 && size <= maxTCPTableBytes {
			continue
		}
		if status != 0 {
			return nil, windows.Errno(status)
		}
		if int(size) > len(buffer) || size < 4 {
			return nil, fmt.Errorf("invalid TCP table")
		}
		count := binary.LittleEndian.Uint32(buffer[:4])
		if uint64(count) > uint64(size-4)/tcpRowBytes {
			return nil, fmt.Errorf("invalid TCP table")
		}
		rows := make([]tcpRow, 0, count)
		for index := uint32(0); index < count; index++ {
			raw := buffer[4+index*tcpRowBytes : 4+(index+1)*tcpRowBytes]
			rows = append(rows, tcpRow{
				state:  binary.LittleEndian.Uint32(raw[0:4]),
				local:  netip.AddrPortFrom(netip.AddrFrom4([4]byte(raw[4:8])), binary.BigEndian.Uint16(raw[8:10])),
				remote: netip.AddrPortFrom(netip.AddrFrom4([4]byte(raw[12:16])), binary.BigEndian.Uint16(raw[16:18])),
				pid:    binary.LittleEndian.Uint32(raw[20:24]),
			})
		}
		return rows, nil
	}
	return nil, fmt.Errorf("the TCP table kept growing")
}
