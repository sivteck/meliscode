//go:build linux

package cgroup

import (
	"cmp"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"golang.org/x/sys/unix"
)

type Group struct {
	Path            string
	MemoryMax       int64
	PidsMax, CPUPct int
	dirFD           int
}

type Pool = Group

func CreatePool(name string, memoryMB, cpuQuotaPct, pidsMax int) (*Pool, error) {
	g := createGroup("", "melis-exec-pool-"+name, memoryMB, cpuQuotaPct, pidsMax, false)
	if g != nil {
		for _, c := range []string{"+memory", "+pids", "+cpu"} {
			_ = os.WriteFile(filepath.Join(g.Path, "cgroup.subtree_control"), []byte(c), 0o644)
		}
	}
	return g, nil
}

func CreateInPool(pool *Pool, sessionID string, memoryMB, cpuQuotaPct, pidsMax int) (*Group, error) {
	parent := ""
	if pool != nil {
		parent = pool.Path
	}
	return createGroup(parent, "melis-exec-"+sessionID, memoryMB, cpuQuotaPct, pidsMax, true), nil
}

func createGroup(parent, name string, memoryMB, cpuQuotaPct, pidsMax int, openFD bool) *Group {
	parent = cmp.Or(parent, DelegatedParent())
	cgPath := filepath.Join(parent, name)
	if parent == "" || os.Mkdir(cgPath, 0o755) != nil {
		return nil
	}
	for f, v := range map[string]string{
		"memory.max":      ifPos(memoryMB, strconv.FormatInt(int64(memoryMB)<<20, 10)),
		"memory.swap.max": ifPos(memoryMB, "0"),
		"pids.max":        ifPos(pidsMax, strconv.Itoa(pidsMax)),
		"cpu.max":         ifPos(cpuQuotaPct, fmt.Sprintf("%d 100000", cpuQuotaPct*1000)),
	} {
		if v != "" {
			_ = os.WriteFile(filepath.Join(cgPath, f), []byte(v), 0o644)
		}
	}
	g := &Group{Path: cgPath, MemoryMax: int64(memoryMB) << 20, PidsMax: pidsMax, CPUPct: cpuQuotaPct, dirFD: -1}
	if openFD {
		if fd, err := unix.Open(cgPath, unix.O_RDONLY|unix.O_DIRECTORY|unix.O_CLOEXEC, 0); err == nil {
			g.dirFD = fd
		}
	}
	return g
}

func ifPos(n int, val string) string {
	if n > 0 {
		return val
	}
	return ""
}

func (g *Group) FD() int {
	if g == nil {
		return -1
	}
	return g.dirFD
}

func (g *Group) AddPID(pid int) error {
	if g == nil || pid <= 0 {
		return nil
	}
	return os.WriteFile(filepath.Join(g.Path, "cgroup.procs"), []byte(strconv.Itoa(pid)), 0o644)
}

func (g *Group) CurrentMemoryBytes() int64 { return g.readMetric("memory.current") }
func (g *Group) CurrentPids() int          { return int(g.readMetric("pids.current")) }
func (g *Group) Close() error              { return g.KillAndRemove() }

func (g *Group) readMetric(file string) int64 {
	if g != nil {
		raw, _ := os.ReadFile(filepath.Join(g.Path, file))
		v, _ := strconv.ParseInt(strings.TrimSpace(string(raw)), 10, 64)
		return v
	}
	return 0
}

func (g *Group) KillAndRemove() error {
	if g == nil {
		return nil
	}
	_ = os.WriteFile(filepath.Join(g.Path, "cgroup.kill"), []byte("1"), 0o644)
	if g.dirFD >= 0 {
		_ = unix.Close(g.dirFD)
		g.dirFD = -1
	}
	return os.Remove(g.Path)
}

func DelegatedParent() string {
	raw, _ := os.ReadFile("/proc/self/cgroup")
	for _, line := range strings.Split(string(raw), "\n") {
		if rel, ok := strings.CutPrefix(line, "0::"); ok && strings.TrimSpace(rel) != "" {
			uid, cur := os.Getuid(), filepath.Join("/sys/fs/cgroup", strings.TrimSpace(rel))
			for _, dir := range []string{cur, filepath.Dir(cur), fmt.Sprintf("/sys/fs/cgroup/user.slice/user-%d.slice/user@%d.service", uid, uid)} {
				if ctrl, err := os.ReadFile(filepath.Join(dir, "cgroup.subtree_control")); err == nil && strings.ContainsAny(string(ctrl), "mpc") && unix.Access(dir, unix.W_OK|unix.X_OK) == nil {
					return dir
				}
			}
			break
		}
	}
	return ""
}
