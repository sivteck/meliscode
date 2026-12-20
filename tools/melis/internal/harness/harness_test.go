package harness

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/sivteck/meliscode/tools/melis/internal/llm"
	"github.com/sivteck/meliscode/tools/melis/internal/profile"
	"github.com/sivteck/meliscode/tools/melis/internal/sandbox"
)

type fakeLLM struct {
	calls int
	steps []func(req llm.ChatRequest, cb llm.StreamCallbacks) llm.ChatResponse
}

func (f *fakeLLM) ListModels(context.Context) ([]llm.ModelInfo, error) {
	return []llm.ModelInfo{{ID: "test-model"}}, nil
}

func (f *fakeLLM) ChatStream(_ context.Context, req llm.ChatRequest, cb llm.StreamCallbacks) (llm.ChatResponse, error) {
	idx := f.calls
	f.calls++
	if idx >= len(f.steps) {
		return llm.ChatResponse{Message: llm.Message{Role: "assistant", Content: "done"}}, nil
	}
	return f.steps[idx](req, cb), nil
}

func TestHarnessLoopTranscriptEditAndArtifactCollection(t *testing.T) {
	prof := profile.DefaultProfiles()[1].Normalized()
	prof.Backend = profile.BackendNone
	prof.Strict = false

	sess, err := sandbox.StartSession(sandbox.SessionConfig{
		DataDir: t.TempDir(),
		Profile: prof,
	})
	if err != nil {
		t.Fatalf("StartSession: %v", err)
	}
	defer sess.Destroy()

	artDest := filepath.Join(t.TempDir(), "collected")
	var sawTool, sawArtifact, sawTranscriptEdit bool

	client := &fakeLLM{
		steps: []func(req llm.ChatRequest, cb llm.StreamCallbacks) llm.ChatResponse{
			func(req llm.ChatRequest, cb llm.StreamCallbacks) llm.ChatResponse {
				return llm.ChatResponse{
					Message: llm.Message{
						Role: "assistant",
						ToolCalls: []llm.ToolCall{{
							ID:   "call_1",
							Type: "function",
							Function: llm.ToolCallFunction{
								Name:      "bash",
								Arguments: `{"command":"echo summary > outputs/summary.txt && cat outputs/summary.txt"}`,
							},
						}},
					},
					Usage: llm.Usage{PromptTokens: 4000, CompletionTokens: 100, TotalTokens: 4100},
				}
			},
			func(req llm.ChatRequest, cb llm.StreamCallbacks) llm.ChatResponse {
				// Verify meter was appended to tool output
				last := req.Messages[len(req.Messages)-1]
				if last.Role != "tool" || !strings.Contains(last.Content, "[melis step=1/") {
					t.Fatalf("expected meter in tool result, got: %+v", last)
				}
				// Next step edits $MELIS_DIR/transcript.json to test FreeHand self-compaction
				cmdJSON, _ := json.Marshal(map[string]string{
					"command": `printf '[{"role":"user","content":"compacted goal"}]' > "$MELIS_DIR/transcript.json"`,
				})
				return llm.ChatResponse{
					Message: llm.Message{
						Role: "assistant",
						ToolCalls: []llm.ToolCall{{
							ID:   "call_2",
							Type: "function",
							Function: llm.ToolCallFunction{
								Name:      "bash",
								Arguments: string(cmdJSON),
							},
						}},
					},
					Usage: llm.Usage{PromptTokens: 5000, CompletionTokens: 100, TotalTokens: 5100},
				}
			},
			func(req llm.ChatRequest, cb llm.StreamCallbacks) llm.ChatResponse {
				// System prompt must still be preserved at index 0, followed by compacted user message.
				if len(req.Messages) < 3 || req.Messages[0].Role != "system" || req.Messages[1].Content != "compacted goal" {
					t.Fatalf("expected preserved system + compacted transcript, got: %+v", req.Messages)
				}
				cb.OnTextDelta("All done.")
				return llm.ChatResponse{
					Message: llm.Message{Role: "assistant", Content: "All done."},
					Usage:   llm.Usage{PromptTokens: 2000, CompletionTokens: 20, TotalTokens: 2020},
				}
			},
		},
	}

	agent := NewAgent(Config{
		Model:           "test-model",
		Profile:         prof,
		ArtifactDestDir: artDest,
	}, client, sess)

	res, err := agent.RunTurn(context.Background(), "turn-1", "Generate summary.txt", func(ev Event) {
		switch ev.Kind {
		case EventToolFinished:
			sawTool = true
		case EventArtifactsCollected:
			sawArtifact = true
		case EventTranscriptEdited:
			sawTranscriptEdit = true
		}
	})
	if err != nil {
		t.Fatalf("RunTurn: %v", err)
	}
	if res.FinalText != "All done." || res.Steps != 3 {
		t.Fatalf("unexpected TurnResult: %+v", res)
	}
	if !sawTool || !sawArtifact || !sawTranscriptEdit {
		t.Fatalf("missing events: tool=%v artifact=%v transcriptEdit=%v", sawTool, sawArtifact, sawTranscriptEdit)
	}
	if len(res.Artifacts) != 1 || res.Artifacts[0].RelPath != "summary.txt" {
		t.Fatalf("unexpected artifacts: %+v", res.Artifacts)
	}
	if data, err := os.ReadFile(res.Artifacts[0].HostPath); err != nil || strings.TrimSpace(string(data)) != "summary" {
		t.Fatalf("artifact file mismatch: %q err=%v", string(data), err)
	}
}
