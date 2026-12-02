package main

import (
	"os"
	"path/filepath"
	"slices"
	"testing"

	"github.com/Beane-Big/vibebooth/packages/manifest"
)

func TestSelectOldImages(t *testing.T) {
	keep := map[string]bool{"vb-bishun-frontend:0.4.4": true}
	found := []string{
		"vb-bishun-frontend:0.4.4",
		"vb-bishun-frontend:0.4.3",
		"vb-bishun-frontend:<none>",
		"vb-bishun-backend:0.4.3",
	}
	got := selectOldImages(found, keep)
	want := []string{"vb-bishun-frontend:0.4.3", "vb-bishun-backend:0.4.3"}
	if !slices.Equal(got, want) {
		t.Fatalf("selectOldImages = %v, want %v", got, want)
	}
}

func TestComposeImages(t *testing.T) {
	path := filepath.Join(t.TempDir(), "compose.yaml")
	content := `name: mod-bishun
services:
  bishun-frontend:
    image: vb-bishun-frontend:0.4.3
  bishun-backend:
    image: vb-bishun-backend:0.4.3
`
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
	got := composeImages(path)
	want := []string{"vb-bishun-backend:0.4.3", "vb-bishun-frontend:0.4.3"}
	if !slices.Equal(got, want) {
		t.Fatalf("composeImages = %v, want %v", got, want)
	}
}

func TestShouldRemoveLegacyBuilderVolume(t *testing.T) {
	dangling := []string{"mod-builder_data", "mod-people_people-data", "home-platform_pgdata"}
	if !shouldRemoveLegacyBuilderVolume(dangling, map[string]*manifest.Manifest{"vocab": {ID: "vocab"}}) {
		t.Fatal("旧构建器未安装且卷未挂载时应自动清理 mod-builder_data")
	}
	if shouldRemoveLegacyBuilderVolume(dangling, map[string]*manifest.Manifest{"builder": {ID: "builder"}}) {
		t.Fatal("旧构建器仍在已安装列表中时不应清理 mod-builder_data")
	}
	if shouldRemoveLegacyBuilderVolume([]string{"mod-people_people-data"}, map[string]*manifest.Manifest{}) {
		t.Fatal("不应清理非旧构建器的其他应用数据卷")
	}
}

func TestParseReclaimedBytes(t *testing.T) {
	reclaimed := parseReclaimedBytes("Deleted Images:\nsha256:xxx\n\nTotal reclaimed space: 2.5GB\n")
	if reclaimed != 2500000000 {
		t.Fatalf("reclaimed = %d, want 2500000000", reclaimed)
	}
}
