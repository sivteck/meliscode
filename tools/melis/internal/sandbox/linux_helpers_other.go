//go:build !linux

package sandbox

import (
	"errors"
	"os"
	"os/exec"
)

func detectMultiUID() bool { return false }

func multiUIDWrapArgs(string, []string) (string, []string, error) {
	return "", nil, errors.New("multi-UID unshare unsupported on this platform")
}

func createSocketPair() (*os.File, *os.File, error) {
	return nil, nil, errors.New("unix socketpair unsupported on this platform")
}

func attachCgroupFD(*exec.Cmd, int) {}

func buildSeccompBPFPipe([]byte) (*os.File, error) {
	return nil, errors.New("seccomp BPF unsupported on this platform")
}
