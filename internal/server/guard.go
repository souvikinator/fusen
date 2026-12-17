package server

import (
	"crypto/subtle"
	"net"
	"net/http"
	"strings"

	"github.com/souvikinator/fusen/internal/address"
	"github.com/souvikinator/fusen/internal/config"
)

const writeHeader = "X-Fusen"

func isSafeMethod(method string) bool {
	return method == http.MethodGet || method == http.MethodHead
}

func hostName(hostHeader string) string {
	host, _, err := net.SplitHostPort(hostHeader)
	if err == nil {
		return strings.Trim(host, "[]")
	}
	return strings.Trim(hostHeader, "[]")
}

func isLoopbackHost(hostHeader string) bool {
	switch hostName(hostHeader) {
	case "127.0.0.1", "localhost", "::1", address.Host:
		return true
	default:
		return false
	}
}

func isLoopbackAddr(remoteAddr string) bool {
	host, _, err := net.SplitHostPort(remoteAddr)
	if err != nil {
		return false
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

func isCrossSite(r *http.Request) bool {
	origin := r.Header.Get("Origin")
	if origin != "" && origin != "http://"+r.Host {
		return true
	}
	switch r.Header.Get("Sec-Fetch-Site") {
	case "", "same-origin", "none":
		return false
	default:
		return true
	}
}

func ownerOnly(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		switch {
		case !isLoopbackAddr(r.RemoteAddr), !isLoopbackHost(r.Host):
			writeError(w, http.StatusForbidden, "forbidden host")
		case strings.HasPrefix(r.URL.Path, "/api/") && isCrossSite(r):
			writeError(w, http.StatusForbidden, "cross-site request")
		case !isSafeMethod(r.Method) && r.Header.Get(writeHeader) != "1":
			writeError(w, http.StatusForbidden, "missing x-fusen header")
		default:
			next.ServeHTTP(w, r)
		}
	})
}

func (s *Server) keyOnly(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		given := r.Header.Get(config.KeyHeader)
		if given == "" || subtle.ConstantTimeCompare([]byte(given), []byte(s.key)) != 1 {
			writeError(w, http.StatusForbidden, "this needs the fusen CLI (missing or wrong owner key)")
			return
		}
		next.ServeHTTP(w, r)
	})
}

func isIPHost(hostHeader string) bool {
	return net.ParseIP(hostName(hostHeader)) != nil
}

func guestOnly(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		header := w.Header()
		header.Set("Referrer-Policy", "no-referrer")
		header.Set("X-Robots-Tag", "noindex, nofollow")
		header.Set("X-Content-Type-Options", "nosniff")
		switch {
		case !isIPHost(r.Host):
			writeError(w, http.StatusForbidden, "open this link by its address")
		case isGuestAPI(r.URL.Path) && isCrossSite(r):
			writeError(w, http.StatusForbidden, "cross-site request")
		case !isSafeMethod(r.Method) && r.Header.Get(writeHeader) != "1":
			writeError(w, http.StatusForbidden, "missing x-fusen header")
		default:
			next.ServeHTTP(w, r)
		}
	})
}
