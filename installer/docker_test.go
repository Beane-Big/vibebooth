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

func TestFilterOrphanModuleVolumes(t *testing.T) {
	installed := map[string]*manifest.Manifest{
		"vocab":  {ID: "vocab"},
		"bishun": {ID: "bishun"},
	}
	names := []string{
		"home-platform_pgdata",
		"home-platform_builder-data",
		"mod-builder_data",
		"mod-people_people-data",
		"mod-vocab_data",
		"mod-bishun_data",
		"random-volume",
	}
	got := filterOrphanModuleVolumes(names, installed)
	want := []OrphanVolume{
		{Name: "mod-builder_data", ModuleID: "builder"},
		{Name: "mod-people_people-data", ModuleID: "people"},
	}
	if !slices.Equal(got, want) {
		t.Fatalf("filterOrphanModuleVolumes = %+v, want %+v", got, want)
	}
}

func TestParseDanglingImagesAndReclaimed(t *testing.T) {
	out := "abc123\t1.38GB\ndef456\t62.6MB\nabc123\t1.38GB\nghi789\t0B\n"
	count, bytes, err := parseDanglingImages(out)
	if err != nil {
		t.Fatal(err)
	}
	if count != 3 {
		t.Fatalf("count = %d, want 3", count)
	}
	if bytes != 1380000000+62600000 {
		t.Fatalf("bytes = %d, want %d", bytes, 1380000000+62600000)
	}
	reclaimed := parseReclaimedBytes("Deleted Images:\nsha256:xxx\n\nTotal reclaimed space: 2.5GB\n")
	if reclaimed != 2500000000 {
		t.Fatalf("reclaimed = %d, want 2500000000", reclaimed)
	}
}
