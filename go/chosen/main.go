// Builds the server with no provider and with two, and runs the shared test for that on each. An app keeps
// only the entries of providers.json that it chose.
//
//	go run ./chosen
//
// Run it in go/. It needs bun. AUTHISM_DATABASE picks the database, as for the suite.
package main

import (
	"encoding/json/jsontext"
	"encoding/json/v2"
	"fmt"
	"log"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
)

func main() {
	log.SetFlags(0)
	failed := false
	for _, names := range [][]string{{}, {"google", "github"}} {
		if err := try(names); err != nil {
			failed = true
			log.Printf("✗ with %q: %v", strings.Join(names, " and "), err)
			continue
		}
		fmt.Printf("✓ with %q\n", strings.Join(names, " and "))
	}
	if failed {
		os.Exit(1)
	}
}

func try(names []string) error {
	folder, err := os.MkdirTemp("", "authism-chosen-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(folder)
	ours, err := filepath.Abs("auth/providers.json")
	if err != nil {
		return err
	}
	text, err := os.ReadFile(ours)
	if err != nil {
		return err
	}
	var all map[string]jsontext.Value
	if err := json.Unmarshal(text, &all); err != nil {
		return err
	}
	chosen := map[string]jsontext.Value{}
	for _, name := range names {
		chosen[name] = all[name]
	}

	// The overlay makes the compiler read this list instead of ours: nothing here changes.
	list, overlay, server := filepath.Join(folder, "providers.json"), filepath.Join(folder, "overlay.json"), filepath.Join(folder, "server")
	for file, value := range map[string]any{list: chosen, overlay: map[string]any{"Replace": map[string]string{ours: list}}} {
		text, err := json.Marshal(value, json.Deterministic(true))
		if err != nil {
			return err
		}
		if err := os.WriteFile(file, text, 0o600); err != nil {
			return err
		}
	}
	if err := run(".", "go", "build", "-overlay", overlay, "-o", server, "."); err != nil {
		return err
	}
	here, err := os.Getwd()
	if err != nil {
		return err
	}
	return run("../suite", "env", "AUTHISM_CMD="+server, "AUTHISM_DIR="+here, "AUTHISM_PROVIDERS="+list, "bun", "run.ts", "chosen")
}

func run(folder string, command ...string) error {
	c := exec.Command(command[0], command[1:]...)
	c.Dir, c.Stdout, c.Stderr = folder, os.Stdout, os.Stderr
	return c.Run()
}
