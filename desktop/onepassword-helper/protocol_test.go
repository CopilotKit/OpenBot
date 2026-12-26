package main

import (
	"bufio"
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"io"
	"os"
	"reflect"
	"runtime/debug"
	"sort"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	onepassword "github.com/1password/onepassword-sdk-go"
)

//go:embed protocol.fixtures.json
var fixturesJSON []byte

type fixtureFile struct {
	Protocol int       `json:"protocol"`
	Cases    []fixture `json:"cases"`
}

type fixture struct {
	Name    string       `json:"name"`
	Request string       `json:"request"`
	Answer  string       `json:"answer"`
	Fake    *fakeAnswers `json:"fake"`
}

// fakeAnswers is what the fake 1Password gives back for the next call. At most one field is set.
// An Error text is matched by kindOf as an SDK message would be.
type fakeAnswers struct {
	Items   []Item `json:"items"`
	Login   *Login `json:"login"`
	Error   string `json:"error"`
	Library string `json:"library"`
}

func (a *fakeAnswers) err() error {
	switch {
	case a.Library == "missing":
		return errLibraryMissing
	case a.Library == "untrusted":
		return errUntrustedLibrary
	case a.Error != "":
		return errors.New(a.Error)
	}
	return nil
}

// fake stands in for 1Password behind the vault interface. It records every call in order, and
// records "new:<account>" the first time it sees an account, the way the real adapter creates
// its one SDK client.
type fake struct {
	mu       sync.Mutex
	next     *fakeAnswers
	accounts map[string]bool
	calls    []string
	onList   func()
}

func newFake() *fake { return &fake{accounts: map[string]bool{}} }

func (f *fake) answer(a *fakeAnswers) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.next = a
}

func (f *fake) record(account, call string) *fakeAnswers {
	f.mu.Lock()
	defer f.mu.Unlock()
	if !f.accounts[account] {
		f.accounts[account] = true
		f.calls = append(f.calls, "new:"+account)
	}
	f.calls = append(f.calls, call)
	if f.next == nil {
		return &fakeAnswers{}
	}
	return f.next
}

func (f *fake) recorded() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string(nil), f.calls...)
}

func (f *fake) List(account string) ([]Item, error) {
	a := f.record(account, "list:"+account)
	if f.onList != nil {
		f.onList()
	}
	if err := a.err(); err != nil {
		return nil, err
	}
	return a.Items, nil
}

func (f *fake) Resolve(account, vaultID, itemID string) (Login, error) {
	a := f.record(account, "resolve:"+account+":"+vaultID+":"+itemID)
	if err := a.err(); err != nil {
		return Login{}, err
	}
	if a.Login == nil {
		return Login{}, errors.New("fake has no login")
	}
	// The real Resolve has nothing to fill from a Login with no password: not_found.
	if a.Login.Password == "" {
		return Login{}, errNotALogin
	}
	return *a.Login, nil
}

// A resolve of a Login with no password is not_found from the fake, as from the real adapter
// (sdkVault.Resolve), never an answer with an empty password.
func TestFakeResolveOfALoginWithNoPasswordIsNotFound(t *testing.T) {
	user := "octocat"
	login := Login{Username: &user}
	f := newFake()
	f.answer(&fakeAnswers{Login: &login})
	h := start(t, f, newFakeClock())
	fromFake := h.ask(`{"op":"resolve","account":"A","vaultId":"v1","itemId":"i1"}`)
	sdk := &fakeSDK{item: onepassword.Item{ID: "i1", VaultID: "v1", Category: onepassword.ItemCategoryLogin,
		Fields: []onepassword.ItemField{{ID: "username", Value: user, FieldType: onepassword.ItemFieldTypeText}}}}
	adapterHelper := start(t, adapter(&adapterLog{}, sdk, nil), newFakeClock())
	fromAdapter := adapterHelper.ask(`{"op":"resolve","account":"A","vaultId":"v1","itemId":"i1"}`)
	if fromFake != `{"error":{"kind":"not_found"}}` || fromAdapter != fromFake {
		t.Errorf("fake %s, real adapter %s", fromFake, fromAdapter)
	}
}

func (f *fake) HasPassword(account, vaultID, itemID string) (bool, error) {
	a := f.record(account, "check:"+account+":"+vaultID+":"+itemID)
	if err := a.err(); err != nil {
		return false, err
	}
	if a.Login == nil {
		return false, errors.New("fake has no login")
	}
	return a.Login.Password != "", nil
}

// fakeClock is moved by hand. armed receives each timer's deadline as serve asks for it, so a
// test can wait until serve is idle before moving the clock.
type fakeClock struct {
	mu      sync.Mutex
	now     time.Time
	waiters []waiter
	armed   chan time.Time
}

type waiter struct {
	at time.Time
	ch chan time.Time
}

func newFakeClock() *fakeClock {
	return &fakeClock{now: time.Date(2026, 11, 24, 21, 0, 0, 0, time.UTC), armed: make(chan time.Time, 64)}
}

func (c *fakeClock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.now
}

func (c *fakeClock) After(d time.Duration) <-chan time.Time {
	c.mu.Lock()
	w := waiter{at: c.now.Add(d), ch: make(chan time.Time, 1)}
	c.waiters = append(c.waiters, w)
	c.mu.Unlock()
	// Most tests never wait for a timer, so a full armed channel drops the deadline instead of
	// stopping serve.
	select {
	case c.armed <- w.at:
	default:
	}
	return w.ch
}

func (c *fakeClock) Advance(d time.Duration) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.now = c.now.Add(d)
	kept := c.waiters[:0]
	for _, w := range c.waiters {
		if w.at.After(c.now) {
			kept = append(kept, w)
			continue
		}
		w.ch <- c.now
	}
	c.waiters = kept
}

// waitArmed waits until serve has set a timer that ends at want.
func (c *fakeClock) waitArmed(t *testing.T, want time.Time) {
	t.Helper()
	deadline := time.After(5 * time.Second)
	for {
		select {
		case at := <-c.armed:
			if at.Equal(want) {
				return
			}
		case <-deadline:
			t.Fatalf("serve never set a timer ending at %s", want)
		}
	}
}

// helper runs serve over pipes, as the desktop runs the real process.
type helper struct {
	t    *testing.T
	in   *io.PipeWriter
	out  *bufio.Reader
	done chan error
}

func start(t *testing.T, v vault, c clock) *helper {
	t.Helper()
	inR, inW := io.Pipe()
	outR, outW := io.Pipe()
	h := &helper{t: t, in: inW, out: bufio.NewReader(outR), done: make(chan error, 1)}
	go func() {
		err := serve(inR, outW, v, idleLimit, c)
		outW.Close()
		h.done <- err
	}()
	t.Cleanup(func() { inW.Close(); outR.Close() })
	return h
}

func (h *helper) ask(line string) string {
	h.t.Helper()
	if _, err := io.WriteString(h.in, line+"\n"); err != nil {
		h.t.Fatalf("writing %q: %v", line, err)
	}
	return h.read()
}

func (h *helper) read() string {
	h.t.Helper()
	got := make(chan string, 1)
	go func() {
		line, _ := h.out.ReadString('\n')
		got <- line
	}()
	select {
	case line := <-got:
		if !strings.HasSuffix(line, "\n") {
			h.t.Fatalf("answer %q does not end in a newline", line)
		}
		return strings.TrimSuffix(line, "\n")
	case <-time.After(5 * time.Second):
		h.t.Fatalf("no answer")
		return ""
	}
}

// exited reports whether serve returned within wait, and fails if it returned an error.
func (h *helper) exited(wait time.Duration) bool {
	h.t.Helper()
	select {
	case err := <-h.done:
		if err != nil {
			h.t.Fatalf("serve returned %v, want nil (exit 0)", err)
		}
		return true
	case <-time.After(wait):
		return false
	}
}

func loadFixtures(t *testing.T) fixtureFile {
	t.Helper()
	var f fixtureFile
	if err := json.Unmarshal(fixturesJSON, &f); err != nil {
		t.Fatalf("protocol.fixtures.json: %v", err)
	}
	return f
}

func TestFixturesAnswerExactly(t *testing.T) {
	f := loadFixtures(t)
	if f.Protocol != protocolVersion {
		t.Fatalf("fixtures are for protocol %d, helper speaks %d", f.Protocol, protocolVersion)
	}
	v := newFake()
	h := start(t, v, newFakeClock())
	for _, c := range f.Cases {
		v.answer(c.Fake)
		before := len(v.recorded())
		got := h.ask(c.Request)
		// A case with no fake answer (hello, a bad request) must reach no vault call.
		if c.Fake == nil && len(v.recorded()) != before {
			t.Errorf("%s: reached the vault: %v", c.Name, v.recorded()[before:])
		}
		if got != c.Answer {
			t.Errorf("%s:\n  request %s\n  got     %s\n  want    %s", c.Name, c.Request, got, c.Answer)
		}
		// The SDK's own messages cannot carry the canary, so one of their words is looked for.
		if strings.Contains(got, "hunter2") || strings.Contains(got, "Integrate") {
			t.Errorf("%s: answer carries the SDK's message: %s", c.Name, got)
		}
	}
	h.in.Close()
	if !h.exited(5 * time.Second) {
		t.Fatal("serve did not exit on stdin EOF")
	}
	if rest, _ := io.ReadAll(h.out); len(rest) != 0 {
		t.Fatalf("helper wrote more than one line per request: %q", rest)
	}
}

// fixtureKinds is the sorted set of kinds the fixtures' error answers carry. It fails on an answer
// that is not JSON, or an error with more than its kind.
func fixtureKinds(t *testing.T) []string {
	t.Helper()
	seen := map[string]bool{}
	for _, c := range loadFixtures(t).Cases {
		var a struct {
			Error map[string]any `json:"error"`
		}
		if err := json.Unmarshal([]byte(c.Answer), &a); err != nil {
			t.Fatalf("%s: answer is not JSON: %v", c.Name, err)
		}
		if a.Error == nil {
			continue
		}
		if len(a.Error) != 1 {
			t.Errorf("%s: an error carries only kind, got %v", c.Name, a.Error)
		}
		kind, _ := a.Error["kind"].(string)
		seen[kind] = true
	}
	kinds := make([]string, 0, len(seen))
	for k := range seen {
		kinds = append(kinds, k)
	}
	sort.Strings(kinds)
	return kinds
}

func TestListAnswersOnlyTheFiveFields(t *testing.T) {
	for _, c := range loadFixtures(t).Cases {
		var a struct {
			OK struct {
				Items []map[string]any `json:"items"`
			} `json:"ok"`
		}
		if err := json.Unmarshal([]byte(c.Answer), &a); err != nil {
			t.Fatalf("%s: answer is not JSON: %v", c.Name, err)
		}
		for _, it := range a.OK.Items {
			var keys []string
			for k := range it {
				keys = append(keys, k)
			}
			if len(it) != 5 || it["vaultId"] == nil || it["itemId"] == nil || it["title"] == nil || it["category"] != "Login" || it["websites"] == nil {
				t.Errorf("%s: item has fields %v", c.Name, keys)
			}
		}
	}
}

func TestResolveReadsOnEveryCall(t *testing.T) {
	v := newFake()
	h := start(t, v, newFakeClock())
	v.answer(&fakeAnswers{Login: &Login{Password: "pw"}})
	req := `{"op":"resolve","account":"A","vaultId":"v","itemId":"i"}`
	first, second := h.ask(req), h.ask(req)
	if first != second || !strings.HasPrefix(first, `{"ok":`) {
		t.Fatalf("answers %s and %s", first, second)
	}
	want := []string{"new:A", "resolve:A:v:i", "resolve:A:v:i"}
	if got := v.recorded(); !reflect.DeepEqual(got, want) {
		t.Fatalf("calls %v, want %v", got, want)
	}
}

func TestOneAccountPerProcess(t *testing.T) {
	v := newFake()
	h := start(t, v, newFakeClock())
	v.answer(&fakeAnswers{Items: []Item{}})
	if got := h.ask(`{"op":"list","account":"A"}`); got != `{"ok":{"items":[]}}` {
		t.Fatalf("first account: %s", got)
	}
	if got := h.ask(`{"op":"list","account":"B"}`); got != `{"error":{"kind":"bad_request"}}` {
		t.Fatalf("second account: %s", got)
	}
	if got := h.ask(`{"op":"resolve","account":"B","vaultId":"v","itemId":"i"}`); got != `{"error":{"kind":"bad_request"}}` {
		t.Fatalf("second account, resolve: %s", got)
	}
	if got := h.ask(`{"op":"list","account":"A"}`); got != `{"ok":{"items":[]}}` {
		t.Fatalf("first account again: %s", got)
	}
	want := []string{"new:A", "list:A", "list:A"}
	if got := v.recorded(); !reflect.DeepEqual(got, want) {
		t.Fatalf("calls %v, want %v", got, want)
	}
}

// A check can be the process's first request, and it fixes the account as list and resolve do.
func TestACheckFixesTheAccount(t *testing.T) {
	v := newFake()
	h := start(t, v, newFakeClock())
	v.answer(&fakeAnswers{Login: &Login{Password: "pw"}})
	if got := h.ask(`{"op":"check","account":"A","vaultId":"v","itemId":"i"}`); got != `{"ok":{"hasPassword":true}}` {
		t.Fatalf("first check: %s", got)
	}
	for _, req := range []string{
		`{"op":"list","account":"B"}`,
		`{"op":"check","account":"B","vaultId":"v","itemId":"i"}`,
		`{"op":"resolve","account":"B","vaultId":"v","itemId":"i"}`,
	} {
		if got := h.ask(req); got != `{"error":{"kind":"bad_request"}}` {
			t.Errorf("second account after a check, %s: %s", req, got)
		}
	}
	want := []string{"new:A", "check:A:v:i"}
	if got := v.recorded(); !reflect.DeepEqual(got, want) {
		t.Fatalf("calls %v, want %v", got, want)
	}
}

func TestTooLongALineIsABadRequestAndTheLoopGoesOn(t *testing.T) {
	h := start(t, newFake(), newFakeClock())
	long := `{"op":"hello","pad":"` + strings.Repeat("x", 2*maxRequestBytes) + `"}`
	if got := h.ask(long); got != `{"error":{"kind":"bad_request"}}` {
		t.Fatalf("long line: %s", got)
	}
	if got := h.ask(`{"op":"hello"}`); !strings.HasPrefix(got, `{"ok":{"protocol":1`) {
		t.Fatalf("after a long line: %s", got)
	}
}

func TestExitsOnStdinEOF(t *testing.T) {
	h := start(t, newFake(), newFakeClock())
	h.in.Close()
	if !h.exited(5 * time.Second) {
		t.Fatal("serve did not exit on stdin EOF")
	}
}

func TestExitsAfterTenIdleMinutes(t *testing.T) {
	c := newFakeClock()
	t0 := c.Now()
	h := start(t, newFake(), c)
	c.waitArmed(t, t0.Add(10*time.Minute))
	c.Advance(10*time.Minute - time.Second)
	if h.exited(100 * time.Millisecond) {
		t.Fatal("serve exited before 10 idle minutes")
	}
	c.Advance(time.Second)
	if !h.exited(5 * time.Second) {
		t.Fatal("serve did not exit after 10 idle minutes")
	}
}

func TestIdleCountsFromTheLastAnswer(t *testing.T) {
	c := newFakeClock()
	t0 := c.Now()
	v := newFake()
	v.answer(&fakeAnswers{Items: []Item{}})
	// The person takes 5 minutes to approve 1Password's prompt.
	v.onList = func() { c.Advance(5 * time.Minute) }
	h := start(t, v, c)
	c.waitArmed(t, t0.Add(10*time.Minute))
	if got := h.ask(`{"op":"list","account":"A"}`); got != `{"ok":{"items":[]}}` {
		t.Fatalf("list: %s", got)
	}
	answered := t0.Add(5 * time.Minute)
	c.waitArmed(t, answered.Add(10*time.Minute))
	c.Advance(10*time.Minute - time.Second)
	if h.exited(100 * time.Millisecond) {
		t.Fatal("serve exited 9m59s after its answer; idle must count from the answer")
	}
	c.Advance(time.Second)
	if !h.exited(5 * time.Second) {
		t.Fatal("serve did not exit 10 minutes after its answer")
	}
}

// The adapter over the real SDK, with the SDK client faked.

type fakeSDK struct {
	vaults []onepassword.VaultOverview
	items  map[string][]onepassword.ItemOverview
	item   onepassword.Item
	err    error
	// vaultErr fails listItems for one vault only.
	vaultErr map[string]error
	// connectErr fails the next connect, once.
	connectErr error
}

func (s *fakeSDK) listVaults(context.Context) ([]onepassword.VaultOverview, error) {
	return s.vaults, s.err
}

func (s *fakeSDK) listItems(_ context.Context, vaultID string) ([]onepassword.ItemOverview, error) {
	if err := s.vaultErr[vaultID]; err != nil {
		return nil, err
	}
	return s.items[vaultID], s.err
}

func (s *fakeSDK) getItem(context.Context, string, string) (onepassword.Item, error) {
	return s.item, s.err
}

type adapterLog struct{ calls []string }

func adapter(log *adapterLog, sdk *fakeSDK, libraryErr error) *sdkVault {
	return &sdkVault{
		check: func() error {
			log.calls = append(log.calls, "check")
			return libraryErr
		},
		connect: func(account string) (sdkClient, error) {
			log.calls = append(log.calls, "connect:"+account)
			if err := sdk.connectErr; err != nil {
				sdk.connectErr = nil
				return nil, err
			}
			return sdk, nil
		},
	}
}

func TestAdapterListKeepsOnlyActiveLoginsAndFiveFields(t *testing.T) {
	sdk := &fakeSDK{
		vaults: []onepassword.VaultOverview{{ID: "v1", Title: "Private"}},
		items: map[string][]onepassword.ItemOverview{"v1": {
			{ID: "i1", Title: "GitHub", Category: onepassword.ItemCategoryLogin, VaultID: "v1", State: onepassword.ItemStateActive,
				Tags: []string{"work"}, CreatedAt: time.Unix(1, 0),
				Websites: []onepassword.Website{{URL: "https://github.com", Label: "website", AutofillBehavior: onepassword.AutofillBehaviorAnywhereOnWebsite}}},
			{ID: "i2", Title: "Bank", Category: onepassword.ItemCategoryCreditCard, VaultID: "v1", State: onepassword.ItemStateActive},
			{ID: "i3", Title: "Old", Category: onepassword.ItemCategoryLogin, VaultID: "v1", State: onepassword.ItemStateArchived},
			{ID: "i4", Title: "Router", Category: onepassword.ItemCategoryLogin, VaultID: "v1", State: onepassword.ItemStateActive},
		}},
	}
	h := start(t, adapter(&adapterLog{}, sdk, nil), newFakeClock())
	want := `{"ok":{"items":[{"vaultId":"v1","itemId":"i1","title":"GitHub","category":"Login","websites":["https://github.com"]},{"vaultId":"v1","itemId":"i4","title":"Router","category":"Login","websites":[]}]}}`
	if got := h.ask(`{"op":"list","account":"A"}`); got != want {
		t.Fatalf("got  %s\nwant %s", got, want)
	}
}

func TestAdapterResolveReadsUsernameAndPassword(t *testing.T) {
	login := onepassword.Item{Category: onepassword.ItemCategoryLogin, VaultID: "v", Fields: []onepassword.ItemField{
		{ID: "notes", Value: "keep out"},
		{ID: "username", Value: "octocat"},
		{ID: "password", Value: "pw"},
	}}
	h := start(t, adapter(&adapterLog{}, &fakeSDK{item: login}, nil), newFakeClock())
	req := `{"op":"resolve","account":"A","vaultId":"v","itemId":"i"}`
	if got := h.ask(req); got != `{"ok":{"username":"octocat","password":"pw"}}` {
		t.Fatalf("login: %s", got)
	}

	noUser := onepassword.Item{Category: onepassword.ItemCategoryLogin, VaultID: "v", Fields: []onepassword.ItemField{{ID: "password", Value: "pw"}}}
	h = start(t, adapter(&adapterLog{}, &fakeSDK{item: noUser}, nil), newFakeClock())
	if got := h.ask(req); got != `{"ok":{"username":null,"password":"pw"}}` {
		t.Fatalf("no username: %s", got)
	}

	noPassword := onepassword.Item{Category: onepassword.ItemCategoryLogin, VaultID: "v", Fields: []onepassword.ItemField{{ID: "username", Value: "u"}}}
	h = start(t, adapter(&adapterLog{}, &fakeSDK{item: noPassword}, nil), newFakeClock())
	if got := h.ask(req); got != `{"error":{"kind":"not_found"}}` {
		t.Fatalf("no password: %s", got)
	}

	notLogin := onepassword.Item{Category: onepassword.ItemCategoryPassword, VaultID: "v", Fields: []onepassword.ItemField{{ID: "password", Value: "pw"}}}
	h = start(t, adapter(&adapterLog{}, &fakeSDK{item: notLogin}, nil), newFakeClock())
	if got := h.ask(req); got != `{"error":{"kind":"not_found"}}` {
		t.Fatalf("not a Login: %s", got)
	}
}

// A check answers whether a Login has a password, and never the password itself: the desktop
// uses it to leave a Login with nothing to fill out of its list.
func TestAdapterCheckSaysWhetherALoginHasAPasswordAndNothingElse(t *testing.T) {
	req := `{"op":"check","account":"A","vaultId":"v","itemId":"i"}`
	for _, c := range []struct {
		name string
		item onepassword.Item
		want string
	}{
		{"a password", onepassword.Item{Category: onepassword.ItemCategoryLogin, VaultID: "v", Fields: []onepassword.ItemField{
			{ID: "username", FieldType: onepassword.ItemFieldTypeText, Value: "octocat"},
			{ID: "password", FieldType: onepassword.ItemFieldTypeConcealed, Value: "hunter2"},
		}}, `{"ok":{"hasPassword":true}}`},
		{"a username only", onepassword.Item{Category: onepassword.ItemCategoryLogin, VaultID: "v", Fields: []onepassword.ItemField{
			{ID: "username", FieldType: onepassword.ItemFieldTypeText, Value: "octocat"},
		}}, `{"ok":{"hasPassword":false}}`},
		{"an empty password", onepassword.Item{Category: onepassword.ItemCategoryLogin, VaultID: "v", Fields: []onepassword.ItemField{
			{ID: "password", FieldType: onepassword.ItemFieldTypeConcealed, Value: ""},
		}}, `{"ok":{"hasPassword":false}}`},
		{"not a Login", onepassword.Item{Category: onepassword.ItemCategoryPassword, VaultID: "v", Fields: []onepassword.ItemField{
			{ID: "password", FieldType: onepassword.ItemFieldTypeConcealed, Value: "hunter2"},
		}}, `{"error":{"kind":"not_found"}}`},
		{"another vault", onepassword.Item{Category: onepassword.ItemCategoryLogin, VaultID: "v9", Fields: []onepassword.ItemField{
			{ID: "password", FieldType: onepassword.ItemFieldTypeConcealed, Value: "hunter2"},
		}}, `{"error":{"kind":"not_found"}}`},
	} {
		h := start(t, adapter(&adapterLog{}, &fakeSDK{item: c.item}, nil), newFakeClock())
		got := h.ask(req)
		if got != c.want {
			t.Errorf("%s:\n  got  %s\n  want %s", c.name, got, c.want)
		}
		if strings.Contains(got, "hunter2") || strings.Contains(got, "octocat") {
			t.Errorf("%s: the answer carries a value: %s", c.name, got)
		}
	}
	// An SDK failure is a kind, as for resolve.
	h := start(t, adapter(&adapterLog{}, &fakeSDK{err: errors.New("1Password is locked")}, nil), newFakeClock())
	if got := h.ask(req); got != `{"error":{"kind":"locked"}}` {
		t.Errorf("locked: %s", got)
	}
}

func TestAdapterChecksTheLibraryBeforeTheClientAndMakesOneClient(t *testing.T) {
	log := &adapterLog{}
	h := start(t, adapter(log, &fakeSDK{}, nil), newFakeClock())
	h.ask(`{"op":"list","account":"A"}`)
	h.ask(`{"op":"list","account":"A"}`)
	if want := []string{"check", "connect:A"}; !reflect.DeepEqual(log.calls, want) {
		t.Fatalf("calls %v, want %v", log.calls, want)
	}

	// The adapter keeps the rule even when called directly.
	v := adapter(&adapterLog{}, &fakeSDK{}, nil)
	if _, err := v.List("A"); err != nil {
		t.Fatal(err)
	}
	if _, err := v.List("B"); kindOf(err, "B") != kindBadRequest {
		t.Fatalf("second account: %v", err)
	}
}

func TestAdapterMakesNoClientWhenTheLibraryCheckFails(t *testing.T) {
	for _, c := range []struct {
		err  error
		kind string
	}{{errUntrustedLibrary, "untrusted_library"}, {errLibraryMissing, "unreachable"}} {
		log := &adapterLog{}
		h := start(t, adapter(log, &fakeSDK{}, c.err), newFakeClock())
		if got, want := h.ask(`{"op":"list","account":"A"}`), fmt.Sprintf(`{"error":{"kind":%q}}`, c.kind); got != want {
			t.Fatalf("got %s, want %s", got, want)
		}
		if want := []string{"check"}; !reflect.DeepEqual(log.calls, want) {
			t.Fatalf("calls %v, want %v", log.calls, want)
		}
	}
}

func TestSDKErrorsMapToKindsWithoutTheirText(t *testing.T) {
	sdk := &fakeSDK{err: errors.New("error initializing client: 1Password is LOCKED, hunter2")}
	h := start(t, adapter(&adapterLog{}, sdk, nil), newFakeClock())
	if got := h.ask(`{"op":"list","account":"A"}`); got != `{"error":{"kind":"locked"}}` {
		t.Fatalf("got %s", got)
	}
	if kindOf(fmt.Errorf("wrapped: %w", errUntrustedLibrary), "A") != "untrusted_library" {
		t.Fatal("a wrapped library refusal lost its kind")
	}
}

// More than the armed channel's buffer of answers in one process: the fake clock must not stop
// serve.
func TestManyAnswersInOneProcess(t *testing.T) {
	h := start(t, newFake(), newFakeClock())
	for i := 0; i < 100; i++ {
		if got := h.ask(`{"op":"hello"}`); !strings.HasPrefix(got, `{"ok":{"protocol":1`) {
			t.Fatalf("answer %d: %s", i, got)
		}
	}
}

// The SDK v0.4.1 messages, copied from its source so a change in them shows up here.
const (
	// internal/shared_lib_core.go:156-157
	sdkChannelClosed     = "desktop app connection channel is closed. Make sure Settings > Developer > Integrate with other apps is enabled, or contact 1Password support"
	sdkConnectionDropped = "connection was unexpectedly dropped by the desktop app. Make sure the desktop app is running and Settings > Developer > Integrate with other apps is enabled, or contact 1Password support"
	// internal/shared_lib_core.go:70
	sdkAppNotFound = "1Password desktop application not found"
	// internal/wasm/core.wasm: the SDK's core has no account with the name it was given.
	sdkAccountNotFound = "account couldn't be found"
)

// Captured from 1Password on macOS with SDK v0.4.1 on 2026-11-30, on the owner's real account.
const (
	// ListItems on a vault (type userCreated) the person's account may not read items from.
	capturedItemPermission = "you do not have the right permissions to perform this action: performing an item operation"
	// NewClient for an account that is not signed in to the app.
	capturedAccountNotFound = "error initializing client: An error occurred when processing SDK request: Error { msg: Account not found, inner: None }"
)

func TestKindOf(t *testing.T) {
	for _, c := range []struct {
		err  error
		kind string
	}{
		// The SDK's own messages, whole.
		{errors.New(sdkAppNotFound), kindUnreachable},
		{errors.New("failed to open library"), kindUnreachable},
		{errors.New("failed to load send_message"), kindUnreachable},
		{errors.New("failed to load free_message"), kindUnreachable},
		{errors.New(sdkChannelClosed), kindNotEnabled},
		{errors.New(sdkInitPrefix + sdkChannelClosed), kindNotEnabled},
		{errors.New(sdkConnectionDropped), kindUnreachable},
		{errors.New(sdkInitPrefix + sdkConnectionDropped), kindUnreachable},
		{fmt.Errorf("an internal error occurred. Please contact 1Password support and mention the return code: %d", -9), kindUnreachable},

		// Messages from 1Password's app, by whole word.
		{errors.New("1Password is locked"), kindLocked},
		{errors.New(sdkInitPrefix + "the account is locked"), kindLocked},
		{errors.New("the user denied the authorization request"), kindDenied},
		{errors.New("the request was declined"), kindDenied},
		{errors.New("the person pressed Cancel"), kindDenied},
		{errors.New("not authorized"), kindDenied},
		{errors.New("1Password didn't allow it: access denied"), kindDenied},
		{errors.New("item not found"), kindNotFound},

		// Words inside other words, or general failures, are not a kind.
		{errors.New("context canceled"), kindRefused},
		{errors.New("request blocked by policy"), kindRefused},
		{errors.New("1Password is unlocked"), kindRefused},
		{errors.New("invalid account"), kindRefused},
		{errors.New("invalid character 'x' looking for beginning of value"), kindRefused},
		{errors.New("something 1Password said that nothing here knows"), kindRefused},

		// A name the message quotes does not pick the kind.
		{errors.New(`could not read item "Locked box"`), kindRefused},
		{errors.New(`vault 'Denied stuff' could not be read`), kindRefused},
		{errors.New(`account "Not Found Inc" is not signed in`), kindRefused},
		{errors.New(`item "Cancel" not found`), kindNotFound},

		// The SDK's typed errors.
		{&onepassword.RateLimitExceededError{}, kindRateLimited},
		{fmt.Errorf("wrapped: %w", &onepassword.RateLimitExceededError{}), kindRateLimited},
		{fmt.Errorf(sdkInitPrefix+"%w", &onepassword.DesktopSessionExpiredError{}), kindSessionExpired},

		// A failed session retry hands back the app's raw JSON answer.
		{errors.New(`{"name":"DesktopSessionExpired","message":"1Password is locked"}`), kindSessionExpired},
		{errors.New(`{"name":"RateLimitExceeded","message":"access denied"}`), kindRateLimited},
		{errors.New(`{"name":"Other","message":"1Password is locked"}`), kindLocked},
		{errors.New(`{"name":"Other","message":"` + sdkChannelClosed + `"}`), kindNotEnabled},

		// This helper's own errors.
		{errUntrustedLibrary, kindUntrustedLibrary},
		{fmt.Errorf("wrapped: %w", errLibraryMissing), kindUnreachable},
		{errAccountChanged, kindBadRequest},
		{errNotALogin, kindNotFound},
	} {
		if got := kindOf(c.err, "A"); got != c.kind {
			t.Errorf("kindOf(%q) = %s, want %s", c.err, got, c.kind)
		}
	}
}

func site(url string, b onepassword.AutofillBehavior) onepassword.Website {
	return onepassword.Website{URL: url, Label: "website", AutofillBehavior: b}
}

// A website the person set to Never autofill is not offered, and a Login with no other website
// is not offered at all.
func TestAdapterListDropsNeverAutofillWebsites(t *testing.T) {
	sdk := &fakeSDK{
		vaults: []onepassword.VaultOverview{{ID: "v1"}},
		items: map[string][]onepassword.ItemOverview{"v1": {
			{ID: "i1", Title: "Mixed", Category: onepassword.ItemCategoryLogin, State: onepassword.ItemStateActive, Websites: []onepassword.Website{
				site("https://never.example", onepassword.AutofillBehaviorNever),
				site("https://ok.example", onepassword.AutofillBehaviorAnywhereOnWebsite),
				site("https://exact.example", onepassword.AutofillBehaviorExactDomain),
			}},
			{ID: "i2", Title: "Never only", Category: onepassword.ItemCategoryLogin, State: onepassword.ItemStateActive, Websites: []onepassword.Website{
				site("https://never.example", onepassword.AutofillBehaviorNever),
			}},
		}},
	}
	h := start(t, adapter(&adapterLog{}, sdk, nil), newFakeClock())
	want := `{"ok":{"items":[{"vaultId":"v1","itemId":"i1","title":"Mixed","category":"Login","websites":["https://ok.example","https://exact.example"]}]}}`
	if got := h.ask(`{"op":"list","account":"A"}`); got != want {
		t.Fatalf("got  %s\nwant %s", got, want)
	}
}

// Each item carries its own vault's id, and one vault that fails fails the whole list.
func TestAdapterListTwoVaults(t *testing.T) {
	login := func(id string) onepassword.ItemOverview {
		return onepassword.ItemOverview{ID: id, Title: id, Category: onepassword.ItemCategoryLogin, State: onepassword.ItemStateActive}
	}
	sdk := &fakeSDK{
		vaults: []onepassword.VaultOverview{{ID: "v1"}, {ID: "v2"}},
		items:  map[string][]onepassword.ItemOverview{"v1": {login("a")}, "v2": {login("b")}},
	}
	h := start(t, adapter(&adapterLog{}, sdk, nil), newFakeClock())
	want := `{"ok":{"items":[{"vaultId":"v1","itemId":"a","title":"a","category":"Login","websites":[]},{"vaultId":"v2","itemId":"b","title":"b","category":"Login","websites":[]}]}}`
	if got := h.ask(`{"op":"list","account":"A"}`); got != want {
		t.Fatalf("got  %s\nwant %s", got, want)
	}
	sdk.vaultErr = map[string]error{"v2": errors.New("1Password is locked")}
	if got := h.ask(`{"op":"list","account":"A"}`); got != `{"error":{"kind":"locked"}}` {
		t.Fatalf("one vault failing: %s", got)
	}
}

func section(id string) *string { return &id }

func TestAdapterResolvePicksTheBuiltInFields(t *testing.T) {
	req := `{"op":"resolve","account":"A","vaultId":"v","itemId":"i"}`
	for _, c := range []struct {
		name   string
		fields []onepassword.ItemField
		want   string
	}{
		{"a section's password field before the built-in one", []onepassword.ItemField{
			{ID: "password", SectionID: section("s1"), FieldType: onepassword.ItemFieldTypeConcealed, Value: "from-a-section"},
			{ID: "username", SectionID: section("s1"), FieldType: onepassword.ItemFieldTypeText, Value: "section-user"},
			{ID: "username", FieldType: onepassword.ItemFieldTypeText, Value: "builtin-user"},
			{ID: "password", FieldType: onepassword.ItemFieldTypeConcealed, Value: "builtin"},
		}, `{"ok":{"username":"builtin-user","password":"builtin"}}`},
		{"a built-in password field that is not concealed is not the password", []onepassword.ItemField{
			{ID: "password", FieldType: onepassword.ItemFieldTypeText, Value: "plain"},
			{ID: "password", FieldType: onepassword.ItemFieldTypeConcealed, Value: "builtin"},
		}, `{"ok":{"username":null,"password":"builtin"}}`},
		{"an empty built-in username is null", []onepassword.ItemField{
			{ID: "username", FieldType: onepassword.ItemFieldTypeText, Value: ""},
			{ID: "password", FieldType: onepassword.ItemFieldTypeConcealed, Value: "pw"},
		}, `{"ok":{"username":null,"password":"pw"}}`},
		{"duplicate built-in fields: the first one", []onepassword.ItemField{
			{ID: "username", FieldType: onepassword.ItemFieldTypeEmail, Value: "first@example.com"},
			{ID: "password", FieldType: onepassword.ItemFieldTypeConcealed, Value: "first"},
			{ID: "username", FieldType: onepassword.ItemFieldTypeText, Value: "second"},
			{ID: "password", FieldType: onepassword.ItemFieldTypeConcealed, Value: "second"},
		}, `{"ok":{"username":"first@example.com","password":"first"}}`},
		{"no built-in fields: the first fields with these ids", []onepassword.ItemField{
			{ID: "username", SectionID: section("s1"), Value: ""},
			{ID: "username", SectionID: section("s1"), Value: "u"},
			{ID: "password", SectionID: section("s1"), Value: "p1"},
			{ID: "password", SectionID: section("s2"), Value: "p2"},
		}, `{"ok":{"username":"u","password":"p1"}}`},
	} {
		item := onepassword.Item{Category: onepassword.ItemCategoryLogin, VaultID: "v", Fields: c.fields}
		h := start(t, adapter(&adapterLog{}, &fakeSDK{item: item}, nil), newFakeClock())
		if got := h.ask(req); got != c.want {
			t.Errorf("%s:\n  got  %s\n  want %s", c.name, got, c.want)
		}
	}
}

// check says a Login has a password exactly when resolve would give one, on every path loginOf
// takes: the built-in field, a section's field when there is no built-in one, a built-in field
// that is not Concealed, and the ones with nothing to fill.
func TestAdapterCheckAgreesWithResolve(t *testing.T) {
	for _, c := range []struct {
		name   string
		fields []onepassword.ItemField
		has    bool
	}{
		{"a built-in concealed password", []onepassword.ItemField{
			{ID: "password", FieldType: onepassword.ItemFieldTypeConcealed, Value: "pw"},
		}, true},
		{"a password only in a section", []onepassword.ItemField{
			{ID: "username", FieldType: onepassword.ItemFieldTypeText, Value: "u"},
			{ID: "password", SectionID: section("s1"), FieldType: onepassword.ItemFieldTypeConcealed, Value: "pw"},
		}, true},
		{"a password in a section with an empty section id", []onepassword.ItemField{
			{ID: "password", SectionID: section(""), FieldType: onepassword.ItemFieldTypeConcealed, Value: "pw"},
		}, true},
		{"a section's password of type Text", []onepassword.ItemField{
			{ID: "password", SectionID: section("s1"), FieldType: onepassword.ItemFieldTypeText, Value: "pw"},
		}, true},
		{"a built-in password of type Text and no Concealed one", []onepassword.ItemField{
			{ID: "password", FieldType: onepassword.ItemFieldTypeText, Value: "pw"},
		}, true},
		{"an empty built-in password does not hide a section's", []onepassword.ItemField{
			{ID: "password", FieldType: onepassword.ItemFieldTypeConcealed, Value: ""},
			{ID: "password", SectionID: section("s1"), FieldType: onepassword.ItemFieldTypeConcealed, Value: "pw"},
		}, true},
		{"an empty built-in password and an empty section one", []onepassword.ItemField{
			{ID: "password", FieldType: onepassword.ItemFieldTypeConcealed, Value: ""},
			{ID: "password", SectionID: section("s1"), FieldType: onepassword.ItemFieldTypeConcealed, Value: ""},
		}, false},
		{"a username only", []onepassword.ItemField{
			{ID: "username", FieldType: onepassword.ItemFieldTypeText, Value: "u"},
		}, false},
		{"no fields", nil, false},
	} {
		item := onepassword.Item{Category: onepassword.ItemCategoryLogin, VaultID: "v", Fields: c.fields}
		h := start(t, adapter(&adapterLog{}, &fakeSDK{item: item}, nil), newFakeClock())
		checked := h.ask(`{"op":"check","account":"A","vaultId":"v","itemId":"i"}`)
		resolved := h.ask(`{"op":"resolve","account":"A","vaultId":"v","itemId":"i"}`)
		resolves := strings.HasPrefix(resolved, `{"ok":`)
		if want := fmt.Sprintf(`{"ok":{"hasPassword":%t}}`, c.has); checked != want {
			t.Errorf("%s: check %s, want %s", c.name, checked, want)
		}
		if resolves != c.has {
			t.Errorf("%s: resolve %s, but check says %t", c.name, resolved, c.has)
		}
	}
}

// An item 1Password reports from another vault than the one asked for is not read.
func TestAdapterResolveRefusesAnItemFromAnotherVault(t *testing.T) {
	item := onepassword.Item{Category: onepassword.ItemCategoryLogin, VaultID: "v9", Fields: []onepassword.ItemField{
		{ID: "password", FieldType: onepassword.ItemFieldTypeConcealed, Value: "pw"},
	}}
	h := start(t, adapter(&adapterLog{}, &fakeSDK{item: item}, nil), newFakeClock())
	if got := h.ask(`{"op":"resolve","account":"A","vaultId":"v1","itemId":"i"}`); got != `{"error":{"kind":"not_found"}}` {
		t.Fatalf("got %s", got)
	}
}

// A connect that fails keeps the account fixed (the SDK may have loaded its library for it), and
// the next request for that account checks the library and connects again.
func TestAdapterConnectFailureKeepsTheAccountAndRetries(t *testing.T) {
	log := &adapterLog{}
	sdk := &fakeSDK{connectErr: errors.New(sdkInitPrefix + sdkChannelClosed)}
	v := adapter(log, sdk, nil)
	h := start(t, v, newFakeClock())
	if got := h.ask(`{"op":"list","account":"A"}`); got != `{"error":{"kind":"not_enabled"}}` {
		t.Fatalf("failed connect: %s", got)
	}
	if _, err := v.List("B"); !errors.Is(err, errAccountChanged) {
		t.Fatalf("another account after a failed connect: %v", err)
	}
	if got := h.ask(`{"op":"list","account":"A"}`); got != `{"ok":{"items":[]}}` {
		t.Fatalf("retry: %s", got)
	}
	if want := []string{"check", "connect:A", "check", "connect:A"}; !reflect.DeepEqual(log.calls, want) {
		t.Fatalf("calls %v, want %v", log.calls, want)
	}
}

// failingReader gives text and then err, as a pipe that breaks mid-line would.
type failingReader struct {
	text string
	err  error
}

func (r *failingReader) Read(p []byte) (int, error) {
	if r.text == "" {
		return 0, r.err
	}
	n := copy(p, r.text)
	r.text = r.text[n:]
	return n, nil
}

// A part of a line read before an error that is not the end of input is not acted on.
func TestAPartialLineBeforeAReadErrorIsNotAnswered(t *testing.T) {
	broken := errors.New("read broke")
	v := newFake()
	var out strings.Builder
	err := serve(&failingReader{text: `{"op":"list","account":"A"}`, err: broken}, &out, v, idleLimit, newFakeClock())
	if !errors.Is(err, broken) {
		t.Fatalf("serve returned %v, want the read error", err)
	}
	if out.Len() != 0 || len(v.recorded()) != 0 {
		t.Fatalf("acted on a partial line: wrote %q, calls %v", out.String(), v.recorded())
	}
}

// The last line is answered even without its newline, a CRLF ending is taken off, and a blank
// line is a bad request.
func TestReaderEdges(t *testing.T) {
	var out strings.Builder
	in := strings.NewReader("{\"op\":\"hello\"}\r\n\n{\"op\":\"hello\"}")
	if err := serve(in, &out, newFake(), idleLimit, newFakeClock()); err != nil {
		t.Fatal(err)
	}
	hello := `{"ok":{"protocol":1,"sdk":"` + sdkVersion + `"}}`
	want := hello + "\n" + `{"error":{"kind":"bad_request"}}` + "\n" + hello + "\n"
	if out.String() != want {
		t.Fatalf("got\n%s\nwant\n%s", out.String(), want)
	}
}

// panicky stands in for an SDK that panics.
type panicky struct{ *fake }

func (p panicky) List(account string) ([]Item, error) {
	p.record(account, "list:"+account)
	panic("the SDK fell over")
}

// A panic while answering is refused, and the helper goes on answering.
func TestAPanicIsRefusedAndTheLoopGoesOn(t *testing.T) {
	h := start(t, panicky{newFake()}, newFakeClock())
	if got := h.ask(`{"op":"list","account":"A"}`); got != `{"error":{"kind":"refused"}}` {
		t.Fatalf("panic: %s", got)
	}
	if got := h.ask(`{"op":"hello"}`); !strings.HasPrefix(got, `{"ok":{"protocol":1`) {
		t.Fatalf("after a panic: %s", got)
	}
}

// A list with null websites still answers [], and a resolve with an empty vault id is a bad
// request that reaches no vault.
func TestNullWebsitesAndAnEmptyVaultID(t *testing.T) {
	v := newFake()
	h := start(t, v, newFakeClock())
	v.answer(&fakeAnswers{Items: []Item{{VaultID: "v", ItemID: "i", Title: "t", Category: "Login"}}})
	if got := h.ask(`{"op":"list","account":"A"}`); got != `{"ok":{"items":[{"vaultId":"v","itemId":"i","title":"t","category":"Login","websites":[]}]}}` {
		t.Fatalf("null websites: %s", got)
	}
	if got := h.ask(`{"op":"resolve","account":"A","vaultId":"","itemId":"i"}`); got != `{"error":{"kind":"bad_request"}}` {
		t.Fatalf("empty vaultId: %s", got)
	}
	if want := []string{"new:A", "list:A"}; !reflect.DeepEqual(v.recorded(), want) {
		t.Fatalf("calls %v, want %v", v.recorded(), want)
	}
}

// A password with HTML characters is written as it is, not as < escapes.
func TestAnswersAreNotHTMLEscaped(t *testing.T) {
	v := newFake()
	h := start(t, v, newFakeClock())
	v.answer(&fakeAnswers{Login: &Login{Password: "<a&b>"}})
	if got := h.ask(`{"op":"resolve","account":"A","vaultId":"v","itemId":"i"}`); got != `{"ok":{"username":null,"password":"<a&b>"}}` {
		t.Fatalf("got %s", got)
	}
}

// The kinds the fixtures must cover are every kind* constant in protocol.go, read from its source,
// so a new kind without a fixture fails here.
func TestFixtureKindsAreTheKindConstants(t *testing.T) {
	file, err := parser.ParseFile(token.NewFileSet(), "protocol.go", nil, 0)
	if err != nil {
		t.Fatal(err)
	}
	var kinds []string
	for _, decl := range file.Decls {
		gen, ok := decl.(*ast.GenDecl)
		if !ok || gen.Tok != token.CONST {
			continue
		}
		for _, spec := range gen.Specs {
			vs := spec.(*ast.ValueSpec)
			for i, name := range vs.Names {
				if !strings.HasPrefix(name.Name, "kind") || i >= len(vs.Values) {
					continue
				}
				lit, ok := vs.Values[i].(*ast.BasicLit)
				if !ok {
					t.Fatalf("%s is not a string literal", name.Name)
				}
				kind, err := strconv.Unquote(lit.Value)
				if err != nil {
					t.Fatal(err)
				}
				kinds = append(kinds, kind)
			}
		}
	}
	if len(kinds) == 0 {
		t.Fatal("found no kind constants in protocol.go")
	}
	seen := fixtureKinds(t)
	sort.Strings(kinds)
	if !reflect.DeepEqual(seen, kinds) {
		t.Fatalf("fixtures answer kinds %v; protocol.go has %v", seen, kinds)
	}
}

// The SDK named in hello is the one this helper is built with.
func TestHelloNamesTheSDKInTheBuild(t *testing.T) {
	info, ok := debug.ReadBuildInfo()
	if !ok {
		t.Fatal("no build info")
	}
	for _, dep := range info.Deps {
		if dep.Path == "github.com/1password/onepassword-sdk-go" {
			if want := "onepassword-sdk-go " + dep.Version; sdkVersion != want {
				t.Fatalf("hello says %q, the build has %q", sdkVersion, want)
			}
			return
		}
	}
	t.Fatal("the build has no 1Password SDK")
}

// Vaults that refuse item access, the first among them, are skipped, for each of the SDK v0.4.1's
// own per-vault permission refusals, matched whole: the captured one, the same sentence for a
// vault operation, and core.wasm's two. The readable vaults' Logins must still be listed, in vault
// order, and the log says how many vaults were skipped and why, without their names.
func TestAdapterListSkipsVaultsThatRefuseItemAccess(t *testing.T) {
	login := func(id string) onepassword.ItemOverview {
		return onepassword.ItemOverview{ID: id, Title: id, Category: onepassword.ItemCategoryLogin, State: onepassword.ItemStateActive}
	}
	for _, text := range []string{
		capturedItemPermission,
		"you do not have the right permissions to perform this action: performing a vault operation",
		"you don't have the right permissions to access this resource",
		"you don't have the right permissions to execute this request",
	} {
		refused := errors.New(text)
		sdk := &fakeSDK{
			vaults: []onepassword.VaultOverview{
				{ID: "r1", Title: "Secret-r1"}, {ID: "v1"}, {ID: "r2", Title: "Secret-r2"}, {ID: "v2"}, {ID: "r3", Title: "Secret-r3"},
			},
			items:    map[string][]onepassword.ItemOverview{"v1": {login("a")}, "v2": {login("b")}},
			vaultErr: map[string]error{"r1": refused, "r2": refused, "r3": refused},
		}
		var got string
		logged := stderrOf(t, func() {
			h := start(t, adapter(&adapterLog{}, sdk, nil), newFakeClock())
			got = h.ask(`{"op":"list","account":"A"}`)
		})
		want := `{"ok":{"items":[{"vaultId":"v1","itemId":"a","title":"a","category":"Login","websites":[]},{"vaultId":"v2","itemId":"b","title":"b","category":"Login","websites":[]}]}}`
		if got != want {
			t.Errorf("%q:\n  got  %s\n  want %s", text, got, want)
		}
		if !strings.Contains(logged, "openbot-1password: skipped 3 vaults that refused item access (denied)\n") ||
			strings.Contains(logged, "Secret") || strings.Contains(logged, "r1") {
			t.Errorf("%q: log %q", text, logged)
		}
	}
}

// A list with no skipped vault logs nothing about skipping.
func TestAdapterListWithNoSkippedVaultLogsNoSkip(t *testing.T) {
	login := onepassword.ItemOverview{ID: "a", Title: "a", Category: onepassword.ItemCategoryLogin, State: onepassword.ItemStateActive}
	sdk := &fakeSDK{
		vaults: []onepassword.VaultOverview{{ID: "v1"}},
		items:  map[string][]onepassword.ItemOverview{"v1": {login}},
	}
	logged := stderrOf(t, func() {
		h := start(t, adapter(&adapterLog{}, sdk, nil), newFakeClock())
		h.ask(`{"op":"list","account":"A"}`)
	})
	if strings.Contains(logged, "skipped") {
		t.Errorf("log %q", logged)
	}
}

// With no readable vault the list is an error, and the person is told 1Password did not allow it.
func TestAdapterListWithNoReadableVaultIsDenied(t *testing.T) {
	refused := errors.New(capturedItemPermission)
	sdk := &fakeSDK{
		vaults:   []onepassword.VaultOverview{{ID: "r1"}, {ID: "r2"}},
		vaultErr: map[string]error{"r1": refused, "r2": refused},
	}
	var got string
	logged := stderrOf(t, func() {
		h := start(t, adapter(&adapterLog{}, sdk, nil), newFakeClock())
		got = h.ask(`{"op":"list","account":"A"}`)
	})
	if got != `{"error":{"kind":"denied"}}` {
		t.Fatalf("every vault refused: %s", got)
	}
	// Nothing was skipped in favour of other vaults: the list failed, so the log does not say so.
	if strings.Contains(logged, "skipped") {
		t.Errorf("log %q", logged)
	}
}

// A list that fails on another vault after a skipped one does not log the skip either.
func TestAdapterListThatFailsAfterASkipLogsNoSkip(t *testing.T) {
	sdk := &fakeSDK{
		vaults:   []onepassword.VaultOverview{{ID: "r1"}, {ID: "bad"}},
		vaultErr: map[string]error{"r1": errors.New(capturedItemPermission), "bad": errors.New("1Password is locked")},
	}
	var got string
	logged := stderrOf(t, func() {
		h := start(t, adapter(&adapterLog{}, sdk, nil), newFakeClock())
		got = h.ask(`{"op":"list","account":"A"}`)
	})
	if got != `{"error":{"kind":"locked"}}` {
		t.Fatalf("a vault failed after a skip: %s", got)
	}
	if strings.Contains(logged, "skipped") {
		t.Errorf("log %q", logged)
	}
}

// An account with no vaults at all is still an empty list, not an error.
func TestAdapterListWithNoVaultsIsEmpty(t *testing.T) {
	h := start(t, adapter(&adapterLog{}, &fakeSDK{}, nil), newFakeClock())
	if got := h.ask(`{"op":"list","account":"A"}`); got != `{"ok":{"items":[]}}` {
		t.Fatalf("no vaults: %s", got)
	}
}

// Only the permission refusal is skipped. Any other vault error still fails the whole list, even
// after a skipped vault.
func TestAdapterListOtherVaultErrorsStillAbort(t *testing.T) {
	login := onepassword.ItemOverview{ID: "a", Title: "a", Category: onepassword.ItemCategoryLogin, State: onepassword.ItemStateActive}
	for _, c := range []struct {
		err  string
		kind string
	}{
		{"1Password is locked", "locked"},
		{"something 1Password said that nothing here knows", "refused"},
		// Denied, but not a permission refusal: the person said no. Not a skip.
		{"the user denied the authorization request", "denied"},
		{"failed to authenticate: the request was declined", "denied"},
		// A permission sentence that is about the whole session is not a skip.
		{"you don't have the right permissions: session expired", "session_expired"},
		// The permission phrase inside another error is not the SDK's per-vault refusal: the
		// list fails, so no remembered login is forgotten without a trace.
		{"failed to authenticate: you don't have the right permissions to execute this request", "denied"},
		{sdkInitPrefix + capturedItemPermission, "denied"},
		{capturedItemPermission + ": vault Private", "denied"},
		{"you do not have the right permissions to perform this action: performing a file operation", "denied"},
		{"you do not have the right permissions to access this resource", "denied"},
		{"you do not have the right permissions", "denied"},
		{"you don't have the right permissions to access this resource: account suspended", "denied"},
		{"You don't have the right permissions to access this resource", "denied"},
	} {
		sdk := &fakeSDK{
			vaults:   []onepassword.VaultOverview{{ID: "r1"}, {ID: "v1"}, {ID: "bad"}},
			items:    map[string][]onepassword.ItemOverview{"v1": {login}},
			vaultErr: map[string]error{"r1": errors.New(capturedItemPermission), "bad": errors.New(c.err)},
		}
		h := start(t, adapter(&adapterLog{}, sdk, nil), newFakeClock())
		got := h.ask(`{"op":"list","account":"A"}`)
		if got != `{"error":{"kind":"`+c.kind+`"}}` {
			t.Errorf("%q: got %s, want kind %s", c.err, got, c.kind)
		}
	}
}

// A lone permission refusal outside List (a resolve) is "denied", and the captured wrong-account
// text is account_not_found, while an item that is not found stays not_found.
func TestKindOfPermissionAndCapturedTexts(t *testing.T) {
	for _, c := range []struct {
		err  string
		kind string
	}{
		{capturedItemPermission, kindDenied},
		{sdkInitPrefix + capturedItemPermission, kindDenied},
		{capturedAccountNotFound, kindAccountNotFound},
		{"Account not found", kindAccountNotFound},
		// The SDK v0.4.1's own text (internal/wasm/core.wasm), and the other ways a message can
		// say the account is missing: the name quoted or not, and "was not found".
		{sdkAccountNotFound, kindAccountNotFound},
		{sdkInitPrefix + sdkAccountNotFound, kindAccountNotFound},
		{`{"name":"Other","message":"account couldn't be found"}`, kindAccountNotFound},
		{`Account "My Family" not found`, kindAccountNotFound},
		{"account My Family not found", kindAccountNotFound},
		{"The account was not found", kindAccountNotFound},
		{"the account could not be found", kindAccountNotFound},
		// An item that is not found, or a name that only quotes the words, stays what it was.
		{"item not found in the account", kindNotFound},
		{"item not found in account My Family", kindNotFound},
		{"account My Family: item not found", kindNotFound},
		{"account My Family: vault was not found", kindNotFound},
		{"account sync failed because the secret reference was not found", kindNotFound},
		{`item "Account not found" is locked`, kindLocked},
		{`item "account couldn't be found" not found`, kindNotFound},
		{"item Family Account not found", kindNotFound},
	} {
		if got := kindOf(errors.New(c.err), "My Family"); got != c.kind {
			t.Errorf("kindOf(%q) = %s, want %s", c.err, got, c.kind)
		}
	}
	// An account whose own name ends in "Account" is still the account.
	if got := kindOf(errors.New("account Bank Account not found"), "Bank Account"); got != kindAccountNotFound {
		t.Errorf("an account named Bank Account: %s", got)
	}
	sdk := &fakeSDK{err: errors.New(capturedItemPermission)}
	h := start(t, adapter(&adapterLog{}, sdk, nil), newFakeClock())
	if got := h.ask(`{"op":"resolve","account":"A","vaultId":"r1","itemId":"i"}`); got != `{"error":{"kind":"denied"}}` {
		t.Fatalf("resolve in a refused vault: %s", got)
	}
}

// An expired desktop session and a rate limit are about the whole session, not one item, so they
// have kinds of their own: the desktop ends the fill on them instead of skipping the login. The
// texts are the SDK v0.4.1's own (internal/wasm/core.wasm: "session expired", "you are not
// authenticated", "rate limit exceeded"), its two typed errors, and the raw JSON it hands back
// after its one session retry fails. An item's own refusal stays what it was.
func TestKindOfSessionExpiredAndRateLimited(t *testing.T) {
	for _, c := range []struct {
		err  error
		kind string
	}{
		{&onepassword.DesktopSessionExpiredError{}, "session_expired"},
		{fmt.Errorf(sdkInitPrefix+"%w", &onepassword.DesktopSessionExpiredError{}), "session_expired"},
		{errors.New(`{"name":"DesktopSessionExpired","message":"session expired"}`), "session_expired"},
		{errors.New(`{"name":"DesktopSessionExpired","message":"1Password is locked"}`), "session_expired"},
		{errors.New("session expired"), "session_expired"},
		{errors.New(sdkInitPrefix + "session expired"), "session_expired"},
		{errors.New("error getting group: session expired"), "session_expired"},
		{errors.New("you are not authenticated"), "session_expired"},
		{&onepassword.RateLimitExceededError{}, "rate_limited"},
		{fmt.Errorf("wrapped: %w", &onepassword.RateLimitExceededError{}), "rate_limited"},
		{errors.New(`{"name":"RateLimitExceeded","message":"rate limit exceeded"}`), "rate_limited"},
		{errors.New(`{"name":"RateLimitExceeded","message":"access denied"}`), "rate_limited"},
		{errors.New(`{"name":"Other","message":"rate limit exceeded"}`), "rate_limited"},
		{errors.New("rate limit exceeded"), "rate_limited"},
		{errors.New("Too many requests"), "rate_limited"},
		// About one item, or a name that only quotes the words: not the session.
		{errors.New("item expired"), "refused"},
		{errors.New(`could not read item "Session expired"`), "refused"},
		{errors.New(`item "Rate limit exceeded" not found`), "not_found"},
		{errors.New("item not found"), "not_found"},
		{errNotALogin, "not_found"},
	} {
		if got := kindOf(c.err, "A"); got != c.kind {
			t.Errorf("kindOf(%q) = %s, want %s", c.err, got, c.kind)
		}
	}
}

// Resolve of an item in a readable vault is not touched by the skip.
func TestAdapterResolveInReadableVaultStillWorks(t *testing.T) {
	sdk := &fakeSDK{
		vaultErr: map[string]error{"r1": errors.New(capturedItemPermission)},
		item: onepassword.Item{ID: "i", VaultID: "v1", Category: onepassword.ItemCategoryLogin, Fields: []onepassword.ItemField{
			{ID: "username", FieldType: onepassword.ItemFieldTypeText, Value: "u"},
			{ID: "password", FieldType: onepassword.ItemFieldTypeConcealed, Value: "p"},
		}},
	}
	h := start(t, adapter(&adapterLog{}, sdk, nil), newFakeClock())
	if got := h.ask(`{"op":"resolve","account":"A","vaultId":"v1","itemId":"i"}`); got != `{"ok":{"username":"u","password":"p"}}` {
		t.Fatalf("resolve: %s", got)
	}
}

// The SDK v0.4.1's own texts and names (errors.go unmarshalError, internal/shared_lib_core.go
// errInternalFmt, internal/wasm/core.wasm strings), and app texts that only look like an
// account's, each answered through the real adapter for the account "My Family". Each gets the
// kind whose sentence on the desktop is true for it.
func TestSDKTextsGetTheKindWhoseSentenceIsTrue(t *testing.T) {
	for _, c := range []struct {
		err  string
		kind string
	}{
		// Something in the account is missing, not the account: the scan stops at a clause mark
		// and at any word that is not the account's name.
		{"account My Family: secret reference not found", kindNotFound},
		{"account group not found", kindNotFound},
		{"account sync failed: not found", kindNotFound},
		{"account My Family, section not found", kindNotFound},
		{"account My Family; reference not found", kindNotFound},
		{"account Work not found", kindNotFound},
		// About the whole session, whatever else the message says.
		{"session expired: access denied", kindSessionExpired},
		{"you are not authenticated: 1Password is locked", kindSessionExpired},
		{"rate limit exceeded: the request was declined", kindRateLimited},
		// The SDK classifies its raw JSON by name, with or without a message (errors.go).
		{`{"name":"DesktopSessionExpired"}`, kindSessionExpired},
		{`{"name":"DesktopSessionExpired","message":null}`, kindSessionExpired},
		{`{"name":"RateLimitExceeded"}`, kindRateLimited},
		// core.wasm: an item, vault or file that is missing.
		{"item couldn't be found", kindNotFound},
		{"vault couldn't be found", kindNotFound},
		{"file couldn't be found", kindNotFound},
		// core.wasm: no item answers a secret reference.
		{"no item matched the secret reference query", kindNotFound},
		// core.wasm "request timeout", and the SDK's internal-error return codes from 1Password's
		// library (shared_lib_core.go errInternalFmt): 1Password did not answer.
		{"request timeout", kindUnreachable},
		{"an internal error occurred. Please contact 1Password support and mention the return code: -1", kindUnreachable},
		{sdkInitPrefix + "an internal error occurred. Please contact 1Password support and mention the return code: -9", kindUnreachable},
		// core.wasm: 1Password did not allow the request.
		{"you don't have the right permissions to access this resource", kindDenied},
		{"you don't have the right permissions to execute this request", kindDenied},
		// core.wasm: 1Password no longer takes the session as signed in.
		{"failed to authenticate", kindSessionExpired},
		{"operation failed due to inactive session", kindSessionExpired},
		// "could not be found" says missing as "couldn't be found" does.
		{"item could not be found", kindNotFound},
		{"vault could not be found", kindNotFound},
		// An item or vault whose unquoted name ends in "Account" is not the account.
		{"item Bank Account not found", kindNotFound},
		{"vault Personal Account not found", kindNotFound},
		{"item Bank Account couldn't be found", kindNotFound},
		{"item Bank Account could not be found", kindNotFound},
		// The permission sentence in either spelling, whatever it ends with.
		{"you do not have the right permissions to access this resource", kindDenied},
		{"you do not have the right permissions to execute this request", kindDenied},
		{"you don't have the right permissions to perform this action: performing a vault operation", kindDenied},
		// "failed to authenticate" is the head of an authentication failure, not an expired
		// session: when the rest says the person said no, it is that.
		{"failed to authenticate: the request was declined", kindDenied},
		{"failed to authenticate: the user denied the authorization request", kindDenied},
		{"failed to authenticate: the person pressed Cancel", kindDenied},
		// The same holds when the cause is a missing account or a timeout: the cause wins, so the
		// desktop forgets a wrong account name and does not start a new helper for a timeout.
		{"failed to authenticate: account couldn't be found", kindAccountNotFound},
		{"failed to authenticate: Account not found", kindAccountNotFound},
		{sdkInitPrefix + "failed to authenticate: account couldn't be found", kindAccountNotFound},
		{"failed to authenticate: request timeout", kindUnreachable},
		{"account couldn't be found", kindAccountNotFound},
		// Any other cause, something in the account included, is still the head's.
		{"failed to authenticate: account My Family: item not found", kindSessionExpired},
		{"failed to authenticate: item not found", kindSessionExpired},
		// A clause mark right after "account" means something in it is missing.
		{"account: not found", kindNotFound},
		{"account My Family: not found", kindNotFound},
		{"account My Family; not found", kindNotFound},
		{"account My Family, not found", kindNotFound},
		// A name in curly quotes does not pick the kind.
		{"could not read item “Locked box”", kindRefused},
		{"item “Cancel” not found", kindNotFound},
	} {
		h := start(t, adapter(&adapterLog{}, &fakeSDK{err: errors.New(c.err)}, nil), newFakeClock())
		got := h.ask(`{"op":"check","account":"My Family","vaultId":"v","itemId":"i"}`)
		if want := fmt.Sprintf(`{"error":{"kind":%q}}`, c.kind); got != want {
			t.Errorf("%q: got %s, want %s", c.err, got, want)
		}
	}
}

// Every list, resolve and check fixture that the Go fake answers with a login or an error is
// answered the same by the real adapter, given the same login as an SDK item or the same error:
// the shared fixtures are not only the fake's rules.
func TestFixturesHoldForTheRealAdapter(t *testing.T) {
	ran := 0
	for _, c := range loadFixtures(t).Cases {
		var r request
		if c.Fake == nil || json.Unmarshal([]byte(c.Request), &r) != nil {
			continue
		}
		sdk := &fakeSDK{err: c.Fake.err()}
		var libraryErr error
		if c.Fake.Library != "" {
			sdk.err, libraryErr = nil, c.Fake.err()
		}
		switch {
		case c.Fake.Login != nil && (r.Op == "check" || r.Op == "resolve"):
			fields := []onepassword.ItemField{}
			if u := c.Fake.Login.Username; u != nil {
				fields = append(fields, onepassword.ItemField{ID: "username", FieldType: onepassword.ItemFieldTypeText, Value: *u})
			}
			fields = append(fields, onepassword.ItemField{ID: "password", FieldType: onepassword.ItemFieldTypeConcealed, Value: c.Fake.Login.Password})
			sdk.item = onepassword.Item{ID: r.ItemID, VaultID: r.VaultID, Category: onepassword.ItemCategoryLogin, Fields: fields}
		case c.Fake.Error != "" || c.Fake.Library != "":
		default:
			continue
		}
		h := start(t, adapter(&adapterLog{}, sdk, libraryErr), newFakeClock())
		if got := h.ask(c.Request); got != c.Answer {
			t.Errorf("%s:\n  request %s\n  got     %s\n  want    %s", c.Name, c.Request, got, c.Answer)
		}
		ran++
	}
	if ran < 20 {
		t.Fatalf("only %d fixtures ran through the adapter", ran)
	}
}

// stderrOf runs f and gives what it wrote to stderr. The desktop discards the helper's stderr;
// it is the helper's log, for a person running it by hand.
func stderrOf(t *testing.T, f func()) string {
	t.Helper()
	r, w, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	saved := os.Stderr
	os.Stderr = w
	read := make(chan string)
	go func() {
		b, _ := io.ReadAll(r)
		read <- string(b)
	}()
	defer func() { os.Stderr = saved }()
	f()
	os.Stderr = saved
	w.Close()
	return <-read
}

// A return code from 1Password's library that the SDK does not know stays unreachable on the
// wire, with nothing else, and the code itself goes to the helper's log, so two such failures
// can be told apart.
func TestAnUnknownReturnCodeIsLoggedAndNotAnswered(t *testing.T) {
	for _, c := range []struct{ err, code string }{
		{"an internal error occurred. Please contact 1Password support and mention the return code: -9", "-9"},
		{sdkInitPrefix + "an internal error occurred. Please contact 1Password support and mention the return code: -12", "-12"},
	} {
		var got string
		logged := stderrOf(t, func() {
			h := start(t, adapter(&adapterLog{}, &fakeSDK{err: errors.New(c.err)}, nil), newFakeClock())
			got = h.ask(`{"op":"check","account":"A","vaultId":"v","itemId":"i"}`)
		})
		if got != `{"error":{"kind":"unreachable"}}` {
			t.Errorf("%q: answer %s", c.err, got)
		}
		if !strings.Contains(logged, "return code "+c.code+"\n") {
			t.Errorf("%q: the log does not name the code: %q", c.err, logged)
		}
	}
}

// Only the integer the SDK writes is logged as the return code. Anything else after the SDK's
// internal-error text is logged as unreadable, so nothing else in the message reaches the log,
// and the answer is still unreachable.
func TestAReturnCodeThatIsNotAnIntegerIsNotLogged(t *testing.T) {
	for _, tail := range []string{"-9 Secret-vault", "Secret", "", "99999999999"} {
		e := "an internal error occurred. Please contact 1Password support and mention the return code: " + tail
		var got string
		logged := stderrOf(t, func() {
			h := start(t, adapter(&adapterLog{}, &fakeSDK{err: errors.New(e)}, nil), newFakeClock())
			got = h.ask(`{"op":"check","account":"A","vaultId":"v","itemId":"i"}`)
		})
		if got != `{"error":{"kind":"unreachable"}}` {
			t.Errorf("%q: answer %s", tail, got)
		}
		if !strings.Contains(logged, "return code (unreadable)\n") || (tail != "" && strings.Contains(logged, tail)) {
			t.Errorf("%q: log %q", tail, logged)
		}
	}
}

// An item with no vault id or no item id cannot be checked or resolved (both are bad requests),
// so it is not listed, and the log says how many were left out, without their names.
func TestAdapterListLeavesOutItemsWithNoID(t *testing.T) {
	login := func(id string) onepassword.ItemOverview {
		return onepassword.ItemOverview{ID: id, Title: "Secret-" + id, Category: onepassword.ItemCategoryLogin, State: onepassword.ItemStateActive}
	}
	sdk := &fakeSDK{
		vaults: []onepassword.VaultOverview{{ID: ""}, {ID: "v1"}},
		items:  map[string][]onepassword.ItemOverview{"": {login("a")}, "v1": {login("b"), login("")}},
	}
	var got string
	logged := stderrOf(t, func() {
		h := start(t, adapter(&adapterLog{}, sdk, nil), newFakeClock())
		got = h.ask(`{"op":"list","account":"A"}`)
	})
	if want := `{"ok":{"items":[{"vaultId":"v1","itemId":"b","title":"Secret-b","category":"Login","websites":[]}]}}`; got != want {
		t.Errorf("got  %s\nwant %s", got, want)
	}
	if !strings.Contains(logged, "left out 2 ") || strings.Contains(logged, "Secret") {
		t.Errorf("log %q", logged)
	}
}
