// A real 9P2000.L client (github.com/hugelgupf/p9) driving Desktop's folder share server, for
// tests/folder_share.rs. It connects to a Unix socket, runs one scenario, and prints one JSON line
// per step: {"step":..., "errno":N, "value":...}. errno 0 means the step succeeded.
//
// Usage: ninep-client <socket> ro|rw
package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"os"
	"sort"

	"github.com/hugelgupf/p9/linux"
	"github.com/hugelgupf/p9/p9"
)

// linuxTrunc is Linux's O_TRUNC as 9P2000.L sends it in Tlopen's flags; the library names only
// the access modes.
const linuxTrunc p9.OpenFlags = 0o1000

type step struct {
	Step  string `json:"step"`
	Errno int    `json:"errno"`
	Value any    `json:"value,omitempty"`
}

func errnoOf(err error) int {
	if err == nil {
		return 0
	}
	var code linux.Errno
	if errors.As(err, &code) {
		return int(code)
	}
	return -1
}

func say(name string, value any, err error) {
	if err != nil {
		// A refused step carries no value: what the test reads as "read something".
		value = nil
	}
	line, _ := json.Marshal(step{Step: name, Errno: errnoOf(err), Value: value})
	fmt.Println(string(line))
}

func walk(root p9.File, names ...string) (p9.File, error) {
	_, file, err := root.Walk(names)
	return file, err
}

func read(root p9.File, names ...string) (string, error) {
	file, err := walk(root, names...)
	if err != nil {
		return "", err
	}
	defer file.Close()
	if _, _, err := file.Open(p9.ReadOnly); err != nil {
		return "", err
	}
	buffer := make([]byte, 4096)
	count, err := file.ReadAt(buffer, 0)
	if err != nil && count == 0 && err.Error() != "EOF" {
		return "", err
	}
	return string(buffer[:count]), nil
}

func list(root p9.File, names ...string) ([]string, error) {
	file, err := walk(root, names...)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	if _, _, err := file.Open(p9.ReadOnly); err != nil {
		return nil, err
	}
	entries, err := file.Readdir(0, 8192)
	if err != nil {
		return nil, err
	}
	found := []string{}
	for _, entry := range entries {
		found = append(found, entry.Name)
	}
	sort.Strings(found)
	return found, nil
}

func openFor(root p9.File, flags p9.OpenFlags, names ...string) error {
	file, err := walk(root, names...)
	if err != nil {
		return err
	}
	defer file.Close()
	_, _, err = file.Open(flags)
	return err
}

func main() {
	if len(os.Args) != 3 {
		fmt.Fprintln(os.Stderr, "usage: ninep-client <socket> ro|rw")
		os.Exit(2)
	}
	conn, err := net.Dial("unix", os.Args[1])
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	client, err := p9.NewClient(conn, p9.WithMessageSize(65536))
	if err != nil {
		fmt.Fprintln(os.Stderr, "version:", err)
		os.Exit(1)
	}
	defer client.Close()
	root, err := client.Attach("")
	if err != nil {
		fmt.Fprintln(os.Stderr, "attach:", err)
		os.Exit(1)
	}
	say("version", client.Version(), nil)

	names, err := list(root)
	say("list", names, err)
	text, err := read(root, "notes.txt")
	say("read notes.txt", text, err)
	text, err = read(root, "sub", "inner.txt")
	say("read sub/inner.txt", text, err)
	text, err = read(root, "escape", "secret.txt")
	say("read escape/secret.txt", text, err)
	text, err = read(root, "secret-link")
	say("read secret-link", text, err)
	_, err = walk(root, "..")
	say("walk ..", nil, err)
	_, err = walk(root, "/etc")
	say("walk /etc", nil, err)

	switch os.Args[2] {
	case "ro":
		say("open notes.txt for writing", nil, openFor(root, p9.WriteOnly, "notes.txt"))
		say("open notes.txt to truncate", nil, openFor(root, p9.ReadWrite|linuxTrunc, "notes.txt"))
		dir, _ := walk(root)
		_, _, _, err = dir.Create("new.txt", p9.WriteOnly, 0o644, p9.NoUID, p9.NoGID)
		say("create new.txt", nil, err)
		dir, _ = walk(root)
		_, err = dir.Mkdir("new-dir", 0o755, p9.NoUID, p9.NoGID)
		say("mkdir new-dir", nil, err)
		dir, _ = walk(root)
		say("unlink notes.txt", nil, dir.UnlinkAt("notes.txt", 0))
	case "rw":
		dir, _ := walk(root)
		file, _, _, err := dir.Create("made.txt", p9.WriteOnly, 0o644, p9.NoUID, p9.NoGID)
		if err == nil {
			_, err = file.WriteAt([]byte("written by the guest"), 0)
			file.Close()
		}
		say("create and write made.txt", nil, err)
		text, err = read(root, "made.txt")
		say("read made.txt", text, err)
		dir, _ = walk(root)
		_, err = dir.Symlink("/etc/passwd", "link", p9.NoUID, p9.NoGID)
		say("symlink link", nil, err)
		dir, _ = walk(root)
		_, err = dir.Mkdir("made-dir", 0o755, p9.NoUID, p9.NoGID)
		say("mkdir made-dir", nil, err)
		dir, _ = walk(root)
		say("rmdir made-dir", nil, dir.UnlinkAt("made-dir", 0x200))
	}
}
