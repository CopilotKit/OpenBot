// openbot-1password is the helper OpenBot Desktop launches to read website logins through the
// person's 1Password app. It is the only OpenBot process that talks to the 1Password SDK, so the
// SDK and its native library stay out of the desktop app itself.
//
// The desktop decides everything: which site, which items to offer, when to ask the person, and
// what to submit. This helper only answers four requests on stdin, one JSON line each, with one
// JSON line on stdout (protocol.go; examples in protocol.fixtures.json):
//
//   - hello: the protocol and SDK versions, without contacting 1Password;
//   - list: the account's Login items, with only their ids, title, category and websites;
//   - check: whether one Login has a password, read from 1Password every time; the answer is yes
//     or no, never the password;
//   - resolve: one Login's username and password, read from 1Password every time.
//
// An error answer names a kind and nothing else, never the SDK's message. The helper writes
// nothing else to stdout, and keeps no item data between requests: only the account it uses and
// the SDK client. It uses one 1Password account per process, and exits when stdin ends, or 10
// minutes after it starts or after its last answer, whichever is later.
//
// On macOS the helper checks that 1Password's library is signed by 1Password before the SDK loads
// it (library_darwin.go), because the signed helper has to turn off the system's own check to load
// a library from another developer.
package main

import (
	"fmt"
	"os"
)

func main() {
	if err := serve(os.Stdin, os.Stdout, newSDKVault(), idleLimit, realClock{}); err != nil {
		// A failed read of stdin, or a failed write to stdout other than a closed pipe (a closed
		// pipe raises SIGPIPE, which ends the process before the write returns). stderr is
		// discarded by the desktop; this is for a person running the helper by hand.
		fmt.Fprintln(os.Stderr, "openbot-1password:", err)
		os.Exit(1)
	}
}
