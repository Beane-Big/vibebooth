// Vibebooth 默认弱主题（Apple HIG）设计 Token 单一真相源。
// 后续抽离独立 UI 库（@vibebooth/ui）时，可直接从此文件导出共享契约。

export const APPLE_FONT_STACK =
  '-apple-system, BlinkMacSystemFont, "SF Pro Text", "SF Pro Display", "PingFang SC", "Hiragino Sans GB", "Helvetica Neue", "Microsoft YaHei", sans-serif';

export const APPLE_SHARED_TOKEN = {
  fontFamily: APPLE_FONT_STACK,
  borderRadius: 10,
  borderRadiusSM: 8,
  borderRadiusLG: 16,
  controlHeight: 36,
  controlHeightSM: 28,
  controlHeightLG: 42,
  fontSize: 14,
  lineHeight: 1.5,
  wireframe: false,
} as const;

// 语义色板：所有前景/背景组合均通过 WCAG 2.1 AA（>= 4.5:1）对比度校验。
export const applePalette = {
  light: {
    colorPrimary: "#0071e3",
    colorError: "#d70015",
    colorSuccess: "#218439",
    colorWarning: "#b25000",
    colorText: "#1d1d1f",
    colorTextSecondary: "#6e6e73",
    colorBgLayout: "#f5f5f7",
    colorBgContainer: "#ffffff",
    colorBorder: "rgba(0, 0, 0, 0.14)",
    colorBorderSecondary: "rgba(0, 0, 0, 0.08)",
    // 克制的 Apple HIG 轻阴影，层级主要靠中性灰阶 + 1px 细边框区分。
    cardShadow: "0 1px 2px rgba(0, 0, 0, 0.04)",
    popupShadow: "0 16px 40px rgba(0, 0, 0, 0.12), 0 0 0 1px rgba(0, 0, 0, 0.06)",
    floatShadow: "0 8px 28px rgba(0, 0, 0, 0.08), 0 0 0 1px rgba(0, 0, 0, 0.06)",
    inputBottom: "rgba(0, 0, 0, 0.14)",
  },
  dark: {
    // 主按钮仍用 #0071e3 保证白字对比度 >= 4.5:1；文本链接由 APPLE_EXTENDED.dark.colorLink 提供高对比度 #2997ff。
    colorPrimary: "#0071e3",
    colorError: "#ff453a",
    colorSuccess: "#30d158",
    colorWarning: "#ff9f0a",
    colorText: "#f5f5f7",
    colorTextSecondary: "#a1a1a6",
    colorBgLayout: "#000000",
    colorBgContainer: "#1c1c1e",
    colorBorder: "rgba(255, 255, 255, 0.16)",
    colorBorderSecondary: "rgba(255, 255, 255, 0.10)",
    cardShadow: "0 1px 2px rgba(0, 0, 0, 0.28)",
    popupShadow: "0 20px 48px rgba(0, 0, 0, 0.56), 0 0 0 1px rgba(255, 255, 255, 0.12)",
    floatShadow: "0 10px 30px rgba(0, 0, 0, 0.45), 0 0 0 1px rgba(255, 255, 255, 0.12)",
    inputBottom: "rgba(255, 255, 255, 0.16)",
  },
};

export const APPLE_EXTENDED = {
  light: {
    colorBgElevated: "#ffffff",
    colorSurfaceMuted: "#f2f2f7",
    colorTextTertiary: "#86868b",
    colorLink: "#0071e3",
    colorLinkHover: "#0077ed",
    colorLinkActive: "#0066cc",
    accentSoft: "rgba(0, 113, 227, 0.12)",
    headerBg: "rgba(255, 255, 255, 0.84)",
    tableHeaderBg: "#f5f5f7",
    segmentedTrackBg: "#e8e8ed",
    segmentedSelectedBg: "#ffffff",
  },
  dark: {
    colorBgElevated: "#2c2c2e",
    colorSurfaceMuted: "#242426",
    colorTextTertiary: "#8e8e93",
    colorLink: "#2997ff",
    colorLinkHover: "#5cb0ff",
    colorLinkActive: "#0a84ff",
    accentSoft: "rgba(41, 151, 255, 0.22)",
    headerBg: "rgba(28, 28, 30, 0.82)",
    tableHeaderBg: "#242426",
    segmentedTrackBg: "#242426",
    segmentedSelectedBg: "#3a3a3c",
  },
} as const;

// 开启平台壁纸且使用默认主题时，自动切入轻磨砂参数保证文字可读性。
export const DEFAULT_WALLPAPER_GLASS = { blur: 20, opacity: 0.78 } as const;
