import type { Skin } from "./theme";

export type User = {
  id: number;
  username: string;
  displayName: string;
  roles: string[];
  disabled: boolean;
  // 账号一一对应的人员 id；迁移后每个账号都有自己的人员。
  personId: number | null;
};

// 人员：家庭成员等。照片是压缩后的 JPEG（data URL），没有时为空。
export type Person = {
  id: number;
  name: string;
  note: string;
  photo: string;
};

export type PersonInput = Pick<Person, "name" | "note" | "photo">;

// 有“成员”权限的人看到的成员：没有管理员的备注，remark 是他自己写的、只有自己看得到的备注；self 表示是不是他自己。
export type Member = Pick<Person, "id" | "name" | "photo"> & { remark: string; self: boolean };

export const userDisplayName = (user: User) => user.displayName.trim() || user.username;

export const isAdmin = (user: User) => user.roles.includes("admin");

export type OnboardingState = {
  dismissed: boolean;
  done: string[];
};

// 当前登录的人：登录和 /me 接口在账号信息之外还带上平台自己的功能权限（管理员总有全部）。
// platform 为 false 表示不能用门户：门户只显示“没有权限”，他只能直接打开自己能用的应用。
// photo 是账号关联的成员的照片，没有时为空。stats 表示活跃度统计开着，门户要告诉他会记录使用时间。
export type Me = User & {
  perms: string[];
  platform: boolean;
  photo: string;
  stats: boolean;
  statsAvailable?: boolean;
  onboarding?: OnboardingState;
};

// 平台内置应用的权限标识，和 core/menus.go 里的 builtinAppSpecs 一致。
export type PlatformPerm = "settings" | "platform-settings" | "modules" | "members" | "themes" | "stats";

export const hasPerm = (me: Me, perm: PlatformPerm) => me.perms.includes(perm);

export type AppScope = "restricted" | "signed-in" | "public";
export type AppAccess = { scope: AppScope; version: string };

export const defaultAppScope: AppScope = "restricted";

export const appScopeOptions: { value: AppScope; label: string }[] = [
  { value: "restricted", label: "按权限访问" },
  { value: "signed-in", label: "登录可访问" },
  { value: "public", label: "公开访问" },
];

export const appScopeLabel: Record<AppScope, string> = {
  restricted: "按权限访问",
  "signed-in": "登录可访问",
  public: "公开访问",
};

export function isAppScope(v: unknown): v is AppScope {
  return v === "restricted" || v === "signed-in" || v === "public";
}

export type AppOpenMode = "portal" | "new-tab";

export const defaultAppOpenMode: AppOpenMode = "portal";

export const appOpenModeOptions: { value: AppOpenMode; label: string }[] = [
  { value: "portal", label: "应用内部打开" },
  { value: "new-tab", label: "新页签打开" },
];

export type ContactStatus = "pending" | "accepted";
export type Contact = { id: number; userId: number; name: string; username: string; photo: string; remark: string; status: ContactStatus };
export type ContactRequest = { id: number; userId: number; name: string; username: string; photo: string };

export type App = {
  id: string;
  name: string;
  description: string;
  version: string;
  url: string;
  icon?: string;
  // 图标能拆成底色和图形时才有（见 core/icons.go）：glyph 是图形的网址，color 是底色。主题给图标换颜色时用。
  glyph?: string;
  color?: string;
  healthy: boolean;
  loginRequired?: boolean;
  openMode?: AppOpenMode;
};

// 每位登录用户自己的首页应用排序与隐藏列表（builtin:<id> 为内置应用，<id> 为模块）。
export type HomePrefs = {
  order: string[];
  hidden: string[];
};

// 已安装的主题包，字段和 theme.yaml 一样（见 docs/theme-spec.md）；文件在 /api/platform/themes/<id>/<文件名>。
export type ThemeInfo = {
  id: string;
  name: string;
  description: string;
  version: string;
  script?: string;
  style?: string;
  preview?: string;
};

// 平台的壁纸（见 core/wallpapers.go）：id 是 bing 时是必应每日壁纸，带标题和版权说明；其他是管理员上传的。
export type Wallpaper = { id: string; title?: string; copyright?: string };

// 壁纸上限，和 core/wallpapers.go 的 maxWallpaperUpload 一致。
export const maxWallpaperMB = 25;

// 应用管理页：安装器返回的已安装模块。
export type InstalledModule = {
  id: string;
  name: string;
  description: string;
  version: string;
  requires: string[];
  optional: string[];
  requiredBy: string[];
  privileges: string[];
  healthy: boolean;
};

// 模块能声明的特权，以及安装前给管理员看的说明。
export const privilegeInfo: Record<string, string> = {
  "docker-build": "在服务器上构建镜像。它碰不到平台自己的程序，但能替换其他应用的镜像，只安装你信任的模块。",
  "public-share": "应用里 /s/ 开头的分享页不需要登录，拿到链接的人都能打开。链接的有效期和提取码由应用自己负责，其他页面照常要登录。",
};

// 用户页：某个人对一项功能权限或一个菜单的默认值、单独设置和最终结果。override 为 null 表示跟随默认。
export type Grant = {
  optIn?: boolean;
  id: string;
  name: string;
  description?: string;
  default: boolean;
  override: boolean | null;
  allowed: boolean;
};

// 平台排在第一组（id 为 platform）。access 是能不能用整个应用，关掉后 perms 和 menus 都不生效。
// menus 里只有能单独设置的菜单，跟着功能权限走的菜单不列出。
export type AppGrant = { id: string; name: string; icon?: string; access: Grant; perms: Grant[]; menus: Grant[] };

export type UserMenus = {
  admin: boolean;
  modules: AppGrant[];
};

export type UserInput = {
  username?: string;
  displayName: string;
  password?: string;
  admin: boolean;
  disabled?: boolean;
};

// 站点的公开信息：产品名称、自定义 Logo、备案号与注册开关。
export type SiteInfo = {
  name: string;
  hasLogo: boolean;
  logoUrl: string;
  icp: string;
  police: string;
  policeCode: string;
  hasPoliceIcon: boolean;
  policeIconUrl: string;
  allowRegistration: boolean;
  terms: string;
  privacy: string;
};

export type SiteUpdateInput = {
  name?: string;
  icp?: string;
  police?: string;
  allowRegistration?: boolean;
  terms?: string;
  privacy?: string;
};

export type NotificationItem = {
  id: number;
  appId: string;
  title: string;
  body: string;
  link: string;
  readAt: string | null;
  createdAt: string;
};

export type NotificationList = {
  items: NotificationItem[];
  unreadCount: number;
};

export type ChannelKind = "bark" | "wecom" | "feishu" | "dingtalk" | "webhook";
export type ChannelScope = "user" | "system";

export type NotificationChannel = {
  id: number;
  scope: ChannelScope;
  kind: ChannelKind;
  name: string;
  targetUrl: string;
  enabled: boolean;
  createdAt: string;
};

export type NotificationAppPref = {
  appId: string;
  name: string;
  enabled: boolean;
};

export type BackupSettings = {
  enabled: boolean;
  frequency: "daily" | "weekly";
  hour: number;
  weekday: number;
  includeModules: boolean;
  keepCount: number;
  webdavEnabled: boolean;
  webdavUrl: string;
  webdavUsername: string;
  webdavPassword?: string;
  webdavPasswordSet?: boolean;
};

export type BackupRecord = {
  id: string;
  fileName: string;
  trigger: "manual" | "scheduled" | "pre-restore" | string;
  includeModules: boolean;
  volumes: string[];
  size: number;
  createdAt: string;
  webdavSynced: boolean;
  webdavError?: string;
};

export type BackupStatus = {
  running: boolean;
  operation: "" | "backup" | "restore";
  phase: string;
  lastError: string;
  updatedAt: string;
};

export type BackupList = {
  status: BackupStatus;
  items: BackupRecord[];
};

export type PlatformServiceInfo = {
  name: string;
  image: string;
  state: string;
  status: string;
};

export type PlatformUpdateStatus = {
  running: boolean;
  phase?: "idle" | "pulling" | "restarting" | "done" | "error" | string;
  message?: string;
  targetVersion?: string;
  error?: string;
  log?: string;
  startedAt?: string;
  updatedAt?: string;
  finishedAt?: string;
};

export type PlatformInfo = {
  version: string;
  commit?: string;
  deployMode: "prebuilt" | "source" | "unknown";
  canSelfUpdate: boolean;
  currentTag?: string;
  services: PlatformServiceInfo[];
  latestVersion?: string;
  releaseUrl?: string;
  publishedAt?: string;
  updateAvailable: boolean;
  digestChanged?: boolean;
  checkedAt?: string;
  checkError?: string;
  status: PlatformUpdateStatus;
};

// 活跃度统计（只有管理员能看），见 core/stats.go。app 是 portal（首页）、portal:<自带应用 id> 或模块 id；
// name 只有已安装的模块才有，自带应用的名称由门户自己填，已卸载的模块显示 id。日期都按服务器设置的时区算。
export type StatsDays = 7 | 30 | 90;
export type StatsReport = {
  enabled: boolean;
  days: StatsDays;
  todayUsers: number;
  todayMinutes: number;
  weekUsers: number;
  monthUsers: number;
  loginsOk: number;
  loginsFailed: number;
  daily: { day: string; users: number; minutes: number }[];
  apps: { app: string; name: string; users: number; minutes: number; opens: number }[];
  // 所有账号，lastActive 超过 90 天时为空。
  people: { userId: number; displayName: string; disabled: boolean; minutes: number; activeDays: number; lastActive: string | null }[];
  devices: { device: "phone" | "tablet" | "desktop"; minutes: number }[];
};

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    // 安装器失败时附带的安装日志。
    public log = "",
    // 模块需要特权、等管理员确认时（409），列出需要的特权。
    public privileges: string[] = [],
  ) {
    super(message);
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  // 上传文件时由浏览器自己设置 multipart 的 Content-Type。
  const json = !(init?.body instanceof FormData);
  const res = await fetch(path, {
    ...init,
    headers: { ...(json && { "Content-Type": "application/json" }), ...init?.headers },
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new ApiError(res.status, body.error ?? "请求失败", body.log, body.privileges);
  }
  return res.status === 204 ? (undefined as T) : res.json();
}

// upload 和 request 一样，只是用 XMLHttpRequest 发送表单，能报告上传进度（0～1）。fetch 拿不到上传进度。
// 大的模块包要传很久，管理员要能看到还在传、传了多少。
function upload<T>(path: string, form: FormData, onProgress?: (fraction: number) => void): Promise<T> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", path);
    xhr.responseType = "json";
    if (onProgress) xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onload = () => {
      const body = xhr.response ?? {};
      if (xhr.status >= 200 && xhr.status < 300) resolve(body as T);
      else reject(new ApiError(xhr.status, body.error ?? "请求失败", body.log, body.privileges));
    };
    xhr.onerror = () => reject(new ApiError(0, "上传中断，请检查网络后重试"));
    xhr.send(form);
  });
}

// 模块包上限，和安装器的 maxPackageSize（installer/server.go）一致；超过的在浏览器里就拦下，不用传完才被拒。
export const maxPackageMB = 2048;

const put = (path: string, body: unknown) => request<void>(path, { method: "PUT", body: JSON.stringify(body) });

export const APPS_CHANGED_EVENT = "vibebooth:apps-changed";

export async function notifyAppsChanged(moduleId?: string) {
  await api.reloadRegistry().catch(() => {});
  window.dispatchEvent(new CustomEvent(APPS_CHANGED_EVENT, { detail: { moduleId } }));
}

// 安装或升级模块后先刷新核心注册表，再按管理员预先选好的权限范围写入 app-access，最后通知门户刷新应用列表。
// 没有网页入口的模块不支持设置权限范围：保持默认“按权限访问”时忽略 400，明确选择其他范围时返回错误原因供提示。
export async function finalizeModuleInstall(
  moduleId: string,
  version: string,
  scope?: AppScope,
): Promise<{ accessError?: string }> {
  await api.reloadRegistry().catch(() => {});
  let accessError: string | undefined;
  if (scope) {
    try {
      await api.setAppAccess(moduleId, { version, scope });
    } catch (err) {
      if (!(scope === defaultAppScope && err instanceof ApiError && err.status === 400)) {
        accessError = err instanceof Error ? err.message : "设置权限范围失败";
      }
    }
  }
  window.dispatchEvent(new CustomEvent(APPS_CHANGED_EVENT, { detail: { moduleId } }));
  return { accessError };
}

export const api = {
  // 不用登录，登录页也能取到。
  site: () => request<SiteInfo>("/api/platform/site"),
  reloadRegistry: () => request<void>("/api/platform/registry/reload", { method: "POST" }),
  updateSite: (input: SiteUpdateInput) =>
    request<SiteInfo>("/api/platform/site", { method: "PUT", body: JSON.stringify(input) }),
  uploadSiteLogo: (file: File) => {
    const form = new FormData();
    form.append("logo", file);
    return request<SiteInfo>("/api/platform/site/logo", { method: "POST", body: form });
  },
  deleteSiteLogo: () => request<SiteInfo>("/api/platform/site/logo", { method: "DELETE" }),
  uploadPoliceIcon: (file: File) => {
    const form = new FormData();
    form.append("icon", file);
    return request<SiteInfo>("/api/platform/site/police-icon", { method: "POST", body: form });
  },
  deletePoliceIcon: () => request<SiteInfo>("/api/platform/site/police-icon", { method: "DELETE" }),
  notifications: (unreadOnly = false) =>
    request<NotificationList>(`/api/platform/notifications${unreadOnly ? "?unread=1" : ""}`),
  markNotificationRead: (id: number) =>
    request<void>(`/api/platform/notifications/${id}/read`, { method: "POST" }),
  markAllNotificationsRead: () =>
    request<void>("/api/platform/notifications/read-all", { method: "POST" }),
  deleteNotification: (id: number) =>
    request<void>(`/api/platform/notifications/${id}`, { method: "DELETE" }),
  notificationChannels: () => request<NotificationChannel[]>("/api/platform/notification-channels"),
  createNotificationChannel: (input: { scope: ChannelScope; kind: ChannelKind; name: string; targetUrl: string; enabled?: boolean }) =>
    request<NotificationChannel>("/api/platform/notification-channels", { method: "POST", body: JSON.stringify(input) }),
  updateNotificationChannel: (id: number, input: Partial<{ kind: ChannelKind; name: string; targetUrl: string; enabled: boolean }>) =>
    request<NotificationChannel>(`/api/platform/notification-channels/${id}`, { method: "PUT", body: JSON.stringify(input) }),
  deleteNotificationChannel: (id: number) =>
    request<void>(`/api/platform/notification-channels/${id}`, { method: "DELETE" }),
  testNotificationChannel: (id: number) =>
    request<{ ok: boolean }>(`/api/platform/notification-channels/${id}/test`, { method: "POST" }),
  notificationPrefs: () => request<NotificationAppPref[]>("/api/platform/notification-prefs"),
  setNotificationPref: (appId: string, enabled: boolean) =>
    put(`/api/platform/notification-prefs/${encodeURIComponent(appId)}`, { enabled }),
  me: () => request<Me>("/api/platform/me"),
  // 换自己的头像（改账号关联的成员的照片），photo 为空表示去掉照片。
  setMyPhoto: (photo: string) =>
    request<{ photo: string }>("/api/platform/me/photo", { method: "PUT", body: JSON.stringify({ photo }) }),
  // 改自己的姓名（账号关联的成员的姓名）。
  setMyName: (name: string) => put("/api/platform/me/name", { name }),
  // 改自己的密码，要先输入当前密码；其他设备要重新登录，当前设备不用。
  setMyPassword: (currentPassword: string, password: string) =>
    put("/api/platform/me/password", { currentPassword, password }),
  homePrefs: () => request<HomePrefs>("/api/platform/me/home-prefs"),
  saveHomePrefs: (input: Partial<HomePrefs>) =>
    request<HomePrefs>("/api/platform/me/home-prefs", { method: "PUT", body: JSON.stringify(input) }),
  onboarding: () => request<OnboardingState>("/api/platform/me/onboarding"),
  saveOnboarding: (input: Partial<OnboardingState>) =>
    request<OnboardingState>("/api/platform/me/onboarding", { method: "PUT", body: JSON.stringify(input) }),
  appAccess: () => request<Record<string, AppAccess>>("/api/platform/app-access"),
  setAppAccess: (id: string, access: AppAccess) => put("/api/platform/app-access/" + encodeURIComponent(id), access),
  appOpenModes: () => request<Record<string, AppOpenMode>>("/api/platform/app-open-modes"),
  setAppOpenMode: (id: string, openMode: AppOpenMode) =>
    put("/api/platform/app-open-modes/" + encodeURIComponent(id), { openMode }),
  contacts: () => request<Contact[]>("/api/platform/contacts"),
  addContact: (identifier: string) =>
    request<void>("/api/platform/contacts", { method: "POST", body: JSON.stringify({ identifier }) }),
  contactRequests: () => request<ContactRequest[]>("/api/platform/contacts/requests"),
  acceptContactRequest: (id: number) => request<void>(`/api/platform/contacts/requests/${id}/accept`, { method: "POST" }),
  rejectContactRequest: (id: number) => request<void>(`/api/platform/contacts/requests/${id}/reject`, { method: "POST" }),
  setContactRemark: (id: number, remark: string) => put(`/api/platform/contacts/${id}/remark`, { remark }),
  removeContact: (id: number) => request<void>("/api/platform/contacts/" + id, { method: "DELETE" }),
  apps: () => request<App[]>("/api/platform/apps"),
  authOptions: () => request<{ terms: string; privacy: string; allowRegistration?: boolean }>("/api/platform/auth/options"),
  register: (input: { username: string; email?: string; password: string }) =>
    request<void>("/api/platform/auth/register", { method: "POST", body: JSON.stringify(input) }),
  login: (username: string, password: string, remember: boolean) =>
    request<Me>("/api/platform/auth/login", {
      method: "POST",
      body: JSON.stringify({ username, password, remember }),
    }),
  logout: () => request<void>("/api/platform/auth/logout", { method: "POST" }),

  // 应用管理（要有平台的“应用管理”权限）
  modules: () => request<InstalledModule[]>("/api/platform/installer/modules"),
  // onProgress 报告上传进度；传完以后安装器还要导入镜像、启动容器，接口要等装好才返回。
  installModule: (file: File, allowPrivileges = false, onProgress?: (fraction: number) => void) => {
    const form = new FormData();
    form.append("package", file);
    if (allowPrivileges) form.append("allowPrivileges", "true");
    return upload<{ module: InstalledModule; log: string }>("/api/platform/installer/modules", form, onProgress);
  },
  uninstallModule: (id: string, purge: boolean) =>
    request<{ log: string }>(`/api/platform/installer/modules/${id}?purge=${purge}`, { method: "DELETE" }),

  // 数据备份与恢复（仅管理员）
  backups: () => request<BackupList>("/api/platform/installer/backups"),
  createBackup: (includeModules?: boolean) =>
    request<{ started: boolean }>("/api/platform/installer/backups", {
      method: "POST",
      body: JSON.stringify(includeModules === undefined ? {} : { includeModules }),
    }),
  backupSettings: () => request<BackupSettings>("/api/platform/installer/backups/settings"),
  saveBackupSettings: (s: BackupSettings) =>
    request<BackupSettings>("/api/platform/installer/backups/settings", { method: "PUT", body: JSON.stringify(s) }),
  testBackupWebDAV: (input: { webdavUrl: string; webdavUsername: string; webdavPassword: string; useSavedPassword: boolean }) =>
    request<{ ok: boolean }>("/api/platform/installer/backups/test-webdav", { method: "POST", body: JSON.stringify(input) }),
  backupDownloadUrl: (id: string) => `/api/platform/installer/backups/${encodeURIComponent(id)}/download`,
  deleteBackup: (id: string) =>
    request<void>(`/api/platform/installer/backups/${encodeURIComponent(id)}`, { method: "DELETE" }),
  restoreBackupById: (id: string, password: string) =>
    request<{ started: boolean }>("/api/platform/installer/backups/restore", {
      method: "POST",
      body: JSON.stringify({ id, password }),
    }),
  restoreBackupByFile: (file: File, password: string) => {
    const form = new FormData();
    form.append("file", file);
    form.append("password", password);
    return request<{ started: boolean }>("/api/platform/installer/backups/restore", { method: "POST", body: form });
  },

  // 平台版本与一键更新（仅平台设置权限）
  platformInfo: (check = false) =>
    request<PlatformInfo>(`/api/platform/installer/platform/info${check ? "?check=1" : ""}`),
  platformUpdateStatus: () =>
    request<{ version: string; commit?: string; status: PlatformUpdateStatus }>("/api/platform/installer/platform/update/status"),
  startPlatformUpdate: () =>
    request<{ started: boolean }>("/api/platform/installer/platform/update", { method: "POST" }),

  // 主题：登录用户能列出全部主题；游客只会收到平台默认主题。安装和卸载要有“应用管理”权限。
  themes: () => request<ThemeInfo[]>("/api/platform/themes"),
  // 平台默认的皮肤和壁纸允许游客读取；设置仍要有“应用管理”权限。defaultWallpaper 为空表示不用壁纸。
  appearance: () => request<{ defaultSkin: Skin; defaultWallpaper: string }>("/api/platform/appearance"),
  setDefaultSkin: (defaultSkin: Skin) => put("/api/platform/appearance", { defaultSkin }),
  setDefaultWallpaper: (defaultWallpaper: string) => put("/api/platform/appearance", { defaultWallpaper }),
  // 壁纸：所有登录的人都能列出和选用；上传和删除要有“应用管理”权限。图片在 wallpaperURL（theme.tsx）。
  wallpapers: () => request<Wallpaper[]>("/api/platform/wallpapers"),
  uploadWallpaper: (file: File) => {
    const form = new FormData();
    form.append("image", file);
    return request<Wallpaper>("/api/platform/wallpapers", { method: "POST", body: form });
  },
  deleteWallpaper: (id: string) => request<void>(`/api/platform/wallpapers/${id}`, { method: "DELETE" }),
  // 主题带脚本时，安装器先返回 409，管理员确认后带上 allowScript 再装一次。
  installTheme: (file: File, allowScript = false) => {
    const form = new FormData();
    form.append("package", file);
    if (allowScript) form.append("allowScript", "true");
    return request<{ theme: ThemeInfo; log: string }>("/api/platform/installer/themes", { method: "POST", body: form });
  },
  uninstallTheme: (id: string) => request<{ log: string }>(`/api/platform/installer/themes/${id}`, { method: "DELETE" }),

  // 活跃度统计：所有人都发心跳（统计关着时服务器不记）；看统计、开关和清空只有管理员能调用。
  statsBeat: (app: string, open: boolean, touch: boolean) =>
    request<void>("/api/platform/stats/beat", { method: "POST", body: JSON.stringify({ app, open, touch }) }),
  stats: (days: StatsDays) => request<StatsReport>(`/api/platform/stats?days=${days}`),
  setStatsEnabled: (enabled: boolean) => put("/api/platform/stats/settings", { enabled }),
  clearStats: () => request<void>("/api/platform/stats", { method: "DELETE" }),

  // 成员和自己的备注（有“成员”权限就能调用），remark 为空表示删除。
  members: () => request<Member[]>("/api/platform/members"),
  setRemark: (id: number, remark: string) => put(`/api/platform/members/${id}/remark`, { remark }),

  // 人员、账号与权限（只有管理员能调用）
  persons: () => request<Person[]>("/api/platform/persons"),
  updatePerson: (id: number, input: PersonInput) =>
    request<Person>(`/api/platform/persons/${id}`, { method: "PUT", body: JSON.stringify(input) }),
  users: () => request<User[]>("/api/platform/users"),
  createUser: (input: UserInput) =>
    request<User>("/api/platform/users", { method: "POST", body: JSON.stringify(input) }),
  setUserRemark: (id: number, remark: string) => put(`/api/platform/users/${id}/remark`, { remark }),
  updateUser: (id: number, input: { admin: boolean; disabled: boolean }) => put(`/api/platform/users/${id}`, input),
  // adminPassword 是当前管理员自己的密码，重置别人的密码前要再确认一次。
  setPassword: (id: number, password: string, adminPassword: string) =>
    put(`/api/platform/users/${id}/password`, { password, adminPassword }),
  userMenus: (id: number) => request<UserMenus>(`/api/platform/users/${id}/menus`),
  // allowed 为 null 表示恢复默认值。
  setUserMenu: (id: number, module: string, menu: string, allowed: boolean | null) =>
    put(`/api/platform/users/${id}/menus`, { module, menu, allowed }),
  setUserApp: (id: number, module: string, allowed: boolean | null) =>
    put(`/api/platform/users/${id}/apps`, { module, allowed }),
  setUserPerm: (id: number, module: string, perm: string, allowed: boolean | null) =>
    put(`/api/platform/users/${id}/perms`, { module, perm, allowed }),
};
