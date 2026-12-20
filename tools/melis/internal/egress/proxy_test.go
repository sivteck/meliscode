package egress

import (
	"net"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestDomainMatchingAndForbiddenIPs(t *testing.T) {
	if !MatchDomain("api.github.com", []string{"api.github.com"}) {
		t.Fatal("exact domain match failed")
	}
	if !MatchDomain("files.pypi.org", []string{"*.pypi.org"}) {
		t.Fatal("wildcard domain match failed")
	}
	if MatchDomain("pypi.org", []string{"*.pypi.org"}) {
		t.Fatal("wildcard should not match bare apex")
	}
	for _, raw := range []string{"127.0.0.1", "10.0.0.1", "169.254.169.254", "192.168.1.146", "::1", "fc00::1"} {
		if !IsForbiddenIP(net.ParseIP(raw)) {
			t.Fatalf("expected IP %s to be forbidden", raw)
		}
	}
	if IsForbiddenIP(net.ParseIP("1.1.1.1")) {
		t.Fatal("public IP 1.1.1.1 should be allowed")
	}
}

func TestProxyBlocksUnallowlistedDomain(t *testing.T) {
	p := New()
	tok, revoke, err := p.MintGrant(Grant{
		SessionID:      "sess-1",
		AllowedDomains: []string{"registry.npmjs.org"},
		AllowedMethods: []string{"GET"},
		AllowedPorts:   []int{80, 443},
	})
	if err != nil {
		t.Fatalf("MintGrant: %v", err)
	}
	defer revoke()

	req := httptest.NewRequest(http.MethodGet, "http://evil.example.com/secret", nil)
	req.Header.Set("Proxy-Authorization", "Bearer "+tok)
	rec := httptest.NewRecorder()
	p.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for unallowlisted domain, got %d", rec.Code)
	}
}
