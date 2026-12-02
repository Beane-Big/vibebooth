package main

import (
	"context"
	"fmt"
	"net/http"
	"os/exec"
	"slices"
	"strconv"
	"strings"

	"github.com/Beane-Big/vibebooth/packages/manifest"
)

// StorageSummary 返回平台可安全清理的运行态冗余存储概况：悬空镜像与未使用的应用孤儿卷。
type StorageSummary struct {
	DanglingImageCount int            `json:"danglingImageCount"`
	DanglingImageBytes int64          `json:"danglingImageBytes"`
	OrphanVolumes      []OrphanVolume `json:"orphanVolumes"`
}

type OrphanVolume struct {
	Name     string `json:"name"`
	ModuleID string `json:"moduleId"`
}

func (s *server) getStorage(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	count, bytes, err := listDanglingImages(ctx)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "读取悬空镜像失败: "+err.Error(), "")
		return
	}
	installed, _ := s.installer.installed()
	vols, err := listOrphanModuleVolumes(ctx, installed)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "读取未挂载数据卷失败: "+err.Error(), "")
		return
	}
	writeJSON(w, http.StatusOK, StorageSummary{
		DanglingImageCount: count,
		DanglingImageBytes: bytes,
		OrphanVolumes:      vols,
	})
}

func (s *server) pruneImages(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	beforeCount, beforeBytes, _ := listDanglingImages(ctx)
	out, err := exec.CommandContext(ctx, "docker", "image", "prune", "-f").CombinedOutput()
	if err != nil {
		writeError(w, http.StatusInternalServerError, fmt.Sprintf("清理悬空镜像失败: %s", strings.TrimSpace(string(out))), "")
		return
	}
	reclaimed := parseReclaimedBytes(string(out))
	afterCount, afterBytes, _ := listDanglingImages(ctx)
	removed := max(0, beforeCount-afterCount)
	if reclaimed == 0 && beforeBytes > afterBytes {
		reclaimed = beforeBytes - afterBytes
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"removed":   removed,
		"reclaimed": reclaimed,
	})
}

func (s *server) deleteOrphanVolume(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	name := r.PathValue("name")
	if !modVolumePattern.MatchString(name) {
		writeError(w, http.StatusBadRequest, "只允许删除未使用的应用数据卷", "")
		return
	}
	installed, _ := s.installer.installed()
	vols, err := listOrphanModuleVolumes(ctx, installed)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "检查数据卷状态失败", "")
		return
	}
	allowed := slices.ContainsFunc(vols, func(v OrphanVolume) bool { return v.Name == name })
	if !allowed {
		writeError(w, http.StatusConflict, "该数据卷正在被使用或属于已安装应用，无法删除", "")
		return
	}
	out, err := exec.CommandContext(ctx, "docker", "volume", "rm", name).CombinedOutput()
	if err != nil {
		writeError(w, http.StatusInternalServerError, fmt.Sprintf("删除数据卷失败: %s", strings.TrimSpace(string(out))), "")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func listDanglingImages(ctx context.Context) (int, int64, error) {
	out, err := exec.CommandContext(ctx, "docker", "image", "ls", "--filter", "dangling=true", "--format", "{{.ID}}\t{{.Size}}").Output()
	if err != nil {
		return 0, 0, err
	}
	return parseDanglingImages(string(out))
}

func parseDanglingImages(output string) (int, int64, error) {
	var count int
	var total int64
	seen := map[string]bool{}
	for _, line := range strings.Split(strings.TrimSpace(output), "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		parts := strings.SplitN(line, "\t", 2)
		if len(parts) < 2 || seen[parts[0]] {
			continue
		}
		seen[parts[0]] = true
		count++
		total += parseDockerSize(parts[1])
	}
	return count, total, nil
}

func listOrphanModuleVolumes(ctx context.Context, installed map[string]*manifest.Manifest) ([]OrphanVolume, error) {
	out, err := exec.CommandContext(ctx, "docker", "volume", "ls", "--filter", "dangling=true", "--format", "{{.Name}}").Output()
	if err != nil {
		return nil, err
	}
	return filterOrphanModuleVolumes(strings.Fields(string(out)), installed), nil
}

func filterOrphanModuleVolumes(names []string, installed map[string]*manifest.Manifest) []OrphanVolume {
	vols := []OrphanVolume{}
	for _, name := range names {
		if !modVolumePattern.MatchString(name) {
			continue
		}
		modID := moduleIDFromVolume(name)
		if modID == "" {
			continue
		}
		if _, ok := installed[modID]; ok {
			continue
		}
		vols = append(vols, OrphanVolume{Name: name, ModuleID: modID})
	}
	slices.SortFunc(vols, func(a, b OrphanVolume) int { return strings.Compare(a.Name, b.Name) })
	return vols
}

// moduleIDFromVolume 从 Compose 命名卷 mod-<id>_<vol> 中提取模块 id。
func moduleIDFromVolume(name string) string {
	rest, ok := strings.CutPrefix(name, "mod-")
	if !ok {
		return ""
	}
	modID, _, ok := strings.Cut(rest, "_")
	if !ok || modID == "" {
		return ""
	}
	return modID
}

// parseDockerSize 解析 docker 输出的大小字符串（如 "1.38GB"、"62.6MB"、"383kB"、"0B"）。
func parseDockerSize(s string) int64 {
	s = strings.TrimSpace(s)
	if s == "" {
		return 0
	}
	units := []struct {
		suffix string
		mult   float64
	}{
		{"TB", 1e12}, {"TiB", 1 << 40},
		{"GB", 1e9}, {"GiB", 1 << 30},
		{"MB", 1e6}, {"MiB", 1 << 20},
		{"kB", 1e3}, {"KB", 1e3}, {"KiB", 1 << 10},
		{"B", 1},
	}
	for _, u := range units {
		if numStr, ok := strings.CutSuffix(s, u.suffix); ok {
			v, err := strconv.ParseFloat(strings.TrimSpace(numStr), 64)
			if err != nil || v < 0 {
				return 0
			}
			return int64(v * u.mult)
		}
	}
	return 0
}

// parseReclaimedBytes 从 `docker image prune -f` 输出中解析 "Total reclaimed space: ..."。
func parseReclaimedBytes(output string) int64 {
	for _, line := range strings.Split(output, "\n") {
		if rest, ok := strings.CutPrefix(strings.TrimSpace(line), "Total reclaimed space:"); ok {
			return parseDockerSize(rest)
		}
	}
	return 0
}
