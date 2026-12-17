package main

import (
    "context"
    "net/netip"
    "testing"

    "golang.org/x/net/dns/dnsmessage"
)

func TestDNSPreservesAddressSetForGuestPolicy(t *testing.T) {
    for _, family := range []dnsmessage.Type{dnsmessage.TypeA, dnsmessage.TypeAAAA} {
        t.Run(family.String(), func(t *testing.T) {
            query := packDNSQuestion(t, family, "policy.example.test.")
            addresses := []netip.Addr{
                netip.MustParseAddr("198.51.100.11"), netip.MustParseAddr("169.254.169.254"),
                netip.MustParseAddr("2001:db8:2::57"), netip.MustParseAddr("fd00:ec2::254"),
                netip.MustParseAddr("::ffff:198.51.100.199"),
            }
            resolve := func(_ context.Context, name string) ([]netip.Addr, error) {
                if name != "policy.example.test." {
                    t.Fatalf("resolver received %q", name)
                }
                return addresses, nil
            }
            var reply dnsmessage.Message
            if err := reply.Unpack(answerDNS(context.Background(), query, dnsMaxUDP, resolve)); err != nil {
                t.Fatal(err)
            }
            expectedCount := 2
            if family == dnsmessage.TypeAAAA {
                expectedCount = 3
            }
            if !reply.Response || reply.ID != 42 || reply.RCode != dnsmessage.RCodeSuccess || len(reply.Answers) != expectedCount {
                t.Fatalf("unexpected DNS reply: %+v", reply)
            }
            if family == dnsmessage.TypeA {
                if got := reply.Answers[1].Body.(*dnsmessage.AResource).A; got != addresses[1].As4() {
                    t.Fatalf("stock policy would lose address %v", addresses[1])
                }
            } else {
                for index, expected := range addresses[2:] {
                    if got := reply.Answers[index].Body.(*dnsmessage.AAAAResource).AAAA; got != expected.As16() {
                        t.Fatalf("stock policy would lose address %v", expected)
                    }
                }
            }
        })
    }
}

func TestDNSUnusableQuestionsDoNotReachSystemResolver(t *testing.T) {
    cases := []struct {
        name string
        kind dnsmessage.Type
        code dnsmessage.RCode
    }{
        {"unsupported.example.test.", dnsmessage.TypeMX, dnsmessage.RCodeNotImplemented},
        {"bad_name.example.test.", dnsmessage.TypeA, dnsmessage.RCodeFormatError},
    }
    for _, test := range cases {
        t.Run(test.name, func(t *testing.T) {
            resolve := func(context.Context, string) ([]netip.Addr, error) {
                t.Fatal("unusable DNS question entered system resolver")
                return nil, nil
            }
            wire := packDNSQuestion(t, test.kind, test.name)
            var reply dnsmessage.Message
            if err := reply.Unpack(answerDNS(context.Background(), wire, dnsMaxUDP, resolve)); err != nil {
                t.Fatal(err)
            }
            if reply.RCode != test.code || len(reply.Answers) != 0 {
                t.Fatalf("expected %v without answers: %+v", test.code, reply)
            }
        })
    }
}

func TestDNSOversizedUDPAnswersRequestTCPRetry(t *testing.T) {
    var addresses []netip.Addr
    for suffix := 1; suffix <= 80; suffix++ {
        addresses = append(addresses, netip.AddrFrom4([4]byte{198, 51, 100, byte(suffix)}))
    }
    resolve := func(context.Context, string) ([]netip.Addr, error) { return addresses, nil }
    wire := packDNSQuestion(t, dnsmessage.TypeA, "many.example.test.")
    var reply dnsmessage.Message
    if err := reply.Unpack(answerDNS(context.Background(), wire, dnsMaxUDP, resolve)); err != nil {
        t.Fatal(err)
    }
    if !reply.Truncated || len(reply.Answers) != 0 || len(reply.Questions) != 1 {
        t.Fatalf("expected TC with original question; got %d answers, TC=%t", len(reply.Answers), reply.Truncated)
    }
    if err := reply.Unpack(answerDNS(context.Background(), wire, dnsMaxTCP, resolve)); err != nil {
        t.Fatal(err)
    }
    if reply.Truncated || len(reply.Answers) != len(addresses) {
        t.Fatalf("TCP reply lost address data: %d/%d answers, TC=%t", len(reply.Answers), len(addresses), reply.Truncated)
    }
}

func packDNSQuestion(t *testing.T, kind dnsmessage.Type, name string) []byte {
    t.Helper()
    query := dnsmessage.Message{
        Header: dnsmessage.Header{ID: 42, RecursionDesired: true},
        Questions: []dnsmessage.Question{
            {Name: dnsmessage.MustNewName(name), Type: kind, Class: dnsmessage.ClassINET},
        },
    }
    wire, err := query.Pack()
    if err != nil {
        t.Fatal(err)
    }
    return wire
}
