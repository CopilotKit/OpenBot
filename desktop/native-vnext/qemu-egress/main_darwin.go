//go:build darwin && arm64

package main

import (
	"fmt"
	"net"
	"os"

	"golang.org/x/sys/unix"
)

const linkSocket = "carrier.sock"

// openLink listens on a private Unix socket in the launcher's owned working directory.
func openLink() (net.Listener, string, error) {
	var dir unix.Stat_t
	if err := unix.Stat(".", &dir); err != nil {
		return nil, "", fmt.Errorf("inspect private egress directory: %w", err)
	}
	if dir.Mode&unix.S_IFMT != unix.S_IFDIR || dir.Mode&0o077 != 0 || dir.Uid != uint32(os.Geteuid()) {
		return nil, "", fmt.Errorf("egress directory is not private")
	}
	listener, err := net.ListenUnix("unix", &net.UnixAddr{Name: linkSocket, Net: "unix"})
	if err != nil {
		return nil, "", fmt.Errorf("listen for QEMU Ethernet: %w", err)
	}
	if err := os.Chmod(linkSocket, 0o600); err != nil {
		_ = listener.Close()
		return nil, "", fmt.Errorf("set private QEMU link permissions: %w", err)
	}
	return listener, "READY", nil
}

func validPeer(conn net.Conn, expected int) bool {
	link, ok := conn.(*net.UnixConn)
	if !ok {
		return false
	}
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
