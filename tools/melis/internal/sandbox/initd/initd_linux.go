//go:build linux

package initd

import (
	"bytes"
	"cmp"
	"context"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/sivteck/meliscode/tools/melis/internal/protocol"
	"github.com/sivteck/meliscode/tools/melis/internal/sandbox/seccomp"

	"golang.org/x/sys/unix"
)

const (
	ControlFD, PkgControlFD = 3, 4
	EgressSockPath          = "/run/melis-exec/egress.sock"
	LoopbackEgress          = "127.0.0.1:18080"
)

func Run(shellPath string, maxFileSizeMB, noFileLimit int, seccompUnotify, wantDropUID bool) int {
	_ = unix.Prctl(unix.PR_SET_DUMPABLE, 0, 0, 0, 0)
	unix.CloseOnExec(ControlFD)
	unix.CloseOnExec(PkgControlFD)
	for _, rl := range [][2]uint64{
		{unix.RLIMIT_NOFILE, uint64(max(noFileLimit, 0))},
		{unix.RLIMIT_FSIZE, uint64(max(maxFileSizeMB, 0)) << 20},
	} {
		if rl[1] > 0 {
			_ = unix.Setrlimit(int(rl[0]), &unix.Rlimit{Cur: rl[1], Max: rl[1]})
		}
	}
	egressActive := startLoopbackBridge(EgressSockPath, LoopbackEgress)
	if pkgCtrl := os.NewFile(PkgControlFD, "melis-pkg-ctrl"); pkgCtrl != nil {
		go func() {
			defer pkgCtrl.Close()
			for {
				var env protocol.Envelope
				if protocol.ReadFrame(pkgCtrl, &env) != nil {
					return
				}
				if env.Type == protocol.MsgPkgInstall && env.PkgInstall != nil {
					if protocol.WriteFrame(pkgCtrl, handlePkgInstall(env.PkgInstall)) != nil {
						return
					}
				}
			}
		}()
	}
	ctrl := os.NewFile(ControlFD, "melis-ctrl")
	if ctrl == nil {
		return 2
	}
	defer ctrl.Close()
	_ = os.MkdirAll("/tmp", 0o1777)
	_ = os.MkdirAll("/home/sandbox", 0o755)
	if shellPath = cmp.Or(shellPath, "/bin/bash"); func() bool { _, e := os.Stat(shellPath); return e != nil }() {
		shellPath = "/bin/sh"
	}
	if seccompUnotify {
		notifFd, err := seccomp.InstallUserNotif(runtime.GOARCH)
		if err != nil {
			_ = seccomp.SendHandshakeFailure(ControlFD)
			fmt.Fprintf(os.Stderr, "melis-init: fail-closed seccomp-unotify install error: %v\n", err)
			return 70
		}
		err = seccomp.SendFD(ControlFD, notifFd)
		_ = unix.Close(notifFd)
		if err != nil {
			fmt.Fprintf(os.Stderr, "melis-init: fail-closed seccomp-unotify SendFD error: %v\n", err)
			return 71
		}
	}
	multiUID := hasMultiUIDMapping()
	dropUID := wantDropUID && multiUID
	if dropUID && os.Geteuid() == 0 {
		_ = os.Chown("/home/sandbox", 1000, 1000)
		_ = os.Chmod("/tmp", 0o1777)
	}
	if protocol.WriteFrame(ctrl, map[string]any{
		"ready":     true,
		"pid":       os.Getpid(),
		"egress":    egressActive,
		"unotify":   seccompUnotify,
		"multi_uid": multiUID,
		"drop_uid":  dropUID,
	}) != nil {
		return 3
	}
	for {
		var env protocol.Envelope
		if err := protocol.ReadFrame(ctrl, &env); err != nil {
			killAllChildren()
			if err == io.EOF {
				return 0
			}
			return 4
		}
		var reply any
		switch {
		case env.Type == protocol.MsgExec && env.Exec != nil:
			reply = handleExec(shellPath, env.Exec, egressActive, dropUID)
		case env.Type == protocol.MsgPkgInstall && env.PkgInstall != nil:
			reply = handlePkgInstall(env.PkgInstall)
		case env.Type == protocol.MsgShutdown:
			killAllChildren()
			_ = protocol.WriteFrame(ctrl, map[string]any{"ok": true})
			return 0
		default:
			continue
		}
		if protocol.WriteFrame(ctrl, reply) != nil {
			killAllChildren()
			return 5
		}
	}
}

type capBuf struct {
	mu  sync.Mutex
	buf bytes.Buffer
	cap int
}

func (c *capBuf) Write(p []byte) (int, error) {
	c.mu.Lock()
	if rem := c.cap - c.buf.Len(); rem > 0 {
		_, _ = c.buf.Write(p[:min(len(p), rem)])
	}
	c.mu.Unlock()
	return len(p), nil
}

func handleExec(shellPath string, req *protocol.ExecRequest, egressActive, dropUID bool) protocol.ExecResponse {
	start, workdir := time.Now(), cmp.Or(req.Workdir, "/workspace")
	if _, err := os.Stat(workdir); err != nil {
		workdir = "/tmp"
	}
	ctx, cancel := context.WithTimeout(context.Background(), cmp.Or(time.Duration(req.TimeoutMs)*time.Millisecond, 120*time.Second))
	defer cancel()
	cmd := exec.CommandContext(ctx, shellPath, "-c", req.Command)
	cmd.Dir, cmd.Env = workdir, buildCleanEnv(req.Env, egressActive, shellPath)
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	if dropUID && os.Geteuid() == 0 {
		cmd.SysProcAttr.Credential = &syscall.Credential{Uid: 1000, Gid: 1000}
	}
	cmd.Cancel = func() error {
		if cmd.Process != nil {
			_ = syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
			return cmd.Process.Kill()
		}
		return nil
	}
	out := &capBuf{cap: 4 << 20}
	cmd.Stdout, cmd.Stderr = out, out
	waitErr := cmd.Run()
	killAllChildren()
	timedOut, exitCode, errMsg := ctx.Err() == context.DeadlineExceeded, 0, ""
	switch ee, ok := waitErr.(*exec.ExitError); {
	case timedOut:
		exitCode = 124
	case ok:
		exitCode = ee.ExitCode()
	case waitErr != nil && cmd.Process != nil:
		exitCode = 1
	case waitErr != nil:
		exitCode, errMsg = 127, waitErr.Error()
	}
	raw, maxChars := out.buf.String(), cmp.Or(req.MaxOutputBytes, 256<<10)
	shown, truncated := raw, false
	if len(raw) > maxChars && maxChars > 200 {
		h := maxChars / 2
		shown, truncated = raw[:h]+fmt.Sprintf("\n...[%d bytes omitted]...\n", len(raw)-maxChars)+raw[len(raw)-h:], true
	}
	return protocol.ExecResponse{
		CommandID:  req.CommandID,
		ExitCode:   exitCode,
		Output:     shown,
		Truncated:  truncated,
		TimedOut:   timedOut,
		DurationNs: time.Since(start).Nanoseconds(),
		Error:      errMsg,
	}
}

func killAllChildren() {
	if entries, err := os.ReadDir("/proc"); err == nil {
		myPID := os.Getpid()
		for _, e := range entries {
			if pid, err := strconv.Atoi(e.Name()); err == nil && pid > 1 && pid != myPID {
				_ = syscall.Kill(pid, syscall.SIGKILL)
			}
		}
	}
	for {
		var ws syscall.WaitStatus
		if pid, err := syscall.Wait4(-1, &ws, syscall.WNOHANG, nil); pid <= 0 || err != nil {
			return
		}
	}
}

func hasMultiUIDMapping() bool {
	raw, _ := os.ReadFile("/proc/self/uid_map")
	for _, line := range strings.Split(string(raw), "\n") {
		if f := strings.Fields(line); len(f) == 3 {
			in, e1 := strconv.Atoi(f[0])
			n, e2 := strconv.Atoi(f[2])
			if e1 == nil && e2 == nil && in <= 1000 && in+n > 1000 {
				return true
			}
		}
	}
	return false
}

func buildCleanEnv(extra map[string]string, egressActive bool, shellPath string) []string {
	m := map[string]string{
		"PATH":                    "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
		"HOME":                    "/home/sandbox",
		"TMPDIR":                  "/tmp",
		"TERM":                    "xterm-256color",
		"LANG":                    "C.UTF-8",
		"LC_ALL":                  "C.UTF-8",
		"USER":                    "sandbox",
		"SHELL":                   cmp.Or(shellPath, "/bin/sh"),
		"PYTHONDONTWRITEBYTECODE": "1",
		"PYTHONNOUSERSITE":        "1",
		"DO_NOT_TRACK":            "1",
	}
	if egressActive {
		p := "http://" + LoopbackEgress
		m["HTTP_PROXY"], m["HTTPS_PROXY"], m["http_proxy"], m["https_proxy"], m["NO_PROXY"] = p, p, p, p, "localhost,127.0.0.1"
	}
	for k, v := range extra {
		m[k] = v
	}
	out := make([]string, 0, len(m))
	for k, v := range m {
		out = append(out, k+"="+v)
	}
	return out
}

func startLoopbackBridge(sockPath, listenAddr string) bool {
	if _, err := os.Stat(sockPath); err == nil {
		if ln, err := net.Listen("tcp", listenAddr); err == nil {
			protocol.Bridge(ln, func() (net.Conn, error) { return net.Dial("unix", sockPath) })
			return true
		}
	}
	return false
}

func handlePkgInstall(req *protocol.PkgInstallRequest) protocol.PkgInstallResponse {
	if len(req.Files) == 0 {
		return protocol.PkgInstallResponse{Output: "0 newly installed.\n"}
	}
	switch req.Manager {
	case "apk":
		return installAlpinePackages(req.Files)
	case "apt":
		return installDebianPackages(req.Files)
	default:
		return protocol.PkgInstallResponse{ExitCode: 1, Error: "unsupported package manager: " + req.Manager}
	}
}

func installAlpinePackages(files []string) protocol.PkgInstallResponse {
	// Real apk binary is preserved at /.melis-exec/apk.real (or /sbin/apk.real) when the shim is bind-mounted over /sbin/apk.
	apkBin := "/.melis-exec/apk.real"
	if _, err := os.Stat(apkBin); err != nil {
		apkBin = "/sbin/apk"
	}
	args := append([]string{"add", "--no-network", "--allow-untrusted", "--no-cache"}, files...)
	cmd := exec.Command(apkBin, args...)
	cmd.Env = []string{"PATH=/usr/sbin:/usr/bin:/sbin:/bin"}
	out, err := cmd.CombinedOutput()
	if err == nil {
		return protocol.PkgInstallResponse{Output: string(out)}
	}
	outStr, low := string(out), strings.ToLower(string(out))
	if !hasMultiUIDMapping() && isSingleUIDError(low) {
		for _, f := range files {
			// Alpine .apk files are concatenated gzip tarballs; tar extracts payload cleanly ignoring control metadata.
			exCmd := exec.Command("/bin/sh", "-c", `tar -xzf "$1" -C / --no-same-owner --exclude=.PKGINFO --exclude=.SIGN.* --exclude=.pre-* --exclude=.post-* --exclude=.trigger 2>/dev/null || true`, "_", f)
			if exOut, e := exCmd.CombinedOutput(); e != nil {
				return protocol.PkgInstallResponse{ExitCode: 100, Output: outStr, Error: fmt.Sprintf("single-UID apk extract failed on %s: %v (%s)", f, e, strings.TrimSpace(string(exOut)))}
			}
		}
		return protocol.PkgInstallResponse{Output: outStr + fmt.Sprintf("\nmelis (single-UID userns): installed %d apk package(s) into session overlay.\n", len(files))}
	}
	return protocol.PkgInstallResponse{ExitCode: 100, Output: outStr, Error: fmt.Sprintf("apk install failed: %v", err)}
}

func installDebianPackages(files []string) protocol.PkgInstallResponse {
	cmd := exec.Command("/usr/bin/dpkg", append([]string{"--install", "--force-confdef", "--force-confold"}, files...)...)
	cmd.Env = []string{"PATH=/usr/sbin:/usr/bin:/sbin:/bin", "DEBIAN_FRONTEND=noninteractive"}
	out, err := cmd.CombinedOutput()
	if err == nil {
		return protocol.PkgInstallResponse{Output: string(out)}
	}
	outStr, low := string(out), strings.ToLower(string(out))
	if hasMultiUIDMapping() || !isSingleUIDError(low) {
		return protocol.PkgInstallResponse{ExitCode: 100, Output: outStr, Error: fmt.Sprintf("dpkg install failed: %v", err)}
	}
	for _, f := range files {
		if exOut, e := exec.Command("/bin/sh", "-c", `dpkg-deb --fsys-tarfile "$1" | tar -xf - -C / --no-same-owner`, "_", f).CombinedOutput(); e != nil {
			return protocol.PkgInstallResponse{ExitCode: 100, Output: outStr, Error: fmt.Sprintf("single-UID extract failed on %s: %v (%s)", f, e, strings.TrimSpace(string(exOut)))}
		}
	}
	_ = exec.Command("/sbin/ldconfig").Run()
	return protocol.PkgInstallResponse{Output: outStr + fmt.Sprintf("\nmelis (single-UID userns): installed %d deb package(s) into session overlay.\n", len(files))}
}

func isSingleUIDError(low string) bool {
	return slices.ContainsFunc([]string{
		"invalid argument", "operation not permitted", "failed to chown",
		"unable to change ownership", "invalid user", "invalid group", "could not change ownership",
	}, func(n string) bool { return strings.Contains(low, n) })
}
