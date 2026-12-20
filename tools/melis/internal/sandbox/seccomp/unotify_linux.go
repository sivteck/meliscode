//go:build linux

package seccomp

import (
	"cmp"
	"fmt"
	"slices"
	"syscall"
	"time"
	"unsafe"

	"golang.org/x/sys/unix"
)

const (
	ioctlNotifRecv, ioctlNotifSend = 0xc0502100, 0xc0182101
	handshakeOK, handshakeFail     = byte(0x01), byte(0x02)
)

type seccompNotif struct {
	ID         uint64
	Pid, Flags uint32
	Data       struct {
		Nr                 int32
		Arch               uint32
		InstructionPointer uint64
		Args               [6]uint64
	}
}

type seccompNotifResp struct {
	ID    uint64
	Val   int64
	Error int32
	Flags uint32
}

type sockFprog struct {
	Len    uint16
	_      [6]byte
	Filter *sockFilter
}

func InstallUserNotif(arch string) (int, error) {
	spec, ok := archSpecs[arch]
	if !ok {
		return -1, fmt.Errorf("unsupported seccomp arch %q", arch)
	}
	prog := compileSpec(spec, true)
	if err := unix.Prctl(unix.PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0); err != nil {
		return -1, fmt.Errorf("PR_SET_NO_NEW_PRIVS: %w", err)
	}
	fprog := sockFprog{Len: uint16(len(prog)), Filter: &prog[0]}
	fd, _, errno := unix.Syscall(unix.SYS_SECCOMP, 1, 1|8|16, uintptr(unsafe.Pointer(&fprog)))
	if errno != 0 {
		return -1, fmt.Errorf("seccomp(NEW_LISTENER|TSYNC): %w", errno)
	}
	return int(fd), nil
}

func ServeUserNotif(notifFd int, arch string, onDenied func(DeniedEvent)) {
	defer unix.Close(notifFd)
	spec := archSpecs[arch]
	for {
		var req seccompNotif
		if _, _, errno := unix.Syscall(unix.SYS_IOCTL, uintptr(notifFd), ioctlNotifRecv, uintptr(unsafe.Pointer(&req))); errno != 0 {
			if errno == unix.EINTR || errno == unix.ENOENT {
				continue
			}
			return
		}
		nr, retErr, errName := uint32(req.Data.Nr), unix.EPERM, "EPERM"
		if nr == spec.nrSocket {
			retErr, errName = unix.EAFNOSUPPORT, "EAFNOSUPPORT"
		} else if slices.Contains(spec.enosysNrs, nr) {
			retErr, errName = unix.ENOSYS, "ENOSYS"
		}
		if onDenied != nil {
			onDenied(DeniedEvent{time.Now().UTC(), req.Pid, nr, SyscallName(arch, nr), arch, req.Data.Args, errName})
		}
		resp := seccompNotifResp{ID: req.ID, Error: -int32(retErr)}
		_, _, _ = unix.Syscall(unix.SYS_IOCTL, uintptr(notifFd), ioctlNotifSend, uintptr(unsafe.Pointer(&resp)))
	}
}

func SendFD(sockFd, fdToSend int) error {
	return unix.Sendmsg(sockFd, []byte{handshakeOK}, unix.UnixRights(fdToSend), nil, 0)
}

func SendHandshakeFailure(sockFd int) error {
	return unix.Sendmsg(sockFd, []byte{handshakeFail}, nil, nil, 0)
}

func RecvFD(sockFd int) (int, error) {
	buf, oob := make([]byte, 1), make([]byte, unix.CmsgSpace(4))
	n, oobn, _, _, err := unix.Recvmsg(sockFd, buf, oob, 0)
	if err != nil || n == 0 || buf[0] != handshakeOK {
		return -1, fmt.Errorf("seccomp handshake failed (n=%d status=0x%02x err=%v)", n, buf[0], err)
	}
	scms, err := unix.ParseSocketControlMessage(oob[:oobn])
	for _, scm := range scms {
		if fds, e := unix.ParseUnixRights(&scm); err == nil && e == nil && len(fds) > 0 {
			return fds[0], nil
		}
	}
	return -1, cmp.Or(err, error(syscall.EINVAL))
}
