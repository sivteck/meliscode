//go:build linux

package sandbox

import (
	"os"
	"os/exec"
	"os/user"
	"strconv"
	"strings"
	"syscall"

	"golang.org/x/sys/unix"
)

func detectMultiUID() bool {
	if os.Getenv("MELIS_DISABLE_MULTIUID") == "1" {
		return false
	}
	for _, bin := range []string{"unshare", "newuidmap", "newgidmap"} {
		if _, err := exec.LookPath(bin); err != nil {
			return false
		}
	}
	if out, err := exec.Command("unshare", "--help").CombinedOutput(); err != nil || !strings.Contains(string(out), "--map-users") {
		return false
	}
	u, err := user.Current()
	if err != nil {
		return false
	}
	hasSubID := func(path, id string) bool {
		raw, _ := os.ReadFile(path)
		for _, line := range strings.Split(string(raw), "\n") {
			if p := strings.Split(strings.TrimSpace(line), ":"); len(p) == 3 && (p[0] == u.Username || p[0] == id) {
				if n, err := strconv.Atoi(p[2]); err == nil && n >= 1001 {
					return true
				}
			}
		}
		return false
	}
	return hasSubID("/etc/subuid", u.Uid) && hasSubID("/etc/subgid", u.Gid)
}

func multiUIDWrapArgs(bwrapBin string, bwrapArgs []string) (string, []string, error) {
	unshareBin, err := exec.LookPath("unshare")
	if err != nil {
		return "", nil, err
	}
	return unshareBin, append([]string{"--user", "--map-root-user", "--map-users=auto", "--map-groups=auto", "--", bwrapBin}, bwrapArgs...), nil
}

func createSocketPair() (*os.File, *os.File, error) {
	fds, err := unix.Socketpair(unix.AF_UNIX, unix.SOCK_STREAM, 0)
	if err != nil {
		return nil, nil, err
	}
	unix.CloseOnExec(fds[0])
	return os.NewFile(uintptr(fds[0]), "host-sock"), os.NewFile(uintptr(fds[1]), "child-sock"), nil
}

func attachCgroupFD(cmd *exec.Cmd, fd int) {
	if fd >= 0 {
		cmd.SysProcAttr = &syscall.SysProcAttr{UseCgroupFD: true, CgroupFD: fd}
	}
}

func buildSeccompBPFPipe(bpfBytes []byte) (*os.File, error) {
	r, w, err := os.Pipe()
	if err != nil {
		return nil, err
	}
	if _, err := w.Write(bpfBytes); err != nil || w.Close() != nil {
		closeAllFiles(r, w)
		return nil, err
	}
	return r, nil
}
