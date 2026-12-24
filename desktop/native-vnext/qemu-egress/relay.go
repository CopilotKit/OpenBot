package main

import (
	"context"
	"fmt"
	"path/filepath"
	"runtime"
	"strings"
)

// refuseOpenBotListener fails when a listener on this computer's TCP port `port` is OpenBot's:
// the launching Desktop or one of its descendants, or a program inside one of OpenBot's
// `folders` whoever started it. It fails on any error finding out, and on a listener whose
// program it can't read. Every address family and bind address counts: a wildcard listener
// also takes 127.0.0.1. Each system supplies portListeners, processTree and programPaths
// (relay_darwin.go, relay_windows.go).
func refuseOpenBotListener(ctx context.Context, owner int, folders []string, port uint16) error {
	listeners, err := portListeners(ctx, port)
	if err != nil {
		return fmt.Errorf("destination is unavailable to the guest: %w", err)
	}
	if len(listeners) == 0 {
		return nil
	}
	tree, err := processTree(ctx, owner)
	if err != nil {
		return fmt.Errorf("destination is unavailable to the guest: %w", err)
	}
	inTree := map[int]bool{}
	for _, pid := range tree {
		inTree[pid] = true
	}
	for _, pid := range listeners {
		if inTree[pid] {
			return fmt.Errorf("destination is unavailable to the guest")
		}
	}
	programs, err := programPaths(ctx, listeners)
	if err != nil {
		return fmt.Errorf("destination is unavailable to the guest: %w", err)
	}
	for _, program := range programs {
		if insideFolders(program, folders) {
			return fmt.Errorf("destination is unavailable to the guest")
		}
	}
	return nil
}

// insideFolders: `program` is one of `folders` or lies under one. Windows paths compare without
// case, as Windows opens them.
func insideFolders(program string, folders []string) bool {
	if runtime.GOOS == "windows" {
		program = strings.ToLower(program)
	}
	for _, folder := range folders {
		if runtime.GOOS == "windows" {
			folder = strings.ToLower(folder)
		}
		relative, err := filepath.Rel(folder, program)
		if err == nil && relative != ".." && !strings.HasPrefix(relative, ".."+string(filepath.Separator)) &&
			!filepath.IsAbs(relative) {
			return true
		}
	}
	return false
}
