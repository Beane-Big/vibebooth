import type { ReactNode } from "react";
import { BarChartOutlined, ContactsOutlined, SettingOutlined, SkinOutlined } from "@ant-design/icons";
import { hasPerm, isAdmin, type Me, type PlatformPerm } from "./api";

// 平台自带的应用：代码在门户里，交互和模块一样，出现在应用页，点开是一个标签页。
// 标签页里直接渲染门户的页面，不用内嵌页；按住 Ctrl / Cmd 点击时在浏览器新标签页打开同一个网址。
export type BuiltinApp = {
  id: string;
  name: string;
  description: string;
  url: string;
  icon: ReactNode;
  // 彩色方块皮肤里图标底色的渐变，从左上到右下两种颜色。
  tint: [string, string];
  // 要有平台的哪项功能权限才能看到，everyone 表示所有人都能看到；不写表示只给管理员。
  perm?: PlatformPerm | "everyone";
  embedded?: boolean;
};

export const builtinApps: BuiltinApp[] = [
  {
    id: "applications",
    name: "应用管理",
    description: "安装、管理和构建应用",
    url: "/applications",
    icon: <svg viewBox="0 0 24 24" width="1em" height="1em" fill="none" aria-hidden="true">
      <path d="m8 4 11 16M15 4 4 20M3 15h12" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" />
    </svg>,
    tint: ["#54bcff", "#3168e9"],
    perm: "modules",
  },
  {
    id: "contacts",
    name: "联系人",
    description: "你的联系人",
    url: "/contacts",
    icon: <ContactsOutlined />,
    tint: ["#54bcff", "#3168e9"],
    perm: "members",
  },
  {
    id: "settings",
    name: "设置",
    description: "个人通知与使用偏好",
    url: "/settings",
    icon: <SettingOutlined />,
    tint: ["#ff7a6b", "#9b4dff"],
    perm: "settings",
  },
  // 平台设置默认只给管理员，管理员可在权限管理中按需授权给其他用户。
  {
    id: "platform-settings",
    name: "平台设置",
    description: "站点配置与数据备份",
    url: "/platform-settings",
    icon: <SettingOutlined />,
    tint: ["#6b8cff", "#5c4dff"],
    perm: "platform-settings",
  },
  // 每个人在这里给自己选主题和壁纸；有“应用管理”权限的人还能上传、卸载主题与壁纸，管理员可查看主题开发指引。
  {
    id: "themes",
    name: "外观",
    description: "切换主题、壁纸与开发主题",
    url: "/themes",
    icon: <SkinOutlined />,
    tint: ["#ffc75f", "#ff5f8f"],
    perm: "themes",
  },
  // 活跃度统计默认只给管理员，管理员可在权限管理中按需授权。
  {
    id: "stats",
    name: "统计",
    description: "谁在用平台、用哪些应用、用了多久",
    url: "/stats",
    icon: <BarChartOutlined />,
    tint: ["#5ee7b0", "#0f9f8f"],
    perm: "stats",
  },
];

// 旧入口与子视图快捷路径统一指向合并后的平台应用。
export const builtinAliases: Record<string, string> = {
  "/applications/build": "/applications",
  "/applications/build/settings": "/applications",
  "/applications/dev": "/applications",
  "/admin/modules": "/applications",
  "/apps/builder/": "/applications",
  "/admin/users": "/contacts",
  "/contacts/self": "/contacts",
  "/contacts/accounts": "/contacts",
  "/themes/wallpapers": "/themes",
  "/themes/dev": "/themes",
  "/settings/notifications": "/settings",
  "/settings/backup": "/platform-settings",
  "/platform-settings/backup": "/platform-settings",
  "/settings/about": "/platform-settings",
  "/platform-settings/about": "/platform-settings",
};

// 这个人能看到的自带应用。其他人输入网址也只会看到首页，接口本身也会拒绝。
export const builtinAppsFor = (me: Me) =>
  builtinApps.filter((app) => {
    if (app.id === "stats" && me.statsAvailable === false) return false;
    return app.perm === "everyone" || (app.perm ? hasPerm(me, app.perm) : isAdmin(me));
  });

export const isBuiltinURL = (url: string) => builtinApps.some((app) => !app.embedded && app.url === url);
