package profile

import (
	"slices"
	"testing"
)

func TestDefaultProfilesValid(t *testing.T) {
	profiles := DefaultProfiles()
	if len(profiles) < 3 {
		t.Fatalf("expected at least 3 default profiles, got %d", len(profiles))
	}
	for _, p := range profiles {
		if err := p.Validate(); err != nil {
			t.Fatalf("default profile %q failed validation: %v", p.ID, err)
		}
	}
}

func TestProfileRejectsUnsafeSettings(t *testing.T) {
	base := DefaultProfiles()[0]

	badDomain := base
	badDomain.Domains = []string{"127.0.0.1"}
	if err := badDomain.Validate(); err == nil {
		t.Fatal("expected IP domain to be rejected")
	}

	badLocal := base
	badLocal.Domains = []string{"api.localhost"}
	if err := badLocal.Validate(); err == nil {
		t.Fatal("expected .localhost domain to be rejected")
	}

	badPkg := base
	badPkg.ExtraPkgs = []string{"nmap"}
	if err := badPkg.Validate(); err == nil {
		t.Fatal("expected denied package nmap to be rejected")
	}

	badEnv := base
	badEnv.ExtraEnv = []EnvEntry{{Key: "OPENAI_API_KEY", Value: "sk-123"}}
	if err := badEnv.Validate(); err == nil {
		t.Fatal("expected secret env key to be rejected")
	}
}

func TestResolvedPackagesRespectsDistroAndDenylist(t *testing.T) {
	p := DefaultProfiles()[1] // Debian data
	p.DeniedPkgs = []string{"curl"}
	pkgs := p.ResolvedAllowedPackages()
	if slices.Contains(pkgs, "curl") {
		t.Fatal("expected denied package curl to be excluded")
	}
	if !slices.Contains(pkgs, "python3-pandas") {
		t.Fatal("expected python3-pandas in debian data profile")
	}
}
