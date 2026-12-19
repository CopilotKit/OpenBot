package main

import (
	"bufio"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"time"
)

// The protocol OpenBot Desktop speaks with this helper: one JSON request per stdin line, one JSON
// answer per stdout line, and nothing else on stdout. protocol.fixtures.json holds an example of
// every answer; the desktop's Rust tests read the same file, so the two sides cannot drift.

const (
	// The installer bundles the helper built from this source, and build.rs pins its digest, so
	// the desktop and its helper always come from one build: a new op or error kind does not
	// change the version.
	protocolVersion = 1
	sdkVersion      = "onepassword-sdk-go v0.4.1"

	// The helper exits this long after it starts or last wrote an answer, so a helper the
	// desktop has stopped using does not keep running. The desktop stops writing to a helper
	// after 9 idle minutes (helper.rs IDLE_LIMIT), so it never writes to one about to exit.
	idleLimit = 10 * time.Minute

	// The desktop's requests are a few hundred bytes. A line of this many bytes or more (not
	// counting its final \n) is read to its end and thrown away without being parsed, and is
	// answered bad_request.
	maxRequestBytes = 64 * 1024
)

// The error kinds an answer may carry. An error answer carries the kind and nothing else: never
// the SDK's message, which may quote what 1Password holds.
const (
	kindNotEnabled      = "not_enabled"
	kindLocked          = "locked"
	kindDenied          = "denied"
	kindNotFound        = "not_found"
	kindAccountNotFound = "account_not_found"
	kindRefused         = "refused"
	// 1Password ended the desktop session, or no longer takes it as signed in. About the session,
	// not one item.
	kindSessionExpired = "session_expired"
	// 1Password is limiting requests. About the session, not one item.
	kindRateLimited      = "rate_limited"
	kindUnreachable      = "unreachable"
	kindUntrustedLibrary = "untrusted_library"
	kindBadRequest       = "bad_request"
)

var (
	// 1Password's library is not signed by 1Password, so the SDK was not allowed to load it.
	errUntrustedLibrary = errors.New("1Password's library is not signed by 1Password")
	// 1Password's library is not where the SDK looks for it: the app is not installed.
	errLibraryMissing = errors.New("1Password's library is not installed")
	// A request named another account than the one this process already uses.
	errAccountChanged = errors.New("this helper already uses another account")
	// The item is not a Login with a password.
	errNotALogin = errors.New("the item is not a Login with a password")
)

// Item is one item as the desktop sees it: these five fields and no others. serve answers only the
// ones whose Category is Login.
type Item struct {
	VaultID  string   `json:"vaultId"`
	ItemID   string   `json:"itemId"`
	Title    string   `json:"title"`
	Category string   `json:"category"`
	Websites []string `json:"websites"`
}

// Login is what a resolve reads. Username is null when the item has none.
type Login struct {
	Username *string `json:"username"`
	Password string  `json:"password"`
}

// vault is 1Password as the protocol uses it. sdk.go implements it over the SDK; the tests fake it.
type vault interface {
	// List returns the account's items. serve keeps only the Logins (logins), even though the SDK
	// adapter already leaves the others out, so no vault can put another category on the wire.
	List(account string) ([]Item, error)
	// Resolve reads one Login's username and password, from 1Password, every time.
	Resolve(account, vaultID, itemID string) (Login, error)
	// HasPassword reads one Login from 1Password, every time, and says whether it has a password.
	// A check answers yes or no: unlike Resolve, it never puts the password on the wire.
	HasPassword(account, vaultID, itemID string) (bool, error)
}

// clock gives serve its idle timer, so the tests can move time by hand. Now is for the tests.
type clock interface {
	Now() time.Time
	After(d time.Duration) <-chan time.Time
}

type realClock struct{}

func (realClock) Now() time.Time                         { return time.Now() }
func (realClock) After(d time.Duration) <-chan time.Time { return time.After(d) }

type request struct {
	Op      string `json:"op"`
	Account string `json:"account"`
	VaultID string `json:"vaultId"`
	ItemID  string `json:"itemId"`
}

// answer is one answer line. Exactly one of OK and Error is set: refuse builds every error, and
// handle builds every success from hello, listed, Login or checked.
type answer struct {
	OK    any      `json:"ok,omitempty"`
	Error *refusal `json:"error,omitempty"`
}

type refusal struct {
	Kind string `json:"kind"`
}

type hello struct {
	Protocol int    `json:"protocol"`
	SDK      string `json:"sdk"`
}

type listed struct {
	Items []Item `json:"items"`
}

// checked is the answer to check: whether the Login has a password, and nothing it holds.
type checked struct {
	HasPassword bool `json:"hasPassword"`
}

func refuse(kind string) answer { return answer{Error: &refusal{Kind: kind}} }

// serve answers requests from in on out until in ends (nil at its end, the read error otherwise),
// idle passes with no request since it started or since its last answer (nil), or out cannot be
// written (the error; a closed pipe raises SIGPIPE instead). Requests are answered one at a time,
// so the idle time starts again only once an answer is written: a list that waits minutes for
// the person to approve 1Password does not use any of it up.
func serve(in io.Reader, out io.Writer, v vault, idle time.Duration, c clock) error {
	done := make(chan struct{})
	defer close(done)
	lines := make(chan []byte)
	readErr := make(chan error, 1)
	go readLines(in, lines, readErr, done)

	enc := json.NewEncoder(out)
	enc.SetEscapeHTML(false)
	s := &session{v: v}
	timer := c.After(idle)
	for {
		select {
		case line, ok := <-lines:
			if !ok {
				return <-readErr
			}
			if err := enc.Encode(s.handle(line)); err != nil {
				return err
			}
			timer = c.After(idle)
		case <-timer:
			return nil
		}
	}
}

// readLines sends each line of in, without its newline, to lines. A line of maxRequestBytes or
// more (not counting its final \n) is read to its end and sent as nil, which is answered
// bad_request. At the end of `in` it closes lines and sends nil, or the read error, to readErr.
func readLines(in io.Reader, lines chan<- []byte, readErr chan<- error, done <-chan struct{}) {
	r := bufio.NewReaderSize(in, maxRequestBytes)
	for {
		line, err := r.ReadSlice('\n')
		tooLong := false
		for errors.Is(err, bufio.ErrBufferFull) {
			tooLong = true
			_, err = r.ReadSlice('\n')
		}
		var send []byte
		if !tooLong {
			send = append([]byte(nil), trimNewline(line)...)
		}
		// A part of a line before a read error is not acted on: the rest of it was never read.
		if (tooLong || len(line) > 0) && (err == nil || errors.Is(err, io.EOF)) {
			select {
			case lines <- send:
			case <-done:
				return
			}
		}
		if err != nil {
			close(lines)
			if errors.Is(err, io.EOF) {
				err = nil
			}
			readErr <- err
			return
		}
	}
}

func trimNewline(line []byte) []byte {
	if n := len(line); n > 0 && line[n-1] == '\n' {
		line = line[:n-1]
		if n := len(line); n > 0 && line[n-1] == '\r' {
			line = line[:n-1]
		}
	}
	return line
}

// session is one helper process's state: the one account it uses.
type session struct {
	v       vault
	account string
}

// bind fixes the process's account on the first list, resolve or check. The SDK keeps the first
// account it loads its library for and sends that name on every later request (SDK v0.4.1,
// internal/shared_lib_core.go), so a second account in the same process is refused, before
// anything reaches 1Password. The desktop starts a new helper when the account changes.
func (s *session) bind(account string) bool {
	if account == "" {
		return false
	}
	if s.account == "" {
		s.account = account
	}
	return s.account == account
}

// handle answers one line. A Go panic while answering (in this code or the SDK's Go code) is
// refused, so the desktop gets an answer and the helper goes on. A crash inside 1Password's native
// library is not a Go panic: it still ends the process.
func (s *session) handle(line []byte) (a answer) {
	defer func() {
		if recover() != nil {
			a = refuse(kindRefused)
		}
	}()
	var r request
	if line == nil || json.Unmarshal(line, &r) != nil {
		return refuse(kindBadRequest)
	}
	switch r.Op {
	case "hello":
		return answer{OK: hello{Protocol: protocolVersion, SDK: sdkVersion}}
	case "list":
		if !s.bind(r.Account) {
			return refuse(kindBadRequest)
		}
		items, err := s.v.List(r.Account)
		if err != nil {
			return refuse(kindOf(err, r.Account))
		}
		return answer{OK: listed{Items: logins(items)}}
	case "resolve":
		if r.VaultID == "" || r.ItemID == "" || !s.bind(r.Account) {
			return refuse(kindBadRequest)
		}
		login, err := s.v.Resolve(r.Account, r.VaultID, r.ItemID)
		if err != nil {
			return refuse(kindOf(err, r.Account))
		}
		return answer{OK: login}
	case "check":
		if r.VaultID == "" || r.ItemID == "" || !s.bind(r.Account) {
			return refuse(kindBadRequest)
		}
		has, err := s.v.HasPassword(r.Account, r.VaultID, r.ItemID)
		if err != nil {
			return refuse(kindOf(err, r.Account))
		}
		return answer{OK: checked{HasPassword: has}}
	}
	return refuse(kindBadRequest)
}

// logins keeps only Login items, and gives each a websites list that is never null. An item with
// no vault id or no item id is left out: check and resolve refuse both as bad requests, so it
// could be offered but never filled. The log says how many, without their names.
func logins(items []Item) []Item {
	out := make([]Item, 0, len(items))
	noID := 0
	defer func() {
		if noID > 0 {
			fmt.Fprintln(os.Stderr, "openbot-1password: left out", noID, "listed items with no vault or item id")
		}
	}()
	for _, it := range items {
		if it.Category != "Login" {
			continue
		}
		if it.VaultID == "" || it.ItemID == "" {
			noID++
			continue
		}
		if it.Websites == nil {
			it.Websites = []string{}
		}
		out = append(out, Item{VaultID: it.VaultID, ItemID: it.ItemID, Title: it.Title, Category: it.Category, Websites: it.Websites})
	}
	return out
}
