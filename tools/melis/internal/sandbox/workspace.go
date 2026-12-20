package sandbox

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"io/fs"
	"mime"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"github.com/sivteck/meliscode/tools/melis/internal/profile"
)

// CollectedArtifact describes one file safely copied out of a sandbox output directory.
type CollectedArtifact struct {
	RelPath   string `json:"relPath"`
	HostPath  string `json:"hostPath"`
	SizeBytes int64  `json:"sizeBytes"`
	SHA256    string `json:"sha256"`
	MimeType  string `json:"mimeType,omitempty"`
}

// WorkspaceLayout holds resolved host paths mounted into a sandbox session.
type WorkspaceLayout struct {
	Mode          profile.WorkspaceMode
	HostWorkDir   string // Mounted at /workspace (project dir or disposable temp root)
	WorkReadOnly  bool
	HostOutputDir string // For project-ro or disposable: mounted at /outputs (or /workspace/outputs)
	HostMelisDir  string // Mounted at /melis (holds transcript.json outside /workspace)
	MaskedFiles   []string
	DisposableDir string // Non-empty when owned by the session and deleted on Destroy
}

// PrepareWorkspace creates the /melis dir and, for disposable/project-ro modes,
// sets up the ephemeral workspace, stages inputs, and prepares the output dir.
func PrepareWorkspace(prof profile.Profile, sessionDir, projectDir string, inputFiles []string) (*WorkspaceLayout, error) {
	melisDir := filepath.Join(sessionDir, "melis")
	if err := os.MkdirAll(melisDir, 0o755); err != nil {
		return nil, fmt.Errorf("create melis dir: %w", err)
	}

	layout := &WorkspaceLayout{
		Mode:         prof.WorkspaceMode,
		HostMelisDir: melisDir,
	}

	switch prof.WorkspaceMode {
	case profile.WorkspaceDisposable:
		dispRoot := filepath.Join(sessionDir, "disposable")
		inDir := filepath.Join(dispRoot, "inputs")
		outDir := filepath.Join(dispRoot, "outputs")
		for _, d := range []string{dispRoot, inDir, outDir} {
			if err := os.MkdirAll(d, 0o755); err != nil {
				return nil, fmt.Errorf("create disposable dir %s: %w", d, err)
			}
		}
		if err := stageInputFiles(inDir, inputFiles); err != nil {
			return nil, err
		}
		layout.HostWorkDir = dispRoot
		layout.HostOutputDir = outDir
		layout.DisposableDir = dispRoot

	case profile.WorkspaceProjectRO:
		if strings.TrimSpace(projectDir) == "" {
			return nil, fmt.Errorf("project-ro workspace mode requires projectDir")
		}
		outDir := filepath.Join(sessionDir, "outputs")
		if err := os.MkdirAll(outDir, 0o755); err != nil {
			return nil, fmt.Errorf("create outputs dir: %w", err)
		}
		layout.HostWorkDir = projectDir
		layout.WorkReadOnly = true
		layout.HostOutputDir = outDir

	default: // WorkspaceProject
		if strings.TrimSpace(projectDir) == "" {
			return nil, fmt.Errorf("project workspace mode requires projectDir")
		}
		layout.HostWorkDir = projectDir
		layout.WorkReadOnly = false
	}

	if prof.MaskProjectSecrets && layout.HostWorkDir != "" && prof.WorkspaceMode != profile.WorkspaceDisposable {
		layout.MaskedFiles = findSecretFiles(layout.HostWorkDir, 3)
	}

	return layout, nil
}

func stageInputFiles(inputsDir string, files []string) error {
	for _, src := range files {
		src = strings.TrimSpace(src)
		if src == "" {
			continue
		}
		info, err := os.Lstat(src)
		if err != nil {
			return fmt.Errorf("stage input %q: %w", src, err)
		}
		if info.Mode()&os.ModeSymlink != 0 {
			return fmt.Errorf("stage input %q: symlinks are not allowed", src)
		}
		if !info.Mode().IsRegular() {
			return fmt.Errorf("stage input %q: only regular files are supported", src)
		}
		dst := filepath.Join(inputsDir, filepath.Base(src))
		if err := copyRegularFile(src, dst, 0o444); err != nil {
			return fmt.Errorf("stage input %q: %w", src, err)
		}
	}
	return nil
}

// CollectOutputs copies regular files from srcDir into destDir, rejecting symlinks,
// path traversal, and files exceeding the configured per-file or total MB budgets.
func CollectOutputs(srcDir, destDir string, maxFileMB, maxTotalMB int) ([]CollectedArtifact, error) {
	if strings.TrimSpace(srcDir) == "" {
		return nil, nil
	}
	if _, err := os.Stat(srcDir); os.IsNotExist(err) {
		return nil, nil
	}
	if maxFileMB <= 0 {
		maxFileMB = 50
	}
	if maxTotalMB <= 0 {
		maxTotalMB = 250
	}
	maxFileBytes := int64(maxFileMB) << 20
	maxTotalBytes := int64(maxTotalMB) << 20

	if err := os.MkdirAll(destDir, 0o755); err != nil {
		return nil, fmt.Errorf("create artifact dest dir: %w", err)
	}

	var collected []CollectedArtifact
	var totalBytes int64

	err := filepath.WalkDir(srcDir, func(path string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if path == srcDir {
			return nil
		}
		// Never follow symlinks out of the sandbox outputs directory.
		if d.Type()&os.ModeSymlink != 0 {
			return fmt.Errorf("refusing symlink in outputs: %s", path)
		}
		if d.IsDir() {
			return nil
		}
		if !d.Type().IsRegular() {
			return nil
		}
		rel, err := filepath.Rel(srcDir, path)
		if err != nil {
			return err
		}
		cleanRel := filepath.Clean(rel)
		if strings.HasPrefix(cleanRel, "..") || filepath.IsAbs(cleanRel) {
			return fmt.Errorf("illegal relative output path: %q", rel)
		}
		info, err := os.Lstat(path)
		if err != nil {
			return err
		}
		if info.Mode()&os.ModeSymlink != 0 || !info.Mode().IsRegular() {
			return fmt.Errorf("output file changed to non-regular: %s", cleanRel)
		}
		if info.Size() > maxFileBytes {
			return fmt.Errorf("artifact %q (%d bytes) exceeds per-file limit (%d MB)", cleanRel, info.Size(), maxFileMB)
		}
		if totalBytes+info.Size() > maxTotalBytes {
			return fmt.Errorf("artifacts exceed total limit (%d MB) at %q", maxTotalMB, cleanRel)
		}

		dstPath := filepath.Join(destDir, cleanRel)
		if err := os.MkdirAll(filepath.Dir(dstPath), 0o755); err != nil {
			return err
		}
		sum, n, err := copyAndHash(path, dstPath, maxFileBytes)
		if err != nil {
			return err
		}
		totalBytes += n
		mt := mime.TypeByExtension(filepath.Ext(cleanRel))
		collected = append(collected, CollectedArtifact{
			RelPath:   filepath.ToSlash(cleanRel),
			HostPath:  dstPath,
			SizeBytes: n,
			SHA256:    sum,
			MimeType:  mt,
		})
		return nil
	})
	if err != nil {
		return nil, err
	}
	sort.Slice(collected, func(i, j int) bool { return collected[i].RelPath < collected[j].RelPath })
	return collected, nil
}

func copyRegularFile(src, dst string, mode os.FileMode) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.OpenFile(dst, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, mode)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		_ = out.Close()
		return err
	}
	return out.Close()
}

func copyAndHash(src, dst string, maxBytes int64) (string, int64, error) {
	in, err := os.Open(src)
	if err != nil {
		return "", 0, err
	}
	defer in.Close()
	out, err := os.OpenFile(dst, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o644)
	if err != nil {
		return "", 0, err
	}
	h := sha256.New()
	n, err := io.Copy(io.MultiWriter(out, h), io.LimitReader(in, maxBytes+1))
	if err != nil {
		_ = out.Close()
		_ = os.Remove(dst)
		return "", 0, err
	}
	if n > maxBytes {
		_ = out.Close()
		_ = os.Remove(dst)
		return "", 0, fmt.Errorf("file exceeded max size during copy")
	}
	if err := out.Close(); err != nil {
		return "", 0, err
	}
	return hex.EncodeToString(h.Sum(nil)), n, nil
}

func isSecretFilename(name string) bool {
	low := strings.ToLower(name)
	if low == ".env" || strings.HasPrefix(low, ".env.") {
		if low == ".env.example" || low == ".env.sample" || low == ".env.template" {
			return false
		}
		return true
	}
	if low == ".npmrc" || low == ".pypirc" || low == ".netrc" || low == "id_rsa" || low == "id_ed25519" {
		return true
	}
	return strings.HasSuffix(low, ".pem") || strings.HasSuffix(low, ".key") || strings.HasSuffix(low, ".p12") || strings.HasSuffix(low, ".pfx")
}

// findSecretFiles scans up to maxDepth levels inside root for files to mask with /dev/null.
func findSecretFiles(root string, maxDepth int) []string {
	var found []string
	rootClean := filepath.Clean(root)
	_ = filepath.WalkDir(rootClean, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if path == rootClean {
			return nil
		}
		rel, err := filepath.Rel(rootClean, path)
		if err != nil {
			return nil
		}
		depth := strings.Count(filepath.ToSlash(rel), "/")
		if d.IsDir() {
			name := d.Name()
			if name == ".git" || name == "node_modules" || name == "vendor" || name == "dist" || name == ".venv" || depth >= maxDepth {
				return filepath.SkipDir
			}
			return nil
		}
		if d.Type().IsRegular() && isSecretFilename(d.Name()) {
			found = append(found, filepath.ToSlash(rel))
		}
		return nil
	})
	sort.Strings(found)
	return found
}
