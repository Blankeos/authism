// Breaks the code on purpose, one flaw at a time, and checks that the shared suite notices each.
//
//	go run ./breaks [part of a name, or several with | between them]
//
// Run it in go/. It needs bun. AUTHISM_DATABASE picks the database, as for the suite.
package main

import (
	"errors"
	"fmt"
	"log"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
)

func main() {
	log.SetFlags(0)
	part, err := regexp.Compile(strings.Join(os.Args[1:], " "))
	if err != nil {
		log.Fatal(err)
	}
	database := os.Getenv("AUTHISM_DATABASE")
	onPostgres := database != "" && database != "sqlite"

	var chosen []flaw
	var stale error
	for _, f := range flaws {
		if _, err := broken(f); err != nil {
			stale = errors.Join(stale, err)
		}
		if part.MatchString(f.name) && (onPostgres || !f.postgres) && (!onPostgres || !f.sqlite) {
			chosen = append(chosen, f)
		}
	}

	if stale != nil {
		log.Fatal(stale)
	}
	if len(chosen) == 0 {
		log.Fatalf("No break here is called %q.", part)
	}

	// Without this, a broken machine would look like a very good suite.
	mustPass := func(when string) {
		failed, passed, output := try(flaw{})
		if len(failed) > 0 || passed == 0 {
			log.Fatalf("The unbroken code fails %s, so this means nothing:\n%s", when, output)
		}
	}
	mustPass("at the start")
	var missed atomic.Int32
	var running sync.WaitGroup
	turns := make(chan struct{}, max(1, runtime.NumCPU()/3))
	for _, f := range chosen {
		turns <- struct{}{}
		running.Go(func() {
			defer func() { <-turns }()
			failed, passed, output := try(f)
			// Caught means a named test failed, while others show that the server still works.
			if len(failed) > 0 && (passed > 0 || f.tests == "token") {
				fmt.Printf("caught  %s  <-  %s\n", f.name, strings.Join(failed, " | "))
				return
			}
			missed.Add(1)
			fmt.Printf("MISSED  %s (%d passed)\n", f.name, passed)
			if passed == 0 {
				fmt.Println(output)
			}
		})
	}
	running.Wait()
	mustPass("at the end")
	fmt.Printf("\n%d of %d caught\n", len(chosen)-int(missed.Load()), len(chosen))
	if missed.Load() > 0 {
		os.Exit(1)
	}
}

// broken returns the files as they are with this flaw.
func broken(f flaw) (map[string]string, error) {
	files := map[string]string{}
	for _, e := range f.edits {
		before, seen := files[e.file]
		if !seen {
			text, err := os.ReadFile(filepath.Join("auth", e.file))
			if err != nil {
				return nil, err
			}
			before = string(text)
		}
		if n := strings.Count(before, e.from); n == 0 {
			return nil, fmt.Errorf("%q no longer matches %s: bring it up to date", f.name, e.file)
		}
		files[e.file] = strings.ReplaceAll(before, e.from, e.to)
	}
	return files, nil
}

var failure = regexp.MustCompile(`(?m)^\(fail\) (.+?) \[`)
var passes = regexp.MustCompile(`(?m)^(\d+) passed`)

// try builds the code with this flaw and runs the test files that should notice.
func try(f flaw) (failed []string, passed int, output string) {
	folder, err := os.MkdirTemp("", "authism-break-")
	if err != nil {
		log.Fatal(err)
	}
	defer os.RemoveAll(folder)
	files, err := broken(f)
	if err != nil {
		log.Fatal(err)
	}
	// The overlay makes the compiler read these files instead of ours: nothing here changes.
	overlay := []string{}
	for name, text := range files {
		ours, _ := filepath.Abs(filepath.Join("auth", name))
		theirs := filepath.Join(folder, name)
		if err := os.WriteFile(theirs, []byte(text), 0o600); err != nil {
			log.Fatal(err)
		}
		overlay = append(overlay, fmt.Sprintf("%q: %q", ours, theirs))
	}
	list := filepath.Join(folder, "overlay.json")
	if err := os.WriteFile(list, []byte(`{"Replace": {`+strings.Join(overlay, ", ")+`}}`), 0o600); err != nil {
		log.Fatal(err)
	}
	server := filepath.Join(folder, "server")
	if out, err := exec.Command("go", "build", "-overlay", list, "-o", server, ".").CombinedOutput(); err != nil {
		return nil, 0, "It doesn't build:\n" + string(out)
	}

	here, err := os.Getwd()
	if err != nil {
		log.Fatal(err)
	}
	run := exec.Command("bun", append([]string{"run.ts"}, strings.Fields(f.tests)...)...)
	run.Dir = "../suite"
	run.Env = append(os.Environ(), "AUTHISM_CMD="+server, "AUTHISM_DIR="+here, "AUTHISM_AT_ONCE=2", "AUTHISM_ORGANIZATIONS=on")
	out, _ := run.Output() // it exits with 1 when tests fail
	seen := map[string]bool{}
	for _, match := range failure.FindAllStringSubmatch(string(out), -1) {
		if !seen[match[1]] {
			seen[match[1]] = true
			failed = append(failed, match[1])
		}
	}
	if match := passes.FindStringSubmatch(string(out)); match != nil {
		fmt.Sscan(match[1], &passed)
	}
	return failed, passed, string(out)
}
