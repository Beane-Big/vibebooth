package main

import (
	"net/http"
	"slices"

	"github.com/Beane-Big/vibebooth/packages/manifest"
)

// platformModule 代表门户本身（id 用保留名 platform），控制账号能否打开门户。
// 所有内置应用（应用管理、联系人、设置、平台设置、外观、统计）都与第三方应用一样，
// 在权限管理中作为独立应用条目按 app_grants 开关，不再堆在“平台”下面的子权限里。
var platformModule = &Module{Manifest: &manifest.Manifest{
	ID:   "platform",
	Name: "平台",
}}

const (
	permSettings         = "settings"
	permPlatformSettings = "platform-settings"
	permModules          = "modules"
	permMembers          = "members"
	permThemes           = "themes"
	permStats            = "stats"
)

type builtinAppSpec struct {
	ID      string   // 存在 app_grants 中的应用 id（builtin:<id>，与首页排序一致，不会和模块重名）
	Perm    string   // 对应的平台能力标识（同时用于 /me 的 perms、后端接口校验和兼容旧 perm_grants）
	Name    string
	Default []string // 默认开启的角色
	Stats   bool     // 为 true 时受 ENABLE_STATS 开关控制
}

var builtinAppSpecs = []builtinAppSpec{
	{ID: "builtin:applications", Perm: permModules, Name: "应用管理", Default: []string{"admin"}},
	{ID: "builtin:contacts", Perm: permMembers, Name: "联系人", Default: []string{"user"}},
	{ID: "builtin:settings", Perm: permSettings, Name: "设置", Default: []string{"user"}},
	{ID: "builtin:platform-settings", Perm: permPlatformSettings, Name: "平台设置", Default: []string{"admin"}},
	{ID: "builtin:themes", Perm: permThemes, Name: "外观", Default: []string{"user"}},
	{ID: "builtin:stats", Perm: permStats, Name: "统计", Default: []string{"admin"}, Stats: true},
}

func builtinAppByID(id string) (builtinAppSpec, bool) {
	for _, b := range builtinAppSpecs {
		if b.ID == id {
			return b, true
		}
	}
	return builtinAppSpec{}, false
}

func builtinModule(b builtinAppSpec) *Module {
	return &Module{Manifest: &manifest.Manifest{ID: b.ID, Name: b.Name}}
}

func builtinAppOverride(b builtinAppSpec, g grants) (bool, bool) {
	if allowed, ok := g.Apps[b.ID]; ok {
		return allowed, true
	}
	// 兼容旧版存在 perm_grants(platform, perm) 中的授权记录。
	if allowed, ok := g.Perms[platformModule.ID][b.Perm]; ok {
		return allowed, true
	}
	return false, false
}

func builtinAppDefault(user *User, b builtinAppSpec) bool {
	return user.IsAdmin() || hasAnyRole(user.Roles, b.Default)
}

func builtinAppAllowed(user *User, b builtinAppSpec, g grants) bool {
	if user.IsAdmin() {
		return true
	}
	if allowed, set := builtinAppOverride(b, g); set {
		return allowed
	}
	return hasAnyRole(user.Roles, b.Default)
}

// permsFor 返回一个人在某个模块里有的功能权限。不能用这个应用时一项都没有。
// 对 platformModule，返回当前用户已开通的内置应用对应的能力标识列表。
func permsFor(user *User, m *Module, g grants) []string {
	if !appAllowed(user, m, g) {
		return nil
	}
	if m == platformModule {
		var perms []string
		for _, b := range builtinAppSpecs {
			if builtinAppAllowed(user, b, g) {
				perms = append(perms, b.Perm)
			}
		}
		return perms
	}
	return grantedPerms(user, m, g)
}

// menusFor 返回一个人在某个模块里能用的菜单。不能用这个应用时一个都没有；能用时也可能一个都没有，
// 这时门户里有入口，打开后网关给他看“暂无可访问的页面”的提示。
func menusFor(user *User, m *Module, g grants) []manifest.Menu {
	if !appAllowed(user, m, g) {
		return nil
	}
	return grantedMenus(user, m, g)
}

// publicPageDefault 为当前版本已公开（public）或登录可访问（signed-in）的前端应用提供应用和普通页面的默认授权。
// 单独设置仍优先；功能权限及其绑定页面不在这里自动放开。
func publicPageDefault(m *Module, g grants) bool {
	return m != platformModule && canBrowseApp(m, g.Scopes[m.ID].forModule(m), true)
}

// appAllowed 判断一个人能不能用整个应用，也就是门户里有没有它的入口；里面能看哪些页面另按菜单算，可能一个都没有。
// 有单独设置的按设置；没有的，平台默认都能用，模块按菜单的默认值和单独设置至少有一个菜单才能用（和以前一样）。
// 管理员总能用，避免把自己锁在外面。只有后端的模块没有入口，谁都不能用，它的接口只给其他模块在内部调用。
func appAllowed(user *User, m *Module, g grants) bool {
	if m == platformModule {
		return true
	}
	if b, ok := builtinAppByID(m.ID); ok {
		return builtinAppAllowed(user, b, g)
	}
	if len(m.Menus) == 0 {
		return false
	}
	if user.IsAdmin() {
		return true
	}
	if allowed, set := g.Apps[m.ID]; set {
		return allowed
	}
	return publicPageDefault(m, g) || len(grantedMenus(user, m, g)) > 0
}

// grantedPerms 按单独设置和清单里的默认角色算出功能权限，不看应用开关。管理员只自动拥有非手动开通的权限。
func grantedPerms(user *User, m *Module, g grants) []string {
	var perms []string
	for _, p := range m.Permissions {
		allowed, set := g.Perms[m.ID][p.ID]
		if (set && allowed) || (!p.OptIn && (user.IsAdmin() || (!set && hasAnyRole(user.Roles, p.Default)))) {
			perms = append(perms, p.ID)
		}
	}
	return perms
}

// grantedMenus 按单独设置和清单里的默认角色算出菜单，不看应用开关。管理员拥有所有未绑定功能权限的菜单。
func grantedMenus(user *User, m *Module, g grants) []manifest.Menu {
	perms := grantedPerms(user, m, g)
	var menus []manifest.Menu
	for _, menu := range m.Menus {
		if (user.IsAdmin() && menu.Requires == "") || menuAllowed(user, m.ID, menu, g, perms, publicPageDefault(m, g)) {
			menus = append(menus, menu)
		}
	}
	return menus
}

// menuAllowed：写了 requires 的菜单跟着那项功能权限走；其他的有单独设置按设置，没有的按清单里的默认角色。
func menuAllowed(user *User, module string, menu manifest.Menu, g grants, perms []string, publicDefault bool) bool {
	if menu.Requires != "" {
		return slices.Contains(perms, menu.Requires)
	}
	allowed, set := g.Menus[module][menu.ID]
	return (set && allowed) || (!set && (publicDefault || hasAnyRole(user.Roles, menu.Default)))
}

func menuIDs(menus []manifest.Menu) []string {
	ids := make([]string, len(menus))
	for i, m := range menus {
		ids[i] = m.ID
	}
	return ids
}

// canOpenPage 判断能否打开前端的某个网址。模块首页（菜单 path 等于 /apps/<id>/）下还放着静态资源，
// 所以只要有这个模块的任一菜单就能访问；其他菜单的页面要有对应菜单才行。
func canOpenPage(m *Module, menus []manifest.Menu, path string) bool {
	menu := m.MenuFor(path)
	if menu == nil || menu.Path == m.FrontendPath() {
		return len(menus) > 0
	}
	return slices.ContainsFunc(menus, func(x manifest.Menu) bool { return x.ID == menu.ID })
}

// hasPlatformPerm 判断一个人有没有平台自己的某项权限。
func (s *Server) hasPlatformPerm(r *http.Request, user *User, perm string) (bool, error) {
	g, err := s.store.Grants(r.Context(), user.ID)
	if err != nil {
		return false, err
	}
	return slices.Contains(permsFor(user, platformModule, g), perm), nil
}

// handleAppMenus 给模块前端用：返回当前用户在这个模块里的菜单，模块据此渲染导航。
func (s *Server) handleAppMenus(w http.ResponseWriter, r *http.Request, user *User) {
	m, ok := s.registry.Get(r.PathValue("id"))
	if !ok {
		writeError(w, http.StatusNotFound, "应用不存在")
		return
	}
	g, err := s.store.Grants(r.Context(), user.ID)
	if err != nil {
		internalError(w, err)
		return
	}
	menus := menusFor(user, m, g)
	if menus == nil {
		menus = []manifest.Menu{}
	}
	writeJSON(w, http.StatusOK, menus)
}
