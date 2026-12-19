package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode"

	onepassword "github.com/1password/onepassword-sdk-go"
)

// The vault over the real 1Password SDK, signed in through the person's 1Password app
// (DesktopAuth). Nothing it reads is kept: every list, resolve and check asks 1Password again.

const (
	integrationName    = "OpenBot Desktop"
	integrationVersion = "1"
)

// sdkClient is the part of the SDK's client this helper uses, so the tests can fake it.
type sdkClient interface {
	listVaults(ctx context.Context) ([]onepassword.VaultOverview, error)
	listItems(ctx context.Context, vaultID string) ([]onepassword.ItemOverview, error)
	getItem(ctx context.Context, vaultID, itemID string) (onepassword.Item, error)
}

type desktopClient struct{ c *onepassword.Client }

func (d desktopClient) listVaults(ctx context.Context) ([]onepassword.VaultOverview, error) {
	return d.c.Vaults().List(ctx)
}

func (d desktopClient) listItems(ctx context.Context, vaultID string) ([]onepassword.ItemOverview, error) {
	return d.c.Items().List(ctx, vaultID)
}

func (d desktopClient) getItem(ctx context.Context, vaultID, itemID string) (onepassword.Item, error) {
	return d.c.Items().Get(ctx, vaultID, itemID)
}

// connectDesktop creates the SDK client for account. This is when the SDK loads 1Password's
// library, so checkLibrary runs first.
func connectDesktop(account string) (sdkClient, error) {
	c, err := onepassword.NewClient(context.Background(),
		onepassword.WithDesktopAppIntegration(account),
		onepassword.WithIntegrationInfo(integrationName, integrationVersion),
	)
	if err != nil {
		return nil, err
	}
	return desktopClient{c}, nil
}

// sdkVault creates one SDK client, for the first account it is asked about, and only after
// check has passed. It refuses any other account, as serve does.
type sdkVault struct {
	check   func() error
	connect func(account string) (sdkClient, error)
	account string
	client  sdkClient
}

func newSDKVault() *sdkVault {
	return &sdkVault{check: checkLibrary, connect: connectDesktop}
}

func (s *sdkVault) open(account string) (sdkClient, error) {
	if s.account != "" && account != s.account {
		return nil, errAccountChanged
	}
	if s.client != nil {
		return s.client, nil
	}
	if err := s.check(); err != nil {
		return nil, err
	}
	// From here the SDK may have loaded its library for this account, so the account is fixed
	// even if the client is not made.
	s.account = account
	c, err := s.connect(account)
	if err != nil {
		return nil, err
	}
	s.client = c
	return c, nil
}

// permissionRefusal is the start of the SDK's answer when the person's account may not read items
// in a vault (captured from 1Password on macOS, SDK v0.4.1, 2026-11-30: it ends ": performing an
// item operation").
const permissionRefusal = "you do not have the right permissions to perform this action"

// vaultRefusals are the SDK v0.4.1's own answers when the person's account may not read a vault's
// items, matched whole: the captured one, the same sentence for a vault operation (core.wasm
// writes permissionRefusal + ": " + the operation), and core.wasm's two sentences for a request
// 1Password did not allow. A message that only contains one of them is not one: it is about
// something else (an authentication failure, say), so it fails the list.
var vaultRefusals = map[string]bool{
	permissionRefusal + ": performing an item operation":           true,
	permissionRefusal + ": performing a vault operation":           true,
	"you don't have the right permissions to access this resource": true,
	"you don't have the right permissions to execute this request": true,
}

// refusesItemAccess reports whether err is the SDK's own refusal to read one vault's items because
// the person's account may not.
func refusesItemAccess(err error) bool {
	return vaultRefusals[err.Error()]
}

// List reads every vault's Login items. A vault that cannot be read fails the whole list: a
// partial list would hide logins without saying so, and the desktop forgets a remembered login
// that is missing from the list. The one exception is a vault the person's account is not allowed
// to read items from (a restricted shared vault is normal): that vault has nothing to hide, since
// the person could not fill from it anyway, and one such vault must not stop every other vault.
// Only the SDK's own refusal is skipped (vaultRefusals), and when the list is answered the log says
// how many vaults were, without their names. If no vault can be read, that refusal is the answer.
func (s *sdkVault) List(account string) ([]Item, error) {
	c, err := s.open(account)
	if err != nil {
		return nil, err
	}
	ctx := context.Background()
	vaults, err := c.listVaults(ctx)
	if err != nil {
		return nil, err
	}
	items := []Item{}
	readable := 0
	skipped := 0
	var refused error
	for _, v := range vaults {
		overviews, err := c.listItems(ctx, v.ID)
		if err != nil {
			if refusesItemAccess(err) {
				refused = err
				skipped++
				continue
			}
			return nil, err
		}
		readable++
		for _, o := range overviews {
			// Archived items are not offered: the person put them away.
			if o.Category != onepassword.ItemCategoryLogin || o.State == onepassword.ItemStateArchived {
				continue
			}
			// A website the person set to Never autofill is not offered, and neither is a Login
			// that has only such websites.
			websites := make([]string, 0, len(o.Websites))
			for _, w := range o.Websites {
				if w.AutofillBehavior != onepassword.AutofillBehaviorNever {
					websites = append(websites, w.URL)
				}
			}
			if len(o.Websites) > 0 && len(websites) == 0 {
				continue
			}
			items = append(items, Item{VaultID: v.ID, ItemID: o.ID, Title: o.Title, Category: string(o.Category), Websites: websites})
		}
	}
	if readable == 0 && refused != nil {
		return nil, refused
	}
	// Logged only for a list that is answered: when the list fails, no vault was skipped in favour
	// of the others.
	if skipped > 0 {
		fmt.Fprintln(os.Stderr, "openbot-1password: skipped", skipped, "vaults that refused item access ("+classify(refused, account).kind+")")
	}
	return items, nil
}

// Resolve reads one Login. It does not check that the item is active: the desktop resolves only
// an item from its latest list, and List leaves archived items out.
func (s *sdkVault) Resolve(account, vaultID, itemID string) (Login, error) {
	c, err := s.open(account)
	if err != nil {
		return Login{}, err
	}
	it, err := c.getItem(context.Background(), vaultID, itemID)
	if err != nil {
		return Login{}, err
	}
	if it.Category != onepassword.ItemCategoryLogin || it.VaultID != vaultID {
		return Login{}, errNotALogin
	}
	login := loginOf(it.Fields)
	if login.Password == "" {
		return Login{}, errNotALogin
	}
	return login, nil
}

// HasPassword reads one Login and says whether it has a password, which Resolve would find. A
// Login with only a username, or one that signs in some other way, has none: it is not an error.
// An item that is not a Login, or is in another vault, is an error (not_found), as for Resolve.
func (s *sdkVault) HasPassword(account, vaultID, itemID string) (bool, error) {
	c, err := s.open(account)
	if err != nil {
		return false, err
	}
	it, err := c.getItem(context.Background(), vaultID, itemID)
	if err != nil {
		return false, err
	}
	if it.Category != onepassword.ItemCategoryLogin || it.VaultID != vaultID {
		return false, errNotALogin
	}
	// The same password Resolve would fill. Every failure above is an error; only a Login that
	// was read and has no password is "no".
	return loginOf(it.Fields).Password != "", nil
}

// loginOf finds a Login's username and password; the password is "" when it has none. The Go SDK
// has no field purpose, so they are the built-in fields (no section) with the ids "username" and
// "password", and the password is Concealed. A field in a section can have the same id. When there
// is no built-in username, or no non-empty built-in Concealed password, the first non-empty field
// with that id is taken, built-in (of any type) or in a section: an empty built-in password has
// nothing to fill, so it does not hide one in a section.
func loginOf(fields []onepassword.ItemField) Login {
	var login Login
	builtInUsername := false
	for _, f := range fields {
		if f.SectionID != nil && *f.SectionID != "" {
			continue
		}
		switch {
		case f.ID == "username" && !builtInUsername:
			builtInUsername = true
			if f.Value != "" {
				v := f.Value
				login.Username = &v
			}
		case f.ID == "password" && f.FieldType == onepassword.ItemFieldTypeConcealed && login.Password == "":
			login.Password = f.Value
		}
	}
	for _, f := range fields {
		switch {
		case f.ID == "username" && !builtInUsername && login.Username == nil && f.Value != "":
			v := f.Value
			login.Username = &v
		case f.ID == "password" && login.Password == "":
			login.Password = f.Value
		}
	}
	return login
}

// kindOf turns an error from a request for account into the kind an answer carries: this
// helper's own errors first, then the SDK's two typed errors, then the text of the message.
//
// A rate limit and an expired desktop session (which the SDK has already retried once) have kinds
// of their own: they are about the whole session. The desktop ends the fill on them, as it does on
// every kind but not_found, which skips only a login gone since it was listed. After
// session_expired it also starts a new helper.
//
// A return code from 1Password's library that the SDK does not know is unreachable on the wire,
// like any other kind with nothing else, and the code goes to the helper's log (stderr).
func kindOf(err error, account string) string {
	v := classify(err, account)
	if v.returnCode != "" {
		fmt.Fprintln(os.Stderr, "openbot-1password: 1Password's library failed with return code", v.returnCode)
	}
	return v.kind
}

// verdict is what classify reads from an error: its kind, and the return code from 1Password's
// library when the SDK did not know it.
type verdict struct {
	kind       string
	returnCode string
}

func classify(err error, account string) verdict {
	switch {
	case errors.Is(err, errUntrustedLibrary):
		return verdict{kind: kindUntrustedLibrary}
	case errors.Is(err, errLibraryMissing):
		return verdict{kind: kindUnreachable}
	case errors.Is(err, errAccountChanged):
		return verdict{kind: kindBadRequest}
	case errors.Is(err, errNotALogin):
		return verdict{kind: kindNotFound}
	}
	var rateLimited *onepassword.RateLimitExceededError
	var expired *onepassword.DesktopSessionExpiredError
	if errors.As(err, &rateLimited) {
		return verdict{kind: kindRateLimited}
	}
	if errors.As(err, &expired) {
		return verdict{kind: kindSessionExpired}
	}
	return classifyMessage(err.Error(), account, true)
}

// classifyMessage matches an SDK message. After a failed session retry the SDK hands back
// 1Password's raw JSON answer ({"name":…,"message":…}, SDK v0.4.1 client_builder.go:99-122),
// so it is read the way the SDK's unmarshalError (errors.go) reads it: by its name, whether or
// not it has a message, and otherwise by its message. orJSON stops that after one level.
func classifyMessage(m, account string, orJSON bool) verdict {
	m = strings.TrimPrefix(m, sdkInitPrefix)
	if orJSON {
		var raw struct {
			Name    string  `json:"name"`
			Message *string `json:"message"`
		}
		if json.Unmarshal([]byte(m), &raw) == nil {
			switch raw.Name {
			case "DesktopSessionExpired":
				return verdict{kind: kindSessionExpired}
			case "RateLimitExceeded":
				return verdict{kind: kindRateLimited}
			}
			if raw.Message != nil {
				return classifyMessage(*raw.Message, account, false)
			}
		}
	}
	if kind, ok := sdkMessages[m]; ok {
		return verdict{kind: kind}
	}
	// The SDK could not talk to 1Password's library: 1Password did not answer. The code is kept
	// for the log only when it is the integer the SDK writes, so nothing else in the message is.
	if code, ok := strings.CutPrefix(m, sdkInternalError); ok {
		v := verdict{kind: kindUnreachable, returnCode: "(unreadable)"}
		if _, err := strconv.ParseInt(code, 10, 32); err == nil {
			v.returnCode = code
		}
		return v
	}
	// The person's account may not read items there: 1Password did not allow it.
	if strings.HasPrefix(m, permissionRefusal) {
		return verdict{kind: kindDenied}
	}
	text := quoted.ReplaceAllString(m, "$1 ")
	said := message{words: wordsOf(text), tokens: tokensOf(text), account: tokensOf(account)}
	for _, row := range appWords {
		if row.has(said) {
			return verdict{kind: row.kind}
		}
	}
	return verdict{kind: kindRefused}
}

// message is a message with anything in quotes taken out, as words and as tokens, and the
// account the request named, as tokens.
type message struct {
	words   []string
	tokens  []string
	account []string
}

// sdkInitPrefix is how the SDK wraps an error from creating the client (client_builder.go:52).
const sdkInitPrefix = "error initializing client: "

// sdkInternalError is the start of the SDK v0.4.1's message for any other return code from
// 1Password's library (internal/shared_lib_core.go:158, errInternalFmt).
const sdkInternalError = "an internal error occurred. Please contact 1Password support and mention the return code: "

// sdkMessages are the SDK v0.4.1's own messages, matched whole. A message that only contains one
// of them is not matched.
var sdkMessages = map[string]string{
	// internal/shared_lib_core.go:70: no 1Password library at any of the SDK's paths.
	"1Password desktop application not found": kindUnreachable,
	// internal/shared_lib_core_unix.go:88, 97, 106: the library would not load.
	"failed to open library":      kindUnreachable,
	"failed to load send_message": kindUnreachable,
	"failed to load free_message": kindUnreachable,
	// internal/shared_lib_core.go:156, return code -3 on macOS: Integrate with other apps is off.
	"desktop app connection channel is closed. Make sure Settings > Developer > Integrate with other apps is enabled, or contact 1Password support": kindNotEnabled,
	// internal/shared_lib_core.go:157, return code -7 on macOS: the app stopped answering.
	"connection was unexpectedly dropped by the desktop app. Make sure the desktop app is running and Settings > Developer > Integrate with other apps is enabled, or contact 1Password support": kindUnreachable,
}

// appWords are for the messages 1Password's app and the SDK's core write, which the SDK's Go code
// passes on and does not define. They are matched as whole words, case-insensitively, in this
// order, after anything in quotes is taken out, because a quoted part can be an account, vault or
// item name. Anything else is "refused".
var appWords = []struct {
	kind string
	has  func(said message) bool
}{
	// The session ended, or 1Password is limiting requests: about the whole session, so matched
	// first, whatever else the message says. The SDK v0.4.1's own texts (internal/wasm/core.wasm)
	// are "session expired", "you are not authenticated", "operation failed due to inactive
	// session" and "rate limit exceeded"; "too many requests" is how a server says the same limit.
	{kind: kindSessionExpired, has: anyPhrase("session expired", "not authenticated", "inactive session")},
	{kind: kindRateLimited, has: anyPhrase("rate limit", "rate limited", "too many requests")},
	{kind: kindLocked, has: anyPhrase("locked")},
	// The person's account may not do it. core.wasm: "you don't have the right permissions to
	// access this resource", "… to execute this request", and "you do not have the right
	// permissions to perform this action: "; matched in either spelling, whatever the ending.
	// List skips a vault only for the SDK's whole sentences (vaultRefusals), not for this row.
	{kind: kindDenied, has: anyPhrase("do not have the right permissions", "don't have the right permissions")},
	// The person said no, or 1Password did not allow it.
	{kind: kindDenied, has: anyPhrase("denied", "declined", "cancel", "not authorized", "unauthorized")},
	// 1Password did not answer in time (core.wasm "request timeout").
	{kind: kindUnreachable, has: anyPhrase("request timeout")},
	// 1Password does not know the account name the person gave. It is not a missing login, so it
	// is matched before the words for missing.
	{kind: kindAccountNotFound, has: accountMissing},
	// core.wasm "failed to authenticate" is the head of an authentication failure, whose cause
	// may follow it. A cause the rows above know (the person said no, a timeout, an unknown
	// account) wins, so it is matched after them. Otherwise 1Password no longer takes the session
	// as signed in.
	{kind: kindSessionExpired, has: anyPhrase("failed to authenticate")},
	// core.wasm: "item couldn't be found", "vault couldn't be found", "file couldn't be found",
	// and the other ways of saying missing.
	{kind: kindNotFound, has: anyMissing},
}

// anyPhrase matches a message whose words hold any of phrases. A phrase is split into words the
// way a message is.
func anyPhrase(phrases ...string) func(said message) bool {
	return func(said message) bool {
		for _, phrase := range phrases {
			if hasPhrase(said.words, wordsOf(phrase)) {
				return true
			}
		}
		return false
	}
}

// missing are the ways a message says something was not found: 1Password's app (captured on
// macOS, SDK v0.4.1, 2026-11-30: "Error { msg: Account not found, inner: None }") and the SDK's
// own core (SDK v0.4.1, internal/wasm/core.wasm: "account couldn't be found").
var missing = [][]string{
	{"not", "found"},
	{"couldn", "t", "be", "found"},
	{"could", "not", "be", "found"},
}

// anyMissing matches a message whose words hold any of the ways of saying missing, or "no item".
func anyMissing(said message) bool {
	for _, phrase := range append(slices.Clone(missing), []string{"no", "item"}) {
		if hasPhrase(said.words, phrase) {
			return true
		}
	}
	return false
}

// accountMissing matches a message that says the account is missing: "account", at the start of
// the message or of a clause or after "the", then perhaps the name of the account the request
// named, then perhaps "was" or "is", then the words for missing. Anything else after "account", a
// clause mark (":", ";" or ",") included, means that what is missing is something in the account,
// or another account: "account My Family: item not found", "account group not found" and "item not
// found in account My Family" are not. Any other word before "account" makes it the end of a name:
// "item Bank Account not found" is an item.
func accountMissing(said message) bool {
	t := said.tokens
	for i, w := range t {
		if w != "account" {
			continue
		}
		if i > 0 && !slices.Contains([]string{":", ";", ",", "the"}, t[i-1]) {
			continue
		}
		j := i + 1
		if n := len(said.account); n > 0 && j+n <= len(t) && slices.Equal(t[j:j+n], said.account) {
			j += n
		}
		if j < len(t) && (t[j] == "was" || t[j] == "is") {
			j++
		}
		for _, phrase := range missing {
			if j+len(phrase) <= len(t) && slices.Equal(t[j:j+len(phrase)], phrase) {
				return true
			}
		}
	}
	return false
}

// quoted finds a part of a message in double, curly or single quotes. A single quote counts only
// at the start or after a character that is not a letter or digit, so an apostrophe inside a word
// does not open a quote. The first
// group keeps the character before a single quote.
var quoted = regexp.MustCompile(`"[^"]*"|“[^”]*”|(^|[^\pL\pN])'[^']*'`)

// wordsOf splits m into lower-case runs of letters and digits.
func wordsOf(m string) []string {
	return strings.FieldsFunc(strings.ToLower(m), func(r rune) bool {
		return !unicode.IsLetter(r) && !unicode.IsDigit(r)
	})
}

// tokensOf splits m into lower-case runs of letters and digits, as wordsOf does, and keeps each
// clause mark (":", ";" or ",") as a token of its own.
func tokensOf(m string) []string {
	var tokens []string
	word := []rune{}
	for _, r := range strings.ToLower(m) {
		if unicode.IsLetter(r) || unicode.IsDigit(r) {
			word = append(word, r)
			continue
		}
		if len(word) > 0 {
			tokens = append(tokens, string(word))
			word = word[:0]
		}
		if r == ':' || r == ';' || r == ',' {
			tokens = append(tokens, string(r))
		}
	}
	if len(word) > 0 {
		tokens = append(tokens, string(word))
	}
	return tokens
}

// hasPhrase reports whether phrase appears in words as consecutive words.
func hasPhrase(words, phrase []string) bool {
	for i := 0; i+len(phrase) <= len(words); i++ {
		if slices.Equal(words[i:i+len(phrase)], phrase) {
			return true
		}
	}
	return false
}
