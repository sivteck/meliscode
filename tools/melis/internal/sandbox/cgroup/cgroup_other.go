//go:build !linux

package cgroup

type Group struct {
	Path            string
	MemoryMax       int64
	PidsMax, CPUPct int
}

type Pool = Group

func CreatePool(string, int, int, int) (*Pool, error)          { return nil, nil }
func CreateInPool(*Pool, string, int, int, int) (*Group, error) { return nil, nil }
func (*Group) FD() int                                         { return -1 }
func (*Group) AddPID(int) error                                { return nil }
func (*Group) CurrentMemoryBytes() int64                       { return 0 }
func (*Group) CurrentPids() int                                { return 0 }
func (*Group) Close() error                                    { return nil }
func (*Group) KillAndRemove() error                            { return nil }
func DelegatedParent() string                                  { return "" }
