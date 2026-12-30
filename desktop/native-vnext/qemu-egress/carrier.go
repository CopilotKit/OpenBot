//go:build (darwin && arm64) || (windows && amd64)

package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"os/signal"
	"sync"
	"syscall"
)

// The launcher control protocol and session lifetime, shared by the Mac and Windows carriers.
// Each platform supplies openLink (its private QEMU link listener and readiness line) and
// acceptQEMU (the owned-peer check).

type launcherControl struct {
	Operation string `json:"operation"`
	PID       int    `json:"pid,omitempty"`
	// The launching Desktop's own PID, on `expect` only: it turns on the relay to the person's
	// services on this Mac (addresses.go, hostAliasV4); no port of Desktop's process tree is
	// offered. Absent, or not this carrier's parent, the relay stays off.
	Owner int `json:"owner,omitempty"`
	// With Owner: OpenBot's own folders (its app, its data and runtime). A port whose listener's
	// program lies in one is not offered either, whoever started it. None, and the relay stays off.
	Folders []string `json:"folders,omitempty"`
	// With Owner: the only OpenBot ports the guest may reach through the relay (at most four).
	Ports []uint16 `json:"ports,omitempty"`
	// With Owner, on Windows: Desktop's own guest relays (token_relay.go), each a guest port at the
	// alias, its loopback port and its token. Named and valid, the carrier says RELAYS before
	// LINKED; named and not valid, it stops, so the Start fails.
	Relays []tokenRelayRoute `json:"relays,omitempty"`
}

func main() {
	if len(os.Args) != 1 {
		fmt.Fprintln(os.Stderr, "QEMU egress accepts no command-line settings")
		os.Exit(1)
	}
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	if err := launch(ctx, os.Stdin, os.Stdout, literalDial, lookupSystem); err != nil && !errors.Is(err, context.Canceled) {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

// The system's own UDP and echo, behind the same address floor as TCP.
func systemUpstreams(dial dialDestination, resolve dnsResolver) upstreams {
	return upstreams{dial: dial, resolve: resolve, dialUDP: literalDialUDP, ping: systemPing}
}

func launch(ctx context.Context, control io.Reader, out io.Writer, dial dialDestination, resolve dnsResolver) error {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()

	listener, ready, err := openLink()
	if err != nil {
		return err
	}
	defer listener.Close()
	stopListening := context.AfterFunc(ctx, func() { _ = listener.Close() })
	defer stopListening()
	if _, err := fmt.Fprintln(out, ready); err != nil {
		return fmt.Errorf("signal QEMU egress readiness: %w", err)
	}

	expected := make(chan int, 1)
	linkedReady := make(chan struct{})
	admitted := make(chan struct{})
	controlStatus := make(chan error, 1)
	go func() {
		controlStatus <- readControl(ctx, control, expected, linkedReady, admitted, out)
		cancel()
	}()
	var pid int
	select {
	case pid = <-expected:
	case <-ctx.Done():
		return controlResult(ctx, controlStatus)
	}
	connection, err := acceptQEMU(listener, pid)
	if err != nil {
		return controlResult(ctx, controlStatus, err)
	}
	defer connection.Close()
	// No replacement connection can enter the established VM session.
	_ = listener.Close()
	stopConnection := context.AfterFunc(ctx, func() { _ = connection.Close() })
	defer stopConnection()
	linked := func() error {
		if _, err := fmt.Fprintln(out, "LINKED"); err != nil {
			return fmt.Errorf("signal verified QEMU link: %w", err)
		}
		close(linkedReady)
		return nil
	}
	return controlResult(ctx, controlStatus, serve(ctx, connection, admitted, systemUpstreams(dial, resolve), linked))
}

func readControl(ctx context.Context, control io.Reader, expected chan<- int, linkedReady <-chan struct{}, admitted chan<- struct{}, out io.Writer) error {
	lines := bufio.NewScanner(control)
	// `expect` carries OpenBot's folders, so a line may be longer than the others.
	lines.Buffer(make([]byte, 1024), 16*1024)
	state := "expect"
	for lines.Scan() {
		var message launcherControl
		if err := json.Unmarshal(lines.Bytes(), &message); err != nil || message.Operation != state {
			return fmt.Errorf("invalid QEMU launcher control transition")
		}
		switch state {
		case "expect":
			if message.PID < 2 {
				return fmt.Errorf("invalid QEMU child PID")
			}
			if message.Owner > 1 && message.Owner == os.Getppid() {
				if relay, ok := newHostRelay(message.Owner, message.Folders, message.Ports); ok {
					hostRelayOn.Store(relay)
				}
			}
			if len(message.Relays) > 0 {
				if message.Owner < 2 || message.Owner != os.Getppid() {
					return fmt.Errorf("guest relays named by a process other than the launching Desktop")
				}
				relays, err := newTokenRelays(message.Owner, message.Relays)
				if err != nil {
					return err
				}
				tokenRelaysOn.Store(relays)
				if _, err := fmt.Fprintln(out, relayAcknowledgement); err != nil {
					return fmt.Errorf("signal guest relays: %w", err)
				}
			}
			select {
			case expected <- message.PID:
			case <-ctx.Done():
				return ctx.Err()
			}
			state = "admit"
		case "admit":
			if message.PID != 0 {
				return fmt.Errorf("invalid QEMU admission")
			}
			select {
			case <-linkedReady:
			case <-ctx.Done():
				return ctx.Err()
			}
			if err := ctx.Err(); err != nil {
				return err
			}
			close(admitted)
			if _, err := fmt.Fprintln(out, "ADMITTED"); err != nil {
				return fmt.Errorf("signal active QEMU admission: %w", err)
			}
			state = "stop"
		case "stop":
			if message.PID != 0 {
				return fmt.Errorf("invalid QEMU stop")
			}
			return nil
		}
	}
	return lines.Err()
}

func controlResult(ctx context.Context, controlStatus <-chan error, fallback ...error) error {
	select {
	case err := <-controlStatus:
		return err
	default:
	}
	if ctx.Err() != nil {
		return ctx.Err()
	}
	return errors.Join(fallback...)
}

// The first connection from the owned QEMU wins; any other local peer is closed and ignored.
func acceptQEMU(listener net.Listener, expected int) (net.Conn, error) {
	for {
		link, err := listener.Accept()
		if err != nil {
			return nil, err
		}
		if validPeer(link, expected) {
			return link, nil
		}
		_ = link.Close()
	}
}

type sessions struct {
	ctx context.Context
	mu  sync.Mutex
	wg  sync.WaitGroup
}

func (s *sessions) start() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.ctx.Err() != nil {
		return false
	}
	s.wg.Add(1)
	return true
}

func (s *sessions) wait() {
	s.mu.Lock()
	s.mu.Unlock()
	s.wg.Wait()
}
