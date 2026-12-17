//go:build darwin && arm64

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

    "golang.org/x/sys/unix"
)

const linkSocket = "carrier.sock"

type launcherControl struct {
    Operation string `json:"operation"`
    PID       int    `json:"pid,omitempty"`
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

func launch(ctx context.Context, control io.Reader, out io.Writer, dial dialDestination, resolve dnsResolver) error {
    ctx, cancel := context.WithCancel(ctx)
    defer cancel()

    var dir unix.Stat_t
    if err := unix.Stat(".", &dir); err != nil {
        return fmt.Errorf("inspect private egress directory: %w", err)
    }
    if dir.Mode&unix.S_IFMT != unix.S_IFDIR || dir.Mode&0o077 != 0 || dir.Uid != uint32(os.Geteuid()) {
        return fmt.Errorf("egress directory is not private")
    }
    listener, err := net.ListenUnix("unix", &net.UnixAddr{Name: linkSocket, Net: "unix"})
    if err != nil {
        return fmt.Errorf("listen for QEMU Ethernet: %w", err)
    }
    defer listener.Close()
    stopListening := context.AfterFunc(ctx, func() { _ = listener.Close() })
    defer stopListening()
    if err := os.Chmod(linkSocket, 0o600); err != nil {
        return fmt.Errorf("set private QEMU link permissions: %w", err)
    }
    if _, err := fmt.Fprintln(out, "READY"); err != nil {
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
    return controlResult(ctx, controlStatus, serve(ctx, connection, admitted, dial, resolve, linked))
}

func readControl(ctx context.Context, control io.Reader, expected chan<- int, linkedReady <-chan struct{}, admitted chan<- struct{}, out io.Writer) error {
    lines := bufio.NewScanner(control)
    lines.Buffer(make([]byte, 1024), 1024)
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

func acceptQEMU(listener *net.UnixListener, expected int) (*net.UnixConn, error) {
    for {
        link, err := listener.AcceptUnix()
        if err != nil {
            return nil, err
        }
        if validPeer(link, expected) {
            return link, nil
        }
        _ = link.Close()
    }
}

func validPeer(link *net.UnixConn, expected int) bool {
    socket, err := link.SyscallConn()
    if err != nil {
        return false
    }
    authorized := false
    err = socket.Control(func(fd uintptr) {
        pid, pidError := unix.GetsockoptInt(int(fd), unix.SOL_LOCAL, unix.LOCAL_PEERPID)
        cred, credError := unix.GetsockoptXucred(int(fd), unix.SOL_LOCAL, unix.LOCAL_PEERCRED)
        authorized = pidError == nil && credError == nil && pid == expected && cred.Uid == uint32(os.Geteuid())
    })
    return err == nil && authorized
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
