package sandbox

import (
	"os/exec"
	"runtime"
	"strings"

	"github.com/sivteck/meliscode/tools/melis/internal/profile"
	"github.com/sivteck/meliscode/tools/melis/internal/rootfs"
	"github.com/sivteck/meliscode/tools/melis/internal/sandbox/cgroup"
)

type Capabilities struct {
	OS                    string                  `json:"os"`
	Arch                  string                  `json:"arch"`
	RecommendedBackend    profile.Backend         `json:"recommendedBackend"`
	AvailableBackends     []profile.Backend       `json:"availableBackends"`
	AppleContainer        bool                    `json:"appleContainer"`
	AppleContainerVersion string                  `json:"appleContainerVersion,omitempty"`
	Bwrap                 bool                    `json:"bwrap"`
	Nsjail                bool                    `json:"nsjail"`
	CgroupV2              bool                    `json:"cgroupV2"`
	MultiUID              bool                    `json:"multiUid"`
	RootfsReady           map[profile.Distro]bool `json:"rootfsReady"`
	Notes                 []string                `json:"notes,omitempty"`
}

func DetectCapabilities(dataDir string) Capabilities {
	caps := Capabilities{
		OS:   runtime.GOOS,
		Arch: runtime.GOARCH,
		RootfsReady: map[profile.Distro]bool{
			profile.DistroAlpine: rootfs.Ready(rootfs.Dir(dataDir, profile.DistroAlpine, runtime.GOARCH)),
			profile.DistroDebian: rootfs.Ready(rootfs.Dir(dataDir, profile.DistroDebian, runtime.GOARCH)),
		},
	}

	switch runtime.GOOS {
	case "darwin":
		if path, err := exec.LookPath("container"); err == nil && path != "" {
			caps.AppleContainer = true
			if out, err := exec.Command(path, "--version").CombinedOutput(); err == nil {
				caps.AppleContainerVersion = strings.TrimSpace(string(out))
			}
			caps.AvailableBackends = append(caps.AvailableBackends, profile.BackendAppleContainer)
			caps.RecommendedBackend = profile.BackendAppleContainer
		} else {
			caps.RecommendedBackend = profile.BackendAppleContainer
			caps.Notes = append(caps.Notes, "Install Apple 'container' CLI (macOS 26/27+ Virtualization.framework micro-VMs) for strict macOS sandboxing.")
		}

	case "linux":
		if _, err := exec.LookPath("bwrap"); err == nil {
			caps.Bwrap = true
			caps.AvailableBackends = append(caps.AvailableBackends, profile.BackendWarmOverlay, profile.BackendColdBwrap)
		}
		if _, err := exec.LookPath("nsjail"); err == nil {
			caps.Nsjail = true
			caps.AvailableBackends = append(caps.AvailableBackends, profile.BackendNsjail)
		}
		caps.CgroupV2 = cgroup.DelegatedParent() != ""
		caps.MultiUID = detectMultiUID()

		if caps.Bwrap && (caps.RootfsReady[profile.DistroAlpine] || caps.RootfsReady[profile.DistroDebian]) {
			caps.RecommendedBackend = profile.BackendWarmOverlay
		} else if caps.Bwrap {
			caps.RecommendedBackend = profile.BackendColdBwrap
			caps.Notes = append(caps.Notes, "Run 'melis rootfs ensure --distro alpine' (or debian) to enable warm OverlayFS sessions with apk/apt broker.")
		} else if caps.Nsjail {
			caps.RecommendedBackend = profile.BackendNsjail
		} else {
			caps.Notes = append(caps.Notes, "Install bubblewrap (bwrap) or nsjail for Linux sandboxing.")
		}
	}

	return caps
}
