import { useEffect, useState } from "react";
import { Tabs } from "antd";
import type { Me } from "../api";
import Modules from "./Modules";
import AppDevGuide from "./builder/AppDevGuide";
import BuilderSettings from "./builder/Settings";
import "./builder/styles.css";

const seenKey = (userId: number) => `vb:app-mgmt-seen:${userId}`;

function initialTab(entryPath: string, userId: number, hasModules: boolean): string {
  if (entryPath === "/applications/dev") return "dev";
  if (entryPath.startsWith("/applications/build")) return "build";
  try {
    const seen = localStorage.getItem(seenKey(userId)) === "1";
    if (!seen && !hasModules) {
      localStorage.setItem(seenKey(userId), "1");
      return "dev";
    }
    if (!seen) localStorage.setItem(seenKey(userId), "1");
  } catch {}
  return "modules";
}

// 整个应用管理统一由平台「应用管理」权限（modules）控制：默认仅管理员拥有，管理员可按需授权给其他用户。
export default function AppManagement({
  me,
  entryPath,
  hasModules = false,
}: {
  me: Me;
  entryPath: string;
  hasModules?: boolean;
}) {
  const [activeKey, setActiveKey] = useState(() => initialTab(entryPath, me.id, hasModules));
  const [buildSettings, setBuildSettings] = useState(entryPath === "/applications/build/settings");

  useEffect(() => {
    if (entryPath === "/applications/dev") {
      setActiveKey("dev");
    } else if (entryPath.startsWith("/applications/build")) {
      setActiveKey("build");
      setBuildSettings(entryPath === "/applications/build/settings");
    }
  }, [entryPath]);

  return (
    <Tabs
      activeKey={activeKey}
      onChange={setActiveKey}
      items={[
        {
          key: "modules",
          label: "应用管理",
          children: <Modules section="installed" canManageAccess />,
        },
        {
          key: "build",
          label: "构建和安装",
          children: buildSettings ? (
            <BuilderSettings onBack={() => setBuildSettings(false)} />
          ) : (
            <Modules
              section="build-install"
              canManageAccess
              canBuild
              onBuildSettings={() => setBuildSettings(true)}
            />
          ),
        },
        {
          key: "dev",
          label: "应用开发",
          children: (
            <AppDevGuide
              onGoBuild={() => {
                setBuildSettings(false);
                setActiveKey("build");
              }}
            />
          ),
        },
      ]}
    />
  );
}
