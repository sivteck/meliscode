package egress

import (
	"cmp"
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/sivteck/meliscode/tools/melis/internal/profile"
)

const (
	DefaultMaxResponseBytes = 10 << 20
	HardMaxResponseBytes    = 50 << 20
	DefaultMaxRequests      = 60
	DefaultGrantTTL         = 15 * time.Minute
	DefaultAuditCapacity    = 500
)

var blockedPrefixes = func() (out []netip.Prefix) {
	for _, c := range strings.Fields("0.0.0.0/8 10.0.0.0/8 100.64.0.0/10 127.0.0.0/8 169.254.0.0/16 172.16.0.0/12 192.0.0.0/24 192.0.2.0/24 192.168.0.0/16 198.18.0.0/15 198.51.100.0/24 203.0.113.0/24 224.0.0.0/4 240.0.0.0/4 ::/128 ::1/128 fc00::/7 fe80::/10 ff00::/8 2001:db8::/32 100::/64 ::ffff:0:0/96 64:ff9b::/96 64:ff9b:1::/48 2001::/32 2002::/16") {
		out = append(out, netip.MustParsePrefix(c))
	}
	return
}()

func MatchDomain(host string, patterns []string) bool {
	h := strings.TrimSuffix(strings.ToLower(strings.TrimSpace(host)), ".")
	return h != "" && slices.ContainsFunc(patterns, func(p string) bool {
		lp := strings.TrimSuffix(strings.ToLower(strings.TrimSpace(p)), ".")
		if suf, ok := strings.CutPrefix(lp, "*"); ok {
			return len(h) > len(suf) && strings.HasSuffix(h, suf)
		}
		return lp != "" && h == lp
	})
}

func IsForbiddenIP(ip net.IP) bool {
	addr, ok := netip.AddrFromSlice(ip)
	if !ok {
		return true
	}
	addr = addr.Unmap()
	return !addr.IsValid() || addr.IsLoopback() || addr.IsPrivate() ||
		addr.IsLinkLocalUnicast() || addr.IsLinkLocalMulticast() ||
		addr.IsMulticast() || addr.IsUnspecified() ||
		slices.ContainsFunc(blockedPrefixes, func(p netip.Prefix) bool { return p.Contains(addr) })
}

type Grant struct {
	SessionID        string
	MaxRequests      int
	AllowedDomains   []string
	AllowedMethods   []string
	AllowedPorts     []int
	MaxResponseBytes int64
	TTL              time.Duration
}

type activeGrant struct {
	grant     Grant
	expiresAt time.Time
	requests  atomic.Int64
}

type AuditEvent struct {
	Timestamp  time.Time `json:"timestamp"`
	SessionID  string    `json:"sessionId,omitempty"`
	Method     string    `json:"method"`
	Host       string    `json:"host"`
	Port       int       `json:"port"`
	Decision   string    `json:"decision"`
	Reason     string    `json:"reason,omitempty"`
	StatusCode int       `json:"statusCode,omitempty"`
	BytesDown  int64     `json:"bytesDown,omitempty"`
	DurationMs int64     `json:"durationMs,omitempty"`
}

type Proxy struct {
	mu           sync.Mutex
	grants       map[string]*activeGrant
	audit        []AuditEvent
	auditCap     int
	dialTimeout  time.Duration
	resolver     *net.Resolver
	allowPrivate bool
	onAudit      func(AuditEvent)
}

type Option func(*Proxy)

func WithAuditCapacity(n int) Option {
	return func(p *Proxy) { p.auditCap = cmp.Or(n, p.auditCap) }
}

func WithAllowPrivateForTesting(a bool) Option {
	return func(p *Proxy) { p.allowPrivate = a }
}

func WithAuditCallback(fn func(AuditEvent)) Option {
	return func(p *Proxy) { p.onAudit = fn }
}

func New(opts ...Option) *Proxy {
	p := &Proxy{
		grants:      map[string]*activeGrant{},
		auditCap:    DefaultAuditCapacity,
		dialTimeout: 10 * time.Second,
		resolver:    net.DefaultResolver,
	}
	for _, o := range opts {
		o(p)
	}
	p.audit = make([]AuditEvent, 0, min(p.auditCap, 64))
	return p
}

func (p *Proxy) MintGrant(g Grant) (string, func(), error) {
	clean := make([]string, 0, len(g.AllowedDomains))
	for _, d := range g.AllowedDomains {
		v, err := profile.ValidateDomainPattern(d)
		if err != nil {
			return "", nil, err
		}
		clean = append(clean, v)
	}
	g.AllowedDomains = clean
	g.MaxRequests = cmp.Or(g.MaxRequests, DefaultMaxRequests)
	g.MaxResponseBytes = min(cmp.Or(g.MaxResponseBytes, int64(DefaultMaxResponseBytes)), HardMaxResponseBytes)
	g.TTL = cmp.Or(g.TTL, DefaultGrantTTL)
	if len(g.AllowedPorts) == 0 {
		g.AllowedPorts = []int{80, 443}
	}
	if len(g.AllowedMethods) == 0 {
		g.AllowedMethods = []string{"GET", "HEAD"}
	}
	var b [24]byte
	if _, err := rand.Read(b[:]); err != nil {
		return "", nil, err
	}
	tok := "melis-egress-" + hex.EncodeToString(b[:])
	ag := &activeGrant{grant: g, expiresAt: time.Now().Add(g.TTL)}
	p.mu.Lock()
	p.grants[tok] = ag
	p.mu.Unlock()
	revoke := func() {
		p.mu.Lock()
		delete(p.grants, tok)
		p.mu.Unlock()
	}
	return tok, revoke, nil
}

func (p *Proxy) lookupGrant(tok string) *activeGrant {
	p.mu.Lock()
	defer p.mu.Unlock()
	ag, ok := p.grants[tok]
	if !ok {
		return nil
	}
	if time.Now().After(ag.expiresAt) {
		delete(p.grants, tok)
		return nil
	}
	return ag
}

func (p *Proxy) recordAudit(ev AuditEvent) {
	ev.Timestamp = time.Now().UTC()
	p.mu.Lock()
	if len(p.audit) >= p.auditCap {
		copy(p.audit, p.audit[1:])
		p.audit[len(p.audit)-1] = ev
	} else {
		p.audit = append(p.audit, ev)
	}
	cb := p.onAudit
	p.mu.Unlock()
	if cb != nil {
		cb(ev)
	}
}

func (p *Proxy) RecentAudit(limit int) []AuditEvent {
	p.mu.Lock()
	defer p.mu.Unlock()
	n := len(p.audit)
	if limit <= 0 || limit >= n {
		return slices.Clone(p.audit)
	}
	return slices.Clone(p.audit[n-limit:])
}

func (p *Proxy) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	start := time.Now()
	tok := extractProxyToken(r)
	ag := p.lookupGrant(tok)
	if ag == nil {
		p.recordAudit(AuditEvent{Method: r.Method, Host: r.Host, Decision: "deny", Reason: "missing or expired grant"})
		w.Header().Set("Proxy-Authenticate", `Basic realm="melis-egress"`)
		http.Error(w, "proxy authentication required", http.StatusProxyAuthRequired)
		return
	}
	if ag.requests.Add(1) > int64(ag.grant.MaxRequests) {
		p.recordAudit(AuditEvent{SessionID: ag.grant.SessionID, Method: r.Method, Host: r.Host, Decision: "deny", Reason: "request limit exceeded"})
		http.Error(w, "egress request limit exceeded", http.StatusTooManyRequests)
		return
	}

	host, port, err := parseTargetHostPort(r)
	if err != nil {
		p.recordAudit(AuditEvent{SessionID: ag.grant.SessionID, Method: r.Method, Host: r.Host, Decision: "deny", Reason: err.Error()})
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	if !MatchDomain(host, ag.grant.AllowedDomains) {
		p.recordAudit(AuditEvent{SessionID: ag.grant.SessionID, Method: r.Method, Host: host, Port: port, Decision: "deny", Reason: "domain not allowlisted"})
		http.Error(w, "domain not allowed by sandbox egress policy", http.StatusForbidden)
		return
	}
	if !slices.Contains(ag.grant.AllowedPorts, port) {
		p.recordAudit(AuditEvent{SessionID: ag.grant.SessionID, Method: r.Method, Host: host, Port: port, Decision: "deny", Reason: "port not allowlisted"})
		http.Error(w, "port not allowed by sandbox egress policy", http.StatusForbidden)
		return
	}

	if r.Method == http.MethodConnect {
		p.handleConnect(w, r, ag, host, port, start)
		return
	}
	if !slices.Contains(ag.grant.AllowedMethods, strings.ToUpper(r.Method)) {
		p.recordAudit(AuditEvent{SessionID: ag.grant.SessionID, Method: r.Method, Host: host, Port: port, Decision: "deny", Reason: "method not allowlisted"})
		http.Error(w, "HTTP method not allowed by sandbox egress policy", http.StatusMethodNotAllowed)
		return
	}
	p.handleHTTPForward(w, r, ag, host, port, start)
}

func (p *Proxy) dialVerified(ctx context.Context, host string, port int) (net.Conn, error) {
	ips, err := p.resolver.LookupIP(ctx, "ip", host)
	if err != nil || len(ips) == 0 {
		return nil, fmt.Errorf("dns lookup failed for %s: %w", host, err)
	}
	var allowed []net.IP
	for _, ip := range ips {
		if p.allowPrivate || !IsForbiddenIP(ip) {
			allowed = append(allowed, ip)
		}
	}
	if len(allowed) == 0 {
		return nil, errors.New("resolved IP blocked by private/metadata IP policy")
	}
	d := &net.Dialer{Timeout: p.dialTimeout, KeepAlive: 30 * time.Second}
	var lastErr error
	for _, ip := range allowed {
		conn, derr := d.DialContext(ctx, "tcp", net.JoinHostPort(ip.String(), strconv.Itoa(port)))
		if derr == nil {
			return conn, nil
		}
		lastErr = derr
	}
	return nil, lastErr
}

func (p *Proxy) handleConnect(w http.ResponseWriter, r *http.Request, ag *activeGrant, host string, port int, start time.Time) {
	up, err := p.dialVerified(r.Context(), host, port)
	if err != nil {
		p.recordAudit(AuditEvent{SessionID: ag.grant.SessionID, Method: "CONNECT", Host: host, Port: port, Decision: "deny", Reason: err.Error(), DurationMs: time.Since(start).Milliseconds()})
		http.Error(w, err.Error(), http.StatusForbidden)
		return
	}
	defer up.Close()
	hj, ok := w.(http.Hijacker)
	if !ok {
		http.Error(w, "hijacking unsupported", http.StatusInternalServerError)
		return
	}
	clientConn, _, err := hj.Hijack()
	if err != nil {
		return
	}
	defer clientConn.Close()
	_, _ = clientConn.Write([]byte("HTTP/1.1 200 Connection Established\r\n\r\n"))

	go func() {
		_, _ = io.Copy(up, clientConn)
		if tc, ok := up.(*net.TCPConn); ok {
			_ = tc.CloseWrite()
		}
	}()
	n, _ := io.Copy(clientConn, io.LimitReader(up, ag.grant.MaxResponseBytes))
	p.recordAudit(AuditEvent{
		SessionID:  ag.grant.SessionID,
		Method:     "CONNECT",
		Host:       host,
		Port:       port,
		Decision:   "allow",
		StatusCode: 200,
		BytesDown:  n,
		DurationMs: time.Since(start).Milliseconds(),
	})
}

func (p *Proxy) handleHTTPForward(w http.ResponseWriter, r *http.Request, ag *activeGrant, host string, port int, start time.Time) {
	tr := &http.Transport{
		DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			return p.dialVerified(ctx, host, port)
		},
		ResponseHeaderTimeout: 30 * time.Second,
	}
	defer tr.CloseIdleConnections()

	targetURL := r.URL
	if !targetURL.IsAbs() {
		targetURL = &url.URL{Scheme: "http", Host: net.JoinHostPort(host, strconv.Itoa(port)), Path: r.URL.Path, RawQuery: r.URL.RawQuery}
	}
	outReq, err := http.NewRequestWithContext(r.Context(), r.Method, targetURL.String(), r.Body)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	for k, vals := range r.Header {
		if strings.EqualFold(k, "Proxy-Authorization") || strings.EqualFold(k, "Proxy-Connection") {
			continue
		}
		for _, v := range vals {
			outReq.Header.Add(k, v)
		}
	}
	resp, err := tr.RoundTrip(outReq)
	if err != nil {
		p.recordAudit(AuditEvent{SessionID: ag.grant.SessionID, Method: r.Method, Host: host, Port: port, Decision: "deny", Reason: err.Error(), DurationMs: time.Since(start).Milliseconds()})
		http.Error(w, err.Error(), http.StatusBadGateway)
		return
	}
	defer resp.Body.Close()

	for k, vals := range resp.Header {
		for _, v := range vals {
			w.Header().Add(k, v)
		}
	}
	w.WriteHeader(resp.StatusCode)
	n, _ := io.Copy(w, io.LimitReader(resp.Body, ag.grant.MaxResponseBytes))
	p.recordAudit(AuditEvent{
		SessionID:  ag.grant.SessionID,
		Method:     r.Method,
		Host:       host,
		Port:       port,
		Decision:   "allow",
		StatusCode: resp.StatusCode,
		BytesDown:  n,
		DurationMs: time.Since(start).Milliseconds(),
	})
}

// StartUnixServer serves this proxy over a Unix domain socket that injects the grant token automatically.
func (p *Proxy) StartUnixServer(sockPath, grantToken string, worldWritable bool) (func() error, error) {
	_ = os.Remove(sockPath)
	ln, err := net.Listen("unix", sockPath)
	if err != nil {
		return nil, err
	}
	mode := os.FileMode(0o600)
	if worldWritable {
		mode = 0o666
	}
	_ = os.Chmod(sockPath, mode)

	authHeader := "Basic " + base64.StdEncoding.EncodeToString([]byte("melis:"+grantToken))
	srv := &http.Server{
		Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Header.Get("Proxy-Authorization") == "" {
				r.Header.Set("Proxy-Authorization", authHeader)
			}
			p.ServeHTTP(w, r)
		}),
		ReadHeaderTimeout: 15 * time.Second,
	}
	go func() { _ = srv.Serve(ln) }()
	return func() error {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		err := srv.Shutdown(ctx)
		_ = os.Remove(sockPath)
		return err
	}, nil
}

func extractProxyToken(r *http.Request) string {
	hdr := strings.TrimSpace(r.Header.Get("Proxy-Authorization"))
	if b64, ok := strings.CutPrefix(hdr, "Basic "); ok {
		if raw, err := base64.StdEncoding.DecodeString(strings.TrimSpace(b64)); err == nil {
			if _, pass, ok := strings.Cut(string(raw), ":"); ok {
				return strings.TrimSpace(pass)
			}
		}
	}
	if tok, ok := strings.CutPrefix(hdr, "Bearer "); ok {
		return strings.TrimSpace(tok)
	}
	return ""
}

func parseTargetHostPort(r *http.Request) (string, int, error) {
	raw := r.Host
	if r.Method != http.MethodConnect && r.URL != nil && r.URL.Host != "" {
		raw = r.URL.Host
	}
	if raw == "" {
		return "", 0, errors.New("missing target host")
	}
	host, portStr, err := net.SplitHostPort(raw)
	if err != nil {
		host = raw
		if r.Method == http.MethodConnect || (r.URL != nil && r.URL.Scheme == "https") {
			portStr = "443"
		} else {
			portStr = "80"
		}
	}
	port, err := strconv.Atoi(portStr)
	if err != nil || port <= 0 || port > 65535 {
		return "", 0, fmt.Errorf("invalid port %q", portStr)
	}
	return strings.TrimSuffix(strings.ToLower(strings.TrimSpace(host)), "."), port, nil
}
