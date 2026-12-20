package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"os/signal"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"

	"github.com/sivteck/meliscode/tools/melis/internal/harness"
	"github.com/sivteck/meliscode/tools/melis/internal/llm"
	"github.com/sivteck/meliscode/tools/melis/internal/pkgbroker"
	"github.com/sivteck/meliscode/tools/melis/internal/profile"
	"github.com/sivteck/meliscode/tools/melis/internal/rootfs"
	"github.com/sivteck/meliscode/tools/melis/internal/rpc"
	"github.com/sivteck/meliscode/tools/melis/internal/sandbox"
	"github.com/sivteck/meliscode/tools/melis/internal/sandbox/initd"
)

var Version = "0.1.0-dev"

func main() {
	// Multi-call package manager shims when bind-mounted inside a Linux sandbox.
	switch filepath.Base(os.Args[0]) {
	case "apk":
		os.Exit(pkgbroker.RunApkShim(os.Args[1:]))
	case "apt", "apt-get":
		os.Exit(pkgbroker.RunAptShim(os.Args[1:]))
	case "sudo":
		os.Exit(pkgbroker.RunSudoShim(os.Args[1:]))
	}

	if len(os.Args) < 2 {
		printUsage()
		os.Exit(2)
	}

	switch os.Args[1] {
	case "__init__":
		os.Exit(runInit(os.Args[2:]))
	case "version", "--version", "-v":
		fmt.Printf("melis %s (%s/%s)\n", Version, runtime.GOOS, runtime.GOARCH)
	case "capabilities":
		runCapabilities(os.Args[2:])
	case "profiles":
		runProfiles(os.Args[2:])
	case "models":
		runModels(os.Args[2:])
	case "rootfs":
		runRootfs(os.Args[2:])
	case "rpc":
		runRPC(os.Args[2:])
	case "run":
		runOneShot(os.Args[2:])
	default:
		fmt.Fprintf(os.Stderr, "melis: unknown subcommand %q\n", os.Args[1])
		printUsage()
		os.Exit(2)
	}
}

func printUsage() {
	fmt.Fprintf(os.Stderr, `melis %s — lean sandboxed coding agent harness

Usage:
  melis rpc [--data-dir DIR]                      Start stdio JSON-RPC server (used by MelisCode)
  melis capabilities [--data-dir DIR]             Print host sandbox capabilities as JSON
  melis profiles                                  Print built-in sandbox profiles & package groups as JSON
  melis rootfs ensure --distro alpine|debian      Pull & verify OCI base rootfs (Linux warm-overlay)
  melis run --prompt "..." [flags]                Run a single interactive/headless prompt
  melis version                                   Print version
`, Version)
}

func runInit(args []string) int {
	fs := flag.NewFlagSet("__init__", flag.ExitOnError)
	shell := fs.String("shell", "/bin/sh", "shell path")
	maxFsize := fs.Int("max-fsize-mb", 256, "max file size MB")
	nofile := fs.Int("nofile", 1024, "RLIMIT_NOFILE")
	unotify := fs.Bool("seccomp-unotify", false, "enable seccomp-unotify")
	dropUID := fs.Bool("drop-uid", true, "drop to UID 1000 when multi-UID userns is available")
	_ = fs.Parse(args)
	return initd.Run(*shell, *maxFsize, *nofile, *unotify, *dropUID)
}

func runCapabilities(args []string) {
	fs := flag.NewFlagSet("capabilities", flag.ExitOnError)
	dataDir := fs.String("data-dir", "", "melis data directory")
	_ = fs.Parse(args)
	enc := json.NewEncoder(os.Stdout)
	enc.SetIndent("", "  ")
	_ = enc.Encode(sandbox.DetectCapabilities(*dataDir))
}

func runProfiles(args []string) {
	enc := json.NewEncoder(os.Stdout)
	enc.SetIndent("", "  ")
	_ = enc.Encode(map[string]any{
		"profiles": profile.DefaultProfiles(),
		"groups":   profile.CuratedGroups,
	})
}

func runModels(args []string) {
	fs := flag.NewFlagSet("models", flag.ExitOnError)
	dataDir := fs.String("data-dir", "", "melis data directory")
	modelsFile := fs.String("models-file", "", "path to Pi-compatible models.json")
	discover := fs.Bool("discover", false, "query /v1/models on enabled providers")
	_ = fs.Parse(args)

	path := llm.DefaultModelsFilePath(cmpOr(*dataDir, rootfs.StoreDir()), *modelsFile)
	mf, err := llm.LoadModelsFile(path)
	if err != nil {
		fmt.Fprintf(os.Stderr, "error: %v\n", err)
		os.Exit(1)
	}
	catalog, authCount := llm.BuildCatalog(context.Background(), mf.Providers, *discover, nil)
	enc := json.NewEncoder(os.Stdout)
	enc.SetIndent("", "  ")
	_ = enc.Encode(map[string]any{
		"path":                   path,
		"providerCount":          len(mf.Providers),
		"authenticatedProviders": authCount,
		"models":                 catalog,
	})
}

func cmpOr(a, b string) string {
	if strings.TrimSpace(a) != "" {
		return a
	}
	return b
}

func runRootfs(args []string) {
	if len(args) == 0 || args[0] != "ensure" {
		fmt.Fprintln(os.Stderr, "usage: melis rootfs ensure --distro alpine|debian [--force] [--data-dir DIR]")
		os.Exit(2)
	}
	fs := flag.NewFlagSet("rootfs ensure", flag.ExitOnError)
	distro := fs.String("distro", "alpine", "alpine or debian")
	force := fs.Bool("force", false, "re-pull even if ready")
	dataDir := fs.String("data-dir", "", "melis data directory")
	_ = fs.Parse(args[1:])

	dir, err := rootfs.Ensure(*dataDir, profile.Distro(*distro), runtime.GOARCH, *force, func(format string, a ...any) {
		fmt.Fprintf(os.Stderr, "[melis rootfs] "+format+"\n", a...)
	})
	if err != nil {
		fmt.Fprintf(os.Stderr, "error: %v\n", err)
		os.Exit(1)
	}
	fmt.Println(dir)
}

func runRPC(args []string) {
	fs := flag.NewFlagSet("rpc", flag.ExitOnError)
	dataDir := fs.String("data-dir", "", "melis data directory")
	_ = fs.Parse(args)

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	srv := rpc.NewServer(Version, *dataDir, os.Stdin, os.Stdout)
	if err := srv.Serve(ctx); err != nil && err != context.Canceled {
		fmt.Fprintf(os.Stderr, "melis rpc error: %v\n", err)
		os.Exit(1)
	}
}

func runOneShot(args []string) {
	fs := flag.NewFlagSet("run", flag.ExitOnError)
	prompt := fs.String("prompt", "", "prompt to execute")
	projectDir := fs.String("project", "", "project directory")
	profileID := fs.String("profile", "alpine-offline-code", "built-in profile ID")
	baseURL := fs.String("base-url", os.Getenv("OPENAI_BASE_URL"), "OpenAI-compatible base URL")
	apiKey := fs.String("api-key", os.Getenv("OPENAI_API_KEY"), "OpenAI-compatible API key")
	model := fs.String("model", "gpt-4.1-mini", "model ID")
	dataDir := fs.String("data-dir", "", "melis data directory")
	artifactDir := fs.String("artifacts", "", "destination dir for collected artifacts")
	allowUnsandboxed := fs.Bool("allow-unsandboxed", false, "allow unsandboxed fallback when no sandbox backend is available")
	_ = fs.Parse(args)

	if strings.TrimSpace(*prompt) == "" {
		fmt.Fprintln(os.Stderr, "melis run requires --prompt")
		os.Exit(2)
	}

	prof := profile.DefaultProfiles()[0]
	for _, d := range profile.DefaultProfiles() {
		if d.ID == *profileID {
			prof = d
			break
		}
	}
	if *allowUnsandboxed {
		prof.Strict = false
	}

	wd := *projectDir
	if wd == "" && prof.WorkspaceMode != profile.WorkspaceDisposable {
		wd, _ = os.Getwd()
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	sess, err := sandbox.StartSession(sandbox.SessionConfig{
		DataDir:    *dataDir,
		ProjectDir: wd,
		Profile:    prof,
	})
	if err != nil {
		fmt.Fprintf(os.Stderr, "sandbox error: %v\n", err)
		os.Exit(1)
	}
	defer sess.Destroy()

	client := llm.NewOpenAIClient(*baseURL, *apiKey, nil)
	agent := harness.NewAgent(harness.Config{
		Model:           *model,
		Profile:         prof,
		ArtifactDestDir: *artifactDir,
	}, client, sess)

	res, err := agent.RunTurn(ctx, "cli-1", *prompt, func(ev harness.Event) {
		switch ev.Kind {
		case harness.EventTextDelta:
			fmt.Print(ev.Delta)
		case harness.EventToolStarted:
			fmt.Fprintf(os.Stderr, "\n[bash] %s\n", ev.Command)
		case harness.EventToolFinished:
			fmt.Fprintf(os.Stderr, "[exit=%d %dms]\n", ev.ExitCode, ev.DurationMs)
		case harness.EventArtifactsCollected:
			fmt.Fprintf(os.Stderr, "[collected %d artifact(s)]\n", len(ev.Artifacts))
		}
	})
	if err != nil {
		fmt.Fprintf(os.Stderr, "\nerror: %v\n", err)
		os.Exit(1)
	}
	fmt.Println()
	if len(res.Artifacts) > 0 {
		for _, a := range res.Artifacts {
			fmt.Fprintf(os.Stderr, "  artifact: %s (%d bytes) -> %s\n", a.RelPath, a.SizeBytes, a.HostPath)
		}
	}
}
