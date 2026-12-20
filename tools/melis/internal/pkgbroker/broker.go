package pkgbroker

import (
	"archive/tar"
	"bufio"
	"bytes"
	"cmp"
	"compress/gzip"
	"crypto/sha1"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/sivteck/meliscode/tools/melis/internal/overlay"
	"github.com/sivteck/meliscode/tools/melis/internal/profile"
	"github.com/sivteck/meliscode/tools/melis/internal/protocol"
)

const (
	DefaultAlpineMirror     = "https://dl-cdn.alpinelinux.org/alpine"
	DefaultAlpineBranch     = "v3.21"
	DefaultDebianMirror     = "https://deb.debian.org/debian"
	DefaultDebianSuite      = "bookworm"
	DefaultMaxUpperDirBytes = 512 << 20
	SandboxPkgSock          = "/run/melis-exec/pkg.sock"
	SandboxPkgStageDir      = "/run/melis-exec/pkg-stage"
)

var validPkgRe = regexp.MustCompile(`^[a-z0-9][a-z0-9+._-]{0,127}$`)

type InstallFunc func(req protocol.PkgInstallRequest) (protocol.PkgInstallResponse, error)

type AuditEntry struct {
	Timestamp time.Time `json:"timestamp"`
	Manager   string    `json:"manager"` // apk | apt
	Action    string    `json:"action"`
	Package   string    `json:"package"`
	Allowed   bool      `json:"allowed"`
	Reason    string    `json:"reason"`
}

type Policy struct {
	Distro           profile.Distro
	Mode             profile.PkgMode
	MirrorURL        string
	CacheDir         string
	UpperDir         string
	AllowedPackages  []string
	DeniedPackages   []string
	MaxUpperDirBytes int64
}

type pkgEntry struct {
	Name       string
	Version    string
	Download   string // full URL or relative path
	SHA256     string
	APKCheckQ1 string // Alpine Q1 base64-sha1 checksum
	Depends    []string
	Provides   []string
}

type cachedIndex struct {
	byName   map[string]*pkgEntry
	provides map[string]string
	loadedAt time.Time
}

var (
	idxMu       sync.RWMutex
	idxCache    = map[string]*cachedIndex{}
	brokerHTTP  = &http.Client{Timeout: 2 * time.Minute}
)

type Broker struct {
	arch      string
	sockPath  string
	stageDir  string
	cacheDir  string
	policy    Policy
	installFn InstallFunc
	ln        net.Listener

	mu        sync.Mutex
	installed map[string]bool
	allowSet  map[string]bool
	denySet   map[string]bool
	onAudit   func(AuditEntry)
}

func Start(arch string, pol Policy, sockPath, stageDir string, worldWritable bool, installFn InstallFunc) (*Broker, error) {
	if pol.Distro == "" {
		pol.Distro = profile.DistroAlpine
	}
	if pol.MaxUpperDirBytes <= 0 {
		pol.MaxUpperDirBytes = DefaultMaxUpperDirBytes
	}
	if pol.MirrorURL == "" {
		if pol.Distro == profile.DistroDebian {
			pol.MirrorURL = DefaultDebianMirror
		} else {
			pol.MirrorURL = DefaultAlpineMirror
		}
	}
	cacheDir := cmp.Or(strings.TrimSpace(pol.CacheDir), filepath.Join(os.TempDir(), "melis-pkg-cache", string(pol.Distro)+"-"+arch))
	_ = os.MkdirAll(cacheDir, 0o755)
	_ = os.MkdirAll(stageDir, 0o755)

	allow := map[string]bool{}
	for _, p := range pol.AllowedPackages {
		allow[strings.ToLower(strings.TrimSpace(p))] = true
	}
	deny := map[string]bool{}
	for _, p := range profile.HardDeniedPkgs {
		deny[p] = true
	}
	for _, p := range pol.DeniedPackages {
		deny[strings.ToLower(strings.TrimSpace(p))] = true
	}

	_ = os.Remove(sockPath)
	ln, err := net.Listen("unix", sockPath)
	if err != nil {
		return nil, err
	}
	if worldWritable {
		_ = os.Chmod(sockPath, 0o666)
	} else {
		_ = os.Chmod(sockPath, 0o600)
	}

	b := &Broker{
		arch:      arch,
		sockPath:  sockPath,
		stageDir:  stageDir,
		cacheDir:  cacheDir,
		policy:    pol,
		installFn: installFn,
		ln:        ln,
		installed: map[string]bool{},
		allowSet:  allow,
		denySet:   deny,
	}
	go b.serve()
	return b, nil
}

func (b *Broker) SetAuditCallback(fn func(AuditEntry)) {
	b.mu.Lock()
	b.onAudit = fn
	b.mu.Unlock()
}

func (b *Broker) Close() error {
	if b == nil {
		return nil
	}
	var err error
	if b.ln != nil {
		err = b.ln.Close()
	}
	_ = os.Remove(b.sockPath)
	return err
}

func (b *Broker) managerName() string {
	if b.policy.Distro == profile.DistroDebian {
		return "apt"
	}
	return "apk"
}

func (b *Broker) audit(action, pkg string, allowed bool, reason string) {
	b.mu.Lock()
	cb := b.onAudit
	b.mu.Unlock()
	if cb != nil {
		cb(AuditEntry{
			Timestamp: time.Now().UTC(),
			Manager:   b.managerName(),
			Action:    action,
			Package:   pkg,
			Allowed:   allowed,
			Reason:    reason,
		})
	}
}

func (b *Broker) serve() {
	for {
		conn, err := b.ln.Accept()
		if err != nil {
			return
		}
		go b.handleConn(conn)
	}
}

func (b *Broker) handleConn(conn net.Conn) {
	defer conn.Close()
	var req protocol.PkgShimRequest
	if err := protocol.ReadFrame(conn, &req); err != nil {
		return
	}
	resp := b.HandleShimRequest(req)
	_ = protocol.WriteFrame(conn, resp)
}

func (b *Broker) HandleShimRequest(req protocol.PkgShimRequest) protocol.PkgShimResponse {
	action := strings.ToLower(strings.TrimSpace(req.Action))
	if action == "update" {
		return protocol.PkgShimResponse{ExitCode: 0, Stdout: fmt.Sprintf("melis-pkgbroker (%s): index managed by host.\n", b.managerName())}
	}
	if action != "install" && action != "add" {
		return protocol.PkgShimResponse{ExitCode: 1, Stderr: fmt.Sprintf("melis-pkgbroker: unsupported %s action %q (only install/add and update are allowed)\n", b.managerName(), req.Action)}
	}
	var requested []string
	for _, a := range req.Args {
		if strings.HasPrefix(a, "-") || strings.TrimSpace(a) == "" {
			continue
		}
		requested = append(requested, strings.TrimSpace(a))
	}
	if len(requested) == 0 {
		return protocol.PkgShimResponse{ExitCode: 0, Stdout: "0 packages requested.\n"}
	}
	installed, err := b.InstallPackages(requested)
	if err != nil {
		return protocol.PkgShimResponse{ExitCode: 1, Stderr: err.Error() + "\n"}
	}
	return protocol.PkgShimResponse{
		ExitCode: 0,
		Stdout:   fmt.Sprintf("melis-pkgbroker (%s): installed %d package(s): %s\n", b.managerName(), len(installed), strings.Join(installed, ", ")),
	}
}

func (b *Broker) CheckPolicy(pkg string) error {
	norm := strings.ToLower(strings.TrimSpace(pkg))
	if !validPkgRe.MatchString(norm) {
		return fmt.Errorf("invalid package name %q", pkg)
	}
	if b.policy.Mode == profile.PkgDisabled {
		return fmt.Errorf("package installation disabled by sandbox profile")
	}
	if b.denySet[norm] {
		return fmt.Errorf("package %q is blocked by sandbox security policy", norm)
	}
	if !b.allowSet[norm] {
		return fmt.Errorf("package %q is not in sandbox profile allowlist", norm)
	}
	return nil
}

func (b *Broker) InstallPackages(pkgs []string) ([]string, error) {
	if b.policy.UpperDir != "" {
		if sz, err := overlay.DirSizeBytes(b.policy.UpperDir); err == nil && sz >= b.policy.MaxUpperDirBytes {
			return nil, fmt.Errorf("overlay upperdir quota exceeded (%d >= %d bytes)", sz, b.policy.MaxUpperDirBytes)
		}
	}
	var clean []string
	for _, raw := range pkgs {
		norm := strings.ToLower(strings.TrimSpace(raw))
		if err := b.CheckPolicy(norm); err != nil {
			b.audit("install", norm, false, err.Error())
			return nil, err
		}
		clean = append(clean, norm)
	}

	idx, err := b.loadIndex()
	if err != nil {
		return nil, fmt.Errorf("load %s package index: %w", b.managerName(), err)
	}

	resolved, err := b.resolveClosure(idx, clean)
	if err != nil {
		return nil, err
	}

	var stagedFiles []string
	var newlyInstalled []string
	for _, entry := range resolved {
		b.mu.Lock()
		already := b.installed[entry.Name]
		b.mu.Unlock()
		if already {
			continue
		}
		localPath, err := b.downloadAndVerify(entry)
		if err != nil {
			b.audit("download", entry.Name, false, err.Error())
			return nil, err
		}
		base := filepath.Base(localPath)
		stageTarget := filepath.Join(b.stageDir, base)
		if err := copyFile(localPath, stageTarget); err != nil {
			return nil, err
		}
		stagedFiles = append(stagedFiles, filepath.Join(SandboxPkgStageDir, base))
		newlyInstalled = append(newlyInstalled, entry.Name)
	}
	if len(stagedFiles) == 0 {
		return nil, nil
	}
	if b.installFn == nil {
		return nil, fmt.Errorf("no sandbox package install handler registered")
	}
	resp, err := b.installFn(protocol.PkgInstallRequest{
		Manager: b.managerName(),
		Files:   stagedFiles,
	})
	if err != nil {
		return nil, err
	}
	if resp.ExitCode != 0 {
		return nil, fmt.Errorf("%s install failed (exit %d): %s %s", b.managerName(), resp.ExitCode, resp.Error, resp.Output)
	}
	b.mu.Lock()
	for _, name := range newlyInstalled {
		b.installed[name] = true
	}
	b.mu.Unlock()
	for _, name := range newlyInstalled {
		b.audit("install", name, true, "verified & installed offline")
	}
	return newlyInstalled, nil
}

func (b *Broker) resolveClosure(idx *cachedIndex, roots []string) ([]*pkgEntry, error) {
	seen := map[string]bool{}
	var order []*pkgEntry
	var visit func(name string, depth int) error
	visit = func(name string, depth int) error {
		if depth > 24 {
			return nil
		}
		norm := strings.ToLower(strings.TrimSpace(name))
		if norm == "" || seen[norm] {
			return nil
		}
		if b.denySet[norm] {
			return fmt.Errorf("transitive dependency %q is blocked by sandbox security policy", norm)
		}
		entry := idx.byName[norm]
		if entry == nil {
			if prov, ok := idx.provides[norm]; ok {
				entry = idx.byName[prov]
			}
		}
		if entry == nil {
			if depth == 0 {
				return fmt.Errorf("package %q not found in %s index", name, b.managerName())
			}
			return nil
		}
		if seen[entry.Name] {
			return nil
		}
		seen[entry.Name] = true
		for _, dep := range entry.Depends {
			if err := visit(dep, depth+1); err != nil {
				return err
			}
		}
		order = append(order, entry)
		return nil
	}
	for _, r := range roots {
		if err := visit(r, 0); err != nil {
			return nil, err
		}
	}
	return order, nil
}

func (b *Broker) loadIndex() (*cachedIndex, error) {
	key := fmt.Sprintf("%s:%s:%s", b.policy.Distro, b.arch, b.policy.MirrorURL)
	idxMu.RLock()
	if cur, ok := idxCache[key]; ok && time.Since(cur.loadedAt) < 30*time.Minute {
		idxMu.RUnlock()
		return cur, nil
	}
	idxMu.RUnlock()

	var idx *cachedIndex
	var err error
	if b.policy.Distro == profile.DistroDebian {
		idx, err = fetchDebianIndex(b.policy.MirrorURL, b.arch)
	} else {
		idx, err = fetchAlpineIndex(b.policy.MirrorURL, b.arch)
	}
	if err != nil {
		return nil, err
	}
	idxMu.Lock()
	idxCache[key] = idx
	idxMu.Unlock()
	return idx, nil
}

func alpineArch(goarch string) string {
	if goarch == "arm64" {
		return "aarch64"
	}
	return "x86_64"
}

func fetchAlpineIndex(mirror, goarch string) (*cachedIndex, error) {
	arch := alpineArch(goarch)
	idx := &cachedIndex{byName: map[string]*pkgEntry{}, provides: map[string]string{}, loadedAt: time.Now()}
	for _, repo := range []string{"main", "community"} {
		u := fmt.Sprintf("%s/%s/%s/%s/APKINDEX.tar.gz", strings.TrimRight(mirror, "/"), DefaultAlpineBranch, repo, arch)
		resp, err := brokerHTTP.Get(u)
		if err != nil {
			return nil, err
		}
		if resp.StatusCode != http.StatusOK {
			resp.Body.Close()
			return nil, fmt.Errorf("alpine index %s: HTTP %d", repo, resp.StatusCode)
		}
		err = parseAlpineIndexTarGz(resp.Body, fmt.Sprintf("%s/%s/%s/%s", strings.TrimRight(mirror, "/"), DefaultAlpineBranch, repo, arch), idx)
		resp.Body.Close()
		if err != nil {
			return nil, err
		}
	}
	return idx, nil
}

func parseAlpineIndexTarGz(r io.Reader, baseURL string, idx *cachedIndex) error {
	gz, err := gzip.NewReader(r)
	if err != nil {
		return err
	}
	defer gz.Close()
	tr := tar.NewReader(gz)
	for {
		hdr, err := tr.Next()
		if err == io.EOF {
			return nil
		}
		if err != nil {
			return err
		}
		if hdr.Name != "APKINDEX" {
			continue
		}
		return parseAPKIndexText(tr, baseURL, idx)
	}
}

func parseAPKIndexText(r io.Reader, baseURL string, idx *cachedIndex) error {
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 64<<10), 2<<20)
	cur := &pkgEntry{}
	flush := func() {
		if cur.Name == "" || cur.Version == "" {
			cur = &pkgEntry{}
			return
		}
		cur.Download = fmt.Sprintf("%s/%s-%s.apk", baseURL, cur.Name, cur.Version)
		idx.byName[cur.Name] = cur
		for _, prov := range cur.Provides {
			idx.provides[prov] = cur.Name
		}
		cur = &pkgEntry{}
	}
	for sc.Scan() {
		line := sc.Text()
		if line == "" {
			flush()
			continue
		}
		if len(line) < 2 || line[1] != ':' {
			continue
		}
		val := strings.TrimSpace(line[2:])
		switch line[0] {
		case 'P':
			cur.Name = strings.ToLower(val)
		case 'V':
			cur.Version = val
		case 'C':
			cur.APKCheckQ1 = val
		case 'D':
			for _, tok := range strings.Fields(val) {
				if strings.HasPrefix(tok, "!") || strings.HasPrefix(tok, "so:") || strings.HasPrefix(tok, "cmd:") || strings.HasPrefix(tok, "pc:") {
					continue
				}
				dep := stripVersionOp(tok)
				if dep != "" {
					cur.Depends = append(cur.Depends, strings.ToLower(dep))
				}
			}
		case 'p':
			for _, tok := range strings.Fields(val) {
				p := stripVersionOp(tok)
				if p != "" {
					cur.Provides = append(cur.Provides, strings.ToLower(p))
				}
			}
		}
	}
	flush()
	return sc.Err()
}

func fetchDebianIndex(mirror, goarch string) (*cachedIndex, error) {
	u := fmt.Sprintf("%s/dists/%s/main/binary-%s/Packages.gz", strings.TrimRight(mirror, "/"), DefaultDebianSuite, goarch)
	resp, err := brokerHTTP.Get(u)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("debian index HTTP %d", resp.StatusCode)
	}
	gz, err := gzip.NewReader(resp.Body)
	if err != nil {
		return nil, err
	}
	defer gz.Close()
	idx := &cachedIndex{byName: map[string]*pkgEntry{}, provides: map[string]string{}, loadedAt: time.Now()}
	if err := parseDebianPackagesText(gz, strings.TrimRight(mirror, "/"), idx); err != nil {
		return nil, err
	}
	return idx, nil
}

func parseDebianPackagesText(r io.Reader, mirror string, idx *cachedIndex) error {
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 64<<10), 2<<20)
	cur := &pkgEntry{}
	flush := func() {
		if cur.Name == "" || cur.Download == "" {
			cur = &pkgEntry{}
			return
		}
		idx.byName[cur.Name] = cur
		for _, p := range cur.Provides {
			idx.provides[p] = cur.Name
		}
		cur = &pkgEntry{}
	}
	for sc.Scan() {
		line := sc.Text()
		if line == "" {
			flush()
			continue
		}
		if strings.HasPrefix(line, " ") || strings.HasPrefix(line, "\t") {
			continue
		}
		k, v, ok := strings.Cut(line, ":")
		if !ok {
			continue
		}
		v = strings.TrimSpace(v)
		switch k {
		case "Package":
			cur.Name = strings.ToLower(v)
		case "Version":
			cur.Version = v
		case "Filename":
			cur.Download = mirror + "/" + strings.TrimLeft(v, "/")
		case "SHA256":
			cur.SHA256 = strings.ToLower(v)
		case "Depends", "Pre-Depends":
			for _, altGroup := range strings.Split(v, ",") {
				first := strings.TrimSpace(strings.Split(altGroup, "|")[0])
				if i := strings.IndexAny(first, " (:"); i > 0 {
					first = first[:i]
				}
				if first != "" {
					cur.Depends = append(cur.Depends, strings.ToLower(first))
				}
			}
		case "Provides":
			for _, part := range strings.Split(v, ",") {
				p := strings.TrimSpace(part)
				if i := strings.IndexAny(p, " ("); i > 0 {
					p = p[:i]
				}
				if p != "" {
					cur.Provides = append(cur.Provides, strings.ToLower(p))
				}
			}
		}
	}
	flush()
	return sc.Err()
}

func (b *Broker) downloadAndVerify(entry *pkgEntry) (string, error) {
	ext := ".apk"
	if b.policy.Distro == profile.DistroDebian {
		ext = ".deb"
	}
	safeName := fmt.Sprintf("%s_%s%s", entry.Name, strings.ReplaceAll(entry.Version, ":", "_"), ext)
	dst := filepath.Join(b.cacheDir, safeName)
	if st, err := os.Stat(dst); err == nil && st.Size() > 0 {
		if b.verifyFile(dst, entry) == nil {
			return dst, nil
		}
		_ = os.Remove(dst)
	}
	resp, err := brokerHTTP.Get(entry.Download)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("download %s: HTTP %d", entry.Name, resp.StatusCode)
	}
	tmp := dst + ".tmp"
	f, err := os.OpenFile(tmp, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o644)
	if err != nil {
		return "", err
	}
	_, copyErr := io.Copy(f, io.LimitReader(resp.Body, 128<<20))
	closeErr := f.Close()
	if copyErr != nil || closeErr != nil {
		_ = os.Remove(tmp)
		return "", cmp.Or(copyErr, closeErr)
	}
	if err := b.verifyFile(tmp, entry); err != nil {
		_ = os.Remove(tmp)
		return "", err
	}
	if err := os.Rename(tmp, dst); err != nil {
		_ = os.Remove(tmp)
		return "", err
	}
	return dst, nil
}

func (b *Broker) verifyFile(path string, entry *pkgEntry) error {
	raw, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	if entry.SHA256 != "" {
		sum := sha256.Sum256(raw)
		if got := hex.EncodeToString(sum[:]); got != entry.SHA256 {
			return fmt.Errorf("sha256 mismatch for %s: got %s want %s", entry.Name, got, entry.SHA256)
		}
		return nil
	}
	if q1, ok := strings.CutPrefix(entry.APKCheckQ1, "Q1"); ok {
		// Alpine Q1 checksum covers the control gzip stream (or whole file if single stream).
		want, err := base64.StdEncoding.DecodeString(q1)
		if err != nil || len(want) != sha1.Size {
			return nil
		}
		// Check whole file or first/second concatenated gzip member.
		sum := sha1.Sum(raw)
		if bytes.Equal(sum[:], want) {
			return nil
		}
		if second := secondGzipMember(raw); len(second) > 0 {
			s2 := sha1.Sum(second)
			if bytes.Equal(s2[:], want) {
				return nil
			}
		}
		if first := firstGzipMember(raw); len(first) > 0 {
			s1 := sha1.Sum(first)
			if bytes.Equal(s1[:], want) {
				return nil
			}
		}
		return fmt.Errorf("apk Q1 checksum mismatch for %s", entry.Name)
	}
	return nil
}

func firstGzipMember(raw []byte) []byte {
	idx := bytes.Index(raw[2:], []byte{0x1f, 0x8b, 0x08})
	if idx < 0 {
		return raw
	}
	return raw[:idx+2]
}

func secondGzipMember(raw []byte) []byte {
	idx := bytes.Index(raw[2:], []byte{0x1f, 0x8b, 0x08})
	if idx < 0 {
		return nil
	}
	rest := raw[idx+2:]
	idx2 := bytes.Index(rest[2:], []byte{0x1f, 0x8b, 0x08})
	if idx2 < 0 {
		return rest
	}
	return rest[:idx2+2]
}

func stripVersionOp(tok string) string {
	if i := strings.IndexAny(tok, "<>=~"); i >= 0 {
		return tok[:i]
	}
	return tok
}

func copyFile(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.OpenFile(dst, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o644)
	if err != nil {
		return err
	}
	_, err = io.Copy(out, in)
	return cmp.Or(err, out.Close())
}

// Helper for tests and CLI to inspect allowed package names.
func ValidatePackageList(pkgs []string) error {
	for _, p := range pkgs {
		n := strings.ToLower(strings.TrimSpace(p))
		if !validPkgRe.MatchString(n) {
			return fmt.Errorf("invalid package %q", p)
		}
		if slices.Contains(profile.HardDeniedPkgs, n) {
			return fmt.Errorf("package %q is denied", p)
		}
	}
	return nil
}
