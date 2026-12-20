package sandbox

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/sivteck/meliscode/tools/melis/internal/egress"
	"github.com/sivteck/meliscode/tools/melis/internal/overlay"
	"github.com/sivteck/meliscode/tools/melis/internal/pkgbroker"
	"github.com/sivteck/meliscode/tools/melis/internal/profile"
	"github.com/sivteck/meliscode/tools/melis/internal/protocol"
	"github.com/sivteck/meliscode/tools/melis/internal/rootfs"
	"github.com/sivteck/meliscode/tools/melis/internal/sandbox/cgroup"
	"github.com/sivteck/meliscode/tools/melis/internal/sandbox/initd"
	"github.com/sivteck/meliscode/tools/melis/internal/sandbox/seccomp"
)

type warmOverlaySession struct {
	info       SessionInfo
	prof       profile.Profile
	sessionDir string
	rootfsDir  string
	layout     *WorkspaceLayout

	cmd          *exec.Cmd
	cg           *cgroup.Group
	execMu       sync.Mutex
	pkgMu        sync.Mutex
	execConn     *os.File
	pkgConn      *os.File
	pkgBroker    *pkgbroker.Broker
	egressProxy  *egress.Proxy
	egressStop   func() error
	egressEnvURL string
	denialRing   *seccomp.RingBuffer[seccomp.DeniedEvent]
	onSeccomp    func(seccomp.DeniedEvent)
	turnSeq      atomic.Int64
	closed       atomic.Bool
}

func startWarmOverlaySession(cfg SessionConfig) (Session, error) {
	if runtime.GOOS != "linux" {
		return nil, fmt.Errorf("warm-overlay session requires Linux (current OS: %s)", runtime.GOOS)
	}
	prof := cfg.Profile
	rootfsDir := rootfs.Dir(cfg.DataDir, prof.Distro, runtime.GOARCH)
	if !rootfs.Ready(rootfsDir) {
		return nil, fmt.Errorf("rootfs for %s (%s) not ready at %s; run 'melis rootfs ensure --distro %s'", prof.Distro, runtime.GOARCH, rootfsDir, prof.Distro)
	}
	bwrapBin, err := exec.LookPath("bwrap")
	binPath := strings.TrimSpace(cfg.BinaryPath)
	if err == nil && binPath == "" {
		binPath, err = os.Executable()
	}
	bpfBytes, berr := seccomp.BuildBPF(runtime.GOARCH)
	if err = cmp.Or(err, berr); err != nil {
		return nil, fmt.Errorf("warm-overlay prerequisites failed: %w", err)
	}

	sessDir := filepath.Join(cfg.DataDir, "sessions", cfg.SessionID)
	for _, sub := range []string{"", "rootfs-upper", "rootfs-work", "etc", "run/pkg-stage"} {
		if err := os.MkdirAll(filepath.Join(sessDir, sub), 0o755); err != nil {
			return nil, err
		}
	}
	_ = os.Chmod(sessDir, 0o700)

	cleanupOnErr := true
	var s *warmOverlaySession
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

	shellPath := "/bin/sh"
	if prof.Distro == profile.DistroDebian {
		shellPath = "/bin/bash"
	}
	for name, content := range map[string]string{
		"passwd": fmt.Sprintf("root:x:0:0:root:/root:%s\ndaemon:x:0:0:daemon:/usr/sbin:/usr/sbin/nologin\nbin:x:0:0:bin:/bin:/usr/sbin/nologin\n_apt:x:0:0::/nonexistent:/usr/sbin/nologin\nsandbox:x:1000:1000:sandbox:/home/sandbox:%s\nnobody:x:65534:65534:nobody:/nonexistent:/usr/sbin/nologin\n", shellPath, shellPath),
		"group":  "root:x:0:\ndaemon:x:0:\nbin:x:0:\nsandbox:x:1000:\nnogroup:x:65534:\n",
		"hosts":  "127.0.0.1 localhost melis-sandbox\n::1 localhost\n",
		"hostname": "melis-sandbox\n",
	} {
		if err := os.WriteFile(filepath.Join(sessDir, "etc", name), []byte(content), 0o644); err != nil {
			return nil, err
		}
	}

	wantMultiUID := detectMultiUID()
	s = &warmOverlaySession{
		prof:       prof,
		sessionDir: sessDir,
		rootfsDir:  rootfsDir,
		layout:     layout,
		denialRing: seccomp.NewRingBuffer[seccomp.DeniedEvent](seccomp.DefaultRingCapacity),
		onSeccomp:  cfg.OnSeccomp,
		info: SessionInfo{
			ID:             cfg.SessionID,
			Backend:        profile.BackendWarmOverlay,
			Distro:         prof.Distro,
			WorkspaceMode:  prof.WorkspaceMode,
			NetMode:        prof.NetMode,
			Sandboxed:      true,
			HostMelisDir:   layout.HostMelisDir,
			HostWorkDir:    layout.HostWorkDir,
			HostOutputDir:  layout.HostOutputDir,
			ContainerWork:  "/workspace",
			ContainerMelis: "/melis",
			MaskedFiles:    layout.MaskedFiles,
		},
	}

	if prof.NetMode == profile.NetworkAllowlist {
		egSock := filepath.Join(sessDir, "run", "egress.sock")
		s.egressProxy, s.egressStop, err = startEgressProxyForProfile(prof, cfg.SessionID, egSock, wantMultiUID, cfg.OnEgress)
		if err != nil {
			return nil, fmt.Errorf("start egress proxy: %w", err)
		}
		s.egressEnvURL = (&url.URL{Scheme: "http", Host: initd.LoopbackEgress}).String()
	}

	if prof.PkgMode != profile.PkgDisabled {
		pkgPol := pkgbroker.Policy{
			Distro:           prof.Distro,
			Mode:             prof.PkgMode,
			MirrorURL:        prof.MirrorURL,
			CacheDir:         filepath.Join(cfg.DataDir, "pkg-cache", string(prof.Distro)+"-"+runtime.GOARCH),
			UpperDir:         filepath.Join(sessDir, "rootfs-upper"),
			AllowedPackages:  prof.ResolvedAllowedPackages(),
			DeniedPackages:   prof.DeniedPkgs,
			MaxUpperDirBytes: int64(prof.MaxUpperMB) << 20,
		}
		s.pkgBroker, err = pkgbroker.Start(
			runtime.GOARCH,
			pkgPol,
			filepath.Join(sessDir, "run", "pkg.sock"),
			filepath.Join(sessDir, "run", "pkg-stage"),
			wantMultiUID,
			s.sendPkgInstall,
		)
		if err != nil {
			return nil, fmt.Errorf("start pkg broker: %w", err)
		}
		s.pkgBroker.SetAuditCallback(cfg.OnPkgAudit)
	}

	s.cg, _ = cgroup.CreateInPool(cfg.CgroupPool, cfg.SessionID, prof.MemoryMB, prof.CPUs*100, prof.MaxPIDs)
	s.info.CgroupV2 = s.cg != nil

	tryUnotify := prof.SeccompMode != "static-bpf"
	if tryUnotify {
		if err := s.bootInit(bwrapBin, binPath, shellPath, wantMultiUID, true, nil); err != nil {
			if err2 := s.bootInit(bwrapBin, binPath, shellPath, wantMultiUID, false, bpfBytes); err2 != nil {
				return nil, fmt.Errorf("fail-closed warm-overlay startup failed (unotify: %v; static-bpf: %v)", err, err2)
			}
		}
	} else {
		if err := s.bootInit(bwrapBin, binPath, shellPath, wantMultiUID, false, bpfBytes); err != nil {
			return nil, fmt.Errorf("fail-closed warm-overlay startup failed (static-bpf: %v)", err)
		}
	}

	if prof.PkgMode != profile.PkgDisabled && prof.PkgTiming == "preinstall" && s.pkgBroker != nil {
		if pkgs := prof.ResolvedAllowedPackages(); len(pkgs) > 0 {
			if _, err := s.InstallPackages(pkgs); err != nil {
				return nil, fmt.Errorf("preinstall packages: %w", err)
			}
		}
	}

	cleanupOnErr = false
	return s, nil
}

func (s *warmOverlaySession) bootInit(bwrapBin, binPath, shellPath string, wantMultiUID, useUnotify bool, staticBPF []byte) error {
	if !useUnotify && len(staticBPF) == 0 {
		return errors.New("refusing unfiltered sandbox launch without seccomp")
	}
	var host, child [2]*os.File
	for i := range 2 {
		var err error
		if host[i], child[i], err = createSocketPair(); err != nil {
			closeAllFiles(host[0], child[0], host[1], child[1])
			return err
		}
	}
	extraFiles, seccompFDNum := []*os.File{child[0], child[1]}, -1
	if !useUnotify {
		sf, err := buildSeccompBPFPipe(staticBPF)
		if err != nil {
			closeAllFiles(host[0], child[0], host[1], child[1])
			return err
		}
		extraFiles, seccompFDNum = append(extraFiles, sf), 5
	}
	stderrPath := filepath.Join(s.sessionDir, "init-stderr.log")
	stderrFile, _ := os.OpenFile(stderrPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o644)
	if stderrFile != nil {
		defer stderrFile.Close()
	}

	var cmd *exec.Cmd
	var startErr error
	for _, attempt := range [][2]bool{{wantMultiUID, true}, {wantMultiUID, false}, {false, false}} {
		if attempt[0] && !wantMultiUID {
			continue
		}
		bin, args := bwrapBin, BuildWarmBwrapArgs(s.prof, s.rootfsDir, s.sessionDir, binPath, shellPath, s.layout, attempt[0], useUnotify, seccompFDNum)
		if attempt[0] {
			if ub, ua, err := multiUIDWrapArgs(bin, args); err == nil {
				bin, args = ub, ua
			}
		}
		cmd = exec.Command(bin, args...)
		cmd.ExtraFiles, cmd.Stderr = extraFiles, stderrFile
		if attempt[1] {
			attachCgroupFD(cmd, s.cg.FD())
		}
		if startErr = cmd.Start(); startErr == nil {
			if !attempt[1] {
				_ = s.cg.AddPID(cmd.Process.Pid)
			}
			break
		}
	}
	closeAllFiles(extraFiles...)
	if startErr != nil {
		closeAllFiles(host[0], host[1])
		return fmt.Errorf("start bwrap: %w", startErr)
	}
	abort := func(reason error) error {
		closeAllFiles(host[0], host[1])
		if cmd.Process != nil {
			_ = cmd.Process.Kill()
		}
		_ = cmd.Wait()
		if raw, _ := os.ReadFile(stderrPath); strings.TrimSpace(string(raw)) != "" {
			return fmt.Errorf("%w (stderr: %s)", reason, strings.TrimSpace(string(raw)))
		}
		return reason
	}

	if useUnotify {
		s.info.SeccompMode = "unotify"
		notifFd, rerr := seccomp.RecvFD(int(host[0].Fd()))
		if rerr != nil || notifFd < 0 {
			return abort(fmt.Errorf("seccomp-unotify handshake failed: %w", rerr))
		}
		go seccomp.ServeUserNotif(notifFd, runtime.GOARCH, func(ev seccomp.DeniedEvent) {
			s.denialRing.Push(ev)
			if s.onSeccomp != nil {
				s.onSeccomp(ev)
			}
		})
	} else {
		s.info.SeccompMode = "static-bpf"
	}

	var ready map[string]any
	if err := protocol.ReadFrame(host[0], &ready); err != nil {
		return abort(fmt.Errorf("init readiness failed: %w", err))
	}
	if ok, _ := ready["unotify"].(bool); useUnotify && !ok {
		return abort(errors.New("init reported unotify=false (fail-closed)"))
	}
	s.info.MultiUID, _ = ready["multi_uid"].(bool)
	s.cmd, s.execConn, s.pkgConn = cmd, host[0], host[1]
	return nil
}

// BuildWarmBwrapArgs constructs the bubblewrap argv for a warm OverlayFS session.
// Exported so unit tests can validate security flags on any OS.
func BuildWarmBwrapArgs(prof profile.Profile, rootfsDir, sessDir, binPath, shellPath string, layout *WorkspaceLayout, multiUID, useUnotify bool, seccompFD int) []string {
	var args []string
	if multiUID {
		args = []string{"--unshare-ipc", "--unshare-pid", "--unshare-uts", "--unshare-cgroup-try", "--cap-drop", "ALL", "--cap-add", "CAP_SETUID", "--cap-add", "CAP_SETGID"}
		if prof.NetMode != profile.NetworkHost {
			args = append(args, "--unshare-net")
		}
	} else {
		args = []string{"--unshare-user", "--unshare-ipc", "--unshare-pid", "--unshare-uts", "--unshare-cgroup-try", "--uid", "0", "--gid", "0", "--cap-drop", "ALL"}
		if prof.NetMode != profile.NetworkHost {
			args = append(args, "--unshare-net")
		}
	}
	args = append(args, "--as-pid-1", "--die-with-parent", "--new-session", "--clearenv", "--hostname", "melis-sandbox")
	if !useUnotify && seccompFD >= 0 {
		args = append(args, "--seccomp", strconv.Itoa(seccompFD))
	}
	args = append(args,
		"--overlay-src", rootfsDir,
		"--overlay", filepath.Join(sessDir, "rootfs-upper"), filepath.Join(sessDir, "rootfs-work"), "/",
		"--proc", "/proc", "--dev", "/dev",
		"--size", strconv.FormatInt(int64(prof.TmpfsMB)<<20, 10), "--tmpfs", "/tmp",
		"--ro-bind", filepath.Join(sessDir, "etc", "passwd"), "/etc/passwd",
		"--ro-bind", filepath.Join(sessDir, "etc", "group"), "/etc/group",
		"--ro-bind", filepath.Join(sessDir, "etc", "hosts"), "/etc/hosts",
		"--ro-bind", filepath.Join(sessDir, "etc", "hostname"), "/etc/hostname",
		"--ro-bind", binPath, "/.melis-exec/bin",
		"--bind", filepath.Join(sessDir, "run"), "/run/melis-exec",
		"--ro-bind", filepath.Join(sessDir, "run", "pkg-stage"), "/run/melis-exec/pkg-stage",
	)

	// Bind package manager shims according to distro.
	if prof.Distro == profile.DistroAlpine {
		// Preserve real apk binary inside /.melis-exec/apk.real before binding shim over /sbin/apk
		if _, err := os.Stat(filepath.Join(rootfsDir, "sbin", "apk")); err == nil {
			args = append(args, "--ro-bind", filepath.Join(rootfsDir, "sbin", "apk"), "/.melis-exec/apk.real")
		}
		args = append(args, "--ro-bind", binPath, "/sbin/apk", "--ro-bind", binPath, "/usr/bin/sudo")
	} else {
		args = append(args,
			"--ro-bind", binPath, "/usr/bin/apt",
			"--ro-bind", binPath, "/usr/bin/apt-get",
			"--ro-bind", binPath, "/usr/bin/sudo",
		)
	}

	if layout != nil {
		if layout.HostMelisDir != "" {
			args = append(args, "--bind", layout.HostMelisDir, "/melis")
		}
		if layout.HostWorkDir != "" {
			if layout.WorkReadOnly {
				args = append(args, "--ro-bind", layout.HostWorkDir, "/workspace")
			} else {
				args = append(args, "--bind", layout.HostWorkDir, "/workspace")
			}
		}
		if layout.HostOutputDir != "" && layout.Mode == profile.WorkspaceProjectRO {
			args = append(args, "--bind", layout.HostOutputDir, "/outputs")
		}
		for _, rel := range layout.MaskedFiles {
			args = append(args, "--ro-bind", "/dev/null", filepath.Join("/workspace", filepath.FromSlash(rel)))
		}
	}

	for _, m := range prof.ExtraMounts {
		if m.ReadOnly {
			args = append(args, "--ro-bind", m.Source, m.Target)
		} else {
			args = append(args, "--bind", m.Source, m.Target)
		}
	}

	args = append(args,
		"--", "/.melis-exec/bin", "__init__",
		"--shell", cmp.Or(shellPath, "/bin/sh"),
		"--max-fsize-mb", strconv.Itoa(prof.MaxFileSizeMB),
		"--nofile", strconv.Itoa(prof.NoFile),
	)
	if useUnotify {
		args = append(args, "--seccomp-unotify")
	}
	if prof.DropUID {
		args = append(args, "--drop-uid")
	}
	return args
}

func (s *warmOverlaySession) Info() SessionInfo { return s.info }

func (s *warmOverlaySession) Exec(ctx context.Context, command string, extraEnv map[string]string, timeout time.Duration) (ExecResult, error) {
	if s.closed.Load() {
		return ExecResult{}, fmt.Errorf("session %s is closed", s.info.ID)
	}
	if timeout <= 0 {
		timeout = time.Duration(s.prof.TimeoutSec) * time.Second
	}
	if dl, ok := ctx.Deadline(); ok && time.Until(dl) > 0 {
		timeout = min(timeout, time.Until(dl))
	}
	env := profileExtraEnvMap(s.prof)
	for k, v := range extraEnv {
		if isSafeSandboxEnvKey(k) {
			env[k] = v
		}
	}
	env["MELIS_DIR"] = "/melis"
	if s.info.WorkspaceMode == profile.WorkspaceDisposable {
		env["MELIS_OUTPUTS"] = "/workspace/outputs"
	} else if s.info.WorkspaceMode == profile.WorkspaceProjectRO {
		env["MELIS_OUTPUTS"] = "/outputs"
	}
	if s.egressEnvURL != "" {
		env["HTTP_PROXY"], env["HTTPS_PROXY"], env["http_proxy"], env["https_proxy"], env["NO_PROXY"] =
			s.egressEnvURL, s.egressEnvURL, s.egressEnvURL, s.egressEnvURL, "localhost,127.0.0.1"
	}

	req := protocol.Envelope{
		Type: protocol.MsgExec,
		Exec: &protocol.ExecRequest{
			CommandID:      fmt.Sprintf("cmd-%04d", s.turnSeq.Add(1)),
			Command:        command,
			Workdir:        "/workspace",
			Env:            env,
			TimeoutMs:      timeout.Milliseconds(),
			MaxOutputBytes: s.prof.MaxOutputKB << 10,
		},
	}

	s.execMu.Lock()
	defer s.execMu.Unlock()
	if err := protocol.WriteFrame(s.execConn, req); err != nil {
		return ExecResult{}, fmt.Errorf("warm exec write: %w", err)
	}
	var resp protocol.ExecResponse
	errCh := make(chan error, 1)
	go func() { errCh <- protocol.ReadFrame(s.execConn, &resp) }()
	select {
	case <-ctx.Done():
		_ = s.Destroy()
		return ExecResult{Backend: profile.BackendWarmOverlay, Sandboxed: true, TimedOut: true, ExitCode: 124}, ctx.Err()
	case err := <-errCh:
		if err != nil {
			return ExecResult{}, fmt.Errorf("warm exec read: %w", err)
		}
		return ExecResult{
			Backend:    profile.BackendWarmOverlay,
			Sandboxed:  true,
			ExitCode:   resp.ExitCode,
			Output:     resp.Output,
			Truncated:  resp.Truncated,
			TimedOut:   resp.TimedOut,
			DurationMs: resp.DurationNs / 1e6,
		}, nil
	}
}

func (s *warmOverlaySession) InstallPackages(pkgs []string) ([]string, error) {
	if s.closed.Load() || s.pkgBroker == nil {
		return nil, fmt.Errorf("session %s package broker unavailable", s.info.ID)
	}
	return s.pkgBroker.InstallPackages(pkgs)
}

func (s *warmOverlaySession) CollectOutputs(destDir string) ([]CollectedArtifact, error) {
	return CollectOutputs(s.info.HostOutputDir, destDir, s.prof.MaxArtifactFileMB, s.prof.MaxArtifactsTotalMB)
}

func (s *warmOverlaySession) SyscallDenials() []seccomp.DeniedEvent {
	if s.denialRing != nil {
		return s.denialRing.Snapshot()
	}
	return nil
}

func (s *warmOverlaySession) EgressAudit() []egress.AuditEvent {
	if s.egressProxy != nil {
		return s.egressProxy.RecentAudit(0)
	}
	return nil
}

func (s *warmOverlaySession) sendPkgInstall(req protocol.PkgInstallRequest) (protocol.PkgInstallResponse, error) {
	s.pkgMu.Lock()
	defer s.pkgMu.Unlock()
	if s.pkgConn == nil {
		return protocol.PkgInstallResponse{}, errors.New("pkg control socket closed")
	}
	var resp protocol.PkgInstallResponse
	return resp, cmp.Or(
		protocol.WriteFrame(s.pkgConn, protocol.Envelope{Type: protocol.MsgPkgInstall, PkgInstall: &req}),
		protocol.ReadFrame(s.pkgConn, &resp),
	)
}

func (s *warmOverlaySession) Destroy() error {
	if !s.closed.CompareAndSwap(false, true) {
		return nil
	}
	if s.execConn != nil {
		_ = protocol.WriteFrame(s.execConn, protocol.Envelope{Type: protocol.MsgShutdown})
	}
	closeAllFiles(s.execConn, s.pkgConn)
	if s.pkgBroker != nil {
		_ = s.pkgBroker.Close()
	}
	if s.egressStop != nil {
		_ = s.egressStop()
	}
	if s.cmd != nil && s.cmd.Process != nil {
		done := make(chan struct{})
		go func() { _ = s.cmd.Wait(); close(done) }()
		select {
		case <-done:
		case <-time.After(500 * time.Millisecond):
			_ = s.cg.KillAndRemove()
			_ = s.cmd.Process.Kill()
			<-done
		}
	}
	_ = s.cg.KillAndRemove()
	s.cg = nil
	return overlay.RemoveAll(s.sessionDir)
}
