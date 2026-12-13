// Run by scripts/flaky-tests-runners.test.ts, never by the 1Password helper's suite.
// FLAKY_FIXTURE_DIR names a folder that is empty when the run starts: the flaky test fails on its
// first go, leaves a mark there, and passes when it runs again. FIXTURE_CASE picks which tests
// fail: flaky, broken, or both.
package flakytestsfixture

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func picked(name string) bool {
	for _, c := range strings.Split(os.Getenv("FIXTURE_CASE"), ",") {
		if c == name {
			return true
		}
	}
	return false
}

func TestFailsOnceThenPasses(t *testing.T) {
	if !picked("flaky") {
		return
	}
	mark := filepath.Join(os.Getenv("FLAKY_FIXTURE_DIR"), "go-flaky")
	if _, err := os.Stat(mark); err != nil {
		_ = os.WriteFile(mark, []byte("failed once"), 0o600)
		t.Fatal("the first go fails")
	}
}

func TestAlwaysFails(t *testing.T) {
	if picked("broken") {
		t.Fatal("the thing it checks")
	}
}

func TestPasses(t *testing.T) {}
