package seccomp

import (
	"bytes"
	"cmp"
	"encoding/binary"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
)

var ErrUnsupported = errors.New("seccomp unsupported on this platform")

const (
	DefaultRingCapacity                                  = 256
	linuxEPERM, linuxENOSYS, linuxEAFNOSUPPORT           = 1, 38, 97
	linuxAFUnix, linuxAFInet, linuxAFInet6               = 1, 2, 10
	offsetNr, offsetArch, offsetArg0                     = 0, 4, 16
	auditArchX86_64, auditArchAArch64                    = 0xc000003e, 0xc00000b7
	retKillProcess, retAllow, retUserNotif, retErrnoMask = 0x80000000, 0x7fff0000, 0x7fc00000, 0x00050000
	bpfLoadAbs, bpfJmpEqK, bpfJmpSetK, bpfRetK           = 0x20, 0x15, 0x45, 0x06
)

type sockFilter struct {
	Code   uint16
	Jt, Jf uint8
	K      uint32
}

type archSpec struct {
	auditArch, nrClone, nrSocket uint32
	enosysNrs                    []uint32
	allowedRanges                [][2]uint32
	deniedRaw                    string
}

type DeniedEvent struct {
	Timestamp time.Time `json:"timestamp,omitempty"`
	PID       uint32    `json:"pid"`
	Nr        uint32    `json:"nr"`
	Syscall   string    `json:"syscall"`
	Arch      string    `json:"arch"`
	Args      [6]uint64 `json:"args"`
	Errno     string    `json:"errno"`
}

var archSpecs = map[string]archSpec{
	"amd64": {
		auditArchX86_64, 56, 41, []uint32{435, 425, 426, 427},
		[][2]uint32{
			{0, 40}, {42, 55}, {57, 63}, {67, 67}, {72, 100}, {102, 102}, {104, 125}, {127, 133},
			{137, 138}, {140, 150}, {157, 158}, {160, 160}, {162, 162}, {186, 204}, {206, 210},
			{213, 213}, {217, 219}, {221, 226}, {228, 235}, {247, 247}, {253, 255}, {257, 271},
			{273, 278}, {280, 297}, {299, 299}, {302, 302}, {306, 307}, {309, 309}, {316, 316},
			{318, 319}, {322, 322}, {324, 328}, {332, 332}, {334, 334}, {424, 424}, {434, 434},
			{436, 437}, {439, 439}, {441, 441}, {451, 452},
		},
		"41:socket 56:clone 101:ptrace 103:syslog 154:modify_ldt 155:pivot_root 161:chroot 163:acct 164:settimeofday 165:mount 166:umount2 167:swapon 168:swapoff 169:reboot 170:sethostname 171:setdomainname 172:iopl 173:ioperm 175:init_module 176:delete_module 179:quotactl 227:clock_settime 246:kexec_load 248:add_key 249:request_key 250:keyctl 272:unshare 298:perf_event_open 303:name_to_handle_at 304:open_by_handle_at 308:setns 310:process_vm_readv 311:process_vm_writev 312:kcmp 313:finit_module 320:kexec_file_load 321:bpf 323:userfaultfd 425:io_uring_setup 426:io_uring_enter 427:io_uring_register 428:open_tree 429:move_mount 430:fsopen 431:fsconfig 432:fsmount 433:fspick 442:mount_setattr",
	},
	"arm64": {
		auditArchAArch64, 220, 198, []uint32{435, 425, 426, 427},
		[][2]uint32{
			{0, 17}, {19, 29}, {32, 38}, {43, 50}, {52, 57}, {59, 59}, {61, 88}, {90, 90},
			{93, 96}, {98, 103}, {107, 111}, {113, 115}, {118, 141}, {144, 160}, {163, 169},
			{172, 179}, {194, 197}, {199, 216}, {221, 223}, {226, 229}, {233, 233}, {240, 240},
			{242, 243}, {260, 261}, {267, 267}, {269, 269}, {276, 276}, {278, 279}, {281, 281},
			{283, 287}, {291, 291}, {293, 293}, {424, 424}, {434, 434}, {436, 437}, {439, 439},
			{441, 441}, {451, 452},
		},
		"39:umount2 40:mount 41:pivot_root 51:chroot 60:quotactl 89:acct 97:unshare 104:kexec_load 105:init_module 106:delete_module 112:clock_settime 116:syslog 117:ptrace 142:reboot 161:sethostname 162:setdomainname 170:settimeofday 198:socket 217:add_key 218:request_key 219:keyctl 220:clone 224:swapon 225:swapoff 241:perf_event_open 264:name_to_handle_at 265:open_by_handle_at 268:setns 270:process_vm_readv 271:process_vm_writev 272:kcmp 273:finit_module 280:bpf 282:userfaultfd 294:kexec_file_load 425:io_uring_setup 426:io_uring_enter 427:io_uring_register 428:open_tree 429:move_mount 430:fsopen 431:fsconfig 432:fsmount 433:fspick 442:mount_setattr",
	},
}

func SyscallName(arch string, nr uint32) string {
	s, ok := archSpecs[arch]
	if !ok {
		s = archSpecs["amd64"]
	}
	key := strconv.FormatUint(uint64(nr), 10) + ":"
	for _, entry := range strings.Fields(s.deniedRaw) {
		if name, ok := strings.CutPrefix(entry, key); ok {
			return name
		}
	}
	return fmt.Sprintf("syscall_%d", nr)
}

func BuildBPF(arch string) ([]byte, error) {
	spec, ok := archSpecs[arch]
	if !ok {
		return nil, fmt.Errorf("unsupported seccomp arch %q", arch)
	}
	var buf bytes.Buffer
	_ = binary.Write(&buf, binary.LittleEndian, compileSpec(spec, false))
	return buf.Bytes(), nil
}

func compileSpec(s archSpec, unotify bool) []sockFilter {
	deny := func(e uint32) uint32 {
		if unotify {
			return retUserNotif
		}
		return retErrnoMask | e
	}
	special := map[uint32]bool{s.nrClone: true, s.nrSocket: true, 435: true, 425: true, 426: true, 427: true}
	var allowed []uint32
	for _, r := range s.allowedRanges {
		for nr := r[0]; nr <= r[1]; nr++ {
			if !special[nr] {
				special[nr] = true
				allowed = append(allowed, nr)
			}
		}
	}
	slices.Sort(allowed)
	p := []sockFilter{
		{bpfLoadAbs, 0, 0, offsetArch}, {bpfJmpEqK, 1, 0, s.auditArch}, {bpfRetK, 0, 0, retKillProcess},
		{bpfLoadAbs, 0, 0, offsetNr},
		{bpfJmpEqK, 0, 1, 435}, {bpfRetK, 0, 0, retErrnoMask | linuxENOSYS},
	}
	for _, nr := range s.enosysNrs[1:] {
		p = append(p, sockFilter{bpfJmpEqK, 0, 1, nr}, sockFilter{bpfRetK, 0, 0, deny(linuxENOSYS)})
	}
	p = append(p,
		sockFilter{bpfJmpEqK, 0, 4, s.nrClone}, sockFilter{bpfLoadAbs, 0, 0, offsetArg0},
		sockFilter{bpfJmpSetK, 0, 1, 0x7e020080}, sockFilter{bpfRetK, 0, 0, deny(linuxEPERM)}, sockFilter{bpfRetK, 0, 0, retAllow},
		sockFilter{bpfJmpEqK, 0, 6, s.nrSocket}, sockFilter{bpfLoadAbs, 0, 0, offsetArg0},
		sockFilter{bpfJmpEqK, 3, 0, linuxAFUnix}, sockFilter{bpfJmpEqK, 2, 0, linuxAFInet}, sockFilter{bpfJmpEqK, 1, 0, linuxAFInet6},
		sockFilter{bpfRetK, 0, 0, deny(linuxEAFNOSUPPORT)}, sockFilter{bpfRetK, 0, 0, retAllow},
	)
	for start := 0; start < len(allowed); start += 128 {
		chunk := allowed[start:min(start+128, len(allowed))]
		for i, nr := range chunk {
			jt, jf := uint8(len(chunk)-1-i), uint8(0)
			if jt == 0 {
				jf = 1
			}
			p = append(p, sockFilter{bpfJmpEqK, jt, jf, nr})
		}
		p = append(p, sockFilter{bpfRetK, 0, 0, retAllow})
	}
	return append(p, sockFilter{bpfRetK, 0, 0, deny(linuxEPERM)})
}

type RingBuffer[T any] struct {
	mu          sync.Mutex
	buf         []T
	head, count int
	dropped     uint64
}

func NewRingBuffer[T any](capacity int) *RingBuffer[T] {
	return &RingBuffer[T]{buf: make([]T, cmp.Or(max(capacity, 0), DefaultRingCapacity))}
}

func (r *RingBuffer[T]) Push(item T) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.count < len(r.buf) {
		r.buf[(r.head+r.count)%len(r.buf)] = item
		r.count++
	} else if len(r.buf) > 0 {
		r.buf[r.head], r.head, r.dropped = item, (r.head+1)%len(r.buf), r.dropped+1
	}
}

func (r *RingBuffer[T]) Snapshot() []T {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := make([]T, r.count)
	for i := range r.count {
		out[i] = r.buf[(r.head+i)%len(r.buf)]
	}
	return out
}

func (r *RingBuffer[T]) Len() int        { r.mu.Lock(); defer r.mu.Unlock(); return r.count }
func (r *RingBuffer[T]) Dropped() uint64 { r.mu.Lock(); defer r.mu.Unlock(); return r.dropped }
