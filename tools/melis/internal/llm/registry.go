package llm

import (
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
)

// Pi-compatible models.json schema:
//
//	{
//	  "providers": {
//	    "openai": {
//	      "baseUrl": "https://api.openai.com/v1",
//	      "api": "openai-completions",
//	      "apiKey": "OPENAI_API_KEY",
//	      "models": [{ "id": "gpt-4.1", "name": "GPT-4.1", "reasoning": false, "contextWindow": 1047576 }]
//	    }
//	  }
//	}
type ModelsFile struct {
	Providers map[string]ProviderConfig `json:"providers"`
}

type ProviderConfig struct {
	Name           string            `json:"name,omitempty"`
	BaseURL        string            `json:"baseUrl"`
	API            string            `json:"api,omitempty"` // openai-completions (default)
	APIKey         string            `json:"apiKey,omitempty"`
	Headers        map[string]string `json:"headers,omitempty"`
	DiscoverModels bool              `json:"discoverModels,omitempty"`
	Models         []ModelSpec       `json:"models,omitempty"`
}

type ModelSpec struct {
	ID            string `json:"id"`
	Name          string `json:"name,omitempty"`
	Reasoning     bool   `json:"reasoning,omitempty"`
	ContextWindow int    `json:"contextWindow,omitempty"`
	MaxTokens     int    `json:"maxTokens,omitempty"`
}

type CatalogModel struct {
	Slug          string `json:"slug"` // "<provider>/<modelId>"
	Provider      string `json:"provider"`
	ID            string `json:"id"`
	Name          string `json:"name"`
	Reasoning     bool   `json:"reasoning,omitempty"`
	ContextWindow int    `json:"contextWindow,omitempty"`
	MaxTokens     int    `json:"maxTokens,omitempty"`
}

type ResolvedEndpoint struct {
	ProviderID    string
	ModelID       string
	BaseURL       string
	APIKey        string
	Headers       map[string]string
	ContextWindow int
	MaxTokens     int
	Reasoning     bool
}

var envVarNameRe = regexp.MustCompile(`^[A-Z][A-Z0-9_]{1,127}$`)

// ResolveAPIKey follows Pi's convention: if apiKey looks like an env var name (e.g. OPENAI_API_KEY)
// and that variable is set in the host environment, return its value; otherwise treat as literal.
func ResolveAPIKey(raw string, lookupEnv func(string) (string, bool)) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return ""
	}
	if lookupEnv == nil {
		lookupEnv = os.LookupEnv
	}
	if envVarNameRe.MatchString(trimmed) {
		if val, ok := lookupEnv(trimmed); ok {
			return strings.TrimSpace(val)
		}
		// Unset env var name should not be sent literally as a Bearer token.
		return ""
	}
	return trimmed
}

func IsLocalBaseURL(baseURL string) bool {
	low := strings.ToLower(strings.TrimSpace(baseURL))
	return strings.Contains(low, "://localhost") ||
		strings.Contains(low, "://127.0.0.1") ||
		strings.Contains(low, "://[::1]")
}

// DefaultModelsFilePath returns <dataDir>/models.json (or explicit override).
func DefaultModelsFilePath(dataDir, overridePath string) string {
	if s := strings.TrimSpace(overridePath); s != "" {
		return s
	}
	return filepath.Join(dataDir, "models.json")
}

// LoadModelsFile reads a Pi-compatible models.json file. Missing files return an empty map without error.
func LoadModelsFile(path string) (ModelsFile, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		if os.IsNotExist(err) {
			return ModelsFile{Providers: map[string]ProviderConfig{}}, nil
		}
		return ModelsFile{}, fmt.Errorf("read models file %s: %w", path, err)
	}
	var mf ModelsFile
	if err := json.Unmarshal(raw, &mf); err != nil {
		return ModelsFile{}, fmt.Errorf("parse models file %s: %w", path, err)
	}
	if mf.Providers == nil {
		mf.Providers = map[string]ProviderConfig{}
	}
	return mf, nil
}

// MergeProviders combines file-loaded providers with runtime/settings overrides (override wins per provider ID).
func MergeProviders(base, overrides map[string]ProviderConfig) map[string]ProviderConfig {
	out := make(map[string]ProviderConfig, len(base)+len(overrides))
	for id, cfg := range base {
		norm := strings.ToLower(strings.TrimSpace(id))
		if norm != "" {
			out[norm] = cfg
		}
	}
	for id, cfg := range overrides {
		norm := strings.ToLower(strings.TrimSpace(id))
		if norm != "" {
			out[norm] = cfg
		}
	}
	return out
}

// SplitModelSlug parses "<provider>/<modelId>" (preserving slashes inside modelId, e.g. "openrouter/anthropic/claude-sonnet-4").
func SplitModelSlug(slug string) (providerID, modelID string, ok bool) {
	s := strings.TrimSpace(slug)
	idx := strings.IndexByte(s, '/')
	if idx <= 0 || idx >= len(s)-1 {
		return "", s, false
	}
	return strings.ToLower(strings.TrimSpace(s[:idx])), strings.TrimSpace(s[idx+1:]), true
}

// ResolveEndpoint resolves a "<provider>/<model>" slug against the merged provider registry.
func ResolveEndpoint(providers map[string]ProviderConfig, modelSlug string, lookupEnv func(string) (string, bool)) (ResolvedEndpoint, error) {
	provID, modelID, hasSlash := SplitModelSlug(modelSlug)
	var cfg ProviderConfig
	var ok bool
	if hasSlash {
		cfg, ok = providers[provID]
	} else {
		// Search providers for a matching declared model ID, or fall back to first provider.
		for id, p := range providers {
			for _, m := range p.Models {
				if m.ID == modelID {
					provID, cfg, ok = id, p, true
					break
				}
			}
			if ok {
				break
			}
		}
		if !ok && len(providers) > 0 {
			keys := sortedKeys(providers)
			provID = keys[0]
			cfg = providers[provID]
			ok = true
		}
	}
	if !ok {
		return ResolvedEndpoint{}, fmt.Errorf("provider %q not found in Melis LLM provider registry", cmp.Or(provID, modelSlug))
	}
	ep := ResolvedEndpoint{
		ProviderID:    provID,
		ModelID:       modelID,
		BaseURL:       strings.TrimSpace(cfg.BaseURL),
		APIKey:        ResolveAPIKey(cfg.APIKey, lookupEnv),
		Headers:       cfg.Headers,
		ContextWindow: 128000,
	}
	for _, m := range cfg.Models {
		if m.ID == modelID {
			if m.ContextWindow > 0 {
				ep.ContextWindow = m.ContextWindow
			}
			ep.MaxTokens = m.MaxTokens
			ep.Reasoning = m.Reasoning
			break
		}
	}
	return ep, nil
}

// BuildCatalog collects static and optionally discovered models across all configured providers.
func BuildCatalog(ctx context.Context, providers map[string]ProviderConfig, discover bool, lookupEnv func(string) (string, bool)) ([]CatalogModel, int) {
	var out []CatalogModel
	seen := map[string]bool{}
	authCount := 0

	for _, provID := range sortedKeys(providers) {
		cfg := providers[provID]
		apiKey := ResolveAPIKey(cfg.APIKey, lookupEnv)
		hasAuth := apiKey != "" || IsLocalBaseURL(cfg.BaseURL)
		if hasAuth {
			authCount++
		}
		for _, m := range cfg.Models {
			id := strings.TrimSpace(m.ID)
			if id == "" {
				continue
			}
			slug := provID + "/" + id
			if seen[slug] {
				continue
			}
			seen[slug] = true
			out = append(out, CatalogModel{
				Slug:          slug,
				Provider:      provID,
				ID:            id,
				Name:          cmp.Or(strings.TrimSpace(m.Name), id),
				Reasoning:     m.Reasoning,
				ContextWindow: m.ContextWindow,
				MaxTokens:     m.MaxTokens,
			})
		}
		if discover && cfg.DiscoverModels && hasAuth && strings.TrimSpace(cfg.BaseURL) != "" {
			client := NewOpenAIClient(cfg.BaseURL, apiKey, cfg.Headers)
			if listed, err := client.ListModels(ctx); err == nil {
				added := 0
				for _, m := range listed {
					id := strings.TrimSpace(m.ID)
					if id == "" {
						continue
					}
					slug := provID + "/" + id
					if seen[slug] {
						continue
					}
					seen[slug] = true
					out = append(out, CatalogModel{
						Slug:     slug,
						Provider: provID,
						ID:       id,
						Name:     id,
					})
					added++
					if added >= 30 {
						break
					}
				}
			}
		}
	}
	return out, authCount
}

func sortedKeys(m map[string]ProviderConfig) []string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	slices.Sort(keys)
	return keys
}
