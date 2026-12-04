// 浏览器系统级桌面通知配置与触发封装（基于当前浏览器的 Notification API + 现有 SSE 实时通道）。
// 权限按设备和浏览器独立，因此配置保存在 localStorage 中。

export type BrowserNotifyMode = "background" | "always";

export type BrowserNotifySettings = {
  enabled: boolean;
  mode: BrowserNotifyMode;
};

const STORAGE_KEY = "vb:browser-notify";
const CHANGE_EVENT = "vb:browser-notify-changed";

const defaultSettings: BrowserNotifySettings = {
  enabled: false,
  mode: "background",
};

export function isBrowserNotifySupported(): boolean {
  return typeof window !== "undefined" && "Notification" in window;
}

export function isSecureNotifyContext(): boolean {
  return typeof window !== "undefined" && window.isSecureContext;
}

export function getBrowserNotifyPermission(): NotificationPermission | "unsupported" {
  if (!isBrowserNotifySupported()) return "unsupported";
  return Notification.permission;
}

export function loadBrowserNotifySettings(): BrowserNotifySettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...defaultSettings };
    const parsed = JSON.parse(raw) as Partial<BrowserNotifySettings>;
    return {
      enabled: parsed.enabled === true,
      mode: parsed.mode === "always" ? "always" : "background",
    };
  } catch {
    return { ...defaultSettings };
  }
}

export function saveBrowserNotifySettings(next: BrowserNotifySettings): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    window.dispatchEvent(new CustomEvent(CHANGE_EVENT, { detail: next }));
  } catch {
    // 忽略隐私模式等存储受限错误。
  }
}

export function subscribeBrowserNotifySettings(onChange: (next: BrowserNotifySettings) => void): () => void {
  const onCustom = (e: Event) => {
    const detail = (e as CustomEvent<BrowserNotifySettings>).detail;
    onChange(detail ?? loadBrowserNotifySettings());
  };
  const onStorage = (e: StorageEvent) => {
    if (e.key === STORAGE_KEY) onChange(loadBrowserNotifySettings());
  };
  window.addEventListener(CHANGE_EVENT, onCustom);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(CHANGE_EVENT, onCustom);
    window.removeEventListener("storage", onStorage);
  };
}

export async function requestBrowserNotifyPermission(): Promise<NotificationPermission | "unsupported"> {
  if (!isBrowserNotifySupported()) return "unsupported";
  if (Notification.permission === "granted" || Notification.permission === "denied") {
    return Notification.permission;
  }
  try {
    return await Notification.requestPermission();
  } catch {
    return Notification.permission;
  }
}

export function shouldTriggerBrowserNotify(settings = loadBrowserNotifySettings()): boolean {
  if (!settings.enabled) return false;
  if (!isBrowserNotifySupported() || Notification.permission !== "granted") return false;
  if (settings.mode === "always") return true;
  return document.hidden || !document.hasFocus();
}

export function showBrowserNotification(options: {
  title: string;
  body?: string;
  tag?: string;
  onClick?: () => void;
}): Notification | null {
  if (!isBrowserNotifySupported() || Notification.permission !== "granted") return null;
  try {
    const n = new Notification(options.title, {
      body: options.body || undefined,
      tag: options.tag,
    });
    n.onclick = () => {
      try {
        window.focus();
      } catch {}
      options.onClick?.();
      n.close();
    };
    return n;
  } catch {
    return null;
  }
}
