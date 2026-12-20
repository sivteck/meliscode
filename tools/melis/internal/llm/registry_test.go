package llm

import (
	"context"
	"os"
	"path/filepath"
	"testing"
)

func TestPiCompatibleModelsJSONAndResolution(t *testing.T) {
	dir := t.TempDir()
	modelsPath := filepath.Join(dir, "models.json")
	raw := `{
		"providers": {
			"openai": {
				"baseUrl": "https://api.openai.com/v1",
				"api": "openai-completions",
				"apiKey": "OPENAI_API_KEY",
				"models": [
					{ "id": "gpt-4.1", "name": "GPT-4.1", "contextWindow": 1047576 }
				]
			},
			"openrouter": {
				"baseUrl": "https://openrouter.ai/api/v1",
				"apiKey": "sk-or-literal",
				"models": [
					{ "id": "anthropic/claude-sonnet-4", "name": "Claude Sonnet 4", "reasoning": true, "contextWindow": 200000 }
				]
			}
		}
	}`
	if err := os.WriteFile(modelsPath, []byte(raw), 0o600); err != nil {
		t.Fatal(err)
	}

	mf, err := LoadModelsFile(modelsPath)
	if err != nil {
		t.Fatalf("LoadModelsFile: %v", err)
	}
	env := func(k string) (string, bool) {
		if k == "OPENAI_API_KEY" {
			return "sk-from-env", true
		}
		return "", false
	}

	ep1, err := ResolveEndpoint(mf.Providers, "openai/gpt-4.1", env)
	if err != nil {
		t.Fatalf("ResolveEndpoint openai: %v", err)
	}
	if ep1.APIKey != "sk-from-env" || ep1.ModelID != "gpt-4.1" || ep1.ContextWindow != 1047576 {
		t.Fatalf("unexpected openai endpoint: %+v", ep1)
	}

	ep2, err := ResolveEndpoint(mf.Providers, "openrouter/anthropic/claude-sonnet-4", env)
	if err != nil {
		t.Fatalf("ResolveEndpoint openrouter: %v", err)
	}
	if ep2.APIKey != "sk-or-literal" || ep2.ModelID != "anthropic/claude-sonnet-4" || !ep2.Reasoning {
		t.Fatalf("unexpected openrouter endpoint: %+v", ep2)
	}

	// Unset env var name must resolve to empty string, never sent literally.
	if got := ResolveAPIKey("UNSET_API_KEY", env); got != "" {
		t.Fatalf("expected empty for unset env var name, got %q", got)
	}

	catalog, authCount := BuildCatalog(context.Background(), mf.Providers, false, env)
	if authCount != 2 || len(catalog) != 2 {
		t.Fatalf("catalog len=%d authCount=%d: %+v", len(catalog), authCount, catalog)
	}
	if catalog[0].Slug != "openai/gpt-4.1" || catalog[1].Slug != "openrouter/anthropic/claude-sonnet-4" {
		t.Fatalf("unexpected catalog slugs: %+v", catalog)
	}
}
