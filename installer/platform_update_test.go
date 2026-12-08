package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
)

func TestParsePlatformTagAndSemver(t *testing.T) {
	cases := []struct {
		tag     string
		wantVer string
		wantOK  bool
	}{
		{"v0.1.0", "0.1.0", true},
		{"v1.2.3", "1.2.3", true},
		{"installer/v0.3.0", "", false},
		{"packages/sdk-go/v0.2.0", "", false},
		{"0.1.0", "", false},
		{"v1.2", "", false},
	}
	for _, tc := range cases {
		ver, ok := parsePlatformTag(tc.tag)
		if ver != tc.wantVer || ok != tc.wantOK {
			t.Errorf("parsePlatformTag(%q) = (%q, %v), want (%q, %v)", tc.tag, ver, ok, tc.wantVer, tc.wantOK)
		}
	}

	if compareSemver("0.2.0", "0.1.9") <= 0 {
		t.Fatalf("expected 0.2.0 > 0.1.9")
	}
	if compareSemver("1.0.0", "0.9.9") <= 0 {
		t.Fatalf("expected 1.0.0 > 0.9.9")
	}
	if compareSemver("0.1.0", "0.1.0") != 0 {
		t.Fatalf("expected 0.1.0 == 0.1.0")
	}
	if compareSemver("0.2.0", "dev") != 0 {
		t.Fatalf("expected non-semver comparison to return 0")
	}
}

func TestResolveTargetImage(t *testing.T) {
	if !isPrebuiltImage("ghcr.io/beane-big/vibebooth-core:latest") {
		t.Fatalf("expected ghcr image to be prebuilt")
	}
	if isPrebuiltImage("home-platform-core:latest") {
		t.Fatalf("expected local compose image not to be prebuilt")
	}

	got := resolveTargetImage("ghcr.io/beane-big/vibebooth-core:latest", "latest", "0.2.0")
	if got != "ghcr.io/beane-big/vibebooth-core:latest" {
		t.Fatalf("latest tag should stay latest, got %q", got)
	}

	got = resolveTargetImage("ghcr.io/beane-big/vibebooth-core:0.1.0", "0.1.0", "0.2.0")
	if got != "ghcr.io/beane-big/vibebooth-core:0.2.0" {
		t.Fatalf("pinned semver should bump to latest release, got %q", got)
	}

	got = resolveTargetImage("registry.example.com:5000/vibebooth-core:0.2.0", "0.2.0", "0.1.0")
	if got != "registry.example.com:5000/vibebooth-core:0.2.0" {
		t.Fatalf("should not downgrade pinned version, got %q", got)
	}
}

func TestBuildRecreatedContainerConfig(t *testing.T) {
	rawCfg := json.RawMessage(`{
		"Hostname": "abcdef123456",
		"User": "app",
		"WorkingDir": "/app",
		"Cmd": ["core"],
		"Entrypoint": ["/usr/local/bin/core"],
		"Env": ["DATABASE_URL=postgres://x"],
		"Image": "ghcr.io/beane-big/vibebooth-core:0.1.0",
		"Labels": {"com.docker.compose.project": "home-platform"}
	}`)
	rawHostCfg := json.RawMessage(`{
		"NetworkMode": "platform",
		"RestartPolicy": {"Name": "unless-stopped"}
	}`)
	oldInfo := &dockerContainerInspect{
		ID:            "abcdef1234567890",
		Name:          "/home-platform-installer-1",
		Image:         "sha256:old",
		RawConfig:     rawCfg,
		RawHostConfig: rawHostCfg,
	}
	_ = json.Unmarshal(rawCfg, &oldInfo.Config)
	oldInfo.NetworkSettings.Networks = map[string]struct {
		Aliases []string `json:"Aliases"`
	}{
		"platform":                      {Aliases: []string{"installer", "abcdef123456"}},
		"home-platform_installer-socket": {Aliases: []string{"installer", "abcdef123456"}},
	}

	oldImg := &dockerImageInspect{ID: "sha256:old"}
	oldImg.Config.User = "app"
	oldImg.Config.WorkingDir = "/app"
	oldImg.Config.Cmd = []string{"core"}
	oldImg.Config.Entrypoint = []string{"/usr/local/bin/core"}

	body, extraNets := buildRecreatedContainerConfig(oldInfo, oldImg, "ghcr.io/beane-big/vibebooth-installer:0.2.0")

	if body["Image"] != "ghcr.io/beane-big/vibebooth-installer:0.2.0" {
		t.Fatalf("unexpected image: %v", body["Image"])
	}
	if _, exists := body["Hostname"]; exists {
		t.Fatalf("expected short-id Hostname to be cleared")
	}
	for _, field := range []string{"Cmd", "Entrypoint", "WorkingDir", "User"} {
		if _, exists := body[field]; exists {
			t.Fatalf("expected default %s matching old image to be cleared", field)
		}
	}
	if !slices.Equal(extraNets["home-platform_installer-socket"], []string{"installer"}) {
		t.Fatalf("unexpected extra network aliases: %#v", extraNets)
	}
}

func TestRecreateContainerAndRollback(t *testing.T) {
	var calls []string
	failStartNew := false

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls = append(calls, r.Method+" "+r.URL.Path)
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.Method == "GET" && r.URL.Path == "/containers/old-id/json":
			_, _ = w.Write([]byte(`{
				"Id": "old-id",
				"Name": "/home-platform-core-1",
				"Image": "sha256:old",
				"Config": {"Image": "ghcr.io/beane-big/vibebooth-core:0.1.0", "Env": ["A=1"]},
				"HostConfig": {"NetworkMode": "platform"},
				"NetworkSettings": {"Networks": {"platform": {"Aliases": ["core"]}}}
			}`))
		case r.Method == "GET" && strings.HasPrefix(r.URL.Path, "/images/"):
			_, _ = w.Write([]byte(`{"Id": "sha256:old", "Config": {}}`))
		case r.Method == "POST" && r.URL.Path == "/containers/old-id/rename":
			w.WriteHeader(http.StatusNoContent)
		case r.Method == "POST" && r.URL.Path == "/containers/old-id/stop":
			w.WriteHeader(http.StatusNoContent)
		case r.Method == "POST" && r.URL.Path == "/containers/create":
			_, _ = w.Write([]byte(`{"Id": "new-id"}`))
		case r.Method == "POST" && r.URL.Path == "/containers/new-id/start":
			if failStartNew {
				w.WriteHeader(http.StatusInternalServerError)
				_, _ = w.Write([]byte(`{"message": "boom"}`))
				return
			}
			w.WriteHeader(http.StatusNoContent)
		case r.Method == "POST" && r.URL.Path == "/containers/old-id/start":
			w.WriteHeader(http.StatusNoContent)
		case r.Method == "DELETE" && strings.HasPrefix(r.URL.Path, "/containers/"):
			w.WriteHeader(http.StatusNoContent)
		default:
			t.Errorf("unexpected docker call: %s %s", r.Method, r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	api := newDockerAPI(srv.URL)

	// 1. 成功路径
	if err := recreateContainer(context.Background(), api, "old-id", "ghcr.io/beane-big/vibebooth-core:0.2.0"); err != nil {
		t.Fatalf("recreateContainer failed: %v", err)
	}
	if !slices.Contains(calls, "DELETE /containers/old-id") {
		t.Fatalf("expected old container to be deleted after success, calls=%v", calls)
	}

	// 2. 启动失败回滚路径
	calls = nil
	failStartNew = true
	if err := recreateContainer(context.Background(), api, "old-id", "ghcr.io/beane-big/vibebooth-core:0.2.0"); err == nil {
		t.Fatalf("expected recreateContainer to fail when new container start fails")
	}
	if !slices.Contains(calls, "DELETE /containers/new-id") || !slices.Contains(calls, "POST /containers/old-id/start") {
		t.Fatalf("expected rollback to remove new container and restart old container, calls=%v", calls)
	}
}
