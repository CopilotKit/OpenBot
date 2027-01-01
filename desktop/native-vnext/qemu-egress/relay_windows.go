//go:build windows && amd64

package main

import (
	"context"
	"encoding/binary"
	"fmt"
	"unsafe"

	"golang.org/x/sys/windows"
)

// Windows' side of refuseOpenBotListener (relay.go): the listeners from GetExtendedTcpTable
// (IPv4 and IPv6), the process tree from a Tool Help snapshot, and each listener's program from
// QueryFullProcessImageName. A listener it can't open (the System process's, another user's
// service) is refused.

const (
	tcpStateListen    = 2
	tcp6RowBytes      = 56
	maxImagePathUnits = 32 * 1024
)

func portListeners(_ context.Context, port uint16) ([]int, error) {
	rows, err := tcpRows()
	if err != nil {
		return nil, fmt.Errorf("read this computer's listeners: %w", err)
	}
	var pids []int
	for _, row := range rows {
		if row.state == tcpStateListen && row.local.Port() == port {
			pids = append(pids, int(row.pid))
		}
	}
	six, err := tcp6Listeners(port)
	if err != nil {
		return nil, fmt.Errorf("read this computer's listeners: %w", err)
	}
	return append(pids, six...), nil
}

// tcp6Listeners: the owning PIDs of the IPv6 listeners on `port` (MIB_TCP6ROW_OWNER_PID rows).
func tcp6Listeners(port uint16) ([]int, error) {
	var size uint32
	for attempt := 0; attempt < 3; attempt++ {
		buffer := make([]byte, size)
		var pointer unsafe.Pointer
		if len(buffer) > 0 {
			pointer = unsafe.Pointer(&buffer[0])
		}
		status, _, _ := getExtendedTCPTable.Call(uintptr(pointer), uintptr(unsafe.Pointer(&size)), 0,
			windows.AF_INET6, tcpTableOwnerPIDAll, 0)
		if windows.Errno(status) == windows.ERROR_INSUFFICIENT_BUFFER && size >= 4 && size <= maxTCPTableBytes {
			continue
		}
		if status != 0 {
			return nil, windows.Errno(status)
		}
		return listenersIn6(buffer[:size], port)
	}
	return nil, fmt.Errorf("the TCP table kept growing")
}

// listenersIn6 reads a MIB_TCP6TABLE_OWNER_PID: a count, then rows of the local address (16),
// its scope (4), its port (4, network order), the remote address, scope and port, the state and
// the owning PID.
func listenersIn6(table []byte, port uint16) ([]int, error) {
	if len(table) < 4 {
		return nil, fmt.Errorf("invalid TCP table")
	}
	count := binary.LittleEndian.Uint32(table[:4])
	if uint64(count) > uint64(len(table)-4)/tcp6RowBytes {
		return nil, fmt.Errorf("invalid TCP table")
	}
	var pids []int
	for index := uint32(0); index < count; index++ {
		raw := table[4+index*tcp6RowBytes : 4+(index+1)*tcp6RowBytes]
		if binary.LittleEndian.Uint32(raw[48:52]) == tcpStateListen && binary.BigEndian.Uint16(raw[20:22]) == port {
			pids = append(pids, int(binary.LittleEndian.Uint32(raw[52:56])))
		}
	}
	return pids, nil
}

func processTree(_ context.Context, owner int) ([]int, error) {
	snapshot, err := windows.CreateToolhelp32Snapshot(windows.TH32CS_SNAPPROCESS, 0)
	if err != nil {
		return nil, fmt.Errorf("read this computer's processes: %w", err)
	}
	defer windows.CloseHandle(snapshot)
	children := map[int][]int{}
	alive := false
	entry := windows.ProcessEntry32{Size: uint32(unsafe.Sizeof(windows.ProcessEntry32{}))}
	for err = windows.Process32First(snapshot, &entry); err == nil; err = windows.Process32Next(snapshot, &entry) {
		pid, parent := int(entry.ProcessID), int(entry.ParentProcessID)
		children[parent] = append(children[parent], pid)
		alive = alive || pid == owner
	}
	if err != windows.ERROR_NO_MORE_FILES {
		return nil, fmt.Errorf("read this computer's processes: %w", err)
	}
	if !alive {
		return nil, fmt.Errorf("the launching Desktop is gone")
	}
	// A parent's PID can be reused once it exits, so each process is taken once.
	seen := map[int]bool{owner: true}
	tree := []int{owner}
	for next := 0; next < len(tree); next++ {
		for _, child := range children[tree[next]] {
			if !seen[child] {
				seen[child] = true
				tree = append(tree, child)
			}
		}
	}
	return tree, nil
}

func programPaths(_ context.Context, pids []int) ([]string, error) {
	paths := make([]string, 0, len(pids))
	for _, pid := range pids {
		path, err := programPath(uint32(pid))
		if err != nil {
			return nil, fmt.Errorf("read the listeners' programs: process %d: %w", pid, err)
		}
		paths = append(paths, path)
	}
	return paths, nil
}

func programPath(pid uint32) (string, error) {
	process, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, pid)
	if err != nil {
		return "", err
	}
	defer windows.CloseHandle(process)
	buffer := make([]uint16, maxImagePathUnits)
	size := uint32(len(buffer))
	if err := windows.QueryFullProcessImageName(process, 0, &buffer[0], &size); err != nil {
		return "", err
	}
	return windows.UTF16ToString(buffer[:size]), nil
}
