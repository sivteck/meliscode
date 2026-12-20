package rpc

import (
	"bufio"
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"runtime"
	"strings"
	"sync"

	"github.com/sivteck/meliscode/tools/melis/internal/harness"
	"github.com/sivteck/meliscode/tools/melis/internal/llm"
	"github.com/sivteck/meliscode/tools/melis/internal/profile"
	"github.com/sivteck/meliscode/tools/melis/internal/rootfs"
	"github.com/sivteck/meliscode/tools/melis/internal/sandbox"
)

type Request struct {
	ID     string          `json:"id,omitempty"`
	Method string          `json:"method"`
	Params json.RawMessage `json:"params,omitempty"`
}

type Response struct {
	ID     string `json:"id,omitempty"`
	OK     bool   `json:"ok"`
	Result any    `json:"result,omitempty"`
	Error  string `json:"error,omitempty"`
}

type Notification struct {
	Event string `json:"event"`
	Data  any    `json:"data,omitempty"`
}

type managedSession struct {
	id         string
	sess       sandbox.Session
	agent      *harness.Agent
	prof       profile.Profile
	turnActive bool
	mu         sync.Mutex
}

// Server speaks newline-delimited JSON-RPC over an io.Reader/io.Writer pair (stdio).
type Server struct {
	Version  string
	DataDir  string
	in       io.Reader
	out      io.Writer
	writeMu  sync.Mutex
	mu       sync.Mutex
	sessions map[string]*managedSession
}

func NewServer(version, dataDir string, in io.Reader, out io.Writer) *Server {
	return &Server{
		Version:  cmp.Or(version, "0.1.0"),
		DataDir:  cmp.Or(strings.TrimSpace(dataDir), rootfs.StoreDir()),
		in:       in,
		out:      out,
		sessions: map[string]*managedSession{},
	}
}

func (s *Server) send(v any) error {
	raw, err := json.Marshal(v)
	if err != nil {
		return err
	}
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	_, err = s.out.Write(append(raw, '\n'))
	return err
}

func (s *Server) notify(event string, data any) {
	_ = s.send(Notification{Event: event, Data: data})
}

func (s *Server) Serve(ctx context.Context) error {
	defer s.destroyAll()
	scanner := bufio.NewScanner(s.in)
	scanner.Buffer(make([]byte, 64<<10), 8<<20)

	for scanner.Scan() {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		line := strings.TrimSpace(scanner.Text())
		if line == "" {
			continue
		}
		var req Request
		if err := json.Unmarshal([]byte(line), &req); err != nil {
			_ = s.send(Response{OK: false, Error: "invalid JSON request: " + err.Error()})
			continue
		}
		// Run session.turn asynchronously so session.steer / session.interrupt can arrive mid-turn.
		if req.Method == "session.turn" {
			go s.handleRequest(ctx, req)
			continue
		}
		s.handleRequest(ctx, req)
	}
	return scanner.Err()
}

func (s *Server) handleRequest(ctx context.Context, req Request) {
	res, err := s.dispatch(ctx, req.Method, req.Params)
	if err != nil {
		_ = s.send(Response{ID: req.ID, OK: false, Error: err.Error()})
		return
	}
	_ = s.send(Response{ID: req.ID, OK: true, Result: res})
}

func (s *Server) dispatch(ctx context.Context, method string, params json.RawMessage) (any, error) {
	switch method {
	case "initialize":
		return map[string]any{
			"name":         "melis",
			"version":      s.Version,
			"capabilities": sandbox.DetectCapabilities(s.DataDir),
		}, nil

	case "capabilities":
		return sandbox.DetectCapabilities(s.DataDir), nil

	case "profiles.defaults":
		return map[string]any{
			"profiles": profile.DefaultProfiles(),
			"groups":   profile.CuratedGroups,
		}, nil

	case "models.catalog":
		var p struct {
			ModelsConfigPath string                        `json:"modelsConfigPath"`
			Providers        map[string]llm.ProviderConfig `json:"providers"`
			Discover         bool                          `json:"discover"`
		}
		if len(params) > 0 {
			if err := json.Unmarshal(params, &p); err != nil {
				return nil, err
			}
		}
		fileModels, err := llm.LoadModelsFile(llm.DefaultModelsFilePath(s.DataDir, p.ModelsConfigPath))
		if err != nil {
			return nil, err
		}
		merged := llm.MergeProviders(fileModels.Providers, p.Providers)
		catalog, authCount := llm.BuildCatalog(ctx, merged, p.Discover, nil)
		return map[string]any{
			"models":                 catalog,
			"authenticatedProviders": authCount,
			"providerCount":          len(merged),
		}, nil

	case "models.list":
		var p struct {
			BaseURL      string            `json:"baseUrl"`
			APIKey       string            `json:"apiKey"`
			ExtraHeaders map[string]string `json:"extraHeaders"`
		}
		if len(params) > 0 {
			if err := json.Unmarshal(params, &p); err != nil {
				return nil, err
			}
		}
		client := llm.NewOpenAIClient(p.BaseURL, p.APIKey, p.ExtraHeaders)
		models, err := client.ListModels(ctx)
		if err != nil {
			return nil, err
		}
		return map[string]any{"models": models}, nil

	case "rootfs.ensure":
		var p struct {
			Distro profile.Distro `json:"distro"`
			Force  bool           `json:"force"`
		}
		if len(params) > 0 {
			if err := json.Unmarshal(params, &p); err != nil {
				return nil, err
			}
		}
		distro := cmp.Or(p.Distro, profile.DistroAlpine)
		dir, err := rootfs.Ensure(s.DataDir, distro, runtime.GOARCH, p.Force, func(format string, args ...any) {
			s.notify("rootfs.progress", map[string]any{
				"distro":  distro,
				"message": fmt.Sprintf(format, args...),
			})
		})
		if err != nil {
			return nil, err
		}
		return map[string]any{"distro": distro, "dir": dir, "ready": true}, nil

	case "session.create":
		return s.handleSessionCreate(params)

	case "session.turn":
		return s.handleSessionTurn(ctx, params)

	case "session.steer":
		var p struct {
			SessionID string `json:"sessionId"`
			Message   string `json:"message"`
		}
		if err := json.Unmarshal(params, &p); err != nil {
			return nil, err
		}
		ms, err := s.getSession(p.SessionID)
		if err != nil {
			return nil, err
		}
		ms.agent.Steer(p.Message)
		return map[string]any{"queued": true}, nil

	case "session.interrupt":
		var p struct {
			SessionID string `json:"sessionId"`
		}
		if err := json.Unmarshal(params, &p); err != nil {
			return nil, err
		}
		ms, err := s.getSession(p.SessionID)
		if err != nil {
			return nil, err
		}
		ms.agent.Interrupt()
		return map[string]any{"interrupted": true}, nil

	case "session.collect_outputs":
		var p struct {
			SessionID string `json:"sessionId"`
			DestDir   string `json:"destDir"`
		}
		if err := json.Unmarshal(params, &p); err != nil {
			return nil, err
		}
		ms, err := s.getSession(p.SessionID)
		if err != nil {
			return nil, err
		}
		arts, err := ms.sess.CollectOutputs(p.DestDir)
		if err != nil {
			return nil, err
		}
		return map[string]any{"artifacts": arts}, nil

	case "session.destroy":
		var p struct {
			SessionID string `json:"sessionId"`
		}
		if err := json.Unmarshal(params, &p); err != nil {
			return nil, err
		}
		return s.handleSessionDestroy(p.SessionID)

	case "session.list":
		s.mu.Lock()
		defer s.mu.Unlock()
		list := make([]sandbox.SessionInfo, 0, len(s.sessions))
		for _, ms := range s.sessions {
			list = append(list, ms.sess.Info())
		}
		return map[string]any{"sessions": list}, nil

	default:
		return nil, fmt.Errorf("unknown RPC method %q", method)
	}
}

func (s *Server) handleSessionCreate(params json.RawMessage) (any, error) {
	var p struct {
		SessionID        string                        `json:"sessionId"`
		ProjectDir       string                        `json:"projectDir"`
		InputFiles       []string                      `json:"inputFiles"`
		ArtifactDestDir  string                        `json:"artifactDestDir"`
		Profile          profile.Profile               `json:"profile"`
		ModelsConfigPath string                        `json:"modelsConfigPath"`
		Providers        map[string]llm.ProviderConfig `json:"providers"`
		BaseURL          string                        `json:"baseUrl"`
		APIKey           string                        `json:"apiKey"`
		ExtraHeaders     map[string]string             `json:"extraHeaders"`
		Model            string                        `json:"model"`
		ContextWindow    int                           `json:"contextWindow"`
		ReasoningEffort  string                        `json:"reasoningEffort"`
		ExtraSystemNote  string                        `json:"extraSystemNote"`
	}
	if err := json.Unmarshal(params, &p); err != nil {
		return nil, err
	}
	if p.Profile.ID == "" {
		p.Profile = profile.DefaultProfiles()[0]
	}
	sess, err := sandbox.StartSession(sandbox.SessionConfig{
		SessionID:  p.SessionID,
		DataDir:    s.DataDir,
		ProjectDir: p.ProjectDir,
		InputFiles: p.InputFiles,
		Profile:    p.Profile,
	})
	if err != nil {
		return nil, err
	}
	baseURL, apiKey, headers, modelID, ctxWin := p.BaseURL, p.APIKey, p.ExtraHeaders, cmp.Or(strings.TrimSpace(p.Model), "gpt-4.1-mini"), p.ContextWindow
	if baseURL == "" {
		fileModels, _ := llm.LoadModelsFile(llm.DefaultModelsFilePath(s.DataDir, p.ModelsConfigPath))
		merged := llm.MergeProviders(fileModels.Providers, p.Providers)
		if len(merged) > 0 {
			if ep, err := llm.ResolveEndpoint(merged, modelID, nil); err == nil {
				baseURL, apiKey, headers, modelID = ep.BaseURL, ep.APIKey, ep.Headers, ep.ModelID
				if ctxWin == 0 {
					ctxWin = ep.ContextWindow
				}
			}
		}
	}
	client := llm.NewOpenAIClient(baseURL, apiKey, headers)
	agent := harness.NewAgent(harness.Config{
		Model:           modelID,
		ContextWindow:   ctxWin,
		ReasoningEffort: p.ReasoningEffort,
		ArtifactDestDir: p.ArtifactDestDir,
		Profile:         p.Profile.Normalized(),
		ExtraSystemNote: p.ExtraSystemNote,
	}, client, sess)

	info := sess.Info()
	s.mu.Lock()
	s.sessions[info.ID] = &managedSession{id: info.ID, sess: sess, agent: agent, prof: p.Profile.Normalized()}
	s.mu.Unlock()
	return info, nil
}

func (s *Server) handleSessionTurn(ctx context.Context, params json.RawMessage) (any, error) {
	var p struct {
		SessionID       string            `json:"sessionId"`
		TurnID          string            `json:"turnId"`
		Prompt          string            `json:"prompt"`
		BaseURL         string            `json:"baseUrl,omitempty"`
		APIKey          string            `json:"apiKey,omitempty"`
		ExtraHeaders    map[string]string `json:"extraHeaders,omitempty"`
		Model           string            `json:"model,omitempty"`
		ContextWindow   int               `json:"contextWindow,omitempty"`
		ReasoningEffort string            `json:"reasoningEffort,omitempty"`
	}
	if err := json.Unmarshal(params, &p); err != nil {
		return nil, err
	}
	ms, err := s.getSession(p.SessionID)
	if err != nil {
		return nil, err
	}
	ms.mu.Lock()
	if ms.turnActive {
		ms.mu.Unlock()
		return nil, fmt.Errorf("session %s already has an active turn; use session.steer or session.interrupt", p.SessionID)
	}
	ms.turnActive = true
	ms.mu.Unlock()
	defer func() {
		ms.mu.Lock()
		ms.turnActive = false
		ms.mu.Unlock()
	}()

	if strings.TrimSpace(p.BaseURL) != "" || strings.TrimSpace(p.Model) != "" || strings.TrimSpace(p.ReasoningEffort) != "" {
		var nextClient llm.Client
		if strings.TrimSpace(p.BaseURL) != "" {
			nextClient = llm.NewOpenAIClient(p.BaseURL, p.APIKey, p.ExtraHeaders)
		}
		ms.agent.UpdateModel(nextClient, p.Model, p.ContextWindow, p.ReasoningEffort)
	}

	res, err := ms.agent.RunTurn(ctx, p.TurnID, p.Prompt, func(ev harness.Event) {
		s.notify("harness.event", ev)
	})
	if err != nil {
		return nil, err
	}
	return res, nil
}

func (s *Server) handleSessionDestroy(id string) (any, error) {
	s.mu.Lock()
	ms, ok := s.sessions[id]
	delete(s.sessions, id)
	s.mu.Unlock()
	if !ok {
		return map[string]any{"destroyed": false}, nil
	}
	ms.agent.Interrupt()
	err := ms.sess.Destroy()
	return map[string]any{"destroyed": true}, err
}

func (s *Server) getSession(id string) (*managedSession, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	ms, ok := s.sessions[id]
	if !ok {
		return nil, fmt.Errorf("session %q not found", id)
	}
	return ms, nil
}

func (s *Server) destroyAll() {
	s.mu.Lock()
	all := make([]*managedSession, 0, len(s.sessions))
	for _, ms := range s.sessions {
		all = append(all, ms)
	}
	s.sessions = map[string]*managedSession{}
	s.mu.Unlock()
	for _, ms := range all {
		ms.agent.Interrupt()
		_ = ms.sess.Destroy()
	}
}
