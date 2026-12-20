package llm

import (
	"bufio"
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"slices"
	"strings"
	"time"
)

type ToolCallFunction struct {
	Name      string `json:"name"`
	Arguments string `json:"arguments"`
}

type ToolCall struct {
	ID       string           `json:"id"`
	Type     string           `json:"type"`
	Function ToolCallFunction `json:"function"`
}

type Message struct {
	Role             string     `json:"role"`
	Content          string     `json:"content,omitempty"`
	ReasoningContent string     `json:"reasoning_content,omitempty"`
	ToolCalls        []ToolCall `json:"tool_calls,omitempty"`
	ToolCallID       string     `json:"tool_call_id,omitempty"`
	Name             string     `json:"name,omitempty"`
}

type ToolDefinition struct {
	Type     string             `json:"type"`
	Function ToolFunctionSchema `json:"function"`
}

type ToolFunctionSchema struct {
	Name        string         `json:"name"`
	Description string         `json:"description"`
	Parameters  map[string]any `json:"parameters"`
}

type Usage struct {
	PromptTokens     int `json:"prompt_tokens"`
	CompletionTokens int `json:"completion_tokens"`
	TotalTokens      int `json:"total_tokens"`
}

type ChatRequest struct {
	Model           string
	Messages        []Message
	Tools           []ToolDefinition
	Temperature     *float64
	MaxTokens       int
	ReasoningEffort string
}

type StreamCallbacks struct {
	OnTextDelta      func(delta string)
	OnReasoningDelta func(delta string)
}

type ChatResponse struct {
	Message      Message `json:"message"`
	Usage        Usage   `json:"usage"`
	FinishReason string  `json:"finishReason,omitempty"`
}

type ModelInfo struct {
	ID      string `json:"id"`
	OwnedBy string `json:"owned_by,omitempty"`
}

// Client is a minimal OpenAI-compatible client that runs strictly on the trusted host.
type Client interface {
	ChatStream(ctx context.Context, req ChatRequest, cb StreamCallbacks) (ChatResponse, error)
	ListModels(ctx context.Context) ([]ModelInfo, error)
}

type OpenAIClient struct {
	BaseURL      string
	APIKey       string
	ExtraHeaders map[string]string
	HTTPClient   *http.Client
}

func NewOpenAIClient(baseURL, apiKey string, extraHeaders map[string]string) *OpenAIClient {
	base := strings.TrimRight(strings.TrimSpace(baseURL), "/")
	if base == "" {
		base = "https://api.openai.com/v1"
	}
	return &OpenAIClient{
		BaseURL:      base,
		APIKey:       strings.TrimSpace(apiKey),
		ExtraHeaders: extraHeaders,
		HTTPClient:   &http.Client{Timeout: 0}, // streaming controlled via ctx
	}
}

func (c *OpenAIClient) applyHeaders(req *http.Request) {
	req.Header.Set("Content-Type", "application/json")
	if c.APIKey != "" {
		req.Header.Set("Authorization", "Bearer "+c.APIKey)
	}
	for k, v := range c.ExtraHeaders {
		if strings.TrimSpace(k) != "" {
			req.Header.Set(k, v)
		}
	}
}

func (c *OpenAIClient) ListModels(ctx context.Context) ([]ModelInfo, error) {
	reqCtx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	httpReq, err := http.NewRequestWithContext(reqCtx, http.MethodGet, c.BaseURL+"/models", nil)
	if err != nil {
		return nil, err
	}
	c.applyHeaders(httpReq)
	resp, err := c.HTTPClient.Do(httpReq)
	if err != nil {
		return nil, fmt.Errorf("list models: %w", err)
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if resp.StatusCode >= 300 {
		return nil, fmt.Errorf("list models HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(body)))
	}
	var payload struct {
		Data []ModelInfo `json:"data"`
	}
	if err := json.Unmarshal(body, &payload); err != nil {
		return nil, fmt.Errorf("parse models response: %w", err)
	}
	slices.SortFunc(payload.Data, func(a, b ModelInfo) int { return cmp.Compare(a.ID, b.ID) })
	return payload.Data, nil
}

func (c *OpenAIClient) ChatStream(ctx context.Context, req ChatRequest, cb StreamCallbacks) (ChatResponse, error) {
	wirePayload := map[string]any{
		"model":          req.Model,
		"messages":       req.Messages,
		"stream":         true,
		"stream_options": map[string]any{"include_usage": true},
	}
	if len(req.Tools) > 0 {
		wirePayload["tools"] = req.Tools
	}
	if req.Temperature != nil {
		wirePayload["temperature"] = *req.Temperature
	}
	if req.MaxTokens > 0 {
		wirePayload["max_tokens"] = req.MaxTokens
	}
	if strings.TrimSpace(req.ReasoningEffort) != "" {
		wirePayload["reasoning_effort"] = strings.TrimSpace(req.ReasoningEffort)
	}

	bodyBytes, err := json.Marshal(wirePayload)
	if err != nil {
		return ChatResponse{}, err
	}
	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, c.BaseURL+"/chat/completions", bytes.NewReader(bodyBytes))
	if err != nil {
		return ChatResponse{}, err
	}
	c.applyHeaders(httpReq)
	httpReq.Header.Set("Accept", "text/event-stream")

	resp, err := c.HTTPClient.Do(httpReq)
	if err != nil {
		return ChatResponse{}, fmt.Errorf("chat request failed: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode >= 300 {
		errBody, _ := io.ReadAll(io.LimitReader(resp.Body, 64<<10))
		return ChatResponse{}, fmt.Errorf("chat completions HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(errBody)))
	}

	// Support non-streaming JSON fallback if a local server ignores stream=true.
	if strings.Contains(strings.ToLower(resp.Header.Get("Content-Type")), "application/json") {
		return parseNonStreamingResponse(resp.Body, cb)
	}

	return parseSSEStream(resp.Body, cb)
}

func parseNonStreamingResponse(r io.Reader, cb StreamCallbacks) (ChatResponse, error) {
	raw, err := io.ReadAll(io.LimitReader(r, 16<<20))
	if err != nil {
		return ChatResponse{}, err
	}
	var payload struct {
		Choices []struct {
			Message      Message `json:"message"`
			FinishReason string  `json:"finish_reason"`
		} `json:"choices"`
		Usage Usage `json:"usage"`
	}
	if err := json.Unmarshal(raw, &payload); err != nil {
		return ChatResponse{}, fmt.Errorf("parse chat JSON: %w", err)
	}
	if len(payload.Choices) == 0 {
		return ChatResponse{}, fmt.Errorf("chat response had no choices")
	}
	msg := payload.Choices[0].Message
	if msg.Role == "" {
		msg.Role = "assistant"
	}
	if msg.ReasoningContent != "" && cb.OnReasoningDelta != nil {
		cb.OnReasoningDelta(msg.ReasoningContent)
	}
	if msg.Content != "" && cb.OnTextDelta != nil {
		cb.OnTextDelta(msg.Content)
	}
	return ChatResponse{
		Message:      msg,
		Usage:        payload.Usage,
		FinishReason: payload.Choices[0].FinishReason,
	}, nil
}

type sseChunk struct {
	Choices []struct {
		Delta struct {
			Role             string `json:"role,omitempty"`
			Content          string `json:"content,omitempty"`
			ReasoningContent string `json:"reasoning_content,omitempty"`
			Reasoning        string `json:"reasoning,omitempty"`
			ToolCalls        []struct {
				Index    int    `json:"index"`
				ID       string `json:"id,omitempty"`
				Type     string `json:"type,omitempty"`
				Function struct {
					Name      string `json:"name,omitempty"`
					Arguments string `json:"arguments,omitempty"`
				} `json:"function,omitempty"`
			} `json:"tool_calls,omitempty"`
		} `json:"delta"`
		FinishReason string `json:"finish_reason,omitempty"`
	} `json:"choices"`
	Usage *Usage `json:"usage,omitempty"`
}

func parseSSEStream(r io.Reader, cb StreamCallbacks) (ChatResponse, error) {
	scanner := bufio.NewScanner(r)
	scanner.Buffer(make([]byte, 64<<10), 4<<20)

	var contentBuf, reasoningBuf strings.Builder
	var finishReason string
	var usage Usage
	toolCalls := map[int]*ToolCall{}
	maxIdx := -1

	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" || strings.HasPrefix(line, ":") {
			continue
		}
		data, ok := strings.CutPrefix(line, "data:")
		if !ok {
			continue
		}
		data = strings.TrimSpace(data)
		if data == "" {
			continue
		}
		if data == "[DONE]" {
			break
		}
		var chunk sseChunk
		if err := json.Unmarshal([]byte(data), &chunk); err != nil {
			continue
		}
		if chunk.Usage != nil {
			usage = *chunk.Usage
		}
		for _, ch := range chunk.Choices {
			if ch.FinishReason != "" {
				finishReason = ch.FinishReason
			}
			rDelta := cmp.Or(ch.Delta.ReasoningContent, ch.Delta.Reasoning)
			if rDelta != "" {
				reasoningBuf.WriteString(rDelta)
				if cb.OnReasoningDelta != nil {
					cb.OnReasoningDelta(rDelta)
				}
			}
			if ch.Delta.Content != "" {
				contentBuf.WriteString(ch.Delta.Content)
				if cb.OnTextDelta != nil {
					cb.OnTextDelta(ch.Delta.Content)
				}
			}
			for _, tc := range ch.Delta.ToolCalls {
				idx := tc.Index
				if idx > maxIdx {
					maxIdx = idx
				}
				acc, exists := toolCalls[idx]
				if !exists {
					acc = &ToolCall{Type: cmp.Or(tc.Type, "function")}
					toolCalls[idx] = acc
				}
				if tc.ID != "" {
					acc.ID = tc.ID
				}
				if tc.Type != "" {
					acc.Type = tc.Type
				}
				if tc.Function.Name != "" {
					acc.Function.Name += tc.Function.Name
				}
				if tc.Function.Arguments != "" {
					acc.Function.Arguments += tc.Function.Arguments
				}
			}
		}
	}
	if err := scanner.Err(); err != nil {
		return ChatResponse{}, fmt.Errorf("read SSE stream: %w", err)
	}

	var orderedCalls []ToolCall
	for i := 0; i <= maxIdx; i++ {
		if tc, ok := toolCalls[i]; ok {
			if tc.ID == "" {
				tc.ID = fmt.Sprintf("call_%d", i+1)
			}
			if tc.Type == "" {
				tc.Type = "function"
			}
			orderedCalls = append(orderedCalls, *tc)
		}
	}

	return ChatResponse{
		Message: Message{
			Role:             "assistant",
			Content:          contentBuf.String(),
			ReasoningContent: reasoningBuf.String(),
			ToolCalls:        orderedCalls,
		},
		Usage:        usage,
		FinishReason: finishReason,
	}, nil
}
