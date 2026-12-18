package main

import (
    "context"
    "fmt"
    "net"
    "net/netip"
    "time"
)

type dialDestination func(context.Context, netip.AddrPort) (net.Conn, error)

var forbidden = []netip.Prefix{
    netip.MustParsePrefix("0.0.0.0/8"),
    netip.MustParsePrefix("100.100.100.200/32"),
    netip.MustParsePrefix("::/96"),
    netip.MustParsePrefix("64:ff9b::/96"),
    netip.MustParsePrefix("64:ff9b:1::/48"),
    netip.MustParsePrefix("fd00:ec2::254/128"),
    netip.MustParsePrefix("fd20:ce::254/128"),
}

func permittedAddress(ip netip.Addr, local []net.Addr) bool {
    if !ip.IsValid() || ip.Is4In6() || ip.Zone() != "" || !ip.IsGlobalUnicast() {
        return false
    }
    for _, prefix := range forbidden {
        if prefix.Contains(ip) {
            return false
        }
    }
    for _, address := range local {
        var localIP net.IP
        switch candidate := address.(type) {
        case *net.IPNet:
            localIP = candidate.IP
        case *net.IPAddr:
            localIP = candidate.IP
        }
        onMac, valid := netip.AddrFromSlice(localIP)
        if !valid {
            // An unexpected host address representation must not weaken the local floor.
            return false
        }
        if onMac.Unmap() == ip {
            return false
        }
    }
    return true
}

func literalDial(ctx context.Context, target netip.AddrPort) (net.Conn, error) {
    local, err := net.InterfaceAddrs()
    if err != nil {
        return nil, fmt.Errorf("read Mac interface addresses: %w", err)
    }
    if target.Port() == 0 || !permittedAddress(target.Addr(), local) {
        return nil, fmt.Errorf("destination is unavailable to the guest")
    }
    timeout := net.Dialer{Timeout: 2 * time.Second}
    // Keep the same address family and literal chosen by stock Computer.
    if target.Addr().Is4() {
        return timeout.DialContext(ctx, "tcp4", target.String())
    }
    return timeout.DialContext(ctx, "tcp6", target.String())
}
