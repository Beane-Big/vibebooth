package main

import (
	"context"
	"log/slog"
	"os/exec"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/Beane-Big/vibebooth/packages/manifest"
)

const (
	housekeepingInterval = 24 * time.Hour
	legacyBuilderModule  = "builder"
	legacyBuilderVolume  = "mod-builder_data"
)

// StartHousekeeping 后台定期清理悬空镜像，并自动移除已废弃的旧版独立构建器数据卷（mod-builder_data）。
// 其他已卸载应用的业务数据卷按用户选择保留，不做自动删除。
func (in *Installer) StartHousekeeping(ctx context.Context) {
	in.runHousekeeping(ctx)
	ticker := time.NewTicker(housekeepingInterval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			in.runHousekeeping(ctx)
		}
	}
}

func (in *Installer) runHousekeeping(ctx context.Context) {
	if out, err := exec.CommandContext(ctx, "docker", "image", "prune", "-f").CombinedOutput(); err != nil {
		slog.Warn("定期清理悬空镜像失败", "err", err, "output", strings.TrimSpace(string(out)))
	} else if reclaimed := parseReclaimedBytes(string(out)); reclaimed > 0 {
		slog.Info("定期清理悬空镜像完成", "MB", reclaimed>>20)
	}

	installed, err := in.installed()
	if err != nil {
		return
	}
	out, err := exec.CommandContext(ctx, "docker", "volume", "ls", "--filter", "dangling=true", "--format", "{{.Name}}").Output()
	if err != nil {
		return
	}
	if shouldRemoveLegacyBuilderVolume(strings.Fields(string(out)), installed) {
		if rmOut, err := exec.CommandContext(ctx, "docker", "volume", "rm", legacyBuilderVolume).CombinedOutput(); err != nil {
			slog.Warn("自动清理旧构建器数据卷失败", "volume", legacyBuilderVolume, "err", err, "output", strings.TrimSpace(string(rmOut)))
		} else {
			slog.Info("已自动清理废弃的旧构建器数据卷", "volume", legacyBuilderVolume)
		}
	}
}

// shouldRemoveLegacyBuilderVolume 仅在旧版独立构建器已卸载且 mod-builder_data 未被任何容器挂载时返回 true。
func shouldRemoveLegacyBuilderVolume(danglingVolumes []string, installed map[string]*manifest.Manifest) bool {
	if _, stillInstalled := installed[legacyBuilderModule]; stillInstalled {
		return false
	}
	return slices.Contains(danglingVolumes, legacyBuilderVolume)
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
