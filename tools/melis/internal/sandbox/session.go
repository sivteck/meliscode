package sandbox

import (
	"cmp"
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/sivteck/meliscode/tools/melis/internal/egress"
	"github.com/sivteck/meliscode/tools/melis/internal/overlay"
	"github.com/sivteck/meliscode/tools/melis/internal/pkgbroker"
	"github.com/sivteck/meliscode/tools/melis/internal/profile"
	"github.com/sivteck/meliscode/tools/melis/internal/rootfs"
	"github.com/sivteck/meliscode/tools/melis/internal/sandbox/cgroup"
	"github.com/sivteck/meliscode/tools/melis/internal/sandbox/seccomp"
)

type ExecResult struct {
	Backend    profile.Backend `json:"backend"`
	Sandboxed  bool            `json:"sandboxed"`
	ExitCode   int             `json:"exitCode"`
	Output     string          `json:"output"`
	Truncated  bool            `json:"truncated,omitempty"`
	TimedOut   bool            `json:"timedOut,omitempty"`
	DurationMs int64           `json:"durationMs"`
}

type SessionInfo struct {
	ID            string          `json:"id"`
	Backend       profile.Backend `json:"backend"`
	Distro        profile.Distro  `json:"distro"`
	WorkspaceMode profile.WorkspaceMode `json:"workspaceMode"`
	NetMode       profile.NetworkMode   `json:"netMode"`
	Sandboxed     bool            `json:"sandboxed"`
	SeccompMode   string          `json:"seccompMode,omitempty"`
	CgroupV2      bool            `json:"cgroupV2,omitempty"`
	MultiUID      bool            `json:"multiUid,omitempty"`
	HostMelisDir  string          `json:"hostMelisDir"`
	HostWorkDir   string          `json:"hostWorkDir"`
	HostOutputDir string          `json:"hostOutputDir,omitempty"`
	ContainerWork string          `json:"containerWork"`
	ContainerMelis string         `json:"containerMelis"`
	MaskedFiles   []string        `json:"maskedFiles,omitempty"`
}

type Session interface {
	Info() SessionInfo
	Exec(ctx context.Context, command string, extraEnv map[string]string, timeout time.Duration) (ExecResult, error)
	InstallPackages(pkgs []string) ([]string, error)
	CollectOutputs(destDir string) ([]CollectedArtifact, error)
	SyscallDenials() []seccomp.DeniedEvent
	EgressAudit() []egress.AuditEvent
	Destroy() error
}

type SessionConfig struct {
	SessionID   string
	DataDir     string // Base store dir (defaults to rootfs.StoreDir())
	BinaryPath  string // Path to melis binary (defaults to os.Executable())
	ProjectDir  string
	InputFiles  []string
	Profile     profile.Profile
	CgroupPool  *cgroup.Pool
	OnSeccomp   func(seccomp.DeniedEvent)
	OnPkgAudit  func(pkgbroker.AuditEntry)
	OnEgress    func(egress.AuditEvent)
}

func StartSession(cfg SessionConfig) (Session, error) {
	prof := cfg.Profile.Normalized()
	if err := prof.Validate(); err != nil {
		return nil, fmt.Errorf("invalid sandbox profile: %w", err)
	}
	cfg.Profile = prof
	cfg.DataDir = cmp.Or(strings.TrimSpace(cfg.DataDir), rootfs.StoreDir())
	cfg.SessionID = cmp.Or(strings.TrimSpace(cfg.SessionID), newSessionID())

	caps := DetectCapabilities(cfg.DataDir)
	selected, err := resolveBackend(prof, caps)
	if err != nil {
		return nil, err
	}

	switch selected {
	case profile.BackendWarmOverlay:
		return startWarmOverlaySession(cfg)
	case profile.BackendColdBwrap:
		return startColdLinuxSession(cfg, profile.BackendColdBwrap)
	case profile.BackendNsjail:
		return startColdLinuxSession(cfg, profile.BackendNsjail)
	case profile.BackendAppleContainer:
		return startAppleContainerSession(cfg)
	case profile.BackendNone:
		if prof.Strict {
			return nil, errors.New("fail-closed: refusing unsandboxed execution while profile.strict=true")
		}
		return startUnsandboxedSession(cfg)
	default:
		return nil, fmt.Errorf("unsupported sandbox backend %q", selected)
	}
}

func resolveBackend(prof profile.Profile, caps Capabilities) (profile.Backend, error) {
	want := prof.Backend
	if want == "" || want == profile.BackendAuto {
		switch runtime.GOOS {
		case "darwin":
			if caps.AppleContainer {
				return profile.BackendAppleContainer, nil
			}
			if !prof.Strict {
				return profile.BackendNone, nil
			}
			return "", errors.New("fail-closed on macOS: Apple 'container' CLI not found (install Apple Container for macOS 26/27+ or disable strict mode for unsandboxed local testing)")
		case "linux":
			if caps.Bwrap && caps.RootfsReady[prof.Distro] {
				return profile.BackendWarmOverlay, nil
			}
			if caps.Bwrap {
				return profile.BackendColdBwrap, nil
			}
			if caps.Nsjail {
				return profile.BackendNsjail, nil
			}
			if !prof.Strict {
				return profile.BackendNone, nil
			}
			return "", errors.New("fail-closed on Linux: neither bwrap nor nsjail found in PATH (install bubblewrap or nsjail)")
		default:
			if !prof.Strict {
				return profile.BackendNone, nil
			}
			return "", fmt.Errorf("fail-closed: no sandbox backend available for %s", runtime.GOOS)
		}
	}

	switch want {
	case profile.BackendAppleContainer:
		if runtime.GOOS != "darwin" || !caps.AppleContainer {
			return "", errors.New("apple-container backend requested but Apple 'container' CLI is unavailable on this host")
		}
		return want, nil
	case profile.BackendWarmOverlay:
		if runtime.GOOS != "linux" || !caps.Bwrap {
			return "", errors.New("warm-overlay backend requires Linux with bwrap")
		}
		return want, nil
	case profile.BackendColdBwrap:
		if runtime.GOOS != "linux" || !caps.Bwrap {
			return "", errors.New("cold-bwrap backend requires Linux with bwrap")
		}
		return want, nil
	case profile.BackendNsjail:
		if runtime.GOOS != "linux" || !caps.Nsjail {
			return "", errors.New("nsjail backend requires Linux with nsjail")
		}
		return want, nil
	case profile.BackendNone:
		if prof.Strict {
			return "", errors.New("fail-closed: backend=none requires strict=false")
		}
		return want, nil
	default:
		return "", fmt.Errorf("unknown backend %q", want)
	}
}

func startEgressProxyForProfile(prof profile.Profile, sessionID, sockPath string, worldWritable bool, onAudit func(egress.AuditEvent)) (*egress.Proxy, func() error, error) {
	if prof.NetMode != profile.NetworkAllowlist {
		return nil, nil, nil
	}
	var opts []egress.Option
	if onAudit != nil {
		opts = append(opts, egress.WithAuditCallback(onAudit))
	}
	proxy := egress.New(opts...)
	grant := egress.Grant{
		SessionID:        sessionID,
		MaxRequests:      prof.NetMaxRequests,
		AllowedDomains:   prof.Domains,
		AllowedMethods:   prof.AllowedMethods,
		AllowedPorts:     prof.AllowedPorts,
		MaxResponseBytes: int64(prof.NetMaxResponseMB) << 20,
		TTL:              time.Duration(prof.NetGrantTTLMin) * time.Minute,
	}
	tok, revoke, err := proxy.MintGrant(grant)
	if err != nil {
		return nil, nil, err
	}
	stopSrv, err := proxy.StartUnixServer(sockPath, tok, worldWritable)
	if err != nil {
		revoke()
		return nil, nil, err
	}
	return proxy, func() error {
		revoke()
		return stopSrv()
	}, nil
}

func isSafeSandboxEnvKey(k string) bool {
	return profile.IsSafeSandboxEnvKey(k)
}

func profileExtraEnvMap(prof profile.Profile) map[string]string {
	out := make(map[string]string, len(prof.ExtraEnv))
	for _, e := range prof.ExtraEnv {
		if isSafeSandboxEnvKey(e.Key) {
			out[e.Key] = e.Value
		}
	}
	return out
}

func newSessionID() string {
	var b [6]byte
	_, _ = rand.Read(b[:])
	return fmt.Sprintf("ms-%d-%s", time.Now().Unix(), hex.EncodeToString(b[:]))
}

func closeAllFiles(files ...*os.File) {
	for _, f := range files {
		if f != nil {
			_ = f.Close()
		}
	}
}

func truncateOutput(raw string, maxChars int) (string, bool) {
	if maxChars <= 200 || len(raw) <= maxChars {
		return raw, false
	}
	h := maxChars / 2
	return raw[:h] + fmt.Sprintf("\n...[%d bytes omitted]...\n", len(raw)-maxChars) + raw[len(raw)-h:], true
}

// unsandboxedSession is ONLY used when strict=false and backend=none (e.g., local unit tests or explicit opt-out).
type unsandboxedSession struct {
	info       SessionInfo
	sessionDir string
	prof       profile.Profile
	mu         sync.Mutex
	closed     bool
}

func startUnsandboxedSession(cfg SessionConfig) (Session, error) {
	sessDir := filepath.Join(cfg.DataDir, "sessions", cfg.SessionID)
	if err := os.MkdirAll(sessDir, 0o700); err != nil {
		return nil, err
	}
	layout, err := PrepareWorkspace(cfg.Profile, sessDir, cfg.ProjectDir, cfg.InputFiles)
	if err != nil {
		_ = overlay.RemoveAll(sessDir)
		return nil, err
	}
	return &unsandboxedSession{
		info: SessionInfo{
			ID:             cfg.SessionID,
			Backend:        profile.BackendNone,
			Distro:         cfg.Profile.Distro,
			WorkspaceMode:  cfg.Profile.WorkspaceMode,
			NetMode:        cfg.Profile.NetMode,
			Sandboxed:      false,
			HostMelisDir:   layout.HostMelisDir,
			HostWorkDir:    layout.HostWorkDir,
			HostOutputDir:  layout.HostOutputDir,
			ContainerWork:  layout.HostWorkDir,
			ContainerMelis: layout.HostMelisDir,
			MaskedFiles:    layout.MaskedFiles,
		},
		sessionDir: sessDir,
		prof:       cfg.Profile,
	}, nil
}

func (u *unsandboxedSession) Info() SessionInfo { return u.info }

func (u *unsandboxedSession) Exec(ctx context.Context, command string, extraEnv map[string]string, timeout time.Duration) (ExecResult, error) {
	u.mu.Lock()
	closed := u.closed
	u.mu.Unlock()
	if closed {
		return ExecResult{}, fmt.Errorf("session %s is closed", u.info.ID)
	}
	start := time.Now()
	if timeout <= 0 {
		timeout = time.Duration(u.prof.TimeoutSec) * time.Second
	}
	runCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	shell := "/bin/sh"
	if _, err := os.Stat("/bin/bash"); err == nil {
		shell = "/bin/bash"
	}
	cmd := exec.CommandContext(runCtx, shell, "-c", command)
	cmd.Dir = u.info.HostWorkDir
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Cancel = func() error {
		if cmd.Process != nil {
			_ = syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
			return cmd.Process.Kill()
		}
		return nil
	}
	envMap := map[string]string{
		"PATH":          os.Getenv("PATH"),
		"HOME":          u.sessionDir,
		"TMPDIR":        os.TempDir(),
		"TERM":          "xterm-256color",
		"LANG":          "C.UTF-8",
		"MELIS_DIR":     u.info.HostMelisDir,
		"MELIS_OUTPUTS": u.info.HostOutputDir,
		"DO_NOT_TRACK":  "1",
	}
	for k, v := range profileExtraEnvMap(u.prof) {
		envMap[k] = v
	}
	for k, v := range extraEnv {
		if isSafeSandboxEnvKey(k) {
			envMap[k] = v
		}
	}
	env := make([]string, 0, len(envMap))
	for k, v := range envMap {
		env = append(env, k+"="+v)
	}
	cmd.Env = env

	outBytes, err := cmd.CombinedOutput()
	timedOut := runCtx.Err() == context.DeadlineExceeded
	exitCode := 0
	if timedOut {
		exitCode = 124
	} else if ee, ok := err.(*exec.ExitError); ok {
		exitCode = ee.ExitCode()
	} else if err != nil {
		exitCode = 1
	}
	shown, trunc := truncateOutput(string(outBytes), u.prof.MaxOutputKB<<10)
	return ExecResult{
		Backend:    profile.BackendNone,
		Sandboxed:  false,
		ExitCode:   exitCode,
		Output:     shown,
		Truncated:  trunc,
		TimedOut:   timedOut,
		DurationMs: time.Since(start).Milliseconds(),
	}, nil
}

func (u *unsandboxedSession) InstallPackages([]string) ([]string, error) {
	return nil, errors.New("package broker is only available in sandboxed sessions")
}

func (u *unsandboxedSession) CollectOutputs(destDir string) ([]CollectedArtifact, error) {
	return CollectOutputs(u.info.HostOutputDir, destDir, u.prof.MaxArtifactFileMB, u.prof.MaxArtifactsTotalMB)
}

func (u *unsandboxedSession) SyscallDenials() []seccomp.DeniedEvent { return nil }
func (u *unsandboxedSession) EgressAudit() []egress.AuditEvent      { return nil }

func (u *unsandboxedSession) Destroy() error {
	u.mu.Lock()
	if u.closed {
		u.mu.Unlock()
		return nil
	}
	u.closed = true
	u.mu.Unlock()
	return overlay.RemoveAll(u.sessionDir)
}
