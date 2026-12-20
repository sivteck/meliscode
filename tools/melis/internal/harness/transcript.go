package harness

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"

	"github.com/sivteck/meliscode/tools/melis/internal/llm"
)

// TranscriptStore mirrors the live conversation to /melis/transcript.json (outside /workspace)
// so the agent can inspect and self-compact its own context (FreeHand pattern) without dirtying git.
type TranscriptStore struct {
	HostPath string
	lastHash string
}

func NewTranscriptStore(hostMelisDir string) *TranscriptStore {
	return &TranscriptStore{
		HostPath: filepath.Join(hostMelisDir, "transcript.json"),
	}
}

func (t *TranscriptStore) Write(messages []llm.Message) error {
	if t == nil || t.HostPath == "" {
		return nil
	}
	raw, err := json.MarshalIndent(messages, "", "  ")
	if err != nil {
		return err
	}
	tmp := t.HostPath + ".tmp"
	if err := os.WriteFile(tmp, raw, 0o644); err != nil {
		return err
	}
	if err := os.Rename(tmp, t.HostPath); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	t.lastHash = hashBytes(raw)
	return nil
}

// ReloadIfEdited checks whether the agent modified /melis/transcript.json during a bash call.
// If modified and valid, returns (newMessages, true, ""). If invalid, restores previous transcript and returns warning.
func (t *TranscriptStore) ReloadIfEdited(current []llm.Message) ([]llm.Message, bool, string) {
	if t == nil || t.HostPath == "" {
		return current, false, ""
	}
	raw, err := os.ReadFile(t.HostPath)
	if err != nil {
		_ = t.Write(current)
		return current, false, "transcript.json was removed; restored previous transcript"
	}
	sum := hashBytes(raw)
	if sum == t.lastHash {
		return current, false, ""
	}
	var edited []llm.Message
	if err := json.Unmarshal(raw, &edited); err != nil {
		_ = t.Write(current)
		return current, false, fmt.Sprintf("transcript.json edit had invalid JSON (%v); restored previous transcript", err)
	}
	if err := validateTranscript(edited); err != nil {
		_ = t.Write(current)
		return current, false, fmt.Sprintf("transcript.json edit rejected (%v); restored previous transcript", err)
	}
	// Preserve immutable system prompt at index 0 if the agent accidentally altered it.
	if len(current) > 0 && current[0].Role == "system" {
		if len(edited) == 0 || edited[0].Role != "system" {
			edited = append([]llm.Message{current[0]}, edited...)
		} else {
			edited[0] = current[0]
		}
	}
	t.lastHash = sum
	return edited, true, ""
}

func validateTranscript(msgs []llm.Message) error {
	if len(msgs) == 0 {
		return fmt.Errorf("transcript cannot be empty")
	}
	for i, m := range msgs {
		switch m.Role {
		case "system", "user", "assistant", "tool":
		default:
			return fmt.Errorf("message[%d] has invalid role %q", i, m.Role)
		}
	}
	return nil
}

func hashBytes(b []byte) string {
	s := sha256.Sum256(b)
	return hex.EncodeToString(s[:])
}

func estimateTokens(msgs []llm.Message) int {
	chars := 0
	for _, m := range msgs {
		chars += len(m.Content) + len(m.ReasoningContent) + 16
		for _, tc := range m.ToolCalls {
			chars += len(tc.Function.Name) + len(tc.Function.Arguments) + 24
		}
	}
	return max(chars/4, 1)
}

// compactRolling keeps the system prompt, the latest user goal, and the most recent tail messages
// with a brief marker so the agent never hits a hard context-overflow crash if it forgot to self-compact.
func compactRolling(msgs []llm.Message, keepTail int) []llm.Message {
	if len(msgs) <= keepTail+2 {
		return msgs
	}
	var out []llm.Message
	startIdx := 0
	if msgs[0].Role == "system" {
		out = append(out, msgs[0])
		startIdx = 1
	}
	// Find first user message as anchor.
	firstUser := -1
	for i := startIdx; i < len(msgs); i++ {
		if msgs[i].Role == "user" {
			firstUser = i
			break
		}
	}
	tailStart := len(msgs) - keepTail
	// Don't start tail on an orphaned tool result.
	for tailStart > startIdx && msgs[tailStart].Role == "tool" {
		tailStart--
	}
	if firstUser >= 0 && firstUser < tailStart {
		out = append(out, msgs[firstUser])
	}
	omitted := max(tailStart-max(firstUser+1, startIdx), 0)
	if omitted > 0 {
		out = append(out, llm.Message{
			Role:    "user",
			Content: fmt.Sprintf("[melis fallback compaction: %d earlier messages omitted to stay within context window. Inspect /workspace or /melis/transcript.json if needed.]", omitted),
		})
	}
	out = append(out, msgs[tailStart:]...)
	return out
}
