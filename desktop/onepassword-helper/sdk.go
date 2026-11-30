package main

import (
	"context"
	"encoding/json"
	"errors"
	"regexp"
	"slices"
	"strings"
	"unicode"

	onepassword "github.com/1password/onepassword-sdk-go"
)

// The vault over the real 1Password SDK, signed in through the person's 1Password app
// (DesktopAuth). Nothing it reads is kept: every list and resolve asks 1Password again.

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
// item operation"). Only this fixed sentence is matched.
const permissionRefusal = "you do not have the right permissions to perform this action"

// refusesItemAccess reports whether err is that refusal, as the SDK writes it or after its
// initialization prefix.
func refusesItemAccess(err error) bool {
	return strings.HasPrefix(strings.TrimPrefix(err.Error(), sdkInitPrefix), permissionRefusal)
}

// List reads every vault's Login items. A vault that cannot be read fails the whole list: a
// partial list would hide logins without saying so, and the desktop forgets a remembered login
// that is missing from the list. The one exception is a vault the person's account is not allowed
// to read items from (a restricted shared vault is normal): that vault has nothing to hide, since
// the person could not fill from it anyway, and one such vault must not stop every other vault. If
// no vault can be read, that refusal is the answer.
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
	var refused error
	for _, v := range vaults {
		overviews, err := c.listItems(ctx, v.ID)
		if err != nil {
			if refusesItemAccess(err) {
				refused = err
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
	return loginOf(it.Fields)
}

// loginOf finds a Login's username and password. The Go SDK has no field purpose, so they are the
// built-in fields (no section) with the ids "username" and "password", and the password is
// Concealed. A field in a section can have the same id, so it is used only when the item has no
// built-in field of that kind; then the first non-empty field with the id is taken, as before.
func loginOf(fields []onepassword.ItemField) (Login, error) {
	var login Login
	builtInUsername, builtInPassword := false, false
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
		case f.ID == "password" && f.FieldType == onepassword.ItemFieldTypeConcealed && !builtInPassword:
			builtInPassword = true
			login.Password = f.Value
		}
	}
	for _, f := range fields {
		switch {
		case f.ID == "username" && !builtInUsername && login.Username == nil && f.Value != "":
			v := f.Value
			login.Username = &v
		case f.ID == "password" && !builtInPassword && login.Password == "":
			login.Password = f.Value
		}
	}
	if login.Password == "" {
		return Login{}, errNotALogin
	}
	return login, nil
}

// kindOf turns an error into the kind an answer carries: this helper's own errors first, then the
// SDK's two typed errors, then the text of the message.
//
// A rate limit and an expired desktop session (which the SDK has already retried once) are
// "refused": the desktop has no sentence of its own for either.
func kindOf(err error) string {
	switch {
	case errors.Is(err, errUntrustedLibrary):
		return kindUntrustedLibrary
	case errors.Is(err, errLibraryMissing):
		return kindUnreachable
	case errors.Is(err, errAccountChanged):
		return kindBadRequest
	case errors.Is(err, errNotALogin):
		return kindNotFound
	}
	var rateLimited *onepassword.RateLimitExceededError
	var expired *onepassword.DesktopSessionExpiredError
	if errors.As(err, &rateLimited) || errors.As(err, &expired) {
		return kindRefused
	}
	return kindOfMessage(err.Error(), true)
}

// kindOfMessage matches an SDK message. After a failed session retry the SDK hands back
// 1Password's raw JSON answer ({"name":…,"message":…}, SDK v0.4.1 client_builder.go:99-122),
// so its name and message are read the way the SDK would have read them. orJSON stops that
// after one level.
func kindOfMessage(m string, orJSON bool) string {
	m = strings.TrimPrefix(m, sdkInitPrefix)
	if orJSON {
		var raw struct {
			Name    string  `json:"name"`
			Message *string `json:"message"`
		}
		if json.Unmarshal([]byte(m), &raw) == nil && raw.Message != nil {
			if raw.Name == "DesktopSessionExpired" || raw.Name == "RateLimitExceeded" {
				return kindRefused
			}
			return kindOfMessage(*raw.Message, false)
		}
	}
	if kind, ok := sdkMessages[m]; ok {
		return kind
	}
	// The person's account may not read items there: 1Password did not allow it.
	if strings.HasPrefix(m, permissionRefusal) {
		return kindDenied
	}
	words := wordsOf(quoted.ReplaceAllString(m, "$1 "))
	for _, row := range appWords {
		for _, phrase := range row.phrases {
			if hasPhrase(words, strings.Fields(phrase)) {
				return row.kind
			}
		}
	}
	return kindRefused
}

// sdkInitPrefix is how the SDK wraps an error from creating the client (client_builder.go:52).
const sdkInitPrefix = "error initializing client: "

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

// appWords are for the messages 1Password's app writes itself, which the SDK passes on and does not
// define. They are matched as whole words, case-insensitively, in this order, after anything in
// quotes is taken out, because a quoted part can be an account, vault or item name. Anything else
// is "refused".
var appWords = []struct {
	kind    string
	phrases []string
}{
	{kindLocked, []string{"locked"}},
	{kindDenied, []string{"denied", "declined", "cancel", "not authorized", "unauthorized"}},
	{kindNotFound, []string{"not found", "no item"}},
}

// quoted finds a part of a message in double, curly or single quotes. A single quote counts only
// after a space or the start, so an apostrophe inside a word does not open a quote. The first
// group keeps the character before a single quote.
var quoted = regexp.MustCompile(`"[^"]*"|“[^”]*”|(^|[^\pL\pN])'[^']*'`)

// wordsOf splits m into lower-case runs of letters and digits.
func wordsOf(m string) []string {
	return strings.FieldsFunc(strings.ToLower(m), func(r rune) bool {
		return !unicode.IsLetter(r) && !unicode.IsDigit(r)
	})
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
