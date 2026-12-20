//go:build !linux

package seccomp

func InstallUserNotif(string) (int, error)          { return -1, ErrUnsupported }
func ServeUserNotif(int, string, func(DeniedEvent)) {}
func SendFD(int, int) error                         { return ErrUnsupported }
func SendHandshakeFailure(int) error                { return ErrUnsupported }
func RecvFD(int) (int, error)                       { return -1, ErrUnsupported }
