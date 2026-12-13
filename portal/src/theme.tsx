import { createContext, useContext, useEffect, useLayoutEffect, useState, type ReactNode } from "react";
import { App as AntApp, ConfigProvider, theme as antTheme, type ThemeConfig } from "antd";
import zhCN from "antd/locale/zh_CN";
import { APPLE_EXTENDED, APPLE_FONT_STACK, APPLE_SHARED_TOKEN, DEFAULT_WALLPAPER_GLASS, applePalette } from "./tokens";

// 外观模式：浅色、深色、跟随系统。选择记在浏览器里，换设备要重新选。
export type ThemeMode = "light" | "dark" | "system";

// 皮肤：首页应用的样子。classic 是带名称和说明的卡片；tiles 是大圆角的彩色方块图标、名称写在图标底部的半透明胶囊里，
// 照 joypixels.com 的应用区，排成静态网格不滚动；theme:<id> 是安装的主题包（见 themeHost.tsx）。和外观模式一样记在浏览器里。
export type Skin = "classic" | "tiles" | `theme:${string}`;

// themeID 返回皮肤对应的主题包 id，内置皮肤返回空。
export const themeID = (skin: Skin) => (skin.startsWith("theme:") ? skin.slice("theme:".length) : "");

// 默认主题遵循 Apple HIG 弱主题化规范（中性灰阶、8pt 网格、1px 细边框、WCAG AA 对比度）。
// 主题包可以通过 ThemeDefinition.tokens 覆盖。
const palette = applePalette;

export type Palette = typeof palette.light;

// 深浅色各一份的设置，主题包只写要改的那一边也行。
type PerMode<T> = { light?: T; dark?: T };

// Ant Design 的设计参数：token 是全局的（字号、圆角、颜色等），components 按组件调（Input、Select、Card、Typography……）。
export type AntdOverrides = Pick<ThemeConfig, "token" | "components">;

// ThemeOverrides 是主题包能改的外观，规范见 docs/theme-spec.md。
export type ThemeOverrides = {
  // 门户的颜色参数（上面的 palette），只写要改的。
  tokens?: PerMode<Partial<Palette>>;
  // Ant Design 的参数，在 palette 之后套上，可以改任何组件。
  antd?: PerMode<AntdOverrides>;
  // 页面背景，CSS 的 background 写法：颜色、渐变或图片。图片要写完整网址，主题包里的文件用脚手架提供的 asset() 算出网址。
  background?: PerMode<string>;
  // 玻璃效果：卡片、顶栏、弹出层变成半透明并模糊后面的背景，和 iOS 的毛玻璃一样。opacity 是底色不透明度。
  glass?: boolean | { blur?: number; opacity?: number };
  // 首页应用图标的颜色：bg 是底色，CSS background 写法（颜色或渐变），不写用应用自己的底色；fg 是图形的颜色，不写是白色。
  // 写了就按主题上色，见 components/AppIcon.tsx。
  icons?: PerMode<{ bg?: string; fg?: string }>;
  // 顶栏平台字标的渐变颜色，从左到右，1 到 4 个颜色。见 components/Wordmark.tsx。
  wordmark?: PerMode<string[]>;
  // 旧字段，现在不起作用：选了平台壁纸时，所有皮肤和主题都换成壁纸当页面背景，不用主题声明。
  wallpaper?: boolean;
};

const pick = <T,>(v: PerMode<T> | undefined, dark: boolean) => (dark ? v?.dark : v?.light);

const paletteFor = (dark: boolean, o?: ThemeOverrides): Palette => ({
  ...(dark ? palette.dark : palette.light),
  ...pick(o?.tokens, dark),
});

export function glassOf(o?: ThemeOverrides) {
  if (!o?.glass) return null;
  const g = o.glass === true ? {} : o.glass;
  return { blur: g.blur ?? 20, opacity: g.opacity ?? 0.6 };
}

// translucent 给 #rgb / #rrggbb 颜色加上透明度，其他写法原样返回。
function translucent(color: string, alpha: number) {
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color)?.[1];
  if (!hex) return color;
  const full = hex.length === 3 ? [...hex].map((c) => c + c).join("") : hex;
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16));
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function themeConfig(p: Palette, dark: boolean, o?: ThemeOverrides, hasWallpaper = false): ThemeConfig {
  const { cardShadow, popupShadow, floatShadow: _f, inputBottom: _, ...colors } = p;
  const base = baseConfig(colors, cardShadow, popupShadow, dark);
  // 主题包声明了 glass，或默认主题在用户开启平台壁纸时，自动启用轻磨砂表面以保证文字可读。
  const glass = glassOf(o) ?? (o === defaultOverrides && hasWallpaper ? DEFAULT_WALLPAPER_GLASS : null);
  if (glass) {
    const surface = translucent(colors.colorBgContainer, glass.opacity);
    const elevatedBase = dark ? APPLE_EXTENDED.dark.colorBgElevated : colors.colorBgContainer;
    // 弹出层（下拉菜单、弹窗）比卡片不透明一些，叠在内容上也看得清字。
    const elevated = translucent(elevatedBase, Math.min(1, glass.opacity + 0.16));
    base.token = { ...base.token, colorBgContainer: surface, colorBgElevated: elevated };
    base.components = { ...base.components, Layout: { ...base.components!.Layout, headerBg: surface } };
  }
  const extra = pick(o?.antd, dark);
  if (!extra) return base;
  const components: Record<string, object> = { ...base.components };
  for (const [name, value] of Object.entries(extra.components ?? {})) components[name] = { ...components[name], ...value };
  return { ...base, token: { ...base.token, ...extra.token }, components };
}

type Colors = Omit<Palette, "cardShadow" | "popupShadow" | "floatShadow" | "inputBottom">;

function baseConfig(colors: Colors, cardShadow: string, popupShadow: string, dark: boolean): ThemeConfig {
  const ext = dark ? APPLE_EXTENDED.dark : APPLE_EXTENDED.light;
  return {
    algorithm: dark ? antTheme.darkAlgorithm : antTheme.defaultAlgorithm,
    token: {
      ...APPLE_SHARED_TOKEN,
      ...colors,
      colorBgElevated: ext.colorBgElevated,
      colorTextTertiary: ext.colorTextTertiary,
      colorLink: ext.colorLink,
      colorLinkHover: ext.colorLinkHover,
      colorLinkActive: ext.colorLinkActive,
      boxShadowSecondary: popupShadow,
      boxShadowTertiary: cardShadow,
    },
    components: {
      Layout: { headerBg: ext.headerBg, headerPadding: "0 16px", headerHeight: 56 },
      Menu: {
        horizontalItemSelectedColor: colors.colorText,
        itemSelectedColor: colors.colorText,
        itemBorderRadius: 8,
        activeBarHeight: 2,
        horizontalLineHeight: "54px",
      },
      Button: {
        fontWeight: 500,
        borderRadius: 10,
        primaryShadow: "none",
        defaultShadow: "none",
        dangerShadow: "none",
      },
      Card: {
        headerFontSize: 16,
        borderRadiusLG: 16,
        paddingLG: 20,
      },
      Input: {
        borderRadius: 10,
        activeShadow: `0 0 0 3px ${ext.accentSoft}`,
      },
      Select: {
        borderRadius: 10,
      },
      Modal: {
        borderRadiusLG: 16,
      },
      Table: {
        borderRadiusLG: 12,
        headerBg: ext.tableHeaderBg,
      },
      Segmented: {
        trackBg: ext.segmentedTrackBg,
        itemSelectedBg: ext.segmentedSelectedBg,
      },
      Message: { contentPadding: "10px 16px" },
      Tag: { defaultBg: "transparent" },
    },
  };
}

// 默认弱主题化：纯中性实色底，不强加彩色背景与强玻璃；后期主题包或壁纸可按需叠加。
const defaultOverrides: ThemeOverrides = {};

const storageKey = "vb-theme";
// 自己选的皮肤；没有这一项表示跟随平台默认。
const skinKey = "vb-skin";
// 上次读到的平台默认皮肤，打开页面时先用它，免得从经典闪成默认主题。
const defaultSkinKey = "vb-default-skin";
const validSkin = (v: string) => v === "classic" || v === "tiles" || /^theme:[a-z][a-z0-9-]{1,30}$/.test(v);

// 壁纸：bing 是必应每日壁纸，12 位十六进制是管理员上传的，空表示不用壁纸。和皮肤一样，自己选的记在浏览器里，
// 没有这一项表示跟随平台默认；平台默认也记一份，打开页面时先用。
const wallpaperKey = "vb-wallpaper";
const defaultWallpaperKey = "vb-default-wallpaper";
const validWallpaper = (v: string) => v === "" || v === "bing" || /^[0-9a-f]{12}$/.test(v);

// wallpaperURL 返回壁纸大图（image）或缩略图（thumb）的网址，不用壁纸时为空。
// 必应壁纸每天换，网址带上日期，浏览器缓存过了一天就重新取。
export function wallpaperURL(id: string, size: "image" | "thumb" = "image") {
  if (!id) return "";
  const url = `/api/platform/wallpapers/${id}/${size}`;
  if (id !== "bing") return url;
  const d = new Date();
  return `${url}?d=${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

function saved<T extends string>(key: string, valid: (v: string) => boolean, fallback: T): T {
  try {
    const v = localStorage.getItem(key);
    if (v !== null && valid(v)) return v as T;
  } catch {
    // 浏览器禁用了本地存储时用默认值：外观跟随系统，皮肤用经典。
  }
  return fallback;
}

function save(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // 存不下也没关系，这次打开页面内有效。
  }
}

function remove(key: string) {
  try {
    localStorage.removeItem(key);
  } catch {
    // 同上。
  }
}

function useSystemDark() {
  const query = "(prefers-color-scheme: dark)";
  const [dark, setDark] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const mq = matchMedia(query);
    const onChange = () => setDark(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  return dark;
}

const ModeContext = createContext<{
  mode: ThemeMode;
  setMode: (m: ThemeMode) => void;
  // 正在用的皮肤：自己选的，没选过时是平台默认的。
  skin: Skin;
  // 自己选的皮肤，null 表示跟随平台默认；setSkin(null) 改回跟随默认。
  ownSkin: Skin | null;
  setSkin: (s: Skin | null) => void;
  // 平台默认的皮肤，由管理员在“主题”应用里设置；门户从平台读到后交给这里。
  defaultSkin: Skin;
  setDefaultSkin: (s: Skin) => void;
  dark: boolean;
  // 当前主题有没有给首页图标指定颜色（ThemeOverrides.icons）。
  themedIcons: boolean;
  // 当前主题给平台字标指定的颜色，没指定时为空。
  wordmark: string[] | undefined;
  // 选用的主题包加载好以后，由门户把它的外观设置交给这里；null 表示不改。
  setOverrides: (o: ThemeOverrides | null) => void;
  // 正在用的壁纸 id：自己选的，没选过时是平台默认的；空表示不用壁纸。
  wallpaper: string;
  // 自己选的壁纸，null 表示跟随平台默认，空字符串表示自己选了不用壁纸。
  ownWallpaper: string | null;
  setWallpaper: (id: string | null) => void;
  // 平台默认的壁纸，由管理员在“主题”应用里设置。
  defaultWallpaper: string;
  setDefaultWallpaper: (id: string) => void;
  // 游客态只使用平台默认外观，不继承这台浏览器里上一个登录账号的个人选择。
  setPlatformDefaultsOnly: (enabled: boolean) => void;
}>({
  mode: "system",
  setMode: () => {},
  skin: "classic",
  ownSkin: null,
  setSkin: () => {},
  defaultSkin: "classic",
  setDefaultSkin: () => {},
  dark: false,
  themedIcons: false,
  wordmark: undefined,
  setOverrides: () => {},
  wallpaper: "",
  ownWallpaper: null,
  setWallpaper: () => {},
  defaultWallpaper: "",
  setDefaultWallpaper: () => {},
  setPlatformDefaultsOnly: () => {},
});

export const useThemeMode = () => useContext(ModeContext);

// 未登录入口在浏览器绘制页面前切到平台默认外观；卸载后恢复账号自己的选择。
// useLayoutEffect 避免先画出个人壁纸或皮肤，再闪成游客主题。
export function usePlatformDefaultsOnly() {
  const { setPlatformDefaultsOnly } = useThemeMode();
  useLayoutEffect(() => {
    setPlatformDefaultsOnly(true);
    return () => setPlatformDefaultsOnly(false);
  }, [setPlatformDefaultsOnly]);
}

// ThemeProvider 按外观模式套上 Ant Design 的主题，同时把颜色写成 CSS 变量，给门户自己的少量样式用。
export function ThemeProvider({ children }: { children: ReactNode }) {
  const [mode, setModeState] = useState<ThemeMode>(() =>
    saved(storageKey, (v) => ["light", "dark", "system"].includes(v), "system"),
  );
  const [ownSkin, setOwnSkin] = useState<Skin | null>(() => {
    const v = saved<string>(skinKey, validSkin, "");
    return v ? (v as Skin) : null;
  });
  const [defaultSkin, setDefaultSkinState] = useState<Skin>(() => saved(defaultSkinKey, validSkin, "classic"));
  const [platformDefaultsOnly, setPlatformDefaultsOnly] = useState(false);
  const skin = platformDefaultsOnly ? defaultSkin : (ownSkin ?? defaultSkin);
  const [overrides, setOverrides] = useState<ThemeOverrides | null>(null);
  const [ownWallpaper, setOwnWallpaper] = useState<string | null>(() => {
    try {
      const v = localStorage.getItem(wallpaperKey);
      if (v !== null && validWallpaper(v)) return v;
    } catch {
      // 浏览器禁用了本地存储时跟随平台默认。
    }
    return null;
  });
  const [defaultWallpaper, setDefaultWallpaperState] = useState(() => saved<string>(defaultWallpaperKey, validWallpaper, ""));
  const wallpaper = platformDefaultsOnly ? defaultWallpaper : (ownWallpaper ?? defaultWallpaper);
  const systemDark = useSystemDark();
  const dark = mode === "dark" || (mode === "system" && systemDark);
  const effectiveOverrides = overrides ?? defaultOverrides;
  const p = paletteFor(dark, effectiveOverrides);
  const themedIcons = !!pick(overrides?.icons, dark);
  const wordmark = pick(overrides?.wordmark, dark);
  const wpUrl = wallpaperURL(wallpaper);

  function setMode(m: ThemeMode) {
    setModeState(m);
    save(storageKey, m);
  }

  function setSkin(s: Skin | null) {
    setOwnSkin(s);
    if (s) save(skinKey, s);
    else remove(skinKey);
  }

  function setDefaultSkin(s: Skin) {
    setDefaultSkinState(s);
    save(defaultSkinKey, s);
  }

  function setWallpaper(id: string | null) {
    setOwnWallpaper(id);
    if (id !== null) save(wallpaperKey, id);
    else remove(wallpaperKey);
  }

  function setDefaultWallpaper(id: string) {
    setDefaultWallpaperState(id);
    save(defaultWallpaperKey, id);
  }

  return (
    <ModeContext.Provider
      value={{
        mode, setMode, skin, ownSkin, setSkin, defaultSkin, setDefaultSkin, dark, themedIcons, wordmark, setOverrides,
        wallpaper, ownWallpaper, setWallpaper, defaultWallpaper, setDefaultWallpaper, setPlatformDefaultsOnly,
      }}
    >
      {/* 关掉按钮文字自动加空格，“保存”不会显示成“保 存”。 */}
      <ConfigProvider locale={zhCN} theme={themeConfig(p, dark, effectiveOverrides, !!wpUrl)} button={{ autoInsertSpace: false }}>
        <CssVars dark={dark} p={p} o={effectiveOverrides} wallpaper={wpUrl} />
        <AntApp>{children}</AntApp>
      </ConfigProvider>
    </ModeContext.Provider>
  );
}

// CssVars 把当前主题的颜色写到 :root 上，变量名沿用门户和模块原来那一套（--bg、--surface 等），
// 同时补充语义化扩展变量，方便后续抽离为独立 UI 库的主题变量契约。
function CssVars({ dark, p, o, wallpaper }: { dark: boolean; p: Palette; o?: ThemeOverrides; wallpaper: string }) {
  const { token } = antTheme.useToken();
  const ext = dark ? APPLE_EXTENDED.dark : APPLE_EXTENDED.light;
  const background = wallpaper
    ? `url("${wallpaper}") center / cover no-repeat, ${token.colorBgLayout}`
    : (pick(o?.background, dark) ?? "");
  const glass = glassOf(o) ?? (o === defaultOverrides && wallpaper ? DEFAULT_WALLPAPER_GLASS : null);
  const icons = pick(o?.icons, dark);
  useEffect(() => {
    const vars: Record<string, string> = {
      "--bg": token.colorBgLayout,
      "--surface": token.colorBgContainer,
      "--surface-elevated": token.colorBgElevated,
      "--surface-muted": ext.colorSurfaceMuted,
      "--text": token.colorText,
      "--muted": token.colorTextSecondary,
      "--border": token.colorBorderSecondary,
      "--border-strong": token.colorBorder,
      "--accent": token.colorPrimary,
      "--accent-soft": ext.accentSoft,
      "--link": ext.colorLink,
      "--success": token.colorSuccess,
      "--warning": token.colorWarning,
      "--danger": token.colorError,
      "--radius": `${token.borderRadiusLG}px`,
      "--shadow": token.boxShadowTertiary,
      "--popup-shadow": token.boxShadowSecondary,
      "--input-bottom": p.inputBottom,
      "--float-shadow": p.floatShadow,
      "--page-bg": background || token.colorBgLayout,
      "--glass-blur": `${glass?.blur ?? 0}px`,
      "--font-sans": APPLE_FONT_STACK,
    };
    const root = document.documentElement;
    for (const [k, v] of Object.entries(vars)) root.style.setProperty(k, v);
    // 主题没指定图标颜色时去掉变量，AppIcon 用应用自己的底色和白色图形。
    for (const [k, v] of [["--icon-bg", icons?.bg], ["--icon-fg", icons?.fg]] as const) {
      if (v) root.style.setProperty(k, v);
      else root.style.removeProperty(k);
    }
    root.style.colorScheme = dark ? "dark" : "light";
    root.dataset.colorMode = dark ? "dark" : "light";
    root.classList.toggle("dark", dark);
    root.classList.toggle("vb-has-bg", !!background);
    root.classList.toggle("vb-has-wallpaper", !!wallpaper);
    root.classList.toggle("vb-glass", !!glass);
    root.classList.toggle("vb-default-theme", o === defaultOverrides);
  }, [token, dark, ext, p.inputBottom, p.floatShadow, background, wallpaper, glass?.blur, o, icons?.bg, icons?.fg]);
  return null;
}
