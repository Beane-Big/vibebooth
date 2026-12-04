// 平台核心：登录与会话、给网关做 forwardAuth、签发模块令牌、应用注册表。
package main

import (
	"context"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

type config struct {
	Addr          string
	DatabaseURL   string
	DataDir       string
	ModulesDir    string
	AdminUser     string
	AdminPassword string
	CookieSecure  bool
	ICPBeian      string
	PoliceBeian   string
	// 是否启用活跃度统计功能（默认开启；设为 false 后不挂载统计接口、不启动清理任务，门户隐藏入口且不发心跳）。
	EnableStats bool
	// 活跃度统计按哪个时区算日期，Postgres 能识别的时区名，例如 Asia/Shanghai。
	StatsTimezone string
}

func loadConfig() config {
	return config{
		Addr:          env("ADDR", ":8080"),
		DatabaseURL:   os.Getenv("DATABASE_URL"),
		DataDir:       env("DATA_DIR", "/data"),
		ModulesDir:    env("MODULES_DIR", "/modules"),
		AdminUser:     env("ADMIN_USERNAME", "admin"),
		AdminPassword: os.Getenv("ADMIN_PASSWORD"),
		CookieSecure:  os.Getenv("COOKIE_SECURE") == "true",
		ICPBeian:      strings.TrimSpace(os.Getenv("ICP_BEIAN")),
		PoliceBeian:   strings.TrimSpace(os.Getenv("POLICE_BEIAN")),
		EnableStats:   parseBoolEnv("ENABLE_STATS", true),
		StatsTimezone: env("STATS_TIMEZONE", "Asia/Shanghai"),
	}
}

func env(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

func parseBoolEnv(key string, fallback bool) bool {
	v := strings.TrimSpace(strings.ToLower(os.Getenv(key)))
	if v == "" {
		return fallback
	}
	switch v {
	case "false", "0", "no", "off":
		return false
	case "true", "1", "yes", "on":
		return true
	default:
		return fallback
	}
}

func main() {
	cfg := loadConfig()
	ctx := context.Background()

	pool, err := pgxpool.New(ctx, cfg.DatabaseURL)
	if err != nil {
		fatal("连接数据库失败", err)
	}
	defer pool.Close()

	store := &Store{pool: pool}
	if err := store.Migrate(ctx); err != nil {
		fatal("数据库迁移失败", err)
	}
	if cfg.EnableStats {
		if err := store.CheckTimezone(ctx, cfg.StatsTimezone); err != nil {
			fatal("STATS_TIMEZONE 不是有效的时区", err)
		}
	}
	if err := store.EnsureAdmin(ctx, cfg.AdminUser, cfg.AdminPassword); err != nil {
		fatal("初始化管理员失败", err)
	}

	key, err := loadOrCreateKey(filepath.Join(cfg.DataDir, "jwt.pem"))
	if err != nil {
		fatal("加载签名密钥失败", err)
	}

	registry := NewRegistry(cfg.ModulesDir)
	registry.Load()

	s := &Server{
		cfg:      cfg,
		store:    store,
		key:      key,
		registry: registry,
		limiter:  newLoginLimiter(10, 15*time.Minute),
		hub:      newNotifHub(),
	}
	go s.cleanupSessions(ctx)
	if cfg.EnableStats {
		go s.cleanupStats(ctx)
	}
	go s.cleanupNotifications(ctx)
	go registry.Watch(ctx, 5*time.Second)

	srv := &http.Server{
		Addr:              cfg.Addr,
		Handler:           s.routes(),
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       30 * time.Second,
		WriteTimeout:      30 * time.Second,
	}
	slog.Info("平台核心已启动", "addr", cfg.Addr)
	if err := srv.ListenAndServe(); err != nil {
		fatal("服务退出", err)
	}
}

func (s *Server) routes() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("POST /api/platform/auth/login", s.handleLogin)
	mux.HandleFunc("POST /api/platform/auth/logout", s.handleLogout)
	// Traefik 的 forwardAuth 用 GET 调用，但这里不限制方法，避免版本差异。
	mux.HandleFunc("/api/platform/auth/verify", s.handleVerify)
	mux.HandleFunc("/api/platform/auth/verify-admin", s.handleVerifyAdmin)
	mux.HandleFunc("GET /api/platform/.well-known/jwks.json", s.handleJWKS)
	mux.HandleFunc("GET /api/platform/health", func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
	})
	// 站点的公开信息（产品名称、Logo、备案号与注册开关），登录页也要用，不用登录。
	mux.HandleFunc("GET /api/platform/site", s.handleSite)
	mux.HandleFunc("PUT /api/platform/site", s.requirePerm(permPlatformSettings, s.handleUpdateSite))
	mux.HandleFunc("GET /api/platform/site/logo", s.handleSiteLogo)
	mux.HandleFunc("POST /api/platform/site/logo", s.requirePerm(permPlatformSettings, s.handleUploadSiteLogo))
	mux.HandleFunc("DELETE /api/platform/site/logo", s.requirePerm(permPlatformSettings, s.handleDeleteSiteLogo))
	mux.HandleFunc("GET /api/platform/site/police-icon", s.handleSitePoliceIcon)
	mux.HandleFunc("POST /api/platform/site/police-icon", s.requirePerm(permPlatformSettings, s.handleUploadSitePoliceIcon))
	mux.HandleFunc("DELETE /api/platform/site/police-icon", s.requirePerm(permPlatformSettings, s.handleDeleteSitePoliceIcon))
	mux.HandleFunc("GET /api/platform/me", s.requireUser(s.handleMe))
	mux.HandleFunc("PUT /api/platform/me/photo", s.requireUser(s.handleSetMyPhoto))
	mux.HandleFunc("PUT /api/platform/me/name", s.requireUser(s.handleSetMyName))
	mux.HandleFunc("PUT /api/platform/me/password", s.requireUser(s.handleSetMyPassword))
	mux.HandleFunc("GET /api/platform/me/home-prefs", s.requireUser(s.handleGetHomePrefs))
	mux.HandleFunc("PUT /api/platform/me/home-prefs", s.requireUser(s.handleSaveHomePrefs))
	mux.HandleFunc("GET /api/platform/me/onboarding", s.requireUser(s.handleGetOnboarding))
	mux.HandleFunc("PUT /api/platform/me/onboarding", s.requireUser(s.handleSaveOnboarding))
	mux.HandleFunc("GET /api/platform/apps", s.optionalUser(s.handleApps))
	mux.HandleFunc("GET /api/platform/app-access", s.requirePerm(permModules, s.handleAppAccess))
	mux.HandleFunc("PUT /api/platform/app-access/{id}", s.requirePerm(permModules, s.handleSetAppAccess))
	mux.HandleFunc("GET /api/platform/app-open-modes", s.requirePerm(permModules, s.handleAppOpenModes))
	mux.HandleFunc("PUT /api/platform/app-open-modes/{id}", s.requirePerm(permModules, s.handleSetAppOpenMode))
	s.mountContacts(mux)
	s.mountNotifications(mux)
	mux.HandleFunc("GET /api/platform/apps/{id}/icon", s.optionalUser(s.handleAppIcon))
	mux.HandleFunc("GET /api/platform/apps/{id}/glyph", s.optionalUser(s.handleAppGlyph))
	mux.HandleFunc("GET /api/platform/apps/{id}/menus", s.requireUser(s.handleAppMenus))
	mux.HandleFunc("GET /api/platform/themes", s.optionalUser(s.handleThemes))
	mux.HandleFunc("GET /api/platform/themes/{id}/{path...}", s.optionalUser(s.handleThemeFile))
	mux.HandleFunc("GET /api/platform/themes/{id}/export", s.requirePerm(permModules, s.handleExportTheme))
	mux.HandleFunc("GET /api/platform/appearance", s.optionalUser(s.handleAppearance))
	mux.HandleFunc("PUT /api/platform/appearance", s.requirePerm(permModules, s.handleSetAppearance))
	mux.HandleFunc("GET /api/platform/wallpapers", s.requireUser(s.handleWallpapers))
	mux.HandleFunc("GET /api/platform/wallpapers/{id}/{size}", s.optionalUser(s.handleWallpaperFile))
	mux.HandleFunc("POST /api/platform/wallpapers", s.requirePerm(permModules, s.handleUploadWallpaper))
	mux.HandleFunc("DELETE /api/platform/wallpapers/{id}", s.requirePerm(permModules, s.handleDeleteWallpaper))
	if s.cfg.EnableStats {
		// 活跃度统计：所有登录的人都会发心跳（统计关着时不记），看统计、开关和清空按“统计”应用权限放行。
		mux.HandleFunc("POST /api/platform/stats/beat", s.requireUser(s.handleStatsBeat))
		mux.HandleFunc("GET /api/platform/stats", s.requirePerm(permStats, s.handleStats))
		mux.HandleFunc("PUT /api/platform/stats/settings", s.requirePerm(permStats, s.handleSetStats))
		mux.HandleFunc("DELETE /api/platform/stats", s.requirePerm(permStats, s.handleClearStats))
	}
	mux.HandleFunc("GET /api/platform/users", s.requireRole("admin", s.handleListUsers))
	mux.HandleFunc("POST /api/platform/users", s.requireRole("admin", s.handleCreateUser))
	mux.HandleFunc("PUT /api/platform/users/{id}", s.requireRole("admin", s.handleUpdateUser))
	mux.HandleFunc("PUT /api/platform/users/{id}/remark", s.requireRole("admin", s.handleSetUserRemark))
	mux.HandleFunc("PUT /api/platform/users/{id}/password", s.requireRole("admin", s.handleSetPassword))
	mux.HandleFunc("GET /api/platform/users/{id}/menus", s.requireRole("admin", s.handleUserMenus))
	mux.HandleFunc("PUT /api/platform/users/{id}/menus", s.requireRole("admin", s.handleSetUserMenu))
	mux.HandleFunc("PUT /api/platform/users/{id}/perms", s.requireRole("admin", s.handleSetUserPerm))
	mux.HandleFunc("PUT /api/platform/users/{id}/apps", s.requireRole("admin", s.handleSetUserApp))
	mux.HandleFunc("POST /api/platform/registry/reload", s.requirePerm(permModules, s.handleReload))
	mux.HandleFunc("GET /api/platform/persons", s.requireRole("admin", s.handleListPersons))
	mux.HandleFunc("PUT /api/platform/persons/{id}", s.requireRole("admin", s.handleUpdatePerson))
	mux.HandleFunc("GET /api/platform/members", s.requirePerm(permMembers, s.handleListMembers))
	mux.HandleFunc("PUT /api/platform/members/{id}/remark", s.requirePerm(permMembers, s.handleSetRemark))
	// 对外接口：给模块后端在内部网络里直接调用（http://core:8080），网关不转发 /api/platform/ext/，浏览器访问不到。
	// 不再对外暴露全平台人员列表，模块只能按当前用户读取其联系人，或按已知用户 ID 批量解析资料。契约见 contracts/openapi.yaml。
	mux.HandleFunc("GET /api/platform/ext/v1/users/{id}/contacts", s.handleExtUserContacts)
	mux.HandleFunc("GET /api/platform/ext/v1/users", s.handleExtUsers)
	mux.HandleFunc("POST /api/platform/ext/v1/auth/verify-admin-password", s.handleExtVerifyAdminPassword)
	mux.HandleFunc("POST /api/platform/ext/v1/registry/reload", func(w http.ResponseWriter, _ *http.Request) {
		s.registry.Load()
		w.WriteHeader(http.StatusNoContent)
	})
	s.mountRegistration(mux)
	return mux
}

func (s *Server) handleExtVerifyAdminPassword(w http.ResponseWriter, r *http.Request) {
	var in struct {
		UserID   int64  `json:"userId"`
		Password string `json:"password"`
	}
	if !decodeJSON(w, r, &in) {
		return
	}
	if in.UserID <= 0 || in.Password == "" {
		writeError(w, http.StatusUnauthorized, "密码不正确")
		return
	}
	user, err := s.store.UserByID(r.Context(), in.UserID)
	if err != nil {
		internalError(w, err)
		return
	}
	if user == nil || user.Disabled {
		writeError(w, http.StatusUnauthorized, "密码不正确")
		return
	}
	allowed, err := s.hasPlatformPerm(r, user, permPlatformSettings)
	if err != nil {
		internalError(w, err)
		return
	}
	if !allowed {
		writeError(w, http.StatusForbidden, "没有平台设置权限")
		return
	}
	ok, err := s.store.CheckPasswordByID(r.Context(), in.UserID, in.Password)
	if err != nil {
		internalError(w, err)
		return
	}
	if !ok {
		writeError(w, http.StatusUnauthorized, "密码不正确")
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func fatal(msg string, err error) {
	slog.Error(msg, "err", err)
	os.Exit(1)
}
