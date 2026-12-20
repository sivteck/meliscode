package rootfs

import (
	"bytes"
	"cmp"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"github.com/sivteck/meliscode/tools/melis/internal/overlay"
	"github.com/sivteck/meliscode/tools/melis/internal/profile"
)

var httpClient = &http.Client{Timeout: 5 * time.Minute}

func StoreDir() string {
	if v := strings.TrimSpace(os.Getenv("MELIS_DATA_DIR")); v != "" {
		return v
	}
	if home, err := os.UserHomeDir(); err == nil {
		return filepath.Join(home, ".meliscode", "melis")
	}
	return "/var/lib/melis"
}

func Dir(baseStoreDir string, distro profile.Distro, arch string) string {
	tag := "alpine-3.21"
	if distro == profile.DistroDebian {
		tag = "debian-bookworm"
	}
	return filepath.Join(cmp.Or(strings.TrimSpace(baseStoreDir), StoreDir()), "rootfs", tag+"-"+arch)
}

func Ready(dir string) bool {
	_, err := os.Stat(filepath.Join(strings.TrimSpace(dir), ".melis-ready"))
	return strings.TrimSpace(dir) != "" && err == nil
}

func Ensure(baseStoreDir string, distro profile.Distro, arch string, force bool, logf func(string, ...any)) (string, error) {
	if arch != "amd64" && arch != "arm64" {
		return "", fmt.Errorf("unsupported rootfs arch: %q", arch)
	}
	repo, tag := "library/alpine", "3.21"
	if distro == profile.DistroDebian {
		repo, tag = "library/debian", "bookworm-slim"
	} else if distro != profile.DistroAlpine {
		return "", fmt.Errorf("unsupported distro: %q", distro)
	}
	dir := Dir(baseStoreDir, distro, arch)
	if !force && Ready(dir) {
		return dir, nil
	}
	if logf == nil {
		logf = func(string, ...any) {}
	}
	tmpDir := dir + ".tmp"
	_ = overlay.RemoveAll(tmpDir)
	if err := os.MkdirAll(tmpDir, 0o755); err != nil {
		return "", err
	}
	defer func() {
		if tmpDir != "" {
			_ = overlay.RemoveAll(tmpDir)
		}
	}()

	logf("pulling official %s:%s (%s) via OCI registry...", repo, tag, arch)
	if err := pullOCIRootfs(repo, tag, arch, tmpDir, logf); err != nil {
		return "", err
	}
	for _, sub := range []string{"usr/sbin", "usr/bin", "sbin", "proc", "dev", "tmp", "workspace", "melis", "home/sandbox", "run/melis-exec/pkg-stage", ".melis-exec"} {
		if err := os.MkdirAll(filepath.Join(tmpDir, sub), 0o755); err != nil {
			return "", err
		}
	}
	meta := fmt.Sprintf("distro=%s\nimage=%s:%s\narch=%s\ncreated=%s\n", distro, repo, tag, arch, time.Now().UTC().Format(time.RFC3339))
	if err := os.WriteFile(filepath.Join(tmpDir, ".melis-ready"), []byte(meta), 0o644); err != nil {
		return "", err
	}
	if distro == profile.DistroDebian {
		_ = os.WriteFile(filepath.Join(tmpDir, "usr/sbin/policy-rc.d"), []byte("#!/bin/sh\nexit 101\n"), 0o755)
		for _, rel := range []string{"usr/bin/apt", "usr/bin/apt-get", "usr/bin/sudo"} {
			if dst := filepath.Join(tmpDir, rel); func() bool { _, e := os.Lstat(dst); return e != nil }() {
				_ = os.WriteFile(dst, []byte("#!/bin/sh\nexit 1\n"), 0o755)
			}
		}
	} else {
		for _, rel := range []string{"sbin/apk", "usr/bin/sudo"} {
			if dst := filepath.Join(tmpDir, rel); func() bool { _, e := os.Lstat(dst); return e != nil }() {
				_ = os.WriteFile(dst, []byte("#!/bin/sh\nexit 1\n"), 0o755)
			}
		}
	}
	_ = overlay.RemoveAll(dir)
	if err := cmp.Or(os.MkdirAll(filepath.Dir(dir), 0o755), os.Rename(tmpDir, dir)); err != nil {
		return "", err
	}
	tmpDir = ""
	return dir, nil
}

func pullOCIRootfs(repo, tag, arch, dstDir string, logf func(string, ...any)) error {
	get := func(u, tok, acc string, dst any) (*http.Response, error) {
		req, _ := http.NewRequest(http.MethodGet, u, nil)
		if tok != "" {
			req.Header.Set("Authorization", "Bearer "+tok)
		}
		if acc != "" {
			req.Header.Set("Accept", acc)
		}
		resp, err := httpClient.Do(req)
		if err != nil || resp.StatusCode != http.StatusOK {
			if resp != nil {
				resp.Body.Close()
				return nil, fmt.Errorf("HTTP %d", resp.StatusCode)
			}
			return nil, err
		}
		if dst != nil {
			defer resp.Body.Close()
			return nil, json.NewDecoder(io.LimitReader(resp.Body, 4<<20)).Decode(dst)
		}
		return resp, nil
	}
	var tok struct{ Token string }
	if _, err := get(fmt.Sprintf("https://auth.docker.io/token?service=registry.docker.io&scope=repository:%s:pull", repo), "", "", &tok); err != nil {
		return fmt.Errorf("registry auth: %w", err)
	}
	type manifest struct {
		Manifests []struct {
			Digest   string
			Platform struct{ Architecture, OS string }
		}
		Layers []struct {
			Digest string
			Size   int64
		}
	}
	const acc = "application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json, application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json"
	var ml manifest
	if _, err := get(fmt.Sprintf("https://registry-1.docker.io/v2/%s/manifests/%s", repo, tag), tok.Token, acc, &ml); err != nil {
		return fmt.Errorf("resolve manifest: %w", err)
	}
	if len(ml.Manifests) > 0 {
		ref := ""
		for _, m := range ml.Manifests {
			if m.Platform.OS == "linux" && m.Platform.Architecture == arch {
				ref = m.Digest
			}
		}
		ml = manifest{}
		if ref == "" {
			return fmt.Errorf("no linux/%s manifest for %s:%s", arch, repo, tag)
		}
		if _, err := get(fmt.Sprintf("https://registry-1.docker.io/v2/%s/manifests/%s", repo, ref), tok.Token, acc, &ml); err != nil {
			return fmt.Errorf("fetch layers: %w", err)
		}
	}
	for i, layer := range ml.Layers {
		want, ok := strings.CutPrefix(layer.Digest, "sha256:")
		if !ok {
			return fmt.Errorf("unsupported digest %q", layer.Digest)
		}
		logf("  layer %d/%d (%s, %.1f MB)...", i+1, len(ml.Layers), layer.Digest[:min(len(layer.Digest), 19)], float64(layer.Size)/(1<<20))
		resp, err := get(fmt.Sprintf("https://registry-1.docker.io/v2/%s/blobs/%s", repo, layer.Digest), tok.Token, "", nil)
		if err != nil {
			return err
		}
		h, errBuf := sha256.New(), bytes.Buffer{}
		tee := io.TeeReader(resp.Body, h)
		cmd := exec.Command("tar", "-xzf", "-", "-C", dstDir, "--no-same-owner", "--no-same-permissions", "--exclude=dev/*")
		cmd.Stdin, cmd.Stderr = tee, &errBuf
		runErr := cmd.Run()
		_, _ = io.Copy(io.Discard, tee)
		resp.Body.Close()
		if runErr != nil {
			return fmt.Errorf("extract layer %s: %w (%s)", layer.Digest, runErr, strings.TrimSpace(errBuf.String()))
		}
		if got := hex.EncodeToString(h.Sum(nil)); got != want {
			return fmt.Errorf("sha256 mismatch: got %s want %s", got, want)
		}
	}
	return nil
}
