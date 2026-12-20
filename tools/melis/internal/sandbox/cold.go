package sandbox

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"sync"
	"syscall"
	"time"

	"github.com/sivteck/meliscode/tools/melis/internal/egress"
	"github.com/sivteck/meliscode/tools/melis/internal/overlay"
	"github.com/sivteck/meliscode/tools/melis/internal/profile"
	"github.com/sivteck/meliscode/tools/melis/internal/sandbox/seccomp"
)

const nsjailKafelPolicy = `POLICY melis_sandbox {
	ERRNO(1) {
		io_uring_setup, io_uring_enter, io_uring_register,
		bpf, ptrace, perf_event_open, process_vm_readv, process_vm_writev, kcmp, userfaultfd,
		add_key, request_key, keyctl,
		unshare, setns, mount, umount2, pivot_root, chroot,
		open_by_handle_at, name_to_handle_at, fsopen, fsconfig, fsmount, move_mount, open_tree,
		init_module, finit_module, delete_module, kexec_load, kexec_file_load, reboot,
		swapon, swapoff, syslog, acct, quotactl, settimeofday, clock_settime, adjtimex, clock_adjtime
	}
}
USE melis_sandbox DEFAULT ALLOW
`

// coldLinuxSession runs each command in a fresh bwrap or nsjail sandbox with host RO root + static seccomp.
type coldLinuxSession struct {
	info       SessionInfo
	prof       profile.Profile
	sessionDir string
	layout     *WorkspaceLayout
	binPath    string
	bpfBytes   []byte
	kafelPath  string
	mu         sync.Mutex
	closed     bool
}

func startColdLinuxSession(cfg SessionConfig, backend profile.Backend) (Session, error) {
	if runtime.GOOS != "linux" {
		return nil, fmt.Errorf("%s backend requires Linux", backend)
	}
	binName := "bwrap"
	if backend == profile.BackendNsjail {
		binName = "nsjail"
	}
	binPath, err := exec.LookPath(binName)
	if err != nil {
		return nil, fmt.Errorf("%s not found in PATH: %w", binName, err)
	}
	bpfBytes, err := seccomp.BuildBPF(runtime.GOARCH)
	if err != nil {
		return nil, err
	}

	sessDir := filepath.Join(cfg.DataDir, "sessions", cfg.SessionID)
	if err := os.MkdirAll(sessDir, 0o700); err != nil {
		return nil, err
	}
	layout, err := PrepareWorkspace(cfg.Profile, sessDir, cfg.ProjectDir, cfg.InputFiles)
	if err != nil {
		_ = overlay.RemoveAll(sessDir)
		return nil, err
	}

	kafelPath := ""
	if backend == profile.BackendNsjail {
		kafelPath = filepath.Join(sessDir, "sandbox.kafel")
		if err := os.WriteFile(kafelPath, []byte(nsjailKafelPolicy), 0o600); err != nil {
			_ = overlay.RemoveAll(sessDir)
			return nil, err
		}
	}

	return &coldLinuxSession{
		prof:       cfg.Profile,
		sessionDir: sessDir,
		layout:     layout,
		binPath:    binPath,
		bpfBytes:   bpfBytes,
		kafelPath:  kafelPath,
		info: SessionInfo{
			ID:             cfg.SessionID,
			Backend:        backend,
			Distro:         cfg.Profile.Distro,
			WorkspaceMode:  cfg.Profile.WorkspaceMode,
			NetMode:        cfg.Profile.NetMode,
			Sandboxed:      true,
			SeccompMode:    "static-bpf",
			HostMelisDir:   layout.HostMelisDir,
			HostWorkDir:    layout.HostWorkDir,
			HostOutputDir:  layout.HostOutputDir,
			ContainerWork:  "/workspace",
			ContainerMelis: "/melis",
			MaskedFiles:    layout.MaskedFiles,
		},
	}, nil
}

func (c *coldLinuxSession) Info() SessionInfo { return c.info }

func (c *coldLinuxSession) Exec(ctx context.Context, command string, extraEnv map[string]string, timeout time.Duration) (ExecResult, error) {
	c.mu.Lock()
	closed := c.closed
	c.mu.Unlock()
	if closed {
		return ExecResult{}, fmt.Errorf("session %s is closed", c.info.ID)
	}
	start := time.Now()
	if timeout <= 0 {
		timeout = time.Duration(c.prof.TimeoutSec) * time.Second
	}
	runCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	var cmd *exec.Cmd
	var extraFiles []*os.File
	if c.info.Backend == profile.BackendNsjail {
		args := c.buildNsjailArgs(command, timeout)
		cmd = exec.CommandContext(runCtx, c.binPath, args...)
	} else {
		sf, err := buildSeccompBPFPipe(c.bpfBytes)
		if err != nil {
			return ExecResult{}, err
		}
		extraFiles = []*os.File{sf}
		args := c.buildColdBwrapArgs(command, 3)
		cmd = exec.CommandContext(runCtx, c.binPath, args...)
		cmd.ExtraFiles = extraFiles
	}
	defer closeAllFiles(extraFiles...)

	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Cancel = func() error {
		if cmd.Process != nil {
			_ = syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
			return cmd.Process.Kill()
		}
		return nil
	}

	env := []string{
		"PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
		"HOME=/tmp",
		"TMPDIR=/tmp",
		"TERM=xterm-256color",
		"LANG=C.UTF-8",
		"MELIS_DIR=/melis",
		"DO_NOT_TRACK=1",
	}
	for k, v := range profileExtraEnvMap(c.prof) {
		env = append(env, k+"="+v)
	}
	for k, v := range extraEnv {
		if isSafeSandboxEnvKey(k) {
			env = append(env, k+"="+v)
		}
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
	shown, trunc := truncateOutput(string(outBytes), c.prof.MaxOutputKB<<10)
	return ExecResult{
		Backend:    c.info.Backend,
		Sandboxed:  true,
		ExitCode:   exitCode,
		Output:     shown,
		Truncated:  trunc,
		TimedOut:   timedOut,
		DurationMs: time.Since(start).Milliseconds(),
	}, nil
}

func (c *coldLinuxSession) buildColdBwrapArgs(command string, seccompFD int) []string {
	args := []string{
		"--unshare-user", "--unshare-ipc", "--unshare-pid", "--unshare-uts", "--unshare-cgroup-try",
		"--die-with-parent", "--new-session", "--cap-drop", "ALL",
		"--hostname", "melis-sandbox",
		"--seccomp", strconv.Itoa(seccompFD),
	}
	if c.prof.NetMode != profile.NetworkHost {
		args = append(args, "--unshare-net")
	}
	for _, p := range []string{"/usr", "/bin", "/lib", "/lib64", "/sbin", "/etc"} {
		if _, err := os.Stat(p); err == nil {
			args = append(args, "--ro-bind", p, p)
		}
	}
	args = append(args,
		"--proc", "/proc", "--dev", "/dev",
		"--size", strconv.FormatInt(int64(c.prof.TmpfsMB)<<20, 10), "--tmpfs", "/tmp",
		"--bind", c.layout.HostMelisDir, "/melis",
	)
	if c.layout.WorkReadOnly {
		args = append(args, "--ro-bind", c.layout.HostWorkDir, "/workspace")
		if c.layout.HostOutputDir != "" {
			args = append(args, "--bind", c.layout.HostOutputDir, "/outputs")
		}
	} else {
		args = append(args, "--bind", c.layout.HostWorkDir, "/workspace")
	}
	for _, rel := range c.layout.MaskedFiles {
		args = append(args, "--ro-bind", "/dev/null", filepath.Join("/workspace", filepath.FromSlash(rel)))
	}
	args = append(args, "--chdir", "/workspace", "--", "/bin/sh", "-c", command)
	return args
}

func (c *coldLinuxSession) buildNsjailArgs(command string, timeout time.Duration) []string {
	args := []string{
		"--mode", "o", "--quiet",
		"--time_limit", strconv.Itoa(max(int(timeout.Seconds()), 1)),
		"--rlimit_as", strconv.Itoa(c.prof.MemoryMB),
		"--rlimit_fsize", strconv.Itoa(c.prof.MaxFileSizeMB),
		"--rlimit_nofile", strconv.Itoa(c.prof.NoFile),
		"--rlimit_nproc", strconv.Itoa(c.prof.MaxPIDs),
		"--seccomp_policy", c.kafelPath,
		"--cwd", "/workspace",
		"--bindmount", c.layout.HostMelisDir + ":/melis",
	}
	if c.prof.NetMode == profile.NetworkHost {
		args = append(args, "--disable_clone_newnet")
	}
	if c.layout.WorkReadOnly {
		args = append(args, "--bindmount_ro", c.layout.HostWorkDir+":/workspace")
		if c.layout.HostOutputDir != "" {
			args = append(args, "--bindmount", c.layout.HostOutputDir+":/outputs")
		}
	} else {
		args = append(args, "--bindmount", c.layout.HostWorkDir+":/workspace")
	}
	for _, p := range []string{"/usr", "/bin", "/lib", "/lib64", "/sbin", "/etc"} {
		if _, err := os.Stat(p); err == nil {
			args = append(args, "--bindmount_ro", p+":"+p)
		}
	}
	args = append(args, "--tmpfsmount", "/tmp", "--", "/bin/sh", "-c", command)
	return args
}

func (c *coldLinuxSession) InstallPackages([]string) ([]string, error) {
	return nil, errors.New("offline package broker requires warm-overlay backend with rootfs")
}

func (c *coldLinuxSession) CollectOutputs(destDir string) ([]CollectedArtifact, error) {
	return CollectOutputs(c.info.HostOutputDir, destDir, c.prof.MaxArtifactFileMB, c.prof.MaxArtifactsTotalMB)
}

func (c *coldLinuxSession) SyscallDenials() []seccomp.DeniedEvent { return nil }
func (c *coldLinuxSession) EgressAudit() []egress.AuditEvent      { return nil }

func (c *coldLinuxSession) Destroy() error {
	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		return nil
	}
	c.closed = true
	c.mu.Unlock()
	return overlay.RemoveAll(c.sessionDir)
}
