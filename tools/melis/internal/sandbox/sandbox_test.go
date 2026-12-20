package sandbox

import (
	"context"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/sivteck/meliscode/tools/melis/internal/profile"
)

func TestBuildAppleContainerRunArgs(t *testing.T) {
	prof := profile.DefaultProfiles()[1].Normalized() // debian-disposable-data, netMode=off
	layout := &WorkspaceLayout{
		Mode:          profile.WorkspaceDisposable,
		HostWorkDir:   "/tmp/sess/disposable",
		HostOutputDir: "/tmp/sess/disposable/outputs",
		HostMelisDir:  "/tmp/sess/melis",
	}
	args := BuildAppleContainerRunArgs(prof, "melis-test-1", layout, "")
	joined := strings.Join(args, " ")
	for _, want := range []string{
		"--network none",
		"--cpus 4",
		"--memory 4096M",
		"--volume /tmp/sess/melis:/melis",
		"--volume /tmp/sess/disposable:/workspace",
		"debian:bookworm-slim",
	} {
		if !strings.Contains(joined, want) {
			t.Fatalf("missing %q in args: %s", want, joined)
		}
	}

	// Allowlist mode still sets --network none AND publishes egress UDS
	profAllow := profile.DefaultProfiles()[2].Normalized()
	argsAllow := BuildAppleContainerRunArgs(profAllow, "melis-test-2", layout, "/tmp/sess/run/egress.sock")
	joinedAllow := strings.Join(argsAllow, " ")
	if !strings.Contains(joinedAllow, "--network none") || !strings.Contains(joinedAllow, "--publish-socket /tmp/sess/run/egress.sock:") {
		t.Fatalf("allowlist args missing network none or publish-socket: %s", joinedAllow)
	}
}

func TestBuildWarmBwrapArgsAlpineAndDebian(t *testing.T) {
	layout := &WorkspaceLayout{
		Mode:         profile.WorkspaceProject,
		HostWorkDir:  "/repo",
		HostMelisDir: "/tmp/sess/melis",
		MaskedFiles:  []string{".env", "certs/dev.key"},
	}

	alpineProf := profile.DefaultProfiles()[0].Normalized()
	alpineArgs := BuildWarmBwrapArgs(alpineProf, "/rootfs/alpine", "/tmp/sess", "/usr/local/bin/melis", "/bin/sh", layout, false, true, -1)
	if !slices.Contains(alpineArgs, "--unshare-net") {
		t.Fatalf("expected --unshare-net for netMode=off: %v", alpineArgs)
	}
	if !slices.Contains(alpineArgs, "/sbin/apk") {
		t.Fatalf("expected /sbin/apk shim bind for Alpine: %v", alpineArgs)
	}
	if !slices.Contains(alpineArgs, "/workspace/.env") || !slices.Contains(alpineArgs, "/workspace/certs/dev.key") {
		t.Fatalf("expected masked secret files in bwrap args: %v", alpineArgs)
	}

	debianProf := profile.DefaultProfiles()[1].Normalized()
	debianArgs := BuildWarmBwrapArgs(debianProf, "/rootfs/debian", "/tmp/sess", "/usr/local/bin/melis", "/bin/bash", layout, true, false, 5)
	if !slices.Contains(debianArgs, "/usr/bin/apt") || !slices.Contains(debianArgs, "--seccomp") {
		t.Fatalf("expected /usr/bin/apt and --seccomp for Debian static-bpf: %v", debianArgs)
	}
}

func TestFailClosedStrictRefusesBackendNone(t *testing.T) {
	prof := profile.DefaultProfiles()[0].Normalized()
	prof.Backend = profile.BackendNone
	prof.Strict = true
	if _, err := StartSession(SessionConfig{
		DataDir:    t.TempDir(),
		ProjectDir: t.TempDir(),
		Profile:    prof,
	}); err == nil {
		t.Fatal("expected strict mode to refuse backend=none")
	}
}

func TestUnsandboxedSessionRunsWhenExplicitlyOptedOut(t *testing.T) {
	prof := profile.DefaultProfiles()[1].Normalized()
	prof.Backend = profile.BackendNone
	prof.Strict = false
	sess, err := StartSession(SessionConfig{
		DataDir: t.TempDir(),
		Profile: prof,
	})
	if err != nil {
		t.Fatalf("StartSession(none, strict=false): %v", err)
	}
	defer sess.Destroy()

	res, err := sess.Exec(context.Background(), "echo hello-melis > outputs/hi.txt && cat outputs/hi.txt", nil, 10*time.Second)
	if err != nil {
		t.Fatalf("Exec: %v", err)
	}
	if res.ExitCode != 0 || strings.TrimSpace(res.Output) != "hello-melis" {
		t.Fatalf("unexpected exec result: %+v", res)
	}
	arts, err := sess.CollectOutputs(t.TempDir())
	if err != nil || len(arts) != 1 || arts[0].RelPath != "hi.txt" {
		t.Fatalf("unexpected artifacts: %+v err=%v", arts, err)
	}
}
