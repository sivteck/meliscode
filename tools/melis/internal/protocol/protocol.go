package protocol

import (
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"net"
)

const MaxFrameBytes = 32 * 1024 * 1024

type MsgType string

const (
	MsgExec       MsgType = "exec"
	MsgPkgInstall MsgType = "pkg_install"
	MsgShutdown   MsgType = "shutdown"
)

type Envelope struct {
	Type       MsgType            `json:"type"`
	Exec       *ExecRequest       `json:"exec,omitempty"`
	PkgInstall *PkgInstallRequest `json:"pkg_install,omitempty"`
}

type ExecRequest struct {
	CommandID      string            `json:"command_id,omitempty"`
	Command        string            `json:"command"`
	Workdir        string            `json:"workdir,omitempty"`
	Env            map[string]string `json:"env,omitempty"`
	TimeoutMs      int64             `json:"timeout_ms,omitempty"`
	MaxOutputBytes int               `json:"max_output_bytes,omitempty"`
}

type ExecResponse struct {
	CommandID  string `json:"command_id,omitempty"`
	ExitCode   int    `json:"exit_code"`
	Output     string `json:"output"`
	Truncated  bool   `json:"truncated,omitempty"`
	TimedOut   bool   `json:"timed_out,omitempty"`
	DurationNs int64  `json:"duration_ns"`
	Error      string `json:"error,omitempty"`
}

type PkgShimRequest struct {
	Manager string   `json:"manager"` // apk | apt
	Action  string   `json:"action"`
	Args    []string `json:"args"`
}

type PkgShimResponse struct {
	ExitCode int    `json:"exit_code"`
	Stdout   string `json:"stdout,omitempty"`
	Stderr   string `json:"stderr,omitempty"`
}

type PkgInstallRequest struct {
	Manager string   `json:"manager"` // apk | apt
	Files   []string `json:"files"`
}

type PkgInstallResponse struct {
	ExitCode int    `json:"exit_code"`
	Output   string `json:"output,omitempty"`
	Error    string `json:"error,omitempty"`
}

func WriteFrame(w io.Writer, v any) error {
	data, err := json.Marshal(v)
	if err != nil {
		return err
	}
	if len(data) > MaxFrameBytes {
		return fmt.Errorf("frame too large: %d", len(data))
	}
	hdr := binary.BigEndian.AppendUint32(nil, uint32(len(data)))
	_, err = w.Write(append(hdr, data...))
	return err
}

func ReadFrame(r io.Reader, dst any) error {
	var hdr [4]byte
	if _, err := io.ReadFull(r, hdr[:]); err != nil {
		return err
	}
	n := binary.BigEndian.Uint32(hdr[:])
	if n > MaxFrameBytes {
		return fmt.Errorf("frame exceeds limit: %d", n)
	}
	buf := make([]byte, n)
	if _, err := io.ReadFull(r, buf); err != nil {
		return err
	}
	return json.Unmarshal(buf, dst)
}

func Bridge(ln net.Listener, dial func() (net.Conn, error)) {
	go func() {
		for c, err := ln.Accept(); err == nil; c, err = ln.Accept() {
			go func(c net.Conn) {
				defer c.Close()
				if up, err := dial(); err == nil {
					defer up.Close()
					go io.Copy(up, c)
					_, _ = io.Copy(c, up)
				}
			}(c)
		}
	}()
}
