package harness

import (
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"sync"
	"time"

	"github.com/sivteck/meliscode/tools/melis/internal/llm"
	"github.com/sivteck/meliscode/tools/melis/internal/profile"
	"github.com/sivteck/meliscode/tools/melis/internal/sandbox"
)

type EventKind string

const (
	EventTurnStarted        EventKind = "turn.started"
	EventTextDelta          EventKind = "text.delta"
	EventReasoningDelta     EventKind = "reasoning.delta"
	EventToolStarted        EventKind = "tool.started"
	EventToolFinished       EventKind = "tool.finished"
	EventMeter              EventKind = "meter"
	EventTranscriptEdited   EventKind = "transcript.edited"
	EventArtifactsCollected EventKind = "artifacts.collected"
	EventTurnCompleted      EventKind = "turn.completed"
	EventError              EventKind = "error"
)

type Event struct {
	Kind       EventKind                   `json:"kind"`
	SessionID  string                      `json:"sessionId,omitempty"`
	TurnID     string                      `json:"turnId,omitempty"`
	Step       int                         `json:"step,omitempty"`
	Delta      string                      `json:"delta,omitempty"`
	CallID     string                      `json:"callId,omitempty"`
	ToolName   string                      `json:"toolName,omitempty"`
	Command    string                      `json:"command,omitempty"`
	Output     string                      `json:"output,omitempty"`
	ExitCode   int                         `json:"exitCode,omitempty"`
	DurationMs int64                       `json:"durationMs,omitempty"`
	MeterLine  string                      `json:"meterLine,omitempty"`
	Usage      *llm.Usage                  `json:"usage,omitempty"`
	Artifacts  []sandbox.CollectedArtifact `json:"artifacts,omitempty"`
	Error      string                      `json:"error,omitempty"`
}

type Config struct {
	Model           string
	ContextWindow   int
	ReasoningEffort string
	MaxTurns        int
	ArtifactDestDir string
	Profile         profile.Profile
	ExtraSystemNote string
}

type Agent struct {
	cfg        Config
	client     llm.Client
	session    sandbox.Session
	transcript *TranscriptStore

	mu          sync.Mutex
	messages    []llm.Message
	steerQueue  []string
	activeCancel context.CancelFunc
}

func NewAgent(cfg Config, client llm.Client, session sandbox.Session) *Agent {
	cfg.ContextWindow = cmp.Or(cfg.ContextWindow, 128000)
	cfg.MaxTurns = cmp.Or(cfg.MaxTurns, cfg.Profile.Normalized().MaxTurns, 32)
	info := session.Info()
	a := &Agent{
		cfg:        cfg,
		client:     client,
		session:    session,
		transcript: NewTranscriptStore(info.HostMelisDir),
		messages: []llm.Message{
			{Role: "system", Content: BuildSystemPrompt(cfg.Profile, info, cfg.ExtraSystemNote)},
		},
	}
	_ = a.transcript.Write(a.messages)
	return a
}

// BuildSystemPrompt builds a concise FreeHand-style (~150 word) system prompt tailored to the sandbox.
func BuildSystemPrompt(prof profile.Profile, info sandbox.SessionInfo, extraNote string) string {
	var b strings.Builder
	b.WriteString("You are Melis, a lean coding agent operating inside an isolated sandbox with a single tool: `bash`.\n")
	b.WriteString("Work directly with shell commands, scripts, and files. Prefer concise, verifiable steps over speculation.\n\n")
	b.WriteString("Environment:\n")
	fmt.Fprintf(&b, "- Working directory: `%s` (mode: `%s`, distro: `%s`, backend: `%s`).\n", info.ContainerWork, info.WorkspaceMode, info.Distro, info.Backend)
	switch info.WorkspaceMode {
	case profile.WorkspaceDisposable:
		b.WriteString("- Disposable sandbox: read any provided files from `/workspace/inputs/` and write deliverables to `/workspace/outputs/` so MelisCode collects them automatically.\n")
	case profile.WorkspaceProjectRO:
		b.WriteString("- Project is mounted read-only at `/workspace`; write generated outputs to `/outputs/`.\n")
	}
	switch info.NetMode {
	case profile.NetworkOff:
		b.WriteString("- Network is disabled (offline).\n")
	case profile.NetworkAllowlist:
		fmt.Fprintf(&b, "- Network is allowlisted via HTTP(S) proxy to: %s.\n", strings.Join(prof.Domains, ", "))
	case profile.NetworkHost:
		b.WriteString("- Host network access is enabled.\n")
	}
	if prof.PkgMode != profile.PkgDisabled {
		mgr := "apk add"
		if prof.Distro == profile.DistroDebian {
			mgr = "apt-get install"
		}
		fmt.Fprintf(&b, "- Packages can be installed via `%s` (brokered offline against profile allowlist).\n", mgr)
	}
	fmt.Fprintf(&b, "- Your live conversation transcript is mirrored at `%s/transcript.json` (outside `/workspace`). You may inspect or trim older tool outputs in it when the context meter gets high.\n", info.ContainerMelis)
	if strings.TrimSpace(extraNote) != "" {
		b.WriteString("\n" + strings.TrimSpace(extraNote) + "\n")
	}
	return b.String()
}

var bashToolDef = llm.ToolDefinition{
	Type: "function",
	Function: llm.ToolFunctionSchema{
		Name:        "bash",
		Description: "Run a shell command inside the sandbox working directory. Returns combined stdout/stderr and exit code.",
		Parameters: map[string]any{
			"type": "object",
			"properties": map[string]any{
				"command": map[string]any{
					"type":        "string",
					"description": "Shell command to execute inside the sandbox.",
				},
				"timeout_sec": map[string]any{
					"type":        "integer",
					"description": "Optional per-command timeout in seconds.",
				},
			},
			"required": []string{"command"},
		},
	},
}

func (a *Agent) UpdateModel(client llm.Client, model string, contextWindow int, reasoningEffort string) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if client != nil {
		a.client = client
	}
	if strings.TrimSpace(model) != "" {
		a.cfg.Model = strings.TrimSpace(model)
	}
	if contextWindow > 0 {
		a.cfg.ContextWindow = contextWindow
	}
	a.cfg.ReasoningEffort = strings.TrimSpace(reasoningEffort)
}

func (a *Agent) Steer(message string) {
	msg := strings.TrimSpace(message)
	if msg == "" {
		return
	}
	a.mu.Lock()
	a.steerQueue = append(a.steerQueue, msg)
	a.mu.Unlock()
}

func (a *Agent) Interrupt() {
	a.mu.Lock()
	cancel := a.activeCancel
	a.mu.Unlock()
	if cancel != nil {
		cancel()
	}
}

func (a *Agent) Messages() []llm.Message {
	a.mu.Lock()
	defer a.mu.Unlock()
	out := make([]llm.Message, len(a.messages))
	copy(out, a.messages)
	return out
}

type TurnResult struct {
	FinalText string                      `json:"finalText"`
	Steps     int                         `json:"steps"`
	Usage     llm.Usage                   `json:"usage"`
	Artifacts []sandbox.CollectedArtifact `json:"artifacts,omitempty"`
	Aborted   bool                        `json:"aborted,omitempty"`
}

func (a *Agent) RunTurn(ctx context.Context, turnID, prompt string, emit func(Event)) (TurnResult, error) {
	if emit == nil {
		emit = func(Event) {}
	}
	turnCtx, cancel := context.WithCancel(ctx)
	a.mu.Lock()
	a.activeCancel = cancel
	a.messages = append(a.messages, llm.Message{Role: "user", Content: prompt})
	_ = a.transcript.Write(a.messages)
	a.mu.Unlock()
	defer func() {
		cancel()
		a.mu.Lock()
		a.activeCancel = nil
		a.mu.Unlock()
	}()

	sessID := a.session.Info().ID
	emit(Event{Kind: EventTurnStarted, SessionID: sessID, TurnID: turnID})

	var totalUsage llm.Usage
	var finalText string
	var steps int

	for step := 1; step <= a.cfg.MaxTurns; step++ {
		if turnCtx.Err() != nil {
			res := TurnResult{FinalText: finalText, Steps: steps, Usage: totalUsage, Aborted: true}
			emit(Event{Kind: EventTurnCompleted, SessionID: sessID, TurnID: turnID, Usage: &totalUsage})
			return res, turnCtx.Err()
		}
		steps = step

		// Drain any queued steer messages before calling the model.
		a.mu.Lock()
		if len(a.steerQueue) > 0 {
			for _, st := range a.steerQueue {
				a.messages = append(a.messages, llm.Message{Role: "user", Content: "[User steer]: " + st})
			}
			a.steerQueue = nil
		}
		// Fallback rolling compaction if estimated tokens exceed 85% of context window.
		if est := estimateTokens(a.messages); a.cfg.ContextWindow > 0 && est*100/a.cfg.ContextWindow >= 85 {
			a.messages = compactRolling(a.messages, 10)
		}
		_ = a.transcript.Write(a.messages)
		reqMsgs := make([]llm.Message, len(a.messages))
		copy(reqMsgs, a.messages)
		a.mu.Unlock()

		resp, err := a.client.ChatStream(turnCtx, llm.ChatRequest{
			Model:           a.cfg.Model,
			Messages:        reqMsgs,
			Tools:           []llm.ToolDefinition{bashToolDef},
			ReasoningEffort: a.cfg.ReasoningEffort,
		}, llm.StreamCallbacks{
			OnTextDelta: func(d string) {
				emit(Event{Kind: EventTextDelta, SessionID: sessID, TurnID: turnID, Step: step, Delta: d})
			},
			OnReasoningDelta: func(d string) {
				emit(Event{Kind: EventReasoningDelta, SessionID: sessID, TurnID: turnID, Step: step, Delta: d})
			},
		})
		if err != nil {
			emit(Event{Kind: EventError, SessionID: sessID, TurnID: turnID, Error: err.Error()})
			return TurnResult{FinalText: finalText, Steps: steps, Usage: totalUsage, Aborted: turnCtx.Err() != nil}, err
		}

		totalUsage.PromptTokens += resp.Usage.PromptTokens
		totalUsage.CompletionTokens += resp.Usage.CompletionTokens
		totalUsage.TotalTokens += resp.Usage.TotalTokens
		if resp.Message.Content != "" {
			finalText = resp.Message.Content
		}

		a.mu.Lock()
		a.messages = append(a.messages, resp.Message)
		_ = a.transcript.Write(a.messages)
		a.mu.Unlock()

		if len(resp.Message.ToolCalls) == 0 {
			break
		}

		for _, tc := range resp.Message.ToolCalls {
			if turnCtx.Err() != nil {
				break
			}
			toolOut := a.executeToolCall(turnCtx, sessID, turnID, step, tc, emit)

			a.mu.Lock()
			editedMsgs, wasEdited, warn := a.transcript.ReloadIfEdited(a.messages)
			if wasEdited {
				a.messages = editedMsgs
				emit(Event{Kind: EventTranscriptEdited, SessionID: sessID, TurnID: turnID, Step: step})
			}
			ctxTokens := resp.Usage.PromptTokens
			if ctxTokens == 0 {
				ctxTokens = estimateTokens(a.messages)
			}
			meter := formatMeter(step, a.cfg.MaxTurns, ctxTokens, a.cfg.ContextWindow)
			emit(Event{Kind: EventMeter, SessionID: sessID, TurnID: turnID, Step: step, MeterLine: meter})

			content := toolOut
			if warn != "" {
				content += "\n[melis warning: " + warn + "]"
			}
			content += "\n" + meter

			a.messages = append(a.messages, llm.Message{
				Role:       "tool",
				ToolCallID: tc.ID,
				Name:       tc.Function.Name,
				Content:    content,
			})
			_ = a.transcript.Write(a.messages)
			a.mu.Unlock()
		}
	}

	var artifacts []sandbox.CollectedArtifact
	if a.cfg.ArtifactDestDir != "" && a.session.Info().HostOutputDir != "" {
		if collected, err := a.session.CollectOutputs(a.cfg.ArtifactDestDir); err == nil && len(collected) > 0 {
			artifacts = collected
			emit(Event{Kind: EventArtifactsCollected, SessionID: sessID, TurnID: turnID, Artifacts: collected})
		}
	}

	emit(Event{Kind: EventTurnCompleted, SessionID: sessID, TurnID: turnID, Usage: &totalUsage, Artifacts: artifacts})
	return TurnResult{
		FinalText: finalText,
		Steps:     steps,
		Usage:     totalUsage,
		Artifacts: artifacts,
	}, nil
}

func (a *Agent) executeToolCall(ctx context.Context, sessID, turnID string, step int, tc llm.ToolCall, emit func(Event)) string {
	if tc.Function.Name != "bash" {
		return fmt.Sprintf("error: unknown tool %q (only `bash` is available)", tc.Function.Name)
	}
	var args struct {
		Command    string `json:"command"`
		TimeoutSec int    `json:"timeout_sec"`
	}
	if err := json.Unmarshal([]byte(tc.Function.Arguments), &args); err != nil {
		return fmt.Sprintf("error: invalid bash arguments JSON: %v", err)
	}
	emit(Event{
		Kind:      EventToolStarted,
		SessionID: sessID,
		TurnID:    turnID,
		Step:      step,
		CallID:    tc.ID,
		ToolName:  "bash",
		Command:   args.Command,
	})
	var timeout time.Duration
	if args.TimeoutSec > 0 {
		timeout = time.Duration(args.TimeoutSec) * time.Second
	}
	res, err := a.session.Exec(ctx, args.Command, nil, timeout)
	if err != nil {
		emit(Event{
			Kind:      EventToolFinished,
			SessionID: sessID,
			TurnID:    turnID,
			Step:      step,
			CallID:    tc.ID,
			ToolName:  "bash",
			Command:   args.Command,
			ExitCode:  1,
			Output:    err.Error(),
		})
		return fmt.Sprintf("exec error: %v", err)
	}
	emit(Event{
		Kind:       EventToolFinished,
		SessionID:  sessID,
		TurnID:     turnID,
		Step:       step,
		CallID:     tc.ID,
		ToolName:   "bash",
		Command:    args.Command,
		ExitCode:   res.ExitCode,
		Output:     res.Output,
		DurationMs: res.DurationMs,
	})
	var sb strings.Builder
	fmt.Fprintf(&sb, "exit_code=%d duration_ms=%d", res.ExitCode, res.DurationMs)
	if res.TimedOut {
		sb.WriteString(" timed_out=true")
	}
	if res.Truncated {
		sb.WriteString(" truncated=true")
	}
	if res.Output != "" {
		sb.WriteString("\n")
		sb.WriteString(res.Output)
	}
	return sb.String()
}

func formatMeter(step, maxSteps, tokens, ctxWindow int) string {
	pct := 0
	if ctxWindow > 0 {
		pct = min(tokens*100/ctxWindow, 100)
	}
	return fmt.Sprintf("[melis step=%d/%d ctx=%dk/%dk (%d%%)]", step, maxSteps, max(tokens/1000, 1), max(ctxWindow/1000, 1), pct)
}
