//go:build !linux

package initd

import (
	"fmt"
	"os"
)

const (
	ControlFD, PkgControlFD = 3, 4
	EgressSockPath          = "/run/melis-exec/egress.sock"
	LoopbackEgress          = "127.0.0.1:18080"
)

func Run(string, int, int, bool, bool) int {
	fmt.Fprintln(os.Stderr, "melis __init__ is only supported on Linux")
	return 1
}
