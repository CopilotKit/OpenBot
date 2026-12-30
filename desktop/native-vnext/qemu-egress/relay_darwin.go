package main

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"time"
)

// lsof over every process takes about 2.5 s on a busy Mac.
const listenerLookupTimeout = 6 * time.Second

// The Mac's side of refuseOpenBotListener (relay.go).

// portListeners is the PID of every process of this user holding a TCP listener on `port`
// (IPv4 and IPv6), from lsof. OpenBot's processes, leftovers included, run as this user; another
// user's are the person's own system's. Not netstat: run without a terminal's session it can
// print an empty table and succeed, which would read as "nobody listens".
func portListeners(ctx context.Context, port uint16) ([]int, error) {
	ctx, cancel := context.WithTimeout(ctx, listenerLookupTimeout)
	defer cancel()
	command := exec.CommandContext(ctx, "/usr/sbin/lsof", "-nP", "-a", "-u", strconv.Itoa(os.Getuid()),
		"-iTCP:"+strconv.Itoa(int(port)), "-sTCP:LISTEN", "-Fp")
	command.Env = []string{}
	var output bytes.Buffer
	command.Stdout = &output
	err := command.Run()
	var exit *exec.ExitError
	// lsof exits 1, printing nothing, when nobody listens on the port.
	if errors.As(err, &exit) && exit.ExitCode() == 1 && output.Len() == 0 && ctx.Err() == nil {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("read the Mac's listeners: %w", err)
	}
	var pids []int
	for _, line := range strings.Split(output.String(), "\n") {
		if !strings.HasPrefix(line, "p") {
			continue
		}
		pid, err := strconv.Atoi(line[1:])
		if err != nil || pid < 1 {
			return nil, fmt.Errorf("read the Mac's listeners: unexpected %q", line)
		}
		pids = append(pids, pid)
	}
	if len(pids) == 0 {
		return nil, fmt.Errorf("read the Mac's listeners: no process named")
	}
	return pids, nil
}

// programPaths is the executable of each of `pids`, from lsof (the text file the kernel ran,
// not what the process calls itself). A process it can't read fails the lookup.
func programPaths(ctx context.Context, pids []int) ([]string, error) {
	if len(pids) == 0 {
		return nil, nil
	}
	ctx, cancel := context.WithTimeout(ctx, listenerLookupTimeout)
	defer cancel()
	listed := make([]string, len(pids))
	for index, pid := range pids {
		listed[index] = strconv.Itoa(pid)
	}
	command := exec.CommandContext(ctx, "/usr/sbin/lsof", "-nP", "-a", "-p", strings.Join(listed, ","), "-d", "txt", "-Fpn")
	command.Env = []string{}
	var output bytes.Buffer
	command.Stdout = &output
	err := command.Run()
	var exit *exec.ExitError
	// lsof exits 1 when one of the processes can't be read; what it read is checked below.
	if err != nil && !(errors.As(err, &exit) && exit.ExitCode() == 1 && ctx.Err() == nil) {
		return nil, fmt.Errorf("read the listeners' programs: %w", err)
	}
	program := map[int]string{}
	current := 0
	for _, line := range strings.Split(output.String(), "\n") {
		switch {
		case strings.HasPrefix(line, "p"):
			current, _ = strconv.Atoi(line[1:])
		case strings.HasPrefix(line, "n") && current > 0 && program[current] == "":
			// The first text file is the program itself; the rest are its libraries.
			program[current] = line[1:]
		}
	}
	paths := make([]string, 0, len(pids))
	for _, pid := range pids {
		if !strings.HasPrefix(program[pid], "/") {
			return nil, fmt.Errorf("read the listeners' programs: process %d unreadable", pid)
		}
		paths = append(paths, program[pid])
	}
	return paths, nil
}

// processTree is `owner` and every process descended from it, from ps.
func processTree(ctx context.Context, owner int) ([]int, error) {
	ctx, cancel := context.WithTimeout(ctx, listenerLookupTimeout)
	defer cancel()
	command := exec.CommandContext(ctx, "/bin/ps", "-A", "-o", "pid=", "-o", "ppid=")
	command.Env = []string{}
	output, err := command.Output()
	if err != nil {
		return nil, fmt.Errorf("read the Mac's processes: %w", err)
	}
	children := map[int][]int{}
	alive := false
	for _, line := range strings.Split(string(output), "\n") {
		fields := strings.Fields(line)
		if len(fields) != 2 {
			continue
		}
		pid, pidErr := strconv.Atoi(fields[0])
		parent, parentErr := strconv.Atoi(fields[1])
		if pidErr != nil || parentErr != nil {
			return nil, fmt.Errorf("read the Mac's processes: unexpected %q", line)
		}
		children[parent] = append(children[parent], pid)
		alive = alive || pid == owner
	}
	if !alive {
		return nil, fmt.Errorf("the launching Desktop is gone")
	}
	tree := []int{owner}
	for next := 0; next < len(tree); next++ {
		tree = append(tree, children[tree[next]]...)
	}
	return tree, nil
}
