package overlay

import (
	"os"
	"path/filepath"
)

// DirSizeBytes calculates total regular file bytes under dir without following symlinks.
func DirSizeBytes(dir string) (int64, error) {
	if _, err := os.Lstat(dir); os.IsNotExist(err) {
		return 0, nil
	}
	var total int64
	err := filepath.WalkDir(dir, func(p string, d os.DirEntry, err error) error {
		if err != nil || d.IsDir() || d.Type()&os.ModeSymlink != 0 {
			return nil
		}
		if info, ierr := os.Lstat(p); ierr == nil && info.Mode().IsRegular() {
			total += info.Size()
		}
		return nil
	})
	return total, err
}

// RemoveAll deletes OverlayFS upper/work directories, fixing 000 workdir perms first.
func RemoveAll(dir string) error {
	if _, err := os.Lstat(dir); os.IsNotExist(err) {
		return nil
	}
	_ = filepath.WalkDir(dir, func(p string, d os.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			_ = os.Chmod(p, 0o700)
		}
		return nil
	})
	return os.RemoveAll(dir)
}
