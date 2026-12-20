package rpc

import (
	"bytes"
	"context"
	"encoding/json"
	"strings"
	"testing"
)

func TestRPCInitializeAndDefaults(t *testing.T) {
	in := strings.NewReader(
		`{"id":"1","method":"initialize"}` + "\n" +
			`{"id":"2","method":"profiles.defaults"}` + "\n" +
			`{"id":"3","method":"session.list"}` + "\n",
	)
	var out bytes.Buffer
	srv := NewServer("0.1.0-test", t.TempDir(), in, &out)
	if err := srv.Serve(context.Background()); err != nil {
		t.Fatalf("Serve: %v", err)
	}

	lines := strings.Split(strings.TrimSpace(out.String()), "\n")
	if len(lines) != 3 {
		t.Fatalf("expected 3 response lines, got %d:\n%s", len(lines), out.String())
	}
	for i, line := range lines {
		var resp Response
		if err := json.Unmarshal([]byte(line), &resp); err != nil {
			t.Fatalf("line %d invalid JSON: %v", i, err)
		}
		if !resp.OK {
			t.Fatalf("line %d failed: %+v", i, resp)
		}
	}
}
