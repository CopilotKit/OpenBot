package main

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os/exec"
	"strconv"
	"strings"
	"time"
)

const listenerLookupTimeout = 3 * time.Second

// refuseOpenBotListener fails when the launching Desktop or one of its descendants listens on the
// Mac's TCP port, and on any error finding out. Every address family and bind address counts: a
// wildcard listener also takes 127.0.0.1. Only Desktop's own process tree is searched, which keeps
// the check fast on a busy Mac; a listener outside it is the person's own.
func refuseOpenBotListener(ctx context.Context, owner int, port uint16) error {
	tree, err := processTree(ctx, owner)
	if err != nil {
		return fmt.Errorf("destination is unavailable to the guest: %w", err)
	}
	listening, err := treeListens(ctx, tree, port)
	if err != nil {
		return fmt.Errorf("destination is unavailable to the guest: %w", err)
	}
	if listening {
		return fmt.Errorf("destination is unavailable to the guest")
	}
	return nil
}

// treeListens asks lsof whether any of `tree` holds a TCP listener on `port`.
func treeListens(ctx context.Context, tree []int, port uint16) (bool, error) {
	ctx, cancel := context.WithTimeout(ctx, listenerLookupTimeout)
	defer cancel()
	pids := make([]string, len(tree))
	for index, pid := range tree {
		pids[index] = strconv.Itoa(pid)
	}
	command := exec.CommandContext(ctx, "/usr/sbin/lsof", "-nP", "-a",
		"-p", strings.Join(pids, ","), "-iTCP:"+strconv.Itoa(int(port)), "-sTCP:LISTEN", "-Fp")
	command.Env = []string{}
	var output bytes.Buffer
	command.Stdout = &output
	err := command.Run()
	var exit *exec.ExitError
	// lsof exits 1, printing nothing, when none of them listens on the port.
	if errors.As(err, &exit) && exit.ExitCode() == 1 && output.Len() == 0 && ctx.Err() == nil {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("read Desktop's listeners: %w", err)
	}
	if !bytes.Contains(output.Bytes(), []byte("p")) {
		return false, fmt.Errorf("read Desktop's listeners: no process named")
	}
	return true, nil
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
