package llm

import (
	"context"
	"io"
	"net/http"
	"strings"
	"testing"
)

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestOpenAIClientStreamAndToolCalls(t *testing.T) {
	var gotAuth string
	client := NewOpenAIClient("https://mock.local/v1", "sk-test-123", nil)
	client.HTTPClient = &http.Client{
		Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
			gotAuth = r.Header.Get("Authorization")
			switch r.URL.Path {
			case "/v1/models":
				return &http.Response{
					StatusCode: 200,
					Header:     http.Header{"Content-Type": []string{"application/json"}},
					Body:       io.NopCloser(strings.NewReader(`{"data":[{"id":"gpt-4.1-mini"},{"id":"claude-sonnet-4"}]}`)),
				}, nil
			case "/v1/chat/completions":
				sse := strings.Join([]string{
					`data: {"choices":[{"delta":{"role":"assistant","reasoning_content":"think "}}]}`,
					`data: {"choices":[{"delta":{"content":"Running "}}]}`,
					`data: {"choices":[{"delta":{"content":"bash."}}]}`,
					`data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"bash","arguments":"{\"command\":"}}]}}]}`,
					`data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\"echo hi\"}"}}]}}]}`,
					`data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":120,"completion_tokens":30,"total_tokens":150}}`,
					`data: [DONE]`,
					"",
				}, "\n\n")
				return &http.Response{
					StatusCode: 200,
					Header:     http.Header{"Content-Type": []string{"text/event-stream"}},
					Body:       io.NopCloser(strings.NewReader(sse)),
				}, nil
			default:
				return &http.Response{StatusCode: 404, Body: io.NopCloser(strings.NewReader("not found"))}, nil
			}
		}),
	}

	models, err := client.ListModels(context.Background())
	if err != nil || len(models) != 2 || models[0].ID != "claude-sonnet-4" {
		t.Fatalf("ListModels = %+v, err=%v", models, err)
	}
	if gotAuth != "Bearer sk-test-123" {
		t.Fatalf("auth header = %q", gotAuth)
	}

	var streamedText, streamedReason strings.Builder
	resp, err := client.ChatStream(context.Background(), ChatRequest{
		Model:    "gpt-4.1-mini",
		Messages: []Message{{Role: "user", Content: "hi"}},
	}, StreamCallbacks{
		OnTextDelta:      func(d string) { streamedText.WriteString(d) },
		OnReasoningDelta: func(d string) { streamedReason.WriteString(d) },
	})
	if err != nil {
		t.Fatalf("ChatStream: %v", err)
	}
	if streamedText.String() != "Running bash." || streamedReason.String() != "think " {
		t.Fatalf("streamed text=%q reason=%q", streamedText.String(), streamedReason.String())
	}
	if len(resp.Message.ToolCalls) != 1 || resp.Message.ToolCalls[0].Function.Name != "bash" || resp.Message.ToolCalls[0].Function.Arguments != `{"command":"echo hi"}` {
		t.Fatalf("unexpected tool calls: %+v", resp.Message.ToolCalls)
	}
	if resp.Usage.TotalTokens != 150 || resp.FinishReason != "tool_calls" {
		t.Fatalf("unexpected usage/finish: %+v %q", resp.Usage, resp.FinishReason)
	}
}
