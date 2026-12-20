package sandbox

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/sivteck/meliscode/tools/melis/internal/profile"
)

func TestPrepareWorkspaceDisposableAndCollectOutputs(t *testing.T) {
	sessDir := t.TempDir()
	inSrc := filepath.Join(t.TempDir(), "sales.csv")
	if err := os.WriteFile(inSrc, []byte("a,b\n1,2\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	prof := profile.DefaultProfiles()[1] // debian-disposable-data
	layout, err := PrepareWorkspace(prof, sessDir, "", []string{inSrc})
	if err != nil {
		t.Fatalf("PrepareWorkspace: %v", err)
	}
	if _, err := os.Stat(filepath.Join(layout.HostWorkDir, "inputs", "sales.csv")); err != nil {
		t.Fatalf("staged input missing: %v", err)
	}
	// Simulate agent writing output artifacts
	if err := os.WriteFile(filepath.Join(layout.HostOutputDir, "report.md"), []byte("# Report\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	destDir := filepath.Join(t.TempDir(), "artifacts")
	got, err := CollectOutputs(layout.HostOutputDir, destDir, 10, 50)
	if err != nil {
		t.Fatalf("CollectOutputs: %v", err)
	}
	if len(got) != 1 || got[0].RelPath != "report.md" || got[0].SizeBytes != 9 || len(got[0].SHA256) != 64 {
		t.Fatalf("unexpected collected artifacts: %+v", got)
	}
}

func TestCollectOutputsRejectsSymlinkEscape(t *testing.T) {
	srcDir := t.TempDir()
	secret := filepath.Join(t.TempDir(), "host-secret.txt")
	_ = os.WriteFile(secret, []byte("super-secret"), 0o600)
	if err := os.Symlink(secret, filepath.Join(srcDir, "leak.txt")); err != nil {
		t.Skip("symlinks unsupported")
	}
	_, err := CollectOutputs(srcDir, t.TempDir(), 10, 50)
	if err == nil || !strings.Contains(err.Error(), "symlink") {
		t.Fatalf("expected symlink rejection, got %v", err)
	}
}

func TestFindSecretFilesMasksRealSecretsNotExamples(t *testing.T) {
	dir := t.TempDir()
	for _, f := range []string{".env", ".env.local", ".env.example", "certs/dev.key", "src/app.ts"} {
		full := filepath.Join(dir, f)
		_ = os.MkdirAll(filepath.Dir(full), 0o755)
		_ = os.WriteFile(full, []byte("x"), 0o644)
	}
	found := findSecretFiles(dir, 3)
	joined := strings.Join(found, ",")
	if !strings.Contains(joined, ".env") || !strings.Contains(joined, ".env.local") || !strings.Contains(joined, "certs/dev.key") {
		t.Fatalf("missing expected secrets: %v", found)
	}
	if strings.Contains(joined, ".env.example") || strings.Contains(joined, "app.ts") {
		t.Fatalf("unexpected non-secret masked: %v", found)
	}
}
