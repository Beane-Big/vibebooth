package main

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
)

// 编译时通过 -ldflags "-X main.platformVersion=... -X main.platformCommit=..." 注入。
var (
	platformVersion = "dev"
	platformCommit  = ""
)

const (
	defaultComposeProject = "home-platform"
	githubReleasesAPI     = "https://api.github.com/repos/Beane-Big/vibebooth/releases?per_page=20"
	updaterContainerName  = "home-platform-updater"
)

// 平台自研服务更新顺序：installer 放最后，确保在此之前状态查询接口持续在线。
var platformUpdateOrder = []string{"build-proxy", "builder", "core", "portal", "installer"}

// PlatformServiceInfo 描述一个平台本体服务的当前镜像与运行状态。
type PlatformServiceInfo struct {
	Name   string `json:"name"`
	Image  string `json:"image"`
	State  string `json:"state"`
	Status string `json:"status"`
}

// PlatformUpdateStatus 描述平台一键更新任务的当前或最近一次状态，持久化在 backups 卷内以跨越容器重启。
type PlatformUpdateStatus struct {
	Running       bool      `json:"running"`
	Phase         string    `json:"phase,omitempty"` // idle / pulling / restarting / done / error
	Message       string    `json:"message,omitempty"`
	TargetVersion string    `json:"targetVersion,omitempty"`
	Error         string    `json:"error,omitempty"`
	Log           string    `json:"log,omitempty"`
	StartedAt     time.Time `json:"startedAt,omitempty"`
	UpdatedAt     time.Time `json:"updatedAt,omitempty"`
	FinishedAt    time.Time `json:"finishedAt,omitempty"`
}

// PlatformCheckResult 缓存最近一次远端版本检查结果。
type PlatformCheckResult struct {
	LatestVersion   string    `json:"latestVersion,omitempty"`
	ReleaseURL      string    `json:"releaseUrl,omitempty"`
	PublishedAt     string    `json:"publishedAt,omitempty"`
	UpdateAvailable bool      `json:"updateAvailable"`
	DigestChanged   bool      `json:"digestChanged,omitempty"`
	CheckedAt       time.Time `json:"checkedAt,omitempty"`
	CheckError      string    `json:"checkError,omitempty"`
}

// PlatformInfo 返回给前端“关于”页签的完整信息。
type PlatformInfo struct {
	Version         string                `json:"version"`
	Commit          string                `json:"commit,omitempty"`
	DeployMode      string                `json:"deployMode"` // prebuilt / source / unknown
	CanSelfUpdate   bool                  `json:"canSelfUpdate"`
	CurrentTag      string                `json:"currentTag,omitempty"`
	Services        []PlatformServiceInfo `json:"services"`
	LatestVersion   string                `json:"latestVersion,omitempty"`
	ReleaseURL      string                `json:"releaseUrl,omitempty"`
	PublishedAt     string                `json:"publishedAt,omitempty"`
	UpdateAvailable bool                  `json:"updateAvailable"`
	DigestChanged   bool                  `json:"digestChanged,omitempty"`
	CheckedAt       time.Time             `json:"checkedAt,omitempty"`
	CheckError      string                `json:"checkError,omitempty"`
	Status          PlatformUpdateStatus  `json:"status"`
}

type updatePlanItem struct {
	Service     string `json:"service"`
	ContainerID string `json:"containerId"`
	TargetImage string `json:"targetImage"`
}

type updatePlan struct {
	TargetVersion string           `json:"targetVersion,omitempty"`
	Items         []updatePlanItem `json:"items"`
}

// PlatformUpdater 管理平台版本展示、远端检查与自更新编排。
type PlatformUpdater struct {
	backupsDir string
	statePath  string
	docker     *dockerAPI
	httpClient *http.Client

	mu        sync.Mutex
	lastCheck PlatformCheckResult
}

func newPlatformUpdater(backupsDir string) *PlatformUpdater {
	if backupsDir == "" {
		backupsDir = "/backups"
	}
	return &PlatformUpdater{
		backupsDir: backupsDir,
		statePath:  filepath.Join(backupsDir, "platform-update-status.json"),
		docker:     newDockerAPI(os.Getenv("DOCKER_HOST")),
		httpClient: &http.Client{Timeout: 10 * time.Second},
	}
}

func currentPlatformVersion() string {
	v := strings.TrimSpace(platformVersion)
	if v == "" {
		return "dev"
	}
	return v
}

func (u *PlatformUpdater) Status() PlatformUpdateStatus {
	u.mu.Lock()
	defer u.mu.Unlock()
	return u.loadStatusLocked()
}

func (u *PlatformUpdater) loadStatusLocked() PlatformUpdateStatus {
	raw, err := os.ReadFile(u.statePath)
	if err != nil {
		return PlatformUpdateStatus{Phase: "idle"}
	}
	var st PlatformUpdateStatus
	if err := json.Unmarshal(raw, &st); err != nil {
		return PlatformUpdateStatus{Phase: "idle"}
	}
	// 如果上次任务超过 30 分钟仍标记 running，说明辅助容器异常中断，自动解除锁态。
	if st.Running && !st.UpdatedAt.IsZero() && time.Since(st.UpdatedAt) > 30*time.Minute {
		st.Running = false
		st.Phase = "error"
		if st.Error == "" {
			st.Error = "更新任务超时中断，请检查容器状态后重试"
		}
		_ = writeStatusFile(u.statePath, st)
	}
	if st.Phase == "" {
		st.Phase = "idle"
	}
	return st
}

func writeStatusFile(path string, st PlatformUpdateStatus) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	data, err := json.MarshalIndent(st, "", "  ")
	if err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

func (u *PlatformUpdater) saveStatus(st PlatformUpdateStatus) {
	st.UpdatedAt = time.Now()
	u.mu.Lock()
	defer u.mu.Unlock()
	if err := writeStatusFile(u.statePath, st); err != nil {
		slog.Warn("写入平台更新状态失败", "err", err)
	}
}

func (u *PlatformUpdater) detectProject(ctx context.Context) (project string, self *dockerContainerInspect) {
	project = defaultComposeProject
	if host, err := os.Hostname(); err == nil && host != "" {
		if info, err := u.docker.inspectContainer(ctx, host); err == nil {
			self = info
			if p := strings.TrimSpace(info.Config.Labels["com.docker.compose.project"]); p != "" {
				project = p
			}
		}
	}
	return project, self
}

func (u *PlatformUpdater) inspectPlatformServices(ctx context.Context, project string) (map[string]dockerContainerSummary, []PlatformServiceInfo, string, string) {
	containers, err := u.docker.listProjectContainers(ctx, project)
	if err != nil {
		return nil, []PlatformServiceInfo{}, "unknown", ""
	}
	bySvc := make(map[string]dockerContainerSummary)
	for _, c := range containers {
		svc := c.Labels["com.docker.compose.service"]
		if svc == "" {
			continue
		}
		if slices.Contains(platformUpdateOrder, svc) {
			bySvc[svc] = c
		}
	}

	services := make([]PlatformServiceInfo, 0, len(platformUpdateOrder))
	prebuiltCount := 0
	sourceCount := 0
	currentTag := ""

	for _, name := range platformUpdateOrder {
		c, ok := bySvc[name]
		if !ok {
			continue
		}
		services = append(services, PlatformServiceInfo{
			Name:   name,
			Image:  c.Image,
			State:  c.State,
			Status: c.Status,
		})
		if isPrebuiltImage(c.Image) {
			prebuiltCount++
			if currentTag == "" {
				_, tag := splitImageRef(c.Image)
				currentTag = tag
			}
		} else {
			sourceCount++
		}
	}

	mode := "unknown"
	switch {
	case prebuiltCount > 0 && sourceCount == 0:
		mode = "prebuilt"
	case sourceCount > 0:
		mode = "source"
	}
	return bySvc, services, mode, currentTag
}

// GetInfo 返回平台当前版本、部署方式、更新状态，checkRemote 为 true 时同步探测远端是否有新版本。
func (u *PlatformUpdater) GetInfo(ctx context.Context, checkRemote bool) PlatformInfo {
	project, _ := u.detectProject(ctx)
	bySvc, services, mode, currentTag := u.inspectPlatformServices(ctx, project)

	u.mu.Lock()
	check := u.lastCheck
	status := u.loadStatusLocked()
	u.mu.Unlock()

	if checkRemote {
		check = u.checkRemote(ctx, bySvc, mode, currentTag)
		u.mu.Lock()
		u.lastCheck = check
		u.mu.Unlock()
	}

	return PlatformInfo{
		Version:         currentPlatformVersion(),
		Commit:          strings.TrimSpace(platformCommit),
		DeployMode:      mode,
		CanSelfUpdate:   mode == "prebuilt" && len(bySvc) > 0,
		CurrentTag:      currentTag,
		Services:        services,
		LatestVersion:   check.LatestVersion,
		ReleaseURL:      check.ReleaseURL,
		PublishedAt:     check.PublishedAt,
		UpdateAvailable: check.UpdateAvailable,
		DigestChanged:   check.DigestChanged,
		CheckedAt:       check.CheckedAt,
		CheckError:      check.CheckError,
		Status:          status,
	}
}

func (u *PlatformUpdater) checkRemote(ctx context.Context, bySvc map[string]dockerContainerSummary, mode, currentTag string) PlatformCheckResult {
	res := PlatformCheckResult{CheckedAt: time.Now()}
	var errs []string

	// 1. 查询 GitHub Releases 获取最新平台语义化版本（仅匹配 v<semver>，忽略 installer/v* 与 packages/*）
	relVer, relURL, pubAt, err := u.fetchLatestRelease(ctx)
	if err != nil {
		errs = append(errs, "检查版本失败: "+err.Error())
	} else if relVer != "" {
		res.LatestVersion = relVer
		res.ReleaseURL = relURL
		res.PublishedAt = pubAt
		if compareSemver(relVer, currentPlatformVersion()) > 0 {
			res.UpdateAvailable = true
		}
	}

	// 2. 预构建模式下检查远端镜像 digest 是否变化（支持 latest 标签滚动更新）
	if mode == "prebuilt" && !res.UpdateAvailable {
		checkTargets := []string{"core", "portal", "installer"}
		for _, svc := range checkTargets {
			c, ok := bySvc[svc]
			if !ok {
				continue
			}
			targetRef := resolveTargetImage(c.Image, currentTag, res.LatestVersion)
			changed, derr := u.isRemoteDigestChanged(ctx, c.ImageID, targetRef)
			if derr != nil {
				slog.Debug("检查远端镜像 digest 失败", "service", svc, "image", targetRef, "err", derr)
				continue
			}
			if changed {
				res.DigestChanged = true
				res.UpdateAvailable = true
				break
			}
		}
	}

	if len(errs) > 0 && !res.UpdateAvailable {
		res.CheckError = strings.Join(errs, "；")
	}
	return res
}

type githubRelease struct {
	TagName     string `json:"tag_name"`
	HTMLURL     string `json:"html_url"`
	PublishedAt string `json:"published_at"`
	Draft       bool   `json:"draft"`
	Prerelease  bool   `json:"prerelease"`
}

func (u *PlatformUpdater) fetchLatestRelease(ctx context.Context) (version, htmlURL, publishedAt string, err error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, githubReleasesAPI, nil)
	if err != nil {
		return "", "", "", err
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	req.Header.Set("User-Agent", "vibebooth-installer")

	resp, err := u.httpClient.Do(req)
	if err != nil {
		return "", "", "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", "", "", fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	var releases []githubRelease
	if err := json.NewDecoder(io.LimitReader(resp.Body, 2<<20)).Decode(&releases); err != nil {
		return "", "", "", err
	}
	bestVer := ""
	for _, r := range releases {
		if r.Draft || r.Prerelease {
			continue
		}
		ver, ok := parsePlatformTag(r.TagName)
		if !ok {
			continue
		}
		if bestVer == "" || compareSemver(ver, bestVer) > 0 {
			bestVer = ver
			version = ver
			htmlURL = r.HTMLURL
			publishedAt = r.PublishedAt
		}
	}
	return version, htmlURL, publishedAt, nil
}

func (u *PlatformUpdater) isRemoteDigestChanged(ctx context.Context, localImageID, targetRef string) (bool, error) {
	if localImageID == "" || targetRef == "" {
		return false, nil
	}
	localImg, err := u.docker.inspectImage(ctx, localImageID)
	if err != nil {
		return false, err
	}
	localDigests := make(map[string]bool, len(localImg.RepoDigests))
	for _, rd := range localImg.RepoDigests {
		if _, d, ok := strings.Cut(rd, "@"); ok && d != "" {
			localDigests[d] = true
		}
	}
	if len(localDigests) == 0 {
		return false, nil
	}

	mctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	out, err := exec.CommandContext(mctx, "docker", "manifest", "inspect", targetRef).Output()
	if err != nil {
		return false, err
	}
	var manifest struct {
		Manifests []struct {
			Digest   string `json:"digest"`
			Platform struct {
				OS           string `json:"os"`
				Architecture string `json:"architecture"`
			} `json:"platform"`
		} `json:"manifests"`
	}
	if err := json.Unmarshal(out, &manifest); err != nil {
		return false, err
	}
	if len(manifest.Manifests) == 0 {
		return false, nil
	}
	for _, m := range manifest.Manifests {
		if m.Platform.OS == "linux" && m.Platform.Architecture == runtime.GOARCH && m.Digest != "" {
			// 多架构索引下 RepoDigests 可能是索引 digest 或具体平台 manifest digest；
			// 若本地 digest 不包含该平台 digest，还需兼容索引 digest（不轻易误报）。
			if localDigests[m.Digest] {
				return false, nil
			}
		}
	}
	// 使用 verbose 模式再核对一次顶级索引 digest（Docker 拉取多架构镜像时 RepoDigests 通常存的是顶级 manifest list digest）。
	vout, err := exec.CommandContext(mctx, "docker", "manifest", "inspect", "-v", targetRef).Output()
	if err != nil {
		return false, err
	}
	for d := range localDigests {
		if bytes.Contains(vout, []byte(d)) {
			return false, nil
		}
	}
	return true, nil
}

// StartUpdate 异步启动平台一键更新：先在本进程内拉取全部目标镜像，再拉起一次性辅助容器按顺序重建平台服务。
func (u *PlatformUpdater) StartUpdate(ctx context.Context) error {
	u.mu.Lock()
	cur := u.loadStatusLocked()
	if cur.Running {
		u.mu.Unlock()
		return errors.New("平台更新任务正在进行中，请稍候")
	}
	lastCheck := u.lastCheck
	u.mu.Unlock()

	project, self := u.detectProject(ctx)
	bySvc, _, mode, currentTag := u.inspectPlatformServices(ctx, project)
	if mode != "prebuilt" || len(bySvc) == 0 {
		return errors.New("当前部署方式不支持网页端一键更新，请在服务器命令行更新")
	}
	if self == nil {
		return errors.New("无法定位当前安装器容器，暂不支持自动更新")
	}

	targetVer := lastCheck.LatestVersion
	plan := updatePlan{TargetVersion: targetVer}
	for _, svc := range platformUpdateOrder {
		c, ok := bySvc[svc]
		if !ok {
			continue
		}
		plan.Items = append(plan.Items, updatePlanItem{
			Service:     svc,
			ContainerID: c.ID,
			TargetImage: resolveTargetImage(c.Image, currentTag, targetVer),
		})
	}
	if len(plan.Items) == 0 {
		return errors.New("未找到可更新的平台服务容器")
	}

	st := PlatformUpdateStatus{
		Running:       true,
		Phase:         "pulling",
		Message:       "正在拉取最新平台镜像...",
		TargetVersion: targetVer,
		StartedAt:     time.Now(),
	}
	u.saveStatus(st)

	go u.runPrepareAndHandover(project, self, bySvc, plan, st)
	return nil
}

func (u *PlatformUpdater) runPrepareAndHandover(
	project string,
	self *dockerContainerInspect,
	bySvc map[string]dockerContainerSummary,
	plan updatePlan,
	st PlatformUpdateStatus,
) {
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Minute)
	defer cancel()

	var logBuf bytes.Buffer
	appendLog := func(format string, args ...any) {
		fmt.Fprintf(&logBuf, "[%s] %s\n", time.Now().Format("15:04:05"), fmt.Sprintf(format, args...))
		st.Log = logBuf.String()
		u.saveStatus(st)
	}
	fail := func(msg string, err error) {
		if err != nil {
			appendLog("错误: %s: %v", msg, err)
			st.Error = fmt.Sprintf("%s: %v", msg, err)
		} else {
			appendLog("错误: %s", msg)
			st.Error = msg
		}
		st.Running = false
		st.Phase = "error"
		st.Message = "更新失败"
		st.FinishedAt = time.Now()
		u.saveStatus(st)
	}

	appendLog("开始更新平台（项目: %s）", project)

	// 阶段 1：先拉取所有服务的目标镜像，任意失败直接中止，不中断线上服务。
	changedItems := make([]updatePlanItem, 0, len(plan.Items))
	for _, item := range plan.Items {
		appendLog("正在拉取 %s 镜像: %s", item.Service, item.TargetImage)
		cmd := exec.CommandContext(ctx, "docker", "pull", item.TargetImage)
		cmd.Stdout = &logBuf
		cmd.Stderr = &logBuf
		if err := cmd.Run(); err != nil {
			fail("拉取镜像 "+item.TargetImage+" 失败", err)
			return
		}
		newImg, err := u.docker.inspectImage(ctx, item.TargetImage)
		if err != nil {
			fail("读取新镜像信息失败", err)
			return
		}
		curContainer := bySvc[item.Service]
		if newImg.ID != curContainer.ImageID || item.TargetImage != curContainer.Image {
			changedItems = append(changedItems, item)
		} else {
			appendLog("%s 镜像无变化，跳过重建", item.Service)
		}
	}

	if len(changedItems) == 0 {
		appendLog("所有平台服务均已是最新镜像，无需重启")
		st.Running = false
		st.Phase = "done"
		st.Message = "当前已是最新镜像，无需重启"
		st.FinishedAt = time.Now()
		u.saveStatus(st)
		return
	}

	// 阶段 2：启动一次性辅助容器执行滚动替换（避免 installer 重建自己时中途被杀）。
	st.Phase = "restarting"
	st.Message = "正在重启并更新平台服务..."
	appendLog("镜像拉取完成，启动更新辅助容器替换 %d 个服务...", len(changedItems))

	plan.Items = changedItems
	rawPlan, err := json.Marshal(plan)
	if err != nil {
		fail("序列化更新计划失败", err)
		return
	}
	planB64 := base64.StdEncoding.EncodeToString(rawPlan)

	if err := u.spawnUpdaterContainer(ctx, project, self, planB64); err != nil {
		fail("启动更新辅助容器失败", err)
		return
	}
	appendLog("更新辅助容器已启动，等待服务重建完成...")
}

func (u *PlatformUpdater) spawnUpdaterContainer(ctx context.Context, project string, self *dockerContainerInspect, planB64 string) error {
	// 清理可能残留的旧辅助容器。
	_ = u.docker.removeContainer(ctx, updaterContainerName, true)

	// 定位当前 installer 所在的 installer-socket 网络名。
	socketNet := ""
	for netName := range self.NetworkSettings.Networks {
		if strings.Contains(netName, "installer-socket") {
			socketNet = netName
			break
		}
	}
	if socketNet == "" {
		return errors.New("未找到 installer-socket 网络")
	}

	// 定位当前 installer 挂载的 backups 卷名，确保辅助容器和 installer 读写同一个状态文件。
	var mounts []map[string]any
	for _, m := range self.Mounts {
		if m.Destination == u.backupsDir {
			mount := map[string]any{
				"Type":   m.Type,
				"Target": m.Destination,
			}
			if m.Type == "volume" && m.Name != "" {
				mount["Source"] = m.Name
			} else {
				mount["Source"] = m.Source
			}
			mounts = append(mounts, mount)
			break
		}
	}
	if len(mounts) == 0 {
		return errors.New("未找到 backups 数据卷挂载信息")
	}

	dockerHost := os.Getenv("DOCKER_HOST")
	if dockerHost == "" {
		dockerHost = "tcp://installer-proxy:2375"
	}

	body := map[string]any{
		"Image": self.Image,
		"Cmd": []string{
			"self-update-worker",
			"--project", project,
			"--state", u.statePath,
			"--plan", planB64,
		},
		"Env": []string{
			"DOCKER_HOST=" + dockerHost,
		},
		"HostConfig": map[string]any{
			"AutoRemove":  true,
			"NetworkMode": socketNet,
			"Mounts":      mounts,
		},
	}

	id, err := u.docker.createContainer(ctx, updaterContainerName, body)
	if err != nil {
		return err
	}
	return u.docker.startContainer(ctx, id)
}

// RunUpdateWorker 在一次性辅助容器中执行：按顺序替换每个需要更新的平台容器，单服务失败自动回滚。
func RunUpdateWorker(ctx context.Context, project, statePath, planB64 string) error {
	rawPlan, err := base64.StdEncoding.DecodeString(planB64)
	if err != nil {
		return fmt.Errorf("解析更新计划失败: %w", err)
	}
	var plan updatePlan
	if err := json.Unmarshal(rawPlan, &plan); err != nil {
		return fmt.Errorf("解码更新计划失败: %w", err)
	}

	api := newDockerAPI(os.Getenv("DOCKER_HOST"))

	var st PlatformUpdateStatus
	if data, err := os.ReadFile(statePath); err == nil {
		_ = json.Unmarshal(data, &st)
	}
	if st.StartedAt.IsZero() {
		st.StartedAt = time.Now()
	}
	st.Running = true
	st.Phase = "restarting"

	appendLog := func(format string, args ...any) {
		line := fmt.Sprintf("[%s] %s\n", time.Now().Format("15:04:05"), fmt.Sprintf(format, args...))
		fmt.Print(line)
		st.Log += line
		st.UpdatedAt = time.Now()
		_ = writeStatusFile(statePath, st)
	}

	for _, item := range plan.Items {
		st.Message = fmt.Sprintf("正在更新 %s ...", item.Service)
		appendLog("正在重建服务 %s -> %s", item.Service, item.TargetImage)
		if err := recreateContainer(ctx, api, item.ContainerID, item.TargetImage); err != nil {
			appendLog("服务 %s 更新失败: %v", item.Service, err)
			st.Running = false
			st.Phase = "error"
			st.Message = fmt.Sprintf("更新 %s 失败（已尝试保留旧容器）", item.Service)
			st.Error = err.Error()
			st.FinishedAt = time.Now()
			st.UpdatedAt = time.Now()
			_ = writeStatusFile(statePath, st)
			return err
		}
		appendLog("服务 %s 已更新并启动", item.Service)
	}

	appendLog("正在清理旧版本悬空镜像...")
	_ = api.pruneImages(ctx)

	st.Running = false
	st.Phase = "done"
	st.Message = "平台更新完成"
	st.Error = ""
	st.FinishedAt = time.Now()
	st.UpdatedAt = time.Now()
	appendLog("平台更新全部完成")
	return nil
}

// recreateContainer 克隆原容器配置并以 targetImage 重建；新容器启动失败时自动回滚并重启旧容器。
func recreateContainer(ctx context.Context, api *dockerAPI, oldID, targetImage string) error {
	oldInfo, err := api.inspectContainer(ctx, oldID)
	if err != nil {
		return fmt.Errorf("读取旧容器配置失败: %w", err)
	}
	oldImg, _ := api.inspectImage(ctx, oldInfo.Image)

	origName := strings.TrimPrefix(oldInfo.Name, "/")
	if origName == "" {
		return errors.New("旧容器名称为空")
	}
	backupName := fmt.Sprintf("%s-old-%d", origName, time.Now().Unix())

	createBody, extraNets := buildRecreatedContainerConfig(oldInfo, oldImg, targetImage)

	if err := api.renameContainer(ctx, oldID, backupName); err != nil {
		return fmt.Errorf("重命名旧容器失败: %w", err)
	}
	rollback := func(newID string, cause error) error {
		if newID != "" {
			_ = api.removeContainer(ctx, newID, true)
		}
		_ = api.renameContainer(ctx, oldID, origName)
		_ = api.startContainer(ctx, oldID)
		return cause
	}

	if err := api.stopContainer(ctx, oldID, 15); err != nil {
		return rollback("", fmt.Errorf("停止旧容器失败: %w", err))
	}

	newID, err := api.createContainer(ctx, origName, createBody)
	if err != nil {
		return rollback("", fmt.Errorf("创建新容器失败: %w", err))
	}

	for netName, aliases := range extraNets {
		if err := api.connectNetwork(ctx, netName, newID, aliases); err != nil {
			return rollback(newID, fmt.Errorf("连接网络 %s 失败: %w", netName, err))
		}
	}

	if err := api.startContainer(ctx, newID); err != nil {
		return rollback(newID, fmt.Errorf("启动新容器失败: %w", err))
	}

	_ = api.removeContainer(ctx, oldID, true)
	return nil
}

func buildRecreatedContainerConfig(
	oldInfo *dockerContainerInspect,
	oldImg *dockerImageInspect,
	targetImage string,
) (map[string]any, map[string][]string) {
	cfg := make(map[string]any)
	// 复制 Config 字段，保留 Env、Labels、ExposedPorts、Volumes、Healthcheck、StopSignal、StopTimeout 等。
	if len(oldInfo.RawConfig) > 0 {
		_ = json.Unmarshal(oldInfo.RawConfig, &cfg)
	}
	cfg["Image"] = targetImage

	// 若旧容器 Hostname 是其 12 位短 ID，清空以便 Docker 为新容器生成新 Hostname。
	shortID := oldInfo.ID
	if len(shortID) > 12 {
		shortID = shortID[:12]
	}
	if h, _ := cfg["Hostname"].(string); h == shortID {
		delete(cfg, "Hostname")
	}

	// 若旧容器未覆盖镜像默认的 Cmd / Entrypoint / WorkingDir / User，则清空以便继承新镜像的默认值。
	if oldImg != nil {
		if slices.Equal(oldInfo.Config.Cmd, oldImg.Config.Cmd) {
			delete(cfg, "Cmd")
		}
		if slices.Equal(oldInfo.Config.Entrypoint, oldImg.Config.Entrypoint) {
			delete(cfg, "Entrypoint")
		}
		if oldInfo.Config.WorkingDir == oldImg.Config.WorkingDir {
			delete(cfg, "WorkingDir")
		}
		if oldInfo.Config.User == oldImg.Config.User {
			delete(cfg, "User")
		}
	}

	// 处理 HostConfig
	hostCfg := make(map[string]any)
	if len(oldInfo.RawHostConfig) > 0 {
		_ = json.Unmarshal(oldInfo.RawHostConfig, &hostCfg)
	}

	// 处理多网络：创建时仅附带主网络，其余网络创建后通过 connectNetwork 接入，同时保留服务别名。
	extraNets := make(map[string][]string)
	netNames := make([]string, 0, len(oldInfo.NetworkSettings.Networks))
	for name := range oldInfo.NetworkSettings.Networks {
		netNames = append(netNames, name)
	}
	slices.Sort(netNames)

	if len(netNames) > 0 {
		primaryNet := netNames[0]
		if curMode, _ := hostCfg["NetworkMode"].(string); curMode != "" {
			if _, ok := oldInfo.NetworkSettings.Networks[curMode]; ok {
				primaryNet = curMode
			}
		}
		hostCfg["NetworkMode"] = primaryNet

		primaryAliases := filterContainerAliases(oldInfo.NetworkSettings.Networks[primaryNet].Aliases, shortID)
		endpoints := map[string]any{
			primaryNet: map[string]any{
				"Aliases": primaryAliases,
			},
		}
		cfg["NetworkingConfig"] = map[string]any{
			"EndpointsConfig": endpoints,
		}
		for _, name := range netNames {
			if name == primaryNet {
				continue
			}
			extraNets[name] = filterContainerAliases(oldInfo.NetworkSettings.Networks[name].Aliases, shortID)
		}
	}

	cfg["HostConfig"] = hostCfg
	return cfg, extraNets
}

func filterContainerAliases(aliases []string, shortID string) []string {
	out := make([]string, 0, len(aliases))
	for _, a := range aliases {
		if a == "" || a == shortID {
			continue
		}
		out = append(out, a)
	}
	return out
}

// ---- 工具函数 ----

// isPrebuiltImage 判断镜像是否为远程预构建镜像（例如 ghcr.io/beane-big/vibebooth-core:latest）。
// 本地 docker compose build 生成的默认镜像名不含 "/"（如 home-platform-core:latest）。
func isPrebuiltImage(imageRef string) bool {
	return strings.Contains(imageRef, "/")
}

func splitImageRef(imageRef string) (repo, tag string) {
	// 先去掉可能的 @digest
	if base, _, ok := strings.Cut(imageRef, "@"); ok {
		imageRef = base
	}
	lastSlash := strings.LastIndex(imageRef, "/")
	lastColon := strings.LastIndex(imageRef, ":")
	if lastColon > lastSlash {
		return imageRef[:lastColon], imageRef[lastColon+1:]
	}
	return imageRef, "latest"
}

// resolveTargetImage 计算目标更新镜像：
// 若当前为 latest，则继续拉取 latest；若当前锁定为具体语义化版本且远端有更新版本，则切到新版本号标签。
func resolveTargetImage(curImage, currentTag, latestVersion string) string {
	repo, tag := splitImageRef(curImage)
	if tag == "" {
		tag = currentTag
	}
	if tag == "" || tag == "latest" {
		return repo + ":latest"
	}
	if latestVersion != "" && isSemver(tag) && compareSemver(latestVersion, tag) > 0 {
		return repo + ":" + strings.TrimPrefix(latestVersion, "v")
	}
	return repo + ":" + tag
}

// parsePlatformTag 解析平台版本 tag（仅接受 vX.Y.Z，排除 installer/v*、packages/* 等子组件 tag）。
func parsePlatformTag(tag string) (string, bool) {
	if !strings.HasPrefix(tag, "v") || strings.Contains(tag, "/") {
		return "", false
	}
	ver := strings.TrimPrefix(tag, "v")
	if !isSemver(ver) {
		return "", false
	}
	return ver, true
}

func isSemver(v string) bool {
	_, ok := parseSemverParts(v)
	return ok
}

func parseSemverParts(v string) ([3]int, bool) {
	v = strings.TrimPrefix(strings.TrimSpace(v), "v")
	if v == "" {
		return [3]int{}, false
	}
	// 忽略 -prerelease / +build 后缀只取主版本段
	if base, _, ok := strings.Cut(v, "-"); ok {
		v = base
	}
	if base, _, ok := strings.Cut(v, "+"); ok {
		v = base
	}
	parts := strings.Split(v, ".")
	if len(parts) != 3 {
		return [3]int{}, false
	}
	var nums [3]int
	for i, p := range parts {
		n, err := strconv.Atoi(p)
		if err != nil || n < 0 {
			return [3]int{}, false
		}
		nums[i] = n
	}
	return nums, true
}

// compareSemver 比较两个语义化版本：a > b 返回 1，a < b 返回 -1，相等或不可比较返回 0。
func compareSemver(a, b string) int {
	pa, oka := parseSemverParts(a)
	pb, okb := parseSemverParts(b)
	if !oka || !okb {
		return 0
	}
	for i := 0; i < 3; i++ {
		if pa[i] > pb[i] {
			return 1
		}
		if pa[i] < pb[i] {
			return -1
		}
	}
	return 0
}

// ---- Docker Engine HTTP API 客户端 ----

type dockerAPI struct {
	baseURL string
	client  *http.Client
}

func newDockerAPI(dockerHost string) *dockerAPI {
	if dockerHost == "" {
		dockerHost = "unix:///var/run/docker.sock"
	}
	if strings.HasPrefix(dockerHost, "unix://") {
		sock := strings.TrimPrefix(dockerHost, "unix://")
		tr := &http.Transport{
			DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
				var d net.Dialer
				return d.DialContext(ctx, "unix", sock)
			},
		}
		return &dockerAPI{
			baseURL: "http://docker",
			client:  &http.Client{Transport: tr, Timeout: 60 * time.Second},
		}
	}
	base := strings.TrimRight(dockerHost, "/")
	if strings.HasPrefix(base, "tcp://") {
		base = "http://" + strings.TrimPrefix(base, "tcp://")
	}
	return &dockerAPI{
		baseURL: base,
		client:  &http.Client{Timeout: 60 * time.Second},
	}
}

func (d *dockerAPI) do(ctx context.Context, method, path string, body any, out any) error {
	var bodyReader io.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			return err
		}
		bodyReader = bytes.NewReader(raw)
	}
	req, err := http.NewRequestWithContext(ctx, method, d.baseURL+path, bodyReader)
	if err != nil {
		return err
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := d.client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	respBytes, err := io.ReadAll(io.LimitReader(resp.Body, 8<<20))
	if err != nil {
		return err
	}
	if resp.StatusCode >= 300 {
		var derr struct {
			Message string `json:"message"`
		}
		if json.Unmarshal(respBytes, &derr) == nil && derr.Message != "" {
			return fmt.Errorf("docker API %s %s (%d): %s", method, path, resp.StatusCode, derr.Message)
		}
		return fmt.Errorf("docker API %s %s (%d): %s", method, path, resp.StatusCode, strings.TrimSpace(string(respBytes)))
	}
	if out != nil && len(respBytes) > 0 {
		return json.Unmarshal(respBytes, out)
	}
	return nil
}

type dockerContainerSummary struct {
	ID      string            `json:"Id"`
	Names   []string          `json:"Names"`
	Image   string            `json:"Image"`
	ImageID string            `json:"ImageID"`
	State   string            `json:"State"`
	Status  string            `json:"Status"`
	Labels  map[string]string `json:"Labels"`
}

type dockerContainerInspect struct {
	ID    string `json:"Id"`
	Name  string `json:"Name"`
	Image string `json:"Image"`
	Config struct {
		Hostname   string            `json:"Hostname"`
		User       string            `json:"User"`
		WorkingDir string            `json:"WorkingDir"`
		Cmd        []string          `json:"Cmd"`
		Entrypoint []string          `json:"Entrypoint"`
		Image      string            `json:"Image"`
		Labels     map[string]string `json:"Labels"`
	} `json:"-"`
	RawConfig     json.RawMessage `json:"Config"`
	RawHostConfig json.RawMessage `json:"HostConfig"`
	Mounts        []struct {
		Type        string `json:"Type"`
		Name        string `json:"Name"`
		Source      string `json:"Source"`
		Destination string `json:"Destination"`
	} `json:"Mounts"`
	NetworkSettings struct {
		Networks map[string]struct {
			Aliases []string `json:"Aliases"`
		} `json:"Networks"`
	} `json:"NetworkSettings"`
}

type dockerImageInspect struct {
	ID          string   `json:"Id"`
	RepoDigests []string `json:"RepoDigests"`
	Config      struct {
		User       string   `json:"User"`
		WorkingDir string   `json:"WorkingDir"`
		Cmd        []string `json:"Cmd"`
		Entrypoint []string `json:"Entrypoint"`
	} `json:"Config"`
}

func (d *dockerAPI) listProjectContainers(ctx context.Context, project string) ([]dockerContainerSummary, error) {
	filters, _ := json.Marshal(map[string][]string{
		"label": {"com.docker.compose.project=" + project},
	})
	var list []dockerContainerSummary
	err := d.do(ctx, http.MethodGet, "/containers/json?all=1&filters="+url.QueryEscape(string(filters)), nil, &list)
	return list, err
}

func (d *dockerAPI) inspectContainer(ctx context.Context, id string) (*dockerContainerInspect, error) {
	var info dockerContainerInspect
	if err := d.do(ctx, http.MethodGet, "/containers/"+url.PathEscape(id)+"/json", nil, &info); err != nil {
		return nil, err
	}
	if len(info.RawConfig) > 0 {
		_ = json.Unmarshal(info.RawConfig, &info.Config)
	}
	return &info, nil
}

func (d *dockerAPI) inspectImage(ctx context.Context, ref string) (*dockerImageInspect, error) {
	var img dockerImageInspect
	if err := d.do(ctx, http.MethodGet, "/images/"+url.PathEscape(ref)+"/json", nil, &img); err != nil {
		return nil, err
	}
	return &img, nil
}

func (d *dockerAPI) renameContainer(ctx context.Context, id, newName string) error {
	return d.do(ctx, http.MethodPost, "/containers/"+url.PathEscape(id)+"/rename?name="+url.QueryEscape(newName), nil, nil)
}

func (d *dockerAPI) stopContainer(ctx context.Context, id string, timeoutSec int) error {
	err := d.do(ctx, http.MethodPost, fmt.Sprintf("/containers/%s/stop?t=%d", url.PathEscape(id), timeoutSec), nil, nil)
	// Docker 返回 304 Not Modified 表示容器已停止，不算错。
	if err != nil && strings.Contains(err.Error(), "(304)") {
		return nil
	}
	return err
}

func (d *dockerAPI) startContainer(ctx context.Context, id string) error {
	err := d.do(ctx, http.MethodPost, "/containers/"+url.PathEscape(id)+"/start", nil, nil)
	if err != nil && strings.Contains(err.Error(), "(304)") {
		return nil
	}
	return err
}

func (d *dockerAPI) removeContainer(ctx context.Context, id string, force bool) error {
	q := ""
	if force {
		q = "?force=1"
	}
	return d.do(ctx, http.MethodDelete, "/containers/"+url.PathEscape(id)+q, nil, nil)
}

func (d *dockerAPI) createContainer(ctx context.Context, name string, body map[string]any) (string, error) {
	var resp struct {
		ID string `json:"Id"`
	}
	err := d.do(ctx, http.MethodPost, "/containers/create?name="+url.QueryEscape(name), body, &resp)
	return resp.ID, err
}

func (d *dockerAPI) connectNetwork(ctx context.Context, netName, containerID string, aliases []string) error {
	body := map[string]any{
		"Container": containerID,
		"EndpointConfig": map[string]any{
			"Aliases": aliases,
		},
	}
	return d.do(ctx, http.MethodPost, "/networks/"+url.PathEscape(netName)+"/connect", body, nil)
}

func (d *dockerAPI) pruneImages(ctx context.Context) error {
	return d.do(ctx, http.MethodPost, "/images/prune", nil, nil)
}

// ---- HTTP Handlers ----

func (s *server) platformInfo(w http.ResponseWriter, r *http.Request) {
	check := r.URL.Query().Get("check") == "1" || r.URL.Query().Get("check") == "true"
	info := s.updater.GetInfo(r.Context(), check)
	writeJSON(w, http.StatusOK, info)
}

func (s *server) platformUpdateStatus(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"version": currentPlatformVersion(),
		"commit":  strings.TrimSpace(platformCommit),
		"status":  s.updater.Status(),
	})
}

func (s *server) startPlatformUpdate(w http.ResponseWriter, r *http.Request) {
	if err := s.updater.StartUpdate(context.WithoutCancel(r.Context())); err != nil {
		writeError(w, http.StatusConflict, err.Error(), "")
		return
	}
	writeJSON(w, http.StatusAccepted, map[string]any{"started": true})
}
