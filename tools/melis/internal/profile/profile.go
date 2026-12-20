package profile

import (
	"cmp"
	"fmt"
	"net"
	"regexp"
	"slices"
	"strings"
)

type Distro string

const (
	DistroAlpine Distro = "alpine"
	DistroDebian Distro = "debian"
)

type Backend string

const (
	BackendAuto           Backend = "auto"
	BackendAppleContainer Backend = "apple-container"
	BackendWarmOverlay    Backend = "warm-overlay"
	BackendColdBwrap      Backend = "cold-bwrap"
	BackendNsjail         Backend = "nsjail"
	BackendNone           Backend = "none"
)

type WorkspaceMode string

const (
	WorkspaceProject    WorkspaceMode = "project"
	WorkspaceProjectRO  WorkspaceMode = "project-ro"
	WorkspaceDisposable WorkspaceMode = "disposable"
)

type NetworkMode string

const (
	NetworkOff       NetworkMode = "off"
	NetworkAllowlist NetworkMode = "allowlist"
	NetworkHost      NetworkMode = "host"
)

type PkgMode string

const (
	PkgCurated   PkgMode = "curated"
	PkgAllowlist PkgMode = "allowlist"
	PkgDisabled  PkgMode = "disabled"
)

type ExtraMount struct {
	Source   string `json:"source"`
	Target   string `json:"target"`
	ReadOnly bool   `json:"readOnly"`
}

type EnvEntry struct {
	Key   string `json:"key"`
	Value string `json:"value"`
}

type Profile struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Description string `json:"description,omitempty"`

	// Runtime & base image
	Distro         Distro  `json:"distro"`
	Backend        Backend `json:"backend"`
	Image          string  `json:"image,omitempty"`
	Strict         bool    `json:"strict"`
	ReadOnlyRootfs bool    `json:"readOnlyRootfs"`
	DropUID        bool    `json:"dropUid"`

	// Workspace & artifacts
	WorkspaceMode       WorkspaceMode `json:"workspaceMode"`
	MaskProjectSecrets  bool          `json:"maskProjectSecrets"`
	Lifecycle           string        `json:"lifecycle,omitempty"` // idle-5m | idle-15m | per-turn | manual
	OutputDir           string        `json:"outputDir,omitempty"`
	MaxArtifactsTotalMB int           `json:"maxArtifactsTotalMB,omitempty"`
	MaxArtifactFileMB   int           `json:"maxArtifactFileMB,omitempty"`
	ExtraMounts         []ExtraMount  `json:"extraMounts,omitempty"`

	// Network & egressgw
	NetMode          NetworkMode `json:"netMode"`
	Domains          []string    `json:"domains,omitempty"`
	AllowedMethods   []string    `json:"allowedMethods,omitempty"`
	AllowedPorts     []int       `json:"allowedPorts,omitempty"`
	NetMaxRequests   int         `json:"netMaxRequests,omitempty"`
	NetMaxResponseMB int         `json:"netMaxResponseMB,omitempty"`
	NetGrantTTLMin   int         `json:"netGrantTTLMin,omitempty"`

	// Packages (apk / apt offline broker)
	PkgMode    PkgMode  `json:"pkgMode"`
	PkgTiming  string   `json:"pkgTiming,omitempty"` // on-demand | preinstall
	Groups     []string `json:"groups,omitempty"`
	ExtraPkgs  []string `json:"extraPkgs,omitempty"`
	DeniedPkgs []string `json:"deniedPkgs,omitempty"`
	MirrorURL  string   `json:"mirrorUrl,omitempty"`
	MaxUpperMB int      `json:"maxUpperMB,omitempty"`

	// Resource limits & security
	MemoryMB      int        `json:"memoryMB,omitempty"`
	CPUs          int        `json:"cpus,omitempty"`
	MaxPIDs       int        `json:"maxPids,omitempty"`
	TimeoutSec    int        `json:"timeoutSec,omitempty"`
	MaxFileSizeMB int        `json:"maxFileSizeMB,omitempty"`
	TmpfsMB       int        `json:"tmpfsMB,omitempty"`
	NoFile        int        `json:"nofile,omitempty"`
	MaxOutputKB   int        `json:"maxOutputKB,omitempty"`
	MaxTurns      int        `json:"maxTurns,omitempty"`
	SeccompMode   string     `json:"seccompMode,omitempty"` // unotify | static-bpf
	ExtraEnv      []EnvEntry `json:"extraEnv,omitempty"`
}

var (
	profileIDRE     = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,63}$`)
	domainPatternRE = regexp.MustCompile(`^(\*\.)?[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$`)
	pkgNameRE       = regexp.MustCompile(`^[a-z0-9][a-z0-9+._-]{0,127}$`)
	HardDeniedPkgs  = []string{
		"sudo", "doas", "openssh", "openssh-server", "systemd", "systemd-sysv",
		"docker", "docker.io", "podman", "nmap", "tcpdump", "netcat-openbsd",
		"netcat-traditional", "ncat", "socat", "strace", "gdb", "iptables",
		"nftables", "ufw", "kmod",
	}
	secretEnvSubstrings = []string{
		"API_KEY", "SECRET", "TOKEN", "PASSWORD", "CREDENTIAL",
		"OPENAI_", "ANTHROPIC_", "GOOGLE_API", "AWS_", "SERVICE_ACCOUNT",
	}
	CuratedGroups = map[Distro]map[string][]string{
		DistroAlpine: {
			"dev-core": {"git", "curl", "ca-certificates", "make", "patch", "diffutils", "unzip", "bash"},
			"text":     {"jq", "ripgrep", "fd", "tree", "gawk", "sed", "less", "file"},
			"python":   {"python3", "py3-pip", "py3-yaml", "py3-requests", "py3-matplotlib"},
			"node":     {"nodejs", "npm"},
			"pdf-ocr":  {"poppler-utils", "qpdf", "tesseract-ocr", "ghostscript"},
			"data":     {"sqlite", "py3-numpy", "py3-pandas", "py3-pillow"},
		},
		DistroDebian: {
			"dev-core": {"git", "curl", "ca-certificates", "make", "patch", "diffutils", "unzip", "xz-utils"},
			"text":     {"jq", "ripgrep", "fd-find", "tree", "gawk", "sed", "less", "file"},
			"python":   {"python3", "python3-minimal", "python3-venv", "python3-yaml", "python3-requests", "python3-matplotlib"},
			"node":     {"nodejs", "npm"},
			"pdf-ocr":  {"poppler-utils", "qpdf", "tesseract-ocr", "ghostscript", "pandoc"},
			"data":     {"sqlite3", "python3-numpy", "python3-pandas", "python3-openpyxl", "python3-pil"},
		},
	}
)

func DefaultProfiles() []Profile {
	return []Profile{
		{
			ID:                  "alpine-offline-code",
			Name:                "Alpine · Offline Code",
			Description:         "Default lean coding sandbox with zero network access.",
			Distro:              DistroAlpine,
			Backend:             BackendAuto,
			Strict:              true,
			DropUID:             true,
			WorkspaceMode:       WorkspaceProject,
			MaskProjectSecrets:  true,
			Lifecycle:           "idle-5m",
			OutputDir:           "/workspace/outputs",
			MaxArtifactsTotalMB: 50,
			MaxArtifactFileMB:   12,
			NetMode:             NetworkOff,
			AllowedMethods:      []string{"GET", "HEAD"},
			AllowedPorts:        []int{80, 443},
			NetMaxRequests:      60,
			NetMaxResponseMB:    10,
			NetGrantTTLMin:      15,
			PkgMode:             PkgCurated,
			PkgTiming:           "on-demand",
			Groups:              []string{"dev-core", "text", "node"},
			MaxUpperMB:          512,
			MemoryMB:            2048,
			CPUs:                2,
			MaxPIDs:             128,
			TimeoutSec:          120,
			MaxFileSizeMB:       256,
			TmpfsMB:             256,
			NoFile:              1024,
			MaxOutputKB:         256,
			MaxTurns:            32,
			SeccompMode:         "unotify",
		},
		{
			ID:                  "debian-disposable-data",
			Name:                "Debian · Disposable Data",
			Description:         "Isolated throwaway Debian container for CSV/PDF/chart jobs.",
			Distro:              DistroDebian,
			Backend:             BackendAuto,
			Strict:              true,
			DropUID:             true,
			WorkspaceMode:       WorkspaceDisposable,
			MaskProjectSecrets:  true,
			Lifecycle:           "idle-5m",
			OutputDir:           "/workspace/outputs",
			MaxArtifactsTotalMB: 50,
			MaxArtifactFileMB:   16,
			NetMode:             NetworkOff,
			AllowedMethods:      []string{"GET", "HEAD"},
			AllowedPorts:        []int{443},
			NetMaxRequests:      60,
			NetMaxResponseMB:    10,
			NetGrantTTLMin:      15,
			PkgMode:             PkgCurated,
			PkgTiming:           "on-demand",
			Groups:              []string{"dev-core", "text", "python", "data", "pdf-ocr"},
			MaxUpperMB:          768,
			MemoryMB:            4096,
			CPUs:                4,
			MaxPIDs:             256,
			TimeoutSec:          180,
			MaxFileSizeMB:       512,
			TmpfsMB:             512,
			NoFile:              1024,
			MaxOutputKB:         256,
			MaxTurns:            32,
			SeccompMode:         "unotify",
		},
		{
			ID:                  "alpine-allowlist-fetch",
			Name:                "Alpine · Allowlist Fetch",
			Description:         "Disposable sandbox with strict domain-allowlist egress proxy.",
			Distro:              DistroAlpine,
			Backend:             BackendAuto,
			Strict:              true,
			ReadOnlyRootfs:      true,
			DropUID:             true,
			WorkspaceMode:       WorkspaceDisposable,
			MaskProjectSecrets:  true,
			Lifecycle:           "per-turn",
			OutputDir:           "/workspace/outputs",
			MaxArtifactsTotalMB: 25,
			MaxArtifactFileMB:   10,
			NetMode:             NetworkAllowlist,
			Domains:             []string{"api.github.com", "registry.npmjs.org", "*.pypi.org"},
			AllowedMethods:      []string{"GET", "HEAD"},
			AllowedPorts:        []int{443},
			NetMaxRequests:      40,
			NetMaxResponseMB:    5,
			NetGrantTTLMin:      10,
			PkgMode:             PkgDisabled,
			PkgTiming:           "on-demand",
			MaxUpperMB:          256,
			MemoryMB:            1024,
			CPUs:                2,
			MaxPIDs:             64,
			TimeoutSec:          90,
			MaxFileSizeMB:       128,
			TmpfsMB:             128,
			NoFile:              512,
			MaxOutputKB:         128,
			MaxTurns:            24,
			SeccompMode:         "unotify",
		},
	}
}

func (p Profile) Normalized() Profile {
	out := p
	out.ID = strings.ToLower(strings.TrimSpace(out.ID))
	out.Name = cmp.Or(strings.TrimSpace(out.Name), out.ID)
	out.Distro = cmp.Or(out.Distro, DistroAlpine)
	out.Backend = cmp.Or(out.Backend, BackendAuto)
	out.WorkspaceMode = cmp.Or(out.WorkspaceMode, WorkspaceProject)
	out.NetMode = cmp.Or(out.NetMode, NetworkOff)
	out.PkgMode = cmp.Or(out.PkgMode, PkgCurated)
	out.PkgTiming = cmp.Or(out.PkgTiming, "on-demand")
	out.Lifecycle = cmp.Or(out.Lifecycle, "idle-5m")
	out.OutputDir = cmp.Or(strings.TrimSpace(out.OutputDir), "/workspace/outputs")
	out.MaxArtifactsTotalMB = cmp.Or(out.MaxArtifactsTotalMB, 50)
	out.MaxArtifactFileMB = cmp.Or(out.MaxArtifactFileMB, 12)
	out.NetMaxRequests = cmp.Or(out.NetMaxRequests, 60)
	out.NetMaxResponseMB = cmp.Or(out.NetMaxResponseMB, 10)
	out.NetGrantTTLMin = cmp.Or(out.NetGrantTTLMin, 15)
	if len(out.AllowedPorts) == 0 {
		out.AllowedPorts = []int{80, 443}
	}
	if len(out.AllowedMethods) == 0 {
		out.AllowedMethods = []string{"GET", "HEAD"}
	}
	out.MaxUpperMB = cmp.Or(out.MaxUpperMB, 512)
	out.MemoryMB = cmp.Or(out.MemoryMB, 2048)
	out.CPUs = cmp.Or(out.CPUs, 2)
	out.MaxPIDs = cmp.Or(out.MaxPIDs, 128)
	out.TimeoutSec = cmp.Or(out.TimeoutSec, 120)
	out.MaxFileSizeMB = cmp.Or(out.MaxFileSizeMB, 256)
	out.TmpfsMB = cmp.Or(out.TmpfsMB, 256)
	out.NoFile = cmp.Or(out.NoFile, 1024)
	out.MaxOutputKB = cmp.Or(out.MaxOutputKB, 256)
	out.MaxTurns = cmp.Or(out.MaxTurns, 32)
	out.SeccompMode = cmp.Or(out.SeccompMode, "unotify")
	return out
}

func (p Profile) Validate() error {
	p = p.Normalized()
	if p.ID != "" && !profileIDRE.MatchString(p.ID) {
		return fmt.Errorf("invalid profile id %q", p.ID)
	}
	if p.Distro != DistroAlpine && p.Distro != DistroDebian {
		return fmt.Errorf("unsupported distro %q", p.Distro)
	}
	switch p.WorkspaceMode {
	case WorkspaceProject, WorkspaceProjectRO, WorkspaceDisposable:
	default:
		return fmt.Errorf("unsupported workspaceMode %q", p.WorkspaceMode)
	}
	switch p.NetMode {
	case NetworkOff, NetworkAllowlist, NetworkHost:
	default:
		return fmt.Errorf("unsupported netMode %q", p.NetMode)
	}
	for _, d := range p.Domains {
		if _, err := ValidateDomainPattern(d); err != nil {
			return err
		}
	}
	for _, pkg := range p.ExtraPkgs {
		norm := strings.ToLower(strings.TrimSpace(pkg))
		if !pkgNameRE.MatchString(norm) {
			return fmt.Errorf("invalid package name %q", pkg)
		}
		if slices.Contains(HardDeniedPkgs, norm) {
			return fmt.Errorf("package %q is blocked by sandbox security policy", norm)
		}
	}
	for _, e := range p.ExtraEnv {
		if !IsSafeSandboxEnvKey(e.Key) {
			return fmt.Errorf("env key %q is blocked by sandbox secret policy", e.Key)
		}
	}
	for _, m := range p.ExtraMounts {
		if strings.TrimSpace(m.Source) == "" || !strings.HasPrefix(strings.TrimSpace(m.Target), "/") {
			return fmt.Errorf("invalid extra mount %+v", m)
		}
	}
	return nil
}

func (p Profile) DefaultOCIImage() string {
	if s := strings.TrimSpace(p.Image); s != "" {
		return s
	}
	if p.Distro == DistroDebian {
		return "debian:bookworm-slim"
	}
	return "alpine:3.21"
}

func (p Profile) ResolvedAllowedPackages() []string {
	if p.PkgMode == PkgDisabled {
		return nil
	}
	deny := map[string]bool{}
	for _, d := range HardDeniedPkgs {
		deny[d] = true
	}
	for _, d := range p.DeniedPkgs {
		deny[strings.ToLower(strings.TrimSpace(d))] = true
	}
	seen := map[string]bool{}
	if p.PkgMode == PkgCurated {
		groupMap := CuratedGroups[p.Distro]
		for _, g := range p.Groups {
			for _, pkg := range groupMap[g] {
				if !deny[pkg] {
					seen[pkg] = true
				}
			}
		}
	}
	for _, pkg := range p.ExtraPkgs {
		n := strings.ToLower(strings.TrimSpace(pkg))
		if n != "" && !deny[n] {
			seen[n] = true
		}
	}
	out := make([]string, 0, len(seen))
	for k := range seen {
		out = append(out, k)
	}
	slices.Sort(out)
	return out
}

func ValidateDomainPattern(raw string) (string, error) {
	d := strings.TrimSuffix(strings.ToLower(strings.TrimSpace(raw)), ".")
	bare := strings.TrimPrefix(d, "*.")
	if d == "" || d == "*" || d == "*.*" || net.ParseIP(bare) != nil ||
		bare == "localhost" || strings.HasSuffix(bare, ".localhost") ||
		strings.HasSuffix(bare, ".local") || strings.HasSuffix(bare, ".internal") ||
		!domainPatternRE.MatchString(d) {
		return "", fmt.Errorf("forbidden or invalid domain pattern %q", raw)
	}
	return d, nil
}

func IsSafeSandboxEnvKey(k string) bool {
	ku := strings.ToUpper(strings.TrimSpace(k))
	if ku == "" {
		return false
	}
	for _, bad := range secretEnvSubstrings {
		if strings.Contains(ku, bad) {
			return false
		}
	}
	return true
}
