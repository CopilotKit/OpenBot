//go:build darwin

package main

// The check calls the Security framework directly, so it cannot be fooled by another codesign
// on PATH, and it reads the signature without loading the library. It needs cgo: a build without
// cgo leaves checkLibrary undefined and fails, instead of shipping a helper with no check.

/*
#cgo LDFLAGS: -framework Security -framework CoreFoundation
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <Security/Security.h>

// checkSigned answers 0 when the code at path has a valid signature that meets requirement, and
// the Security framework's status otherwise.
static int32_t checkSigned(const char *path, const char *requirement) {
	OSStatus status = errSecAllocate;
	CFURLRef url = NULL;
	CFStringRef text = NULL;
	SecRequirementRef req = NULL;
	SecStaticCodeRef code = NULL;

	url = CFURLCreateFromFileSystemRepresentation(NULL, (const UInt8 *)path, (CFIndex)strlen(path), false);
	text = CFStringCreateWithCString(NULL, requirement, kCFStringEncodingUTF8);
	if (url == NULL || text == NULL) goto done;
	status = SecRequirementCreateWithString(text, kSecCSDefaultFlags, &req);
	if (status != errSecSuccess) goto done;
	status = SecStaticCodeCreateWithPath(url, kSecCSDefaultFlags, &code);
	if (status != errSecSuccess) goto done;
	status = SecStaticCodeCheckValidity(code, kSecCSStrictValidate | kSecCSCheckAllArchitectures, req);

done:
	if (code != NULL) CFRelease(code);
	if (req != NULL) CFRelease(req);
	if (text != NULL) CFRelease(text);
	if (url != NULL) CFRelease(url);
	return (int32_t)status;
}
*/
import "C"

import (
	"fmt"
	"os"
	"path"
	"unsafe"
)

const (
	// libraryInApp is 1Password's library inside its app bundle.
	libraryInApp = "1Password.app/Contents/Frameworks/libop_sdk_ipc_client.dylib"
	// teamRequirement accepts only code signed with an Apple-issued certificate for 1Password's
	// Team ID (2BUA8C4S2C, read from the installed library in spike prep).
	teamRequirement = `anchor apple generic and certificate leaf[subject.OU] = "2BUA8C4S2C"`

	statusRequirementFailed = int32(C.errSecCSReqFailed)
	statusUnsigned          = int32(C.errSecCSUnsigned)
)

// untrustedLibrary is a failed signature check. It is errUntrustedLibrary, with the file and the
// Security framework's status, so the tests can tell why the check failed. Nothing logs it: the
// answer carries only the kind, and the desktop discards the helper's stderr.
type untrustedLibrary struct {
	path   string
	status int32
}

func (e untrustedLibrary) Error() string {
	return fmt.Sprintf("%v: %s (status %d)", errUntrustedLibrary, e.path, e.status)
}

func (e untrustedLibrary) Unwrap() error { return errUntrustedLibrary }

// libraryPaths is where the SDK looks for 1Password's library, in its order (find1PasswordLibPath,
// SDK v0.4.1 internal/shared_lib_core.go:41-44). library_darwin_test.go pins it to the SDK's source.
// With no home directory only the absolute path is left. (The SDK itself then fails before it
// loads anything, which is answered refused.)
func libraryPaths(home string) []string {
	paths := []string{"/Applications/" + libraryInApp}
	if home != "" {
		paths = append(paths, path.Join(home, "Applications/"+libraryInApp))
	}
	return paths
}

// checkLibrary runs before the SDK client is created, which is when the SDK loads 1Password's
// library. The signed helper has the com.apple.security.cs.disable-library-validation
// entitlement (desktop/src-tauri/onepassword-helper.entitlements.plist), which turns off the
// system's own library check, so it does that check itself. It answers errUntrustedLibrary if
// the library is not signed by 1Password, and errLibraryMissing if it is not installed.
//
// Between this check and the SDK's dlopen, something already running as the person could swap the
// file. Such a process can already replace far more than this file.
func checkLibrary() error {
	return checkLibraryAt(libraryPaths(homeDir()), teamRequirement)
}

// homeDir is the person's home directory, or "" when it is not known.
func homeDir() string {
	home, err := os.UserHomeDir()
	if err != nil {
		return ""
	}
	return home
}

// checkLibraryAt judges the first of paths that exists, as the SDK picks it, and no other. It
// answers errLibraryMissing when none exists. Any os.Stat error moves on to the next path,
// because the SDK's loop does the same (it takes a path only when os.Stat succeeds,
// shared_lib_core.go:64-68), so both pick the same file.
func checkLibraryAt(paths []string, requirement string) error {
	for _, p := range paths {
		if _, err := os.Stat(p); err != nil {
			continue
		}
		cPath, cReq := C.CString(p), C.CString(requirement)
		defer C.free(unsafe.Pointer(cPath))
		defer C.free(unsafe.Pointer(cReq))
		if status := int32(C.checkSigned(cPath, cReq)); status != 0 {
			return untrustedLibrary{path: p, status: status}
		}
		return nil
	}
	return errLibraryMissing
}
