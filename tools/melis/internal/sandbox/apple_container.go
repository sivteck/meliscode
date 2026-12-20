package sandbox

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/sivteck/meliscode/tools/melis/internal/egress"
	"github.com/sivteck/meliscode/tools/melis/internal/overlay"
	"github.com/sivteck/meliscode/tools/melis/internal/profile"
	"github.com/sivteck/meliscode/tools/melis/internal/sandbox/seccomp"
)

const appleContainerEgressSock = "/run/melis-egress.sock"

// appleContainerSession isolates commands inside an Apple Virtualization.framework Linux micro-VM
// via Apple's `container` CLI (macOS 26/27+).
type appleContainerSession struct {
	info          SessionInfo
	prof          profile.Profile
	sessionDir    string
	layout        *WorkspaceLayout
	containerBin  string
	containerName string
	egressProxy   *egress.Proxy
	egressStop    func() error
	egressSock    string
	execMu        sync.Mutex
	closed        atomic.Bool
}

func startAppleContainerSession(cfg SessionConfig) (Session, error) {
	containerBin, err := exec.LookPath("container")
	if err != nil {
		return nil, fmt.Errorf("Apple 'container' CLI not found: %w", err)
	}
	prof := cfg.Profile
	sessDir := filepath.Join(cfg.DataDir, "sessions", cfg.SessionID)
	if err := os.MkdirAll(filepath.Join(sessDir, "run"), 0o700); err != nil {
		return nil, err
	}

	cleanupOnErr := true
	var s *appleContainerSession
	defer func() {
		if cleanupOnErr {
			if s != nil {
				_ = s.Destroy()
			} else {
				_ = overlay.RemoveAll(sessDir)
			}
		}
	}()

	layout, err := PrepareWorkspace(prof, sessDir, cfg.ProjectDir, cfg.InputFiles)
	if err != nil {
		return nil, err
	}

	containerName := "melis-" + sanitizeContainerName(cfg.SessionID)
	s = &appleContainerSession{
		prof:          prof,
		sessionDir:    sessDir,
		layout:        layout,
		containerBin:  containerBin,
		containerName: containerName,
		info: SessionInfo{
			ID:             cfg.SessionID,
			Backend:        profile.BackendAppleContainer,
			Distro:         prof.Distro,
			WorkspaceMode:  prof.WorkspaceMode,
			NetMode:        prof.NetMode,
			Sandboxed:      true,
			SeccompMode:    "vm-isolated",
			HostMelisDir:   layout.HostMelisDir,
			HostWorkDir:    layout.HostWorkDir,
			HostOutputDir:  layout.HostOutputDir,
			ContainerWork:  "/workspace",
			ContainerMelis: "/melis",
			MaskedFiles:    layout.MaskedFiles,
		},
	}

	if prof.NetMode == profile.NetworkAllowlist {
		s.egressSock = filepath.Join(sessDir, "run", "egress.sock")
		s.egressProxy, s.egressStop, err = startEgressProxyForProfile(prof, cfg.SessionID, s.egressSock, true, cfg.OnEgress)
		if err != nil {
			return nil, fmt.Errorf("start egress proxy for apple-container: %w", err)
		}
	}

	runArgs := BuildAppleContainerRunArgs(prof, containerName, layout, s.egressSock)
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	out, err := exec.CommandContext(ctx, containerBin, runArgs...).CombinedOutput()
	if err != nil {
		return nil, fmt.Errorf("apple container start failed: %w (%s)", err, strings.TrimSpace(string(out)))
	}

	// Best-effort preinstall if network is host; in offline mode images are used as-is.
	if prof.PkgMode != profile.PkgDisabled && prof.PkgTiming == "preinstall" && prof.NetMode == profile.NetworkHost {
		if pkgs := prof.ResolvedAllowedPackages(); len(pkgs) > 0 {
			_, _ = s.InstallPackages(pkgs)
		}
	}

	cleanupOnErr = false
	return s, nil
}

// BuildAppleContainerRunArgs constructs `container run ...` arguments.
// Exported for unit tests across all OSes.
func BuildAppleContainerRunArgs(prof profile.Profile, containerName string, layout *WorkspaceLayout, egressHostSock string) []string {
	image := strings.TrimSpace(prof.Image)
	if image == "" {
		if prof.Distro == profile.DistroDebian {
			image = "debian:bookworm-slim"
		} else {
			image = "alpine:3.21"
		}
	}
	args := []string{
		"run", "--detach", "--rm",
		"--name", containerName,
		"--cpus", strconv.Itoa(max(prof.CPUs, 1)),
		"--memory", fmt.Sprintf("%dM", max(prof.MemoryMB, 256)),
		"--workdir", "/workspace",
	}
	if prof.ReadOnlyRootfs {
		args = append(args, "--read-only")
	}
	// Network mode: strict `--network none` for both "off" and "allowlist" (allowlist routes over published UDS).
	if prof.NetMode == profile.NetworkOff || prof.NetMode == profile.NetworkAllowlist {
		args = append(args, "--network", "none")
	}
	if prof.NetMode == profile.NetworkAllowlist && strings.TrimSpace(egressHostSock) != "" {
		args = append(args, "--publish-socket", egressHostSock+":"+appleContainerEgressSock)
	}
	if layout != nil {
		if layout.HostMelisDir != "" {
			args = append(args, "--volume", layout.HostMelisDir+":/melis")
		}
		if layout.HostWorkDir != "" {
			vol := layout.HostWorkDir + ":/workspace"
			if layout.WorkReadOnly {
				vol += ":ro"
			}
			args = append(args, "--volume", vol)
		}
		if layout.HostOutputDir != "" && layout.Mode == profile.WorkspaceProjectRO {
			args = append(args, "--volume", layout.HostOutputDir+":/outputs")
		}
	}
	for _, m := range prof.ExtraMounts {
		vol := m.Source + ":" + m.Target
		if m.ReadOnly {
			vol += ":ro"
		}
		args = append(args, "--volume", vol)
	}
	args = append(args, image, "sleep", "infinity")
	return args
}

// BuildAppleContainerExecArgs constructs `container exec ...` arguments for one bash command.
func BuildAppleContainerExecArgs(prof profile.Profile, containerName, command string, env map[string]string) []string {
	shell := "/bin/sh"
	if prof.Distro == profile.DistroDebian {
		shell = "/bin/bash"
	}
	args := []string{"exec", "--workdir", "/workspace"}
	for k, v := range env {
		if isSafeSandboxEnvKey(k) {
			args = append(args, "--env", k+"="+v)
		}
	}
	args = append(args, containerName, shell, "-c", command)
	return args
}

func (a *appleContainerSession) Info() SessionInfo { return a.info }

func (a *appleContainerSession) Exec(ctx context.Context, command string, extraEnv map[string]string, timeout time.Duration) (ExecResult, error) {
	if a.closed.Load() {
		return ExecResult{}, fmt.Errorf("session %s is closed", a.info.ID)
	}
	start := time.Now()
	if timeout <= 0 {
		timeout = time.Duration(a.prof.TimeoutSec) * time.Second
	}
	runCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	env := profileExtraEnvMap(a.prof)
	env["MELIS_DIR"] = "/melis"
	env["DO_NOT_TRACK"] = "1"
	if a.info.WorkspaceMode == profile.WorkspaceDisposable {
		env["MELIS_OUTPUTS"] = "/workspace/outputs"
	} else if a.info.WorkspaceMode == profile.WorkspaceProjectRO {
		env["MELIS_OUTPUTS"] = "/outputs"
	}
	if a.egressSock != "" {
		env["MELIS_EGRESS_SOCK"] = appleContainerEgressSock
	}
	for k, v := range extraEnv {
		if isSafeSandboxEnvKey(k) {
			env[k] = v
		}
	}

	args := BuildAppleContainerExecArgs(a.prof, a.containerName, command, env)
	a.execMu.Lock()
	defer a.execMu.Unlock()
	outBytes, err := exec.CommandContext(runCtx, a.containerBin, args...).CombinedOutput()
	timedOut := runCtx.Err() == context.DeadlineExceeded
	exitCode := 0
	if timedOut {
		exitCode = 124
	} else if ee, ok := err.(*exec.ExitError); ok {
		exitCode = ee.ExitCode()
	} else if err != nil {
		exitCode = 1
	}
	shown, trunc := truncateOutput(string(outBytes), a.prof.MaxOutputKB<<10)
	return ExecResult{
		Backend:    profile.BackendAppleContainer,
		Sandboxed:  true,
		ExitCode:   exitCode,
		Output:     shown,
		Truncated:  trunc,
		TimedOut:   timedOut,
		DurationMs: time.Since(start).Milliseconds(),
	}, nil
}

func (a *appleContainerSession) InstallPackages(pkgs []string) ([]string, error) {
	if len(pkgs) == 0 {
		return nil, nil
	}
	if a.prof.PkgMode == profile.PkgDisabled {
		return nil, errors.New("package installation is disabled in this profile")
	}
	if a.prof.NetMode == profile.NetworkOff {
		return nil, errors.New("package installation inside apple-container requires network or a pre-baked image")
	}
	allowed := map[string]bool{}
	for _, p := range a.prof.ResolvedAllowedPackages() {
		allowed[p] = true
	}
	for _, p := range pkgs {
		if !allowed[p] {
			return nil, fmt.Errorf("package %q is not in profile allowlist", p)
		}
	}
	var cmdStr string
	if a.prof.Distro == profile.DistroDebian {
		cmdStr = "DEBIAN_FRONTEND=noninteractive apt-get update -qq && apt-get install -y --no-install-recommends " + strings.Join(pkgs, " ")
	} else {
		cmdStr = "apk add --no-cache " + strings.Join(pkgs, " ")
	}
	res, err := a.Exec(context.Background(), cmdStr, nil, 3*time.Minute)
	if err != nil {
		return nil, err
	}
	if res.ExitCode != 0 {
		return nil, fmt.Errorf("package install failed (exit %d): %s", res.ExitCode, strings.TrimSpace(res.Output))
	}
	return pkgs, nil
}

func (a *appleContainerSession) CollectOutputs(destDir string) ([]CollectedArtifact, error) {
	return CollectOutputs(a.info.HostOutputDir, destDir, a.prof.MaxArtifactFileMB, a.prof.MaxArtifactsTotalMB)
}

func (a *appleContainerSession) SyscallDenials() []seccomp.DeniedEvent { return nil }

func (a *appleContainerSession) EgressAudit() []egress.AuditEvent {
	if a.egressProxy != nil {
		return a.egressProxy.RecentAudit(0)
	}
	return nil
}

func (a *appleContainerSession) Destroy() error {
	if !a.closed.CompareAndSwap(false, true) {
		return nil
	}
	if a.egressStop != nil {
		_ = a.egressStop()
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	_ = exec.CommandContext(ctx, a.containerBin, "stop", a.containerName).Run()
	_ = exec.CommandContext(ctx, a.containerBin, "rm", "--force", a.containerName).Run()
	return overlay.RemoveAll(a.sessionDir)
}

func sanitizeContainerName(id string) string {
	var b strings.Builder
	for _, r := range strings.ToLower(cmp.Or(id, "session")) {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') || r == '-' {
			b.WriteRune(r)
		} else {
			b.WriteByte('-')
		}
	}
	return strings.Trim(b.String(), "-")
}
