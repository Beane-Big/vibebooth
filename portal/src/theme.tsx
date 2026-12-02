import { createContext, useContext, useEffect, useLayoutEffect, useState, type ReactNode } from "react";
import { App as AntApp, ConfigProvider, theme as antTheme, type ThemeConfig } from "antd";
import zhCN from "antd/locale/zh_CN";

// 外观模式：浅色、深色、跟随系统。选择记在浏览器里，换设备要重新选。
export type ThemeMode = "light" | "dark" | "system";

// 皮肤：首页应用的样子。classic 是带名称和说明的卡片；tiles 是大圆角的彩色方块图标、名称写在图标底部的半透明胶囊里，
// 照 joypixels.com 的应用区，排成静态网格不滚动；theme:<id> 是安装的主题包（见 themeHost.tsx）。和外观模式一样记在浏览器里。
export type Skin = "classic" | "tiles" | `theme:${string}`;

// themeID 返回皮肤对应的主题包 id，内置皮肤返回空。
export const themeID = (skin: Skin) => (skin.startsWith("theme:") ? skin.slice("theme:".length) : "");

// 默认主题沿用认证页的蓝色、粉彩背景和柔和玻璃层次。
// 主题包可以通过 ThemeDefinition.tokens 覆盖。
const palette = {
  light: {
    colorPrimary: "#245ed0",
    colorError: "#c50f1f",
    colorSuccess: "#22c55e",
    colorWarning: "#bc4b09",
    colorText: "#18233a",
    colorTextSecondary: "#52617a",
    colorBgLayout: "#edf2fb",
    colorBgContainer: "#ffffff",
    colorBorder: "#c3d0e4",
    colorBorderSecondary: "#dce5f2",
    // 卡片与弹出层用柔和阴影和顶部高光区分层级。
    cardShadow: "inset 0 1px 0 rgba(255,255,255,0.85), 0 12px 32px -16px rgba(51,69,113,0.24)",
    popupShadow: "inset 0 1px 0 rgba(255,255,255,0.9), 0 24px 72px -20px rgba(35,51,86,0.3)",
    // 彩色方块皮肤里悬浮顶栏的阴影，比卡片的更柔更散。
    floatShadow: "0 10px 30px rgba(0,0,0,0.08), 0 1px 3px rgba(0,0,0,0.06)",
    // 保留主题包可覆盖的输入框边框色。
    inputBottom: "#c3d0e4",
  },
  dark: {
    colorPrimary: "#479ef5",
    colorError: "#dc626d",
    colorSuccess: "#4ade80",
    colorWarning: "#fa9e5e",
    colorText: "#edf3ff",
    colorTextSecondary: "#b0bfd6",
    colorBgLayout: "#121b2d",
    colorBgContainer: "#202c42",
    colorBorder: "#50617e",
    colorBorderSecondary: "#354560",
    cardShadow: "0 0 2px rgba(0,0,0,0.24), 0 2px 4px rgba(0,0,0,0.28)",
    popupShadow: "0 0 2px rgba(0,0,0,0.24), 0 8px 16px rgba(0,0,0,0.28)",
    floatShadow: "0 10px 30px rgba(0,0,0,0.4), 0 1px 3px rgba(0,0,0,0.3)",
    inputBottom: "#50617e",
  },
};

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

function themeConfig(p: Palette, dark: boolean, o?: ThemeOverrides): ThemeConfig {
  const { cardShadow, popupShadow, floatShadow: _f, inputBottom: _, ...colors } = p;
  const base = baseConfig(colors, cardShadow, popupShadow, dark);
  const glass = glassOf(o);
  if (glass) {
    const surface = translucent(colors.colorBgContainer, glass.opacity);
    // 弹出层（下拉菜单、弹窗）比卡片不透明一些，叠在内容上也看得清字。
    const elevated = translucent(colors.colorBgContainer, Math.min(1, glass.opacity + 0.2));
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
  return {
    algorithm: dark ? antTheme.darkAlgorithm : antTheme.defaultAlgorithm,
    token: {
      ...colors,
      // 与认证页共享柔和圆角，卡片和弹框使用更大的容器圆角。
      borderRadius: 14,
      borderRadiusSM: 10,
      borderRadiusLG: 24,
      controlHeight: 40,
      controlHeightSM: 32,
      controlHeightLG: 48,
      fontSize: 14,
      fontFamily: '"Segoe UI Variable", "Segoe UI", -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif',
      boxShadowSecondary: popupShadow,
      boxShadowTertiary: cardShadow,
      wireframe: false,
    },
    components: {
      Layout: { headerBg: colors.colorBgContainer, headerPadding: "0 16px", headerHeight: 56 },
      // 选中的导航项：文字加粗、下面一条 3px 的品牌色短线，和 Fluent 的 TabList 一样。
      Menu: {
        horizontalItemSelectedColor: colors.colorText,
        itemSelectedColor: colors.colorText,
        activeBarHeight: 3,
        horizontalLineHeight: "53px",
      },
      Button: { fontWeight: 600, primaryShadow: "none", defaultShadow: "none", dangerShadow: "none" },
      Card: { headerFontSize: 16 },
      Message: { contentPadding: "10px 16px" },
      Tag: { defaultBg: "transparent" },
    },
  };
}

const defaultOverrides: ThemeOverrides = {
  glass: { blur: 28, opacity: 0.76 },
  background: {
    light: "radial-gradient(ellipse at 6% 0%, #fbe5dd99, transparent 48%), radial-gradient(ellipse at 96% 14%, #dce8fcbb, transparent 55%), radial-gradient(ellipse at 50% 100%, #e9e0f699, transparent 60%), #edf2fb",
    dark: "radial-gradient(ellipse at 0% 0%, #24365788, transparent 55%), radial-gradient(ellipse at 95% 100%, #33274866, transparent 55%), #121b2d",
  },
};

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
      <ConfigProvider locale={zhCN} theme={themeConfig(p, dark, effectiveOverrides)} button={{ autoInsertSpace: false }}>
        <CssVars dark={dark} p={p} o={effectiveOverrides} wallpaper={wallpaperURL(wallpaper)} />
        <AntApp>{children}</AntApp>
      </ConfigProvider>
    </ModeContext.Provider>
  );
}

// CssVars 把当前主题的颜色写到 :root 上，变量名沿用门户和模块原来那一套（--bg、--surface 等）。
// 主题包设了背景或玻璃效果时，再在 <html> 上加 vb-has-bg、vb-glass，styles.css 据此让页面透出背景。
// wallpaper 是选了平台壁纸时的壁纸网址，不管哪个皮肤或主题都用它代替背景，底下垫一层页面底色，图片没加载出来时不至于透明。
function CssVars({ dark, p, o, wallpaper }: { dark: boolean; p: Palette; o?: ThemeOverrides; wallpaper: string }) {
  const { token } = antTheme.useToken();
  const background = wallpaper
    ? `url("${wallpaper}") center / cover no-repeat, ${token.colorBgLayout}`
    : (pick(o?.background, dark) ?? "");
  const glass = glassOf(o);
  const icons = pick(o?.icons, dark);
  useEffect(() => {
    const vars: Record<string, string> = {
      "--bg": token.colorBgLayout,
      "--surface": token.colorBgContainer,
      "--text": token.colorText,
      "--muted": token.colorTextSecondary,
      "--border": token.colorBorderSecondary,
      "--accent": token.colorPrimary,
      "--danger": token.colorError,
      "--radius": `${token.borderRadiusLG}px`,
      "--shadow": token.boxShadowTertiary,
      "--input-bottom": p.inputBottom,
      "--float-shadow": p.floatShadow,
      "--page-bg": background || token.colorBgLayout,
      "--glass-blur": `${glass?.blur ?? 0}px`,
    };
    const root = document.documentElement;
    for (const [k, v] of Object.entries(vars)) root.style.setProperty(k, v);
    // 主题没指定图标颜色时去掉变量，AppIcon 用应用自己的底色和白色图形。
    for (const [k, v] of [["--icon-bg", icons?.bg], ["--icon-fg", icons?.fg]] as const) {
      if (v) root.style.setProperty(k, v);
      else root.style.removeProperty(k);
    }
    root.style.colorScheme = dark ? "dark" : "light";
    root.classList.toggle("vb-has-bg", !!background);
    root.classList.toggle("vb-glass", !!glass);
    root.classList.toggle("vb-default-theme", o === defaultOverrides);
  }, [token, dark, p.inputBottom, p.floatShadow, background, glass?.blur, o, icons?.bg, icons?.fg]);
  return null;
}
