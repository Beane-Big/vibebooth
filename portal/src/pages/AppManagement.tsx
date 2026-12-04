import { useEffect, useState } from "react";
import { Tabs } from "antd";
import { isAdmin, type Me } from "../api";
import Modules from "./Modules";
import AppDevGuide from "./builder/AppDevGuide";
import BuilderSettings from "./builder/Settings";
import "./builder/styles.css";

const seenKey = (userId: number) => `vb:app-mgmt-seen:${userId}`;

function initialTab(admin: boolean, entryPath: string, userId: number, hasModules: boolean): string {
  if (!admin) return "modules";
  if (entryPath === "/applications/dev") return "dev";
  if (entryPath.startsWith("/applications/build")) return "modules";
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

// 应用管理（整合软件包安装、源码包构建与已安装应用管理）与应用开发指引共用入口。
export default function AppManagement({
  me,
  entryPath,
  hasModules = false,
}: {
  me: Me;
  entryPath: string;
  hasModules?: boolean;
}) {
  const admin = isAdmin(me);
  const [activeKey, setActiveKey] = useState(() => initialTab(admin, entryPath, me.id, hasModules));
  const [buildSettings, setBuildSettings] = useState(entryPath === "/applications/build/settings");

  useEffect(() => {
    if (!admin) return;
    if (entryPath === "/applications/dev") {
      setActiveKey("dev");
    } else if (entryPath.startsWith("/applications/build")) {
      setActiveKey("modules");
      setBuildSettings(entryPath === "/applications/build/settings");
    }
  }, [admin, entryPath]);

  return (
    <Tabs
      activeKey={activeKey}
      onChange={setActiveKey}
      items={[
        {
          key: "modules",
          label: "应用管理",
          children:
            admin && buildSettings ? (
              <BuilderSettings onBack={() => setBuildSettings(false)} />
            ) : (
              <Modules
                canManageAccess={admin}
                canBuild={admin}
                onBuildSettings={() => setBuildSettings(true)}
              />
            ),
        },
        ...(admin
          ? [
              {
                key: "dev",
                label: "应用开发",
                children: (
                  <AppDevGuide
                    onGoBuild={() => {
                      setBuildSettings(false);
                      setActiveKey("modules");
                    }}
                  />
                ),
              },
            ]
          : []),
      ]}
    />
  );
}
