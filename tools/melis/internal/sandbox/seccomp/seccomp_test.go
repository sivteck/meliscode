package seccomp

import "testing"

func TestBuildBPFArchitectures(t *testing.T) {
	for _, arch := range []string{"amd64", "arm64"} {
		b, err := BuildBPF(arch)
		if err != nil {
			t.Fatalf("BuildBPF(%s): %v", arch, err)
		}
		if len(b) == 0 || len(b)%8 != 0 {
			t.Fatalf("BuildBPF(%s) invalid length %d", arch, len(b))
		}
	}
	if _, err := BuildBPF("riscv64"); err == nil {
		t.Fatal("expected error for unsupported arch")
	}
}

func TestSyscallNameLookup(t *testing.T) {
	if got := SyscallName("amd64", 101); got != "ptrace" {
		t.Fatalf("amd64 101 = %q, want ptrace", got)
	}
	if got := SyscallName("arm64", 280); got != "bpf" {
		t.Fatalf("arm64 280 = %q, want bpf", got)
	}
}

func TestRingBufferWrap(t *testing.T) {
	rb := NewRingBuffer[int](3)
	for i := 1; i <= 5; i++ {
		rb.Push(i)
	}
	if rb.Len() != 3 || rb.Dropped() != 2 {
		t.Fatalf("len=%d dropped=%d", rb.Len(), rb.Dropped())
	}
	got := rb.Snapshot()
	if len(got) != 3 || got[0] != 3 || got[1] != 4 || got[2] != 5 {
		t.Fatalf("snapshot = %v, want [3 4 5]", got)
	}
}
