//go:build darwin && cgo

package main

import (
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"testing"
)

// These tests build their own small libraries. None of them reads or loads 1Password's library.

const testIdentifier = "com.openbot.test.library"

// controlRequirement is met by any library adHocSigned signs, and by nothing else here.
const controlRequirement = `identifier "` + testIdentifier + `"`

// statusFailedStrictValidation is errSecCSBadMainExecutable ("main executable failed strict
// validation"). A test file cannot use cgo, so the value is written out.
const statusFailedStrictValidation = int32(-67010)

// requireShippedVaultTest names the environment variable that makes
// TestShippedVaultRefusesAnUntrustedLibrary fail, instead of skip, where 1Password is installed in
// /Applications. CI is meant to set it, so the test cannot be skipped there without anyone noticing.
const requireShippedVaultTest = "OPENBOT_REQUIRE_SHIPPED_VAULT_TEST"

// buildLibrary compiles a one-function dylib into dir. The linker signs it ad hoc on Apple
// silicon, so each test signs or strips it explicitly. flags go to cc (for example "-arch",
// "x86_64").
func buildLibrary(t *testing.T, dir, name string, flags ...string) string {
	t.Helper()
	src := filepath.Join(dir, name+".c")
	if err := os.WriteFile(src, []byte("int openbot_test(void) { return 1; }\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	lib := filepath.Join(dir, name+".dylib")
	run(t, "cc", append(append([]string{}, flags...), "-dynamiclib", "-o", lib, src)...)
	return lib
}

func adHocSigned(t *testing.T, dir, name string) string {
	t.Helper()
	lib := buildLibrary(t, dir, name)
	run(t, "codesign", "--force", "--sign", "-", "--identifier", testIdentifier, lib)
	return lib
}

func unsigned(t *testing.T, dir, name string) string {
	t.Helper()
	lib := buildLibrary(t, dir, name)
	run(t, "codesign", "--remove-signature", lib)
	return lib
}

func run(t *testing.T, name string, args ...string) {
	t.Helper()
	if out, err := exec.Command(name, args...).CombinedOutput(); err != nil {
		t.Fatalf("%s %v: %v\n%s", name, args, err, out)
	}
}

// hasKind reports whether err is non-nil and maps to kind. kindOf expects a non-nil error.
func hasKind(err error, kind string) bool { return err != nil && kindOf(err, "A") == kind }

func statusOf(t *testing.T, err error) int32 {
	t.Helper()
	var u untrustedLibrary
	if !errors.As(err, &u) {
		t.Fatalf("not a signature refusal: %v", err)
	}
	return u.status
}

func TestLibraryCheckRefusesAnAdHocSignedLibrary(t *testing.T) {
	lib := adHocSigned(t, t.TempDir(), "adhoc")
	err := checkLibraryAt([]string{lib}, teamRequirement)
	if !hasKind(err, kindUntrustedLibrary) {
		t.Fatalf("got %v, want untrusted_library", err)
	}
	// The signature is valid and the requirement was evaluated and not met. This also shows the
	// Team ID requirement compiles.
	if s := statusOf(t, err); s != statusRequirementFailed {
		t.Fatalf("status %d, want %d (requirement not met)", s, statusRequirementFailed)
	}
}

func TestLibraryCheckRefusesAnUnsignedLibrary(t *testing.T) {
	lib := unsigned(t, t.TempDir(), "unsigned")
	err := checkLibraryAt([]string{lib}, teamRequirement)
	if !hasKind(err, kindUntrustedLibrary) {
		t.Fatalf("got %v, want untrusted_library", err)
	}
	if s := statusOf(t, err); s != statusUnsigned {
		t.Fatalf("status %d, want %d (not signed)", s, statusUnsigned)
	}
}

func TestLibraryCheckAnswersMissingWhenNoPathExists(t *testing.T) {
	dir := t.TempDir()
	err := checkLibraryAt([]string{filepath.Join(dir, "a.dylib"), filepath.Join(dir, "b.dylib")}, teamRequirement)
	if !errors.Is(err, errLibraryMissing) || !hasKind(err, kindUnreachable) {
		t.Fatalf("got %v, want the missing-library error", err)
	}
}

// The check accepts a library that meets its requirement, so the refusals above come from the
// requirement and not from a check that refuses everything.
func TestLibraryCheckAcceptsALibraryThatMeetsTheRequirement(t *testing.T) {
	lib := adHocSigned(t, t.TempDir(), "control")
	if err := checkLibraryAt([]string{lib}, controlRequirement); err != nil {
		t.Fatalf("control library refused: %v", err)
	}
}

// The requirement names 1Password's Team ID and nothing looser. A library 1Password signed is the
// only thing that meets it, and the tests must never read that library, so the value is pinned
// here. A wrong Team ID would refuse 1Password for everyone; a missing one would accept any
// Apple-issued signature.
func TestTeamRequirementNamesOnePasswordsTeamID(t *testing.T) {
	const want = `anchor apple generic and certificate leaf[subject.OU] = "2BUA8C4S2C"`
	if teamRequirement != want {
		t.Fatalf("teamRequirement\n%s\nwant\n%s", teamRequirement, want)
	}
}

// A validly Apple-signed file that is not 1Password's is refused, because the requirement also
// names 1Password's Team ID. The stand-in is a copy of an Apple platform binary.
func TestLibraryCheckRefusesAnAppleSignedLibraryFromAnotherTeam(t *testing.T) {
	src, err := os.ReadFile("/bin/ls")
	if err != nil {
		t.Fatal(err)
	}
	lib := filepath.Join(t.TempDir(), "apple.dylib")
	if err := os.WriteFile(lib, src, 0o700); err != nil {
		t.Fatal(err)
	}
	// The copy keeps a valid Apple signature, so a refusal below comes from the Team ID clause.
	if err := checkLibraryAt([]string{lib}, `anchor apple`); err != nil {
		t.Fatalf("the Apple-signed stand-in is not valid: %v", err)
	}
	err = checkLibraryAt([]string{lib}, teamRequirement)
	if !hasKind(err, kindUntrustedLibrary) {
		t.Fatalf("got %v, want untrusted_library", err)
	}
	if s := statusOf(t, err); s != statusRequirementFailed {
		t.Fatalf("status %d, want %d (requirement not met)", s, statusRequirementFailed)
	}
}

// The SDK may load any slice of a universal library, so every slice must be signed. Here the
// slice for this machine meets the requirement and the other slice is unsigned.
func TestLibraryCheckRefusesAnUnsignedArchitecture(t *testing.T) {
	native, other := "arm64", "x86_64"
	if runtime.GOARCH == "amd64" {
		native, other = other, native
	}
	dir := t.TempDir()
	signed := buildLibrary(t, dir, "native", "-arch", native)
	run(t, "codesign", "--force", "--sign", "-", "--identifier", testIdentifier, signed)
	bare := buildLibrary(t, dir, "other", "-arch", other)
	run(t, "codesign", "--remove-signature", bare)
	if err := checkLibraryAt([]string{signed}, controlRequirement); err != nil {
		t.Fatalf("the signed slice alone is refused: %v", err)
	}
	fat := filepath.Join(dir, "fat.dylib")
	run(t, "lipo", "-create", signed, bare, "-output", fat)

	err := checkLibraryAt([]string{fat}, controlRequirement)
	if !hasKind(err, kindUntrustedLibrary) {
		t.Fatalf("got %v, want untrusted_library", err)
	}
	if s := statusOf(t, err); s != statusUnsigned {
		t.Fatalf("status %d, want %d (a slice is not signed)", s, statusUnsigned)
	}
}

// Bytes added after a library was signed are caught only by strict validation.
func TestLibraryCheckValidatesStrictly(t *testing.T) {
	lib := adHocSigned(t, t.TempDir(), "appended")
	if err := checkLibraryAt([]string{lib}, controlRequirement); err != nil {
		t.Fatalf("the library is refused before it is changed: %v", err)
	}
	f, err := os.OpenFile(lib, os.O_APPEND|os.O_WRONLY, 0)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.Write(make([]byte, 16)); err != nil {
		t.Fatal(err)
	}
	if err := f.Close(); err != nil {
		t.Fatal(err)
	}

	err = checkLibraryAt([]string{lib}, controlRequirement)
	if !hasKind(err, kindUntrustedLibrary) {
		t.Fatalf("got %v, want untrusted_library", err)
	}
	if s := statusOf(t, err); s != statusFailedStrictValidation {
		t.Fatalf("status %d, want %d (failed strict validation)", s, statusFailedStrictValidation)
	}
}

// The SDK loads the first path that exists, so the check judges that file and no other.
func TestLibraryCheckJudgesTheFirstPathThatExists(t *testing.T) {
	dir := t.TempDir()
	good := adHocSigned(t, dir, "good")
	bad := unsigned(t, dir, "bad")
	missing := filepath.Join(dir, "missing.dylib")
	control := controlRequirement

	if err := checkLibraryAt([]string{missing, good, bad}, control); err != nil {
		t.Fatalf("first existing file is acceptable, got %v", err)
	}
	if err := checkLibraryAt([]string{missing, bad, good}, control); !hasKind(err, kindUntrustedLibrary) {
		t.Fatalf("first existing file is unsigned, got %v", err)
	}
}

func TestFailedLibraryCheckCreatesNoClient(t *testing.T) {
	lib := adHocSigned(t, t.TempDir(), "adhoc")
	log := &adapterLog{}
	v := adapter(log, &fakeSDK{}, nil)
	v.check = func() error {
		log.calls = append(log.calls, "check")
		return checkLibraryAt([]string{lib}, teamRequirement)
	}
	h := start(t, v, newFakeClock())
	if got := h.ask(`{"op":"list","account":"A"}`); got != `{"error":{"kind":"untrusted_library"}}` {
		t.Fatalf("got %s", got)
	}
	if want := []string{"check"}; !reflect.DeepEqual(log.calls, want) {
		t.Fatalf("calls %v, want %v", log.calls, want)
	}
}

// The helper must judge the same file the SDK loads. This reads the SDK's own path list
// (find1PasswordLibPath in internal/shared_lib_core.go) so an SDK upgrade that changes it fails here.
func TestLibraryPathsMatchTheSDK(t *testing.T) {
	// The go that runs this test, not whichever one is first on PATH.
	goTool := filepath.Join(runtime.GOROOT(), "bin", "go")
	out, err := exec.Command(goTool, "list", "-m", "-f", "{{.Dir}}", "github.com/1password/onepassword-sdk-go").Output()
	if err != nil {
		var exit *exec.ExitError
		if errors.As(err, &exit) {
			t.Fatalf("go list: %v\n%s", err, exit.Stderr)
		}
		t.Fatalf("go list: %v", err)
	}
	dir := strings.TrimSpace(string(out))
	if dir == "" {
		t.Fatal("go list gave no directory for the SDK: its source is not in the module cache (vendor mode?)")
	}
	src, err := os.ReadFile(filepath.Join(dir, "internal", "shared_lib_core.go"))
	if err != nil {
		t.Fatal(err)
	}
	text := string(src)
	start := strings.Index(text, `case "darwin":`)
	if start < 0 {
		t.Fatal("the SDK has no darwin case")
	}
	block := text[start:]
	open := strings.Index(block, "[]string{")
	end := strings.Index(block, "}")
	if open < 0 || end < open {
		t.Fatal("the SDK's darwin path list has changed shape")
	}
	var entries []string
	for _, line := range strings.Split(block[open+len("[]string{"):end], "\n") {
		if line = strings.TrimSpace(line); line != "" {
			entries = append(entries, line)
		}
	}
	want := []string{
		`"/Applications/` + libraryInApp + `",`,
		`path.Join(home, "Applications/` + libraryInApp + `"),`,
	}
	if !reflect.DeepEqual(entries, want) {
		t.Fatalf("SDK darwin paths\n%q\nwant\n%q", entries, want)
	}

	if got, want := libraryPaths("/Users/x"), []string{
		"/Applications/" + libraryInApp,
		"/Users/x/Applications/" + libraryInApp,
	}; !reflect.DeepEqual(got, want) {
		t.Fatalf("helper paths %q, want %q", got, want)
	}
}

// Without a home directory the check still judges the absolute /Applications path, and does not
// look at a path relative to the working directory.
func TestLibraryPathsWithoutAHomeDirectory(t *testing.T) {
	t.Setenv("HOME", "")
	if got, want := libraryPaths(homeDir()), []string{"/Applications/" + libraryInApp}; !reflect.DeepEqual(got, want) {
		t.Fatalf("paths %q, want %q", got, want)
	}
}

// The shipped vault must run the library check. The adapter tests inject their own check, so
// without this test the helper could ship with no check and every test would still pass.
func TestShippedVaultRunsTheLibraryCheck(t *testing.T) {
	v := newSDKVault()
	if v.check == nil {
		t.Fatal("the shipped vault has no library check")
	}
	if got, want := reflect.ValueOf(v.check).Pointer(), reflect.ValueOf(checkLibrary).Pointer(); got != want {
		t.Fatal("the shipped vault does not use checkLibrary")
	}
}

// The shipped vault refuses an untrusted library at the per-person path before it creates a
// client. HOME points at a temp dir that holds an ad hoc-signed stand-in. The check would judge
// /Applications first, so the test skips where 1Password is installed there: it never reads,
// checks or loads 1Password's own library. With requireShippedVaultTest set to 1 it fails there
// instead, so a CI runner with 1Password installed cannot skip it unnoticed.
func TestShippedVaultRefusesAnUntrustedLibrary(t *testing.T) {
	if _, err := os.Stat("/Applications/" + libraryInApp); err == nil {
		if os.Getenv(requireShippedVaultTest) == "1" {
			t.Fatalf("1Password is installed in /Applications and %s=1: this test must run here", requireShippedVaultTest)
		}
		t.Skip("1Password is installed in /Applications; this test must not judge its library")
	}
	home := t.TempDir()
	frameworks := filepath.Join(home, "Applications", filepath.Dir(libraryInApp))
	if err := os.MkdirAll(frameworks, 0o700); err != nil {
		t.Fatal(err)
	}
	lib := adHocSigned(t, t.TempDir(), "standin")
	src, err := os.ReadFile(lib)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(home, "Applications", libraryInApp), src, 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("HOME", home)

	v := newSDKVault()
	v.connect = func(string) (sdkClient, error) {
		t.Fatal("the shipped vault created a client without refusing the untrusted library")
		return nil, nil
	}
	if _, err := v.List("A"); !hasKind(err, kindUntrustedLibrary) {
		t.Fatalf("got %v, want untrusted_library", err)
	}
}

// inSandboxedChild names the environment variable that marks the copy of the test binary that
// ranHidingOnePassword starts under sandbox-exec.
const inSandboxedChild = "OPENBOT_TEST_IN_SANDBOXED_CHILD"

// hideOnePassword is a sandbox profile under which 1Password's app cannot be read, statted or run,
// so os.Stat of its library fails and checkLibrary moves on to the per-person path.
const hideOnePassword = `(version 1)
(allow default)
(deny file-read* file-read-metadata file-write* process-exec (subpath "/Applications/1Password.app"))`

// ranHidingOnePassword runs the named test again under sandbox-exec when 1Password is installed in
// /Applications, so checkLibrary moves on to the per-person path, and answers true: the caller
// then returns. checkLibrary judges /Applications first, so this lets those tests run on every
// machine without reading, checking or loading 1Password's own library. Elsewhere it answers false
// and the caller runs the test itself.
func ranHidingOnePassword(t *testing.T, name string) bool {
	t.Helper()
	if _, err := os.Stat("/Applications/" + libraryInApp); err != nil {
		return false
	}
	if os.Getenv(inSandboxedChild) == "1" {
		t.Fatal("the sandbox did not hide 1Password's library; not judging it")
	}
	cmd := exec.Command("sandbox-exec", "-p", hideOnePassword, os.Args[0],
		"-test.run=^"+name+"$", "-test.count=1", "-test.v")
	cmd.Env = append(os.Environ(), inSandboxedChild+"=1")
	out, err := cmd.CombinedOutput()
	if err != nil || !strings.Contains(string(out), "--- PASS: "+name) {
		t.Fatalf("%s under a sandbox that hides 1Password: %v\n%s", name, err, out)
	}
	return true
}

// checkLibraryRefusesAtHome puts the stand-in src at the per-person library path under a temp
// HOME and expects checkLibrary to refuse that file because the requirement is not met.
func checkLibraryRefusesAtHome(t *testing.T, src []byte) {
	t.Helper()
	home := t.TempDir()
	lib := filepath.Join(home, "Applications", libraryInApp)
	if err := os.MkdirAll(filepath.Dir(lib), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(lib, src, 0o700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("HOME", home)

	err := checkLibrary()
	if !hasKind(err, kindUntrustedLibrary) {
		t.Fatalf("got %v, want untrusted_library", err)
	}
	var u untrustedLibrary
	if !errors.As(err, &u) || u.path != lib {
		t.Fatalf("judged %v, want the stand-in at %s", err, lib)
	}
	if s := statusOf(t, err); s != statusRequirementFailed {
		t.Fatalf("status %d, want %d (requirement not met)", s, statusRequirementFailed)
	}
}

// checkLibrary itself refuses an Apple platform binary (no Team ID, no leaf OU) at the per-person
// path, which "anchor apple generic" alone would accept. The stand-in is a copy of /bin/ls under
// a temp HOME. It cannot tell 1Password's Team ID from another team's: see
// TestShippedCheckRefusesADeveloperIDLibraryFromAnotherTeam for that.
func TestShippedCheckRefusesAnAppleSignedLibraryFromAnotherTeam(t *testing.T) {
	if ranHidingOnePassword(t, "TestShippedCheckRefusesAnAppleSignedLibraryFromAnotherTeam") {
		return
	}
	src, err := os.ReadFile("/bin/ls")
	if err != nil {
		t.Fatal(err)
	}
	copied := filepath.Join(t.TempDir(), "apple.dylib")
	if err := os.WriteFile(copied, src, 0o700); err != nil {
		t.Fatal(err)
	}
	// The copy keeps a valid Apple signature, so a refusal below comes from the Team ID clause.
	if err := checkLibraryAt([]string{copied}, `anchor apple generic`); err != nil {
		t.Fatalf("the Apple-signed stand-in is not valid: %v", err)
	}
	checkLibraryRefusesAtHome(t, src)
}

// onePasswordTeamID is the Team ID in teamRequirement. A stand-in with it is never used.
const onePasswordTeamID = "2BUA8C4S2C"

// Requirements looser than teamRequirement that a Developer ID library from another team meets:
// any leaf certificate with an OU (any team), and Apple's usual Developer ID requirement.
const (
	anyTeamRequirement        = `anchor apple generic and certificate leaf[subject.OU] exists`
	anyDeveloperIDRequirement = `anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] exists and certificate leaf[field.1.2.840.113635.100.6.1.13] exists`
)

// foreignDeveloperIDLibrary finds a dylib signed with a Developer ID Application certificate from
// a team other than 1Password's, inside a third-party app in /Applications, that passes the check
// under anyDeveloperIDRequirement, and answers its path and Team ID. It skips 1Password's apps and any file named like 1Password's library by path,
// before it reads anything, so it never reads, checks or loads a 1Password file. It answers ""
// when the machine has no such dylib.
func foreignDeveloperIDLibrary(t *testing.T) (string, string) {
	t.Helper()
	apps, err := filepath.Glob("/Applications/*.app")
	if err != nil {
		t.Fatal(err)
	}
	checked := 0
	for _, app := range apps {
		if strings.Contains(strings.ToLower(filepath.Base(app)), "1password") {
			continue
		}
		var found, team string
		_ = filepath.WalkDir(filepath.Join(app, "Contents", "Frameworks"), func(p string, d os.DirEntry, err error) error {
			if err != nil || found != "" || checked >= 40 {
				return filepath.SkipDir
			}
			if !d.Type().IsRegular() || !strings.HasSuffix(p, ".dylib") ||
				strings.Contains(strings.ToLower(p), "1password") || filepath.Base(p) == filepath.Base(libraryInApp) {
				return nil
			}
			checked++
			out, err := exec.Command("codesign", "-dv", "--verbose=2", p).CombinedOutput()
			if err != nil {
				return nil
			}
			info := string(out)
			if !strings.Contains(info, "\nAuthority=Developer ID Application:") {
				return nil
			}
			// Some bundled dylibs fail strict validation on their own. Only one that the check
			// accepts under a looser requirement is a near miss.
			if checkLibraryAt([]string{p}, anyDeveloperIDRequirement) != nil {
				return nil
			}
			for _, line := range strings.Split(info, "\n") {
				if id, ok := strings.CutPrefix(line, "TeamIdentifier="); ok && id != "not set" && id != onePasswordTeamID {
					found, team = p, id
					return filepath.SkipAll
				}
			}
			return nil
		})
		if found != "" {
			return found, team
		}
	}
	return "", ""
}

// checkLibrary itself refuses a library that a real Developer ID certificate from another team
// signed, at the per-person path. The stand-in meets the looser requirements anyTeamRequirement
// and anyDeveloperIDRequirement, so only the Team ID clause can refuse it. It is a copy of a dylib
// from a third-party app found on this machine; where there is none (a bare CI runner), the test
// skips, so it is a local check. The GitHub macOS image is not known to always have one.
func TestShippedCheckRefusesADeveloperIDLibraryFromAnotherTeam(t *testing.T) {
	if ranHidingOnePassword(t, "TestShippedCheckRefusesADeveloperIDLibraryFromAnotherTeam") {
		return
	}
	found, team := foreignDeveloperIDLibrary(t)
	if found == "" {
		t.Skip("no third-party app here has a Developer ID-signed dylib to use as a stand-in")
	}
	t.Logf("stand-in: %s (Team ID %s)", found, team)
	src, err := os.ReadFile(found)
	if err != nil {
		t.Fatal(err)
	}
	copied := filepath.Join(t.TempDir(), "devid.dylib")
	if err := os.WriteFile(copied, src, 0o700); err != nil {
		t.Fatal(err)
	}
	// The copy keeps its signature, which meets every looser requirement and names its own team.
	for _, req := range []string{anyTeamRequirement, anyDeveloperIDRequirement, `anchor apple generic and certificate leaf[subject.OU] = "` + team + `"`} {
		if err := checkLibraryAt([]string{copied}, req); err != nil {
			t.Fatalf("the Developer ID stand-in does not meet %q: %v", req, err)
		}
	}
	checkLibraryRefusesAtHome(t, src)
}
