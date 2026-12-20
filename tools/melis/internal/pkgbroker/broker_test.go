package pkgbroker

import (
	"strings"
	"testing"

	"github.com/sivteck/meliscode/tools/melis/internal/profile"
)

func TestParseAlpineAndDebianIndexes(t *testing.T) {
	apkText := "C:Q1deadbeef\nP:jq\nV:1.7.1-r0\nD:musl oniguruma\np:cmd:jq=1.7.1-r0\n\nP:oniguruma\nV:6.9.9-r0\n\n"
	aIdx := &cachedIndex{byName: map[string]*pkgEntry{}, provides: map[string]string{}}
	if err := parseAPKIndexText(strings.NewReader(apkText), "https://mirror/v3.21/main/aarch64", aIdx); err != nil {
		t.Fatalf("parseAPKIndexText: %v", err)
	}
	if aIdx.byName["jq"] == nil || !strings.HasSuffix(aIdx.byName["jq"].Download, "/jq-1.7.1-r0.apk") {
		t.Fatalf("unexpected alpine entry: %+v", aIdx.byName["jq"])
	}

	debText := "Package: jq\nVersion: 1.6-2.1\nFilename: pool/main/j/jq/jq_1.6-2.1_arm64.deb\nSHA256: abcdef\nDepends: libc6 (>= 2.17), libjq1 (= 1.6-2.1)\n\n"
	dIdx := &cachedIndex{byName: map[string]*pkgEntry{}, provides: map[string]string{}}
	if err := parseDebianPackagesText(strings.NewReader(debText), "https://deb.debian.org/debian", dIdx); err != nil {
		t.Fatalf("parseDebianPackagesText: %v", err)
	}
	if dIdx.byName["jq"] == nil || dIdx.byName["jq"].SHA256 != "abcdef" {
		t.Fatalf("unexpected debian entry: %+v", dIdx.byName["jq"])
	}
}

func TestBrokerPolicyEnforcesAllowAndDeny(t *testing.T) {
	b := &Broker{
		policy:   Policy{Distro: profile.DistroAlpine, Mode: profile.PkgCurated},
		allowSet: map[string]bool{"jq": true, "python3": true},
		denySet:  map[string]bool{"nmap": true, "sudo": true},
	}
	if err := b.CheckPolicy("jq"); err != nil {
		t.Fatalf("expected jq allowed: %v", err)
	}
	if err := b.CheckPolicy("nmap"); err == nil {
		t.Fatal("expected nmap denied")
	}
	if err := b.CheckPolicy("curl"); err == nil {
		t.Fatal("expected unallowlisted curl denied")
	}
}
