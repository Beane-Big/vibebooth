import { useEffect, useRef, useState } from "react";
import { Alert, App as AntApp, Button, Card, Flex, Result, Spin } from "antd";
import { useActivityBeat } from "./activity";
import { api, ApiError, APPS_CHANGED_EVENT, hasPerm, type App as AppInfo, type Me } from "./api";
import { builtinAliases, builtinAppsFor, isBuiltinURL } from "./builtin";
import { AppFrames, AppTabBar, clearAppTabs, PORTAL_TAB, reloadFrame, useAppTabs, type AppTab } from "./components/AppTabs";
import Beian from "./components/Beian";
import GlobalDropInstall from "./components/GlobalDropInstall";
import Layout from "./components/Layout";
import NotificationBell from "./components/NotificationBell";
import OnboardingGuide, { useOnboarding } from "./components/OnboardingGuide";
import { InstallProvider } from "./installContext";
import Login from "./pages/AuthForm";
import Home from "./pages/Home";
import Settings, { PlatformSettings } from "./pages/Settings";
import AppManagement from "./pages/AppManagement";
import Stats from "./pages/Stats";
import Themes from "./pages/Themes";
import Contacts from "./pages/Contacts";
import { usePlatformDefaultsOnly, useThemeMode } from "./theme";
import { useActiveTheme } from "./themeHost";
import { loginActionText, preloadSiteInfo, useSiteInfo } from "./site";

export default function App() {
  const { message } = AntApp.useApp();
  const [user, setUser] = useState<Me | null>(null);
  const [loading, setLoading] = useState(true);
  const [loginConfirmed, setLoginConfirmed] = useState(() => new URLSearchParams(location.search).get("confirmed") === "1");

  useEffect(() => {
    Promise.all([
      api
        .me()
        .then(setUser)
        .catch((err) => {
          if (!(err instanceof ApiError && err.status === 401)) console.error(err);
        }),
      preloadSiteInfo(),
    ]).finally(() => setLoading(false));
  }, []);

  // 未登录或没有“应用管理”权限时拦下浏览器默认的文件拖放跳转，避免页面闪烁，并在拖入 zip 时给出友好提示。
  const canDragInstall = Boolean(user && user.platform && hasPerm(user, "modules"));
  useEffect(() => {
    if (canDragInstall) return;
    const isFile = (e: DragEvent) => Boolean(e.dataTransfer && Array.from(e.dataTransfer.types).includes("Files"));
    const inLocalUpload = (t: EventTarget | null) => t instanceof Element && Boolean(t.closest(".ant-upload-drag"));
    const onDragOver = (e: DragEvent) => {
      if (!isFile(e) || inLocalUpload(e.target)) return;
      e.preventDefault();
    };
    const onDrop = (e: DragEvent) => {
      if (!isFile(e) || inLocalUpload(e.target)) return;
      e.preventDefault();
      if (loading) return;
      const files = Array.from(e.dataTransfer?.files ?? []);
      if (!files.some((f) => f.name.toLowerCase().endsWith(".zip"))) return;
      message.info(
        user
          ? "当前账号没有应用管理权限，暂不支持拖拽安装应用"
          : "请先登录有应用管理权限的账号后再拖拽安装应用",
      );
    };
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("drop", onDrop);
    return () => {
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("drop", onDrop);
    };
  }, [canDragInstall, loading, message, user]);

  if (loading)
    return (
      <div className="auth-shell auth-loading">
        <Spin />
      </div>
    );

  if (!user) return <PublicEntry loginConfirmed={loginConfirmed} setLoginConfirmed={setLoginConfirmed} onLogin={setUser} />;

  // 不能用门户的人（例如只给了一个应用的平板）打开门户时直接拒绝，不自动跳转；他只能直接打开自己能用的应用。
  if (!user.platform) {
    return (
      <div className="center">
        <Result
          status="403"
          title="没有使用门户的权限"
          subTitle="这个账号只能直接打开管理员给他开通的应用。"
          extra={<Button onClick={() => api.logout().finally(() => setUser(null))}>退出登录</Button>}
        />
        <Beian />
      </div>
    );
  }

  if (location.pathname === "/login") history.replaceState(null, "", "/");
  return (
    <Portal
      user={user}
      onMeChanged={() => api.me().then(setUser).catch(console.error)}
      onLogout={() => {
        clearAppTabs();
        setUser(null);
      }}
    />
  );
}

// 未登录入口统一加载平台默认外观；准备好之前不绘制页面，避免个人缓存或内置皮肤短暂闪现。
function PublicEntry({
  loginConfirmed,
  setLoginConfirmed,
  onLogin,
}: {
  loginConfirmed: boolean;
  setLoginConfirmed: (confirmed: boolean) => void;
  onLogin: (user: Me) => void;
}) {
  usePlatformDefaultsOnly();
  const theme = useActiveTheme({ platformOnly: true });
  if (!theme.ready) {
    return <div className="auth-shell auth-loading"><Spin /></div>;
  }

  const path = location.pathname;
  if (path !== "/login" && !isBuiltinURL(path) && !builtinAliases[path]) {
    return <GuestPortal theme={theme} />;
  }
  const needsLogin = path !== "/login" || new URLSearchParams(location.search).has("next");
  if (needsLogin && !loginConfirmed) {
    return <LoginPrompt theme={theme} onContinue={() => setLoginConfirmed(true)} />;
  }
  return <Login onLogin={(user) => {
    onLogin(user);
    const next = new URLSearchParams(location.search).get("next") ?? (path !== "/login" ? path : null);
    // 只允许跳回本站路径，防止被利用跳到外部网站。没有门户权限的人跳回门户也只会看到“没有权限”。
    if (next && /^\/(?![\/\\])[^\\\s]*$/.test(next)) location.href = next;
    else history.replaceState(null, "", "/");
  }} />;
}

function LoginPrompt({ theme, onContinue }: { theme: ReturnType<typeof useActiveTheme>; onContinue: () => void }) {
  const site = useSiteInfo();
  const loginAction = loginActionText(site.allowRegistration);
  return (
    <Layout user={null} tabs={null} onHome={() => location.assign("/")} onLogout={() => {}}
      activeTheme={theme.active?.id} TopbarBackground={theme.def?.TopbarBackground}>
      <Flex align="center" justify="center" style={{ minHeight: "min(65vh, 560px)", padding: 24 }}>
        <Card style={{ width: "100%", maxWidth: 440, textAlign: "center" }}>
          <Result status="info" title="此功能需要登录"
            subTitle={`是否前往${loginAction}？`}
            extra={[
              <Button key="cancel" onClick={() => location.assign("/")}>暂不登录</Button>,
              <Button key="continue" type="primary" onClick={onContinue}>{loginAction}</Button>,
            ]} />
        </Card>
      </Flex>
      <Beian />
    </Layout>
  );
}

function GuestPortal({ theme }: { theme: ReturnType<typeof useActiveTheme> }) {
  const { modal } = AntApp.useApp();
  const site = useSiteInfo();
  const loginAction = loginActionText(site.allowRegistration);
  const { skin, wallpaper } = useThemeMode();
  const [apps, setApps] = useState<AppInfo[] | null>(null);
  const [error, setError] = useState("");
  const tabs = useAppTabs();
  useEffect(() => {
    api.apps().then(setApps).catch((err) => setError(err.message));
  }, []);

  function openApp(tab: AppTab) {
    const app = apps?.find((a) => a.url === tab.url);
    if (app?.loginRequired) {
      modal.confirm({
        icon: null,
        centered: true,
        className: "login-confirm",
        title: "此功能需要登录",
        content: `是否前往${loginAction}？`,
        okText: loginAction,
        cancelText: "暂不登录",
        onOk: () => { location.href = "/login?next=%2F&confirmed=1"; },
      });
      return;
    }
    if (app?.openMode === "new-tab") {
      window.open(tab.url, "_blank", "noopener,noreferrer");
      return;
    }
    tabs.open(tab);
  }

  const availableTabs = tabs.tabs.filter((tab) => apps?.some((app) => app.url === tab.url && !app.loginRequired));
  const guestTabs = {
    ...tabs,
    tabs: availableTabs,
    active: availableTabs.some((tab) => tab.url === tabs.active) ? tabs.active : PORTAL_TAB,
  };

  function onEmbeddedPortal(tab: AppTab, url: string) {
    if (url.startsWith("/login")) {
      modal.confirm({
        icon: null,
        centered: true,
        className: "login-confirm",
        title: "此功能需要登录",
        content: `是否前往${loginAction}？`,
        okText: loginAction,
        cancelText: "暂不登录",
        onOk: () => { location.href = "/login?next=%2F&confirmed=1"; },
        onCancel: () => { tabs.close(tab.url); },
      });
    } else {
      tabs.close(tab.url);
      tabs.activate(PORTAL_TAB);
    }
  }

  return (
    <Layout user={null}
      tabs={<AppTabBar state={guestTabs} onRefresh={(key) => key === PORTAL_TAB ? location.reload() : reloadFrame(key)} />}
      onHome={() => tabs.activate(PORTAL_TAB)} onLogout={() => {}}
      activeTheme={theme.active?.id} TopbarBackground={theme.def?.TopbarBackground}
      plain={skin === "tiles" && guestTabs.active === PORTAL_TAB && !wallpaper}>
      <div className="content" style={guestTabs.active !== PORTAL_TAB ? { display: "none" } : undefined}>
        {error ? <Alert type="error" message={error} showIcon />
          : apps ? <Home apps={apps} builtins={[]} user={null} theme={theme.active && theme} onOpen={openApp} />
          : <Spin />}
      </div>
      <AppFrames state={guestTabs} onEmbeddedPortal={onEmbeddedPortal} />
      {guestTabs.active === PORTAL_TAB && <Beian />}
    </Layout>
  );
}

// 门户只有首页一个页面，其余都在标签里：模块应用放在内嵌页，平台自带的应用（用户、设置）由门户直接渲染。
// 直接访问自带应用的网址（例如按住 Ctrl 点卡片）时打开它的标签，地址栏回到首页；旧网址 /admin/modules 打开“设置”。
function Portal({ user, onMeChanged, onLogout }: { user: Me; onMeChanged: () => void; onLogout: () => void }) {
  const { modal } = AntApp.useApp();
  const site = useSiteInfo();
  const [apps, setApps] = useState<AppInfo[] | null>(null);
  const [error, setError] = useState("");
  const tabs = useAppTabs();
  const { skin, wallpaper } = useThemeMode();
  const theme = useActiveTheme();
  // 每个标签被刷新的次数：平台自带的应用用它作 key 重新挂载，首页变了就重新取应用列表。
  const [reloads, setReloads] = useState<Record<string, number>>({});
  const [entryPath, setEntryPath] = useState(() => location.pathname);
  const onboarding = useOnboarding(user.id, user.onboarding);
  const builtins = builtinAppsFor(user);
  const findBuiltin = (path: string) => builtins.find((app) => app.url === (builtinAliases[path] ?? path));
  useActivityBeat(tabs.active, user.statsAvailable !== false);

  useEffect(() => {
    const builtin = findBuiltin(location.pathname);
    if (builtin) tabs.open({ url: builtin.url, title: builtin.name });
    if (location.pathname !== "/") history.replaceState(null, "", "/");
  }, []);

  useEffect(() => {
    setError("");
    api
      .apps()
      .then(setApps)
      .catch((err) => setError(err.message));
  }, [reloads[PORTAL_TAB]]);

  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;

  // 新装、升级或卸载应用后，无感拉取最新应用列表；已打开的模块页签同步无感刷新，已卸载的模块关闭页签。
  useEffect(() => {
    let active = true;
    const onAppsChanged = () => {
      api
        .apps()
        .then((next) => {
          if (!active) return;
          setApps(next);
          setError("");
          const currentTabs = tabsRef.current;
          for (const t of currentTabs.tabs) {
            if (isBuiltinURL(t.url)) continue;
            const stillExists = next.some((app) => t.url === app.url || t.url.startsWith(app.url));
            if (!stillExists) {
              currentTabs.close(t.url);
            } else {
              reloadFrame(t.url);
            }
          }
        })
        .catch(() => {});
    };
    window.addEventListener(APPS_CHANGED_EVENT, onAppsChanged);
    return () => {
      active = false;
      window.removeEventListener(APPS_CHANGED_EVENT, onAppsChanged);
    };
  }, []);

  // 切回首页时静默同步一次应用列表，命令行或他处新装的应用也能无感出现。
  useEffect(() => {
    if (tabs.active !== PORTAL_TAB) return;
    api
      .apps()
      .then((next) => {
        setApps(next);
        setError("");
      })
      .catch(() => {});
  }, [tabs.active]);

  // 刷新一个标签：模块应用重新加载内嵌页，停在原来的页面；自带应用重新挂载、重新取数据；首页重新取应用列表。
  function refresh(key: string) {
    if (key !== PORTAL_TAB && !isBuiltinURL(key)) reloadFrame(key);
    else setReloads((r) => ({ ...r, [key]: (r[key] ?? 0) + 1 }));
  }

  function openHomeTab(tab: AppTab) {
    if (
      tab.url === "/applications" ||
      tab.url === "/contacts" ||
      tab.url === "/themes" ||
      tab.url === "/settings" ||
      tab.url === "/platform-settings"
    ) {
      setEntryPath(tab.url);
    }
    if (apps?.find((app) => app.url === tab.url)?.openMode === "new-tab") {
      window.open(tab.url, "_blank", "noopener,noreferrer");
      return;
    }
    tabs.open(tab);
  }

  function openLink(link: string) {
    const path = link.split("?")[0];
    const builtin = findBuiltin(path);
    if (builtin) {
      setEntryPath(path);
      tabs.open({ url: builtin.url, title: builtin.name });
      return;
    }
    const matched = apps?.find((app) => link.startsWith(app.url));
    if (matched?.openMode === "new-tab") {
      window.open(link, "_blank", "noopener,noreferrer");
      return;
    }
    tabs.open({ url: link, title: matched?.name ?? path });
  }

  // 应用的标签页里加载到了门户自己：登录过期时整页去登录，登录后回到门户并恢复标签；
  // 指向平台自带应用（例如家庭优化大师空白时的“用户”链接）时，应用退回原来的页面，另开自带应用的标签；
  // 其他情况关掉这个标签，回到首页。
  function onEmbeddedPortal(tab: AppTab, url: string, frame: HTMLIFrameElement) {
    if (url.startsWith("/login")) {
      const target = "/login?next=%2F";
      const loginAction = loginActionText(site.allowRegistration);
      modal.confirm({
        icon: null,
        centered: true,
        className: "login-confirm",
        title: "此功能需要登录",
        content: `是否前往${loginAction}？`,
        okText: loginAction,
        cancelText: "暂不登录",
        onOk: () => { location.href = target + "&confirmed=1"; },
        onCancel: () => { tabs.close(tab.url); },
      });
      return;
    }
    const path = url.split("?")[0];
    const builtin = findBuiltin(path);
    if (builtin) {
      frame.contentWindow?.history.back();
      tabs.open({ url: builtin.url, title: builtin.name });
      return;
    }
    tabs.close(tab.url);
    tabs.activate(PORTAL_TAB);
  }

  // 头像菜单里的“用户信息”打开“用户”应用，自己排在第一个；没有“用户”应用的人没有这一项。
  const usersApp = builtins.find((app) => app.id === "contacts");
  // 备案号放在首页和自带应用的底部；模块应用的内嵌页占满顶栏下面的区域，不放。
  const frameActive = tabs.active !== PORTAL_TAB && !isBuiltinURL(tabs.active);

  const openBuildTab = () => openLink("/applications/build");

  return (
    <InstallProvider canManageAccess={hasPerm(user, "modules")} onOpenBuild={openBuildTab}>
      <Layout
        user={user}
        tabs={<AppTabBar state={tabs} onRefresh={refresh} />}
        notifications={<NotificationBell onNavigate={openLink} />}
        onHome={() => tabs.activate(PORTAL_TAB)}
        onUserInfo={usersApp && (() => openLink("/contacts/self"))}
        onShowGuide={() => {
          onboarding.reopen();
          tabs.activate(PORTAL_TAB);
        }}
        onLogout={onLogout}
        activeTheme={theme.active?.id}
        TopbarBackground={theme.def?.TopbarBackground}
        // 彩色方块皮肤的首页用卡片的底色（浅色时是纯白），彩色图标更干净；其他页面的卡片还是放在灰底上。选了壁纸时露出壁纸。
        plain={skin === "tiles" && tabs.active === PORTAL_TAB && !wallpaper}
      >
        <div className="content" style={tabs.active !== PORTAL_TAB ? { display: "none" } : undefined}>
          {error && <Alert type="error" message={error} showIcon style={{ marginBottom: 16 }} />}
          {apps && onboarding.visible && (
            <OnboardingGuide
              user={user}
              hasModules={apps.length > 0}
              hasCustomTheme={theme.themes.length > 0 || skin !== "classic" || Boolean(wallpaper)}
              doneIds={onboarding.state.done}
              dismissed={onboarding.state.dismissed}
              onNavigate={openLink}
              onMarkDone={onboarding.markDone}
              onToggleDone={onboarding.toggleDone}
              onDismiss={onboarding.dismiss}
            />
          )}
          {apps && (
            <Home
              apps={apps}
              builtins={builtins}
              user={user}
              theme={theme.active && theme}
              onOpen={openHomeTab}
              onOpenBuild={openBuildTab}
            />
          )}
        </div>
        {tabs.tabs
          .filter((t) => builtins.some((app) => !app.embedded && app.url === t.url))
          .map((t) => (
            <div
              key={`${t.url}#${reloads[t.url] ?? 0}`}
              className="content"
              style={t.url !== tabs.active ? { display: "none" } : undefined}
            >
              {t.url === "/contacts" && <Contacts me={user} onMeChanged={onMeChanged} entryPath={entryPath} />}
              {t.url === "/applications" && (
                <AppManagement me={user} entryPath={entryPath} hasModules={(apps?.length ?? 0) > 0} />
              )}
              {t.url === "/settings" && <Settings me={user} />}
              {t.url === "/platform-settings" && <PlatformSettings entryPath={entryPath} />}
              {t.url === "/themes" && <Themes me={user} themes={theme.themes} entryPath={entryPath} />}
              {t.url === "/stats" && user.statsAvailable !== false && <Stats onChanged={onMeChanged} />}
            </div>
          ))}
        <AppFrames state={tabs} onEmbeddedPortal={onEmbeddedPortal} />
        {!frameActive && <Beian />}
      </Layout>
      <GlobalDropInstall
        user={user}
        apps={apps}
        onHomeTab={tabs.active === PORTAL_TAB}
        onGoHome={() => tabs.activate(PORTAL_TAB)}
        onOpenBuild={openBuildTab}
      />
    </InstallProvider>
  );
}
