package pkgbroker

import (
	"fmt"
	"net"
	"os"
	"strings"

	"github.com/sivteck/meliscode/tools/melis/internal/protocol"
)

func RunApkShim(args []string) int {
	return runPkgShim("apk", args)
}

func RunAptShim(args []string) int {
	return runPkgShim("apt", args)
}

func RunSudoShim(args []string) int {
	if len(args) > 0 {
		switch args[0] {
		case "apk":
			return RunApkShim(args[1:])
		case "apt", "apt-get":
			return RunAptShim(args[1:])
		}
	}
	fmt.Fprintln(os.Stderr, "melis-sandbox: sudo is disabled inside sandbox (only `apk add` / `apt-get install` via package broker are allowed).")
	return 1
}

func runPkgShim(manager string, args []string) int {
	action := ""
	var pkgArgs []string
	for _, a := range args {
		if action == "" && !strings.HasPrefix(a, "-") {
			action = a
			continue
		}
		pkgArgs = append(pkgArgs, a)
	}
	if action == "" {
		fmt.Fprintf(os.Stderr, "melis-sandbox (%s): missing action\n", manager)
		return 1
	}
	conn, err := net.Dial("unix", SandboxPkgSock)
	if err != nil {
		fmt.Fprintf(os.Stderr, "melis-sandbox (%s): package broker unavailable (%v)\n", manager, err)
		return 1
	}
	defer conn.Close()
	if err := protocol.WriteFrame(conn, protocol.PkgShimRequest{
		Manager: manager,
		Action:  action,
		Args:    pkgArgs,
	}); err != nil {
		fmt.Fprintf(os.Stderr, "melis-sandbox (%s): write error: %v\n", manager, err)
		return 1
	}
	var resp protocol.PkgShimResponse
	if err := protocol.ReadFrame(conn, &resp); err != nil {
		fmt.Fprintf(os.Stderr, "melis-sandbox (%s): read error: %v\n", manager, err)
		return 1
	}
	if resp.Stdout != "" {
		fmt.Fprint(os.Stdout, resp.Stdout)
	}
	if resp.Stderr != "" {
		fmt.Fprint(os.Stderr, resp.Stderr)
	}
	return resp.ExitCode
}
