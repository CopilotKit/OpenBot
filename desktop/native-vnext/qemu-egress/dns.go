package main

import (
    "context"
    "encoding/binary"
    "errors"
    "io"
    "net"
    "net/netip"
    "strings"
    "time"

    "golang.org/x/net/dns/dnsmessage"
)

const (
    dnsPort       = 53
    dnsMaxRequest = 4096
    dnsMaxTCP     = 65535
    dnsTimeout    = 2 * time.Second
)

type dnsResolver func(context.Context, string) ([]netip.Addr, error)

func lookupSystem(ctx context.Context, name string) ([]netip.Addr, error) {
    // Use Darwin's normal resolver selection, including interface-specific DNS.
    return net.DefaultResolver.LookupNetIP(ctx, "ip", name)
}

func serveTCPDNS(ctx context.Context, connection net.Conn, resolve dnsResolver) {
    defer connection.Close()
    stop := context.AfterFunc(ctx, func() { _ = connection.Close() })
    defer stop()
    var prefix [2]byte
    var packet [dnsMaxRequest]byte
    for {
        if err := connection.SetDeadline(time.Now().Add(2 * dnsTimeout)); err != nil {
            return
        }
        if _, err := io.ReadFull(connection, prefix[:]); err != nil {
            return
        }
        size := int(binary.BigEndian.Uint16(prefix[:]))
        if size == 0 || size > len(packet) {
            return
        }
        if _, err := io.ReadFull(connection, packet[:size]); err != nil {
            return
        }
        reply := answerDNS(ctx, packet[:size], resolve)
        if len(reply) == 0 {
            return
        }
        binary.BigEndian.PutUint16(prefix[:], uint16(len(reply)))
        framed := net.Buffers{prefix[:], reply}
        if _, err := framed.WriteTo(connection); err != nil {
            return
        }
    }
}

func answerDNS(ctx context.Context, packet []byte, resolve dnsResolver) []byte {
    var request dnsmessage.Message
    if err := request.Unpack(packet); err != nil || request.Response {
        return nil
    }
    reply := dnsmessage.Message{Header: dnsmessage.Header{
        ID: request.ID, Response: true, OpCode: request.OpCode,
        RecursionDesired: request.RecursionDesired, RecursionAvailable: true,
    }}
    if request.OpCode != 0 {
        reply.RCode = dnsmessage.RCodeNotImplemented
        return packDNSReply(reply)
    }
    if request.Truncated || len(request.Questions) != 1 ||
        len(request.Answers) > 0 || len(request.Authorities) > 0 || len(request.Additionals) > 1 {
        reply.RCode = dnsmessage.RCodeFormatError
        return packDNSReply(reply)
    }
    if len(request.Additionals) == 1 {
        option := request.Additionals[0].Header
        if option.Type != dnsmessage.TypeOPT || option.Name.String() != "." || option.TTL>>16&0xff != 0 {
            reply.RCode = dnsmessage.RCodeFormatError
            return packDNSReply(reply)
        }
    }
    question := request.Questions[0]
    reply.Questions = request.Questions
    name := question.Name.String()
    switch {
    case !validDNSName(name):
        reply.RCode = dnsmessage.RCodeFormatError
    case question.Class != dnsmessage.ClassINET || (question.Type != dnsmessage.TypeA && question.Type != dnsmessage.TypeAAAA):
        reply.RCode = dnsmessage.RCodeNotImplemented
    default:
        lookup, cancel := context.WithTimeout(ctx, dnsTimeout)
        addresses, err := resolve(lookup, name)
        cancel()
        if err != nil {
            var denied *net.DNSError
            if errors.As(err, &denied) && denied.IsNotFound {
                reply.RCode = dnsmessage.RCodeNameError
            } else {
                reply.RCode = dnsmessage.RCodeServerFailure
            }
        } else {
            for _, address := range addresses {
                // Stock Computer applies its policy to the complete returned set.
                // Keep the original order and do not silently drop special IPs.
                var body dnsmessage.ResourceBody
                switch {
                case question.Type == dnsmessage.TypeA && address.Is4():
                    body = &dnsmessage.AResource{A: address.As4()}
                case question.Type == dnsmessage.TypeAAAA && address.Is6():
                    body = &dnsmessage.AAAAResource{AAAA: address.As16()}
                default:
                    continue
                }
                reply.Answers = append(reply.Answers, dnsmessage.Resource{
                    Header: dnsmessage.ResourceHeader{Name: question.Name, Class: dnsmessage.ClassINET},
                    Body:   body,
                })
            }
        }
    }
    return packDNSReply(reply)
}

func validDNSName(name string) bool {
    if len(name) < 2 || len(name) > 254 || !strings.HasSuffix(name, ".") {
        return false
    }
    for _, label := range strings.Split(name[:len(name)-1], ".") {
        if len(label) == 0 || len(label) > 63 || label[0] == '-' || label[len(label)-1] == '-' {
            return false
        }
        for i := range len(label) {
            c := label[i]
            if !('a' <= c && c <= 'z') && !('A' <= c && c <= 'Z') && !('0' <= c && c <= '9') && c != '-' {
                return false
            }
        }
    }
    return true
}

func packDNSReply(reply dnsmessage.Message) []byte {
    wire, err := reply.Pack()
    if err == nil && len(wire) <= dnsMaxTCP {
        return wire
    }
    reply.Answers = nil
    reply.RCode = dnsmessage.RCodeServerFailure
    wire, err = reply.Pack()
    if err != nil || len(wire) > dnsMaxTCP {
        return nil
    }
    return wire
}
