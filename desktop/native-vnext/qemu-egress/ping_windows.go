package main

import (
	"context"
	"errors"
	"net/netip"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

// Windows gives an unelevated process ICMP echo through the IP Helper API, as its own `ping` uses.
var (
	ipHelper        = windows.NewLazySystemDLL("iphlpapi.dll")
	icmpCreateFile  = ipHelper.NewProc("IcmpCreateFile")
	icmpCloseHandle = ipHelper.NewProc("IcmpCloseHandle")
	icmpSendEcho    = ipHelper.NewProc("IcmpSendEcho")
)

// ICMP_ECHO_REPLY on 64-bit Windows: Address, Status, RoundTripTime, DataSize, Reserved, Data, Options.
type icmpEchoReply struct {
	address       uint32
	status        uint32
	roundTripTime uint32
	dataSize      uint16
	reserved      uint16
	data          uintptr
	options       [16]byte
}

// systemPing sends one IPv4 echo from this computer and returns the data its reply carried.
// IPv6 echo is not offered on Windows; the guest sees a lost echo.
func systemPing(ctx context.Context, target netip.Addr, data []byte) ([]byte, error) {
	if !target.Is4() || len(data) > 65500 {
		return nil, errors.New("echo is unavailable for this destination")
	}
	handle, _, err := icmpCreateFile.Call()
	if handle == uintptr(windows.InvalidHandle) {
		return nil, err
	}
	defer icmpCloseHandle.Call(handle)
	timeout := echoTimeout
	if deadline, ok := ctx.Deadline(); ok {
		timeout = time.Until(deadline)
	}
	if timeout <= 0 {
		return nil, context.DeadlineExceeded
	}
	address := target.As4()
	// IPAddr is the address in network byte order, as its four bytes lie in memory.
	destination := *(*uint32)(unsafe.Pointer(&address[0]))
	reply := make([]byte, int(unsafe.Sizeof(icmpEchoReply{}))+len(data)+8+64)
	var request unsafe.Pointer
	if len(data) > 0 {
		request = unsafe.Pointer(&data[0])
	}
	count, _, err := icmpSendEcho.Call(handle, uintptr(destination), uintptr(request), uintptr(len(data)), 0,
		uintptr(unsafe.Pointer(&reply[0])), uintptr(len(reply)), uintptr(timeout/time.Millisecond))
	if count == 0 {
		return nil, err
	}
	answer := (*icmpEchoReply)(unsafe.Pointer(&reply[0]))
	if answer.status != 0 || answer.address != destination || int(answer.dataSize) != len(data) {
		return nil, errors.New("no echo reply")
	}
	if len(data) == 0 {
		return []byte{}, nil
	}
	start := answer.data - uintptr(unsafe.Pointer(&reply[0]))
	if start > uintptr(len(reply)) || uintptr(len(reply))-start < uintptr(len(data)) {
		return nil, errors.New("invalid echo reply")
	}
	return append([]byte(nil), reply[start:start+uintptr(len(data))]...), nil
}
