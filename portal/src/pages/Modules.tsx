import { useEffect, useRef, useState } from "react";
import { Alert, App as AntApp, Button, Card, Checkbox, Flex, List, Progress, Select, Space, Tag, Typography } from "antd";
import {
  api,
  ApiError,
  APPS_CHANGED_EVENT,
  appOpenModeOptions,
  appScopeOptions,
  defaultAppScope,
  finalizeModuleInstall,
  maxPackageMB,
  notifyAppsChanged,
  privilegeInfo,
  type AppAccess,
  type AppOpenMode,
  type AppScope,
  type InstalledModule,
} from "../api";
import { LogCollapse, PackagesDragger, ResultAlert, type OperationResult } from "../components/PackageUpload";
import { useInstallContext } from "../installContext";
import { inspectDroppedZip } from "../zipInspect";
import BuilderHome, { enqueueAutoInstall } from "./builder/Home";
import { api as builderApi, BUILDS_CHANGED_EVENT, maxSourceMB } from "./builder/api";
import { upsertPackageInstallRecord } from "./builder/installRecords";

// 排队处理的一个压缩包：上传时在浏览器端自动识别是软件包还是源码包。
// confirm 表示软件包声明了特权，等管理员确认；确认后带上 allowPrivileges 重新排队。
type QueueKind = "inspecting" | "package" | "source" | "invalid";
type QueueStatus = "inspecting" | "waiting" | "uploading" | "installing" | "done" | "failed" | "confirm";

type QueueItem = {
  key: number;
  file: File;
  kind: QueueKind;
  moduleId?: string;
  moduleName?: string;
  version?: string;
  // 源码包专用：构建成功后自动安装。
  installAfter: boolean;
  scope: AppScope;
  scopeTouched?: boolean;
  status: QueueStatus;
  // 上传进度（0～1）。
  progress: number;
  message: string;
  log: string;
  privileges: string[];
  allowPrivileges: boolean;
};

const kindTag: Record<QueueKind, { color?: string; text: string }> = {
  inspecting: { text: "识别中" },
  package: { color: "green", text: "软件包" },
  source: { color: "blue", text: "源码包" },
  invalid: { color: "error", text: "无效包" },
};

const statusTag: Record<QueueStatus, { color?: string; text: string }> = {
  inspecting: { text: "识别中" },
  waiting: { text: "待处理" },
  uploading: { color: "processing", text: "上传中" },
  installing: { color: "processing", text: "安装中" },
  done: { color: "success", text: "已完成" },
  failed: { color: "error", text: "失败" },
  confirm: { color: "warning", text: "待确认特权" },
};

let nextKey = 1;

function actionButtonText(queue: QueueItem[], running: boolean): string {
  if (running) {
    const active = queue.find((it) => it.status === "uploading" || it.status === "installing");
    if (active?.kind === "source") return "上传构建中";
    return "安装中";
  }
  const waiting = queue.filter((it) => it.status === "waiting");
  if (waiting.length === 0) {
    if (queue.some((it) => it.status === "inspecting")) return "识别中";
    return "开始";
  }
  const pkgs = waiting.filter((it) => it.kind === "package");
  const srcs = waiting.filter((it) => it.kind === "source");
  if (pkgs.length > 0 && srcs.length > 0) {
    return `开始构建与安装（${waiting.length} 个）`;
  }
  if (srcs.length > 0) {
    const allInstall = srcs.every((it) => it.installAfter);
    const noneInstall = srcs.every((it) => !it.installAfter);
    if (allInstall) return srcs.length > 1 ? `构建并安装（${srcs.length} 个）` : "构建并安装";
    if (noneInstall) return srcs.length > 1 ? `开始构建（${srcs.length} 个）` : "开始构建";
    return `开始构建（${srcs.length} 个）`;
  }
  return pkgs.length > 1 ? `安装（${pkgs.length} 个）` : "安装";
}

// 应用管理：统一上传源码包（在线构建并安装）或软件包（直接安装），管理已安装应用，并查看构建记录。
export default function Modules({
  section = "all",
  canManageAccess,
  canBuild = false,
  onBuildSettings,
}: {
  section?: "all" | "installed" | "build-install";
  canManageAccess: boolean;
  canBuild?: boolean;
  onBuildSettings?: () => void;
}) {
  const { message } = AntApp.useApp();
  const installCtx = useInstallContext();
  const [access, setAccess] = useState<Record<string, AppAccess>>({});
  const accessRef = useRef(access);
  accessRef.current = access;
  const [savingAccess, setSavingAccess] = useState<string | null>(null);
  const [openModes, setOpenModes] = useState<Record<string, AppOpenMode>>({});
  const [savingOpenMode, setSavingOpenMode] = useState<string | null>(null);

  async function changeAccess(id: string, policy: AppAccess) {
    setSavingAccess(id);
    try {
      await api.setAppAccess(id, policy);
      setAccess((previous) => ({ ...previous, [id]: policy }));
      message.success("已保存");
    } catch (err) {
      message.error(err instanceof Error ? err.message : "保存失败");
    } finally {
      setSavingAccess(null);
    }
  }

  async function changeOpenMode(id: string, openMode: AppOpenMode) {
    setSavingOpenMode(id);
    try {
      await api.setAppOpenMode(id, openMode);
      setOpenModes((previous) => ({ ...previous, [id]: openMode }));
      window.dispatchEvent(new CustomEvent(APPS_CHANGED_EVENT, { detail: { moduleId: id } }));
      message.success("已保存");
    } catch (err) {
      message.error(err instanceof Error ? err.message : "保存失败");
    } finally {
      setSavingOpenMode(null);
    }
  }

  const [modules, setModules] = useState<InstalledModule[] | null>(null);
  const [error, setError] = useState("");
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const queueRef = useRef(queue);
  queueRef.current = queue;
  // 正在按顺序处理队列；处理完最后一个排队的包后自动停下。
  const [running, setRunning] = useState(false);
  const [uninstalling, setUninstalling] = useState(false);
  // 最近一次卸载的结果和日志。安装/构建提交的结果显示在队列里每个包的下面。
  const [result, setResult] = useState<OperationResult | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [purge, setPurge] = useState(false);
  const busy = running || uninstalling;

  function load() {
    if (canManageAccess) api.appAccess().then(setAccess).catch((err) => setError(err.message));
    api.appOpenModes().then(setOpenModes).catch((err) => setError(err.message));
    api
      .modules()
      .then(setModules)
      .catch((err) => setError(err.message));
  }
  useEffect(() => {
    load();
    const onAppsChanged = () => load();
    window.addEventListener(APPS_CHANGED_EVENT, onAppsChanged);
    return () => window.removeEventListener(APPS_CHANGED_EVENT, onAppsChanged);
  }, [canManageAccess]);

  // 平台现有权限范围加载或变更后，同步更新尚未手动改过权限的待处理包默认值。
  useEffect(() => {
    if (!canManageAccess) return;
    setQueue((q) =>
      q.map((it) => {
        if (it.scopeTouched || !it.moduleId || it.status !== "waiting") return it;
        const existingScope = access[it.moduleId]?.scope;
        return existingScope && existingScope !== it.scope ? { ...it, scope: existingScope } : it;
      }),
    );
  }, [access, canManageAccess]);

  function patch(key: number, change: Partial<QueueItem>) {
    setQueue((q) => q.map((it) => (it.key === key ? { ...it, ...change } : it)));
  }

  // 选入压缩包时在浏览器端拦截解析，区分软件包、源码包和无效包，并标出对应标签与大小限制。
  function add(files: File[]) {
    setResult(null);
    const same = (a: File, b: File) => a.name === b.name && a.size === b.size && a.lastModified === b.lastModified;
    const dedup = files.filter((f, i) => files.findIndex((o) => same(o, f)) === i);
    const fresh = dedup.filter((f) => !queueRef.current.some((it) => it.status !== "done" && same(it.file, f)));
    if (fresh.length === 0) return;

    const items: QueueItem[] = fresh.map((file) => ({
      key: nextKey++,
      file,
      kind: "inspecting",
      installAfter: true,
      scope: defaultAppScope,
      status: "inspecting",
      progress: 0,
      message: "",
      log: "",
      privileges: [],
      allowPrivileges: false,
    }));
    setQueue((q) => [...q, ...items]);

    for (const item of items) {
      void inspectDroppedZip(item.file)
        .then((inspected) => {
          if (inspected.iconUrl?.startsWith("blob:")) URL.revokeObjectURL(inspected.iconUrl);
          if (inspected.kind === "theme") {
            patch(item.key, {
              kind: "invalid",
              status: "failed",
              message: "这是主题包，请前往「外观」安装",
            });
            return;
          }
          if (inspected.kind === "invalid") {
            patch(item.key, {
              kind: "invalid",
              status: "failed",
              message: inspected.error || "无法识别该压缩包，请确认是应用软件包或源码包",
            });
            return;
          }
          const m = inspected.manifest;
          const moduleId = m?.id;
          const existingScope = canManageAccess && moduleId ? accessRef.current[moduleId]?.scope : undefined;
          if (inspected.kind === "source") {
            if (!canBuild) {
              patch(item.key, {
                kind: "source",
                moduleId,
                moduleName: m?.name,
                version: m?.version,
                status: "failed",
                message: "仅管理员可以上传源码包进行构建",
              });
              return;
            }
            if (item.file.size > maxSourceMB * 1024 * 1024) {
              patch(item.key, {
                kind: "source",
                moduleId,
                moduleName: m?.name,
                version: m?.version,
                status: "failed",
                message: `源码包不能超过 ${maxSourceMB} MB`,
              });
              return;
            }
            setQueue((q) =>
              q.map((it) =>
                it.key === item.key
                  ? {
                      ...it,
                      kind: "source",
                      moduleId,
                      moduleName: m?.name,
                      version: m?.version,
                      scope: !it.scopeTouched && existingScope ? existingScope : it.scope,
                      status: "waiting",
                      message: "",
                    }
                  : it,
              ),
            );
            return;
          }

          // 软件包
          if (item.file.size > maxPackageMB * 1024 * 1024) {
            patch(item.key, {
              kind: "package",
              moduleId,
              moduleName: m?.name,
              version: m?.version,
              status: "failed",
              message: `软件包不能超过 ${maxPackageMB} MB`,
            });
            return;
          }
          setQueue((q) =>
            q.map((it) =>
              it.key === item.key
                ? {
                    ...it,
                    kind: "package",
                    moduleId,
                    moduleName: m?.name,
                    version: m?.version,
                    scope: !it.scopeTouched && existingScope ? existingScope : it.scope,
                    status: "waiting",
                    message: "",
                  }
                : it,
            ),
          );
        })
        .catch(() => {
          patch(item.key, {
            kind: "invalid",
            status: "failed",
            message: "读取压缩包失败，请确认文件未损坏",
          });
        });
    }
  }

  // 队列在跑、手上没有正在处理的包时，取下一个排队的包；没有了就停下。
  useEffect(() => {
    if (!running || queue.some((it) => it.status === "uploading" || it.status === "installing")) return;
    const next = queue.find((it) => it.status === "waiting");
    if (!next) {
      setRunning(false);
      return;
    }
    if (next.kind === "source") {
      void submitSource(next);
    } else {
      void installPackage(next);
    }
  }, [running, queue]);

  async function submitSource(item: QueueItem) {
    patch(item.key, { status: "uploading", progress: 0, message: "", log: "" });
    try {
      const build = await builderApi.upload(item.file, item.installAfter, (f) => {
        patch(item.key, { progress: f });
      });
      if (item.installAfter) {
        enqueueAutoInstall(build.id, item.scope);
      }
      window.dispatchEvent(new CustomEvent(BUILDS_CHANGED_EVENT));
      // 源码包提交进构建队列后直接移出待上传列表，在下方“任务记录 → 构建记录”查看进度。
      setQueue((q) => q.filter((x) => x.key !== item.key));
    } catch (err) {
      patch(item.key, {
        status: "failed",
        message: err instanceof Error ? err.message : "上传源码包失败",
      });
    }
  }

  async function installPackage(item: QueueItem) {
    patch(item.key, { status: "uploading", progress: 0, message: "", log: "" });
    const inspected = await inspectDroppedZip(item.file).catch(() => null);
    const m = inspected?.manifest;
    const moduleId = m?.id || item.file.name.replace(/\.zip$/i, "");
    const recordId = `pkg-${Date.now()}-${item.key}`;
    const createdAt = new Date().toISOString();
    const baseRecord = {
      id: recordId,
      fileName: item.file.name,
      moduleId,
      moduleName: m?.name || item.moduleName || moduleId,
      version: m?.version || item.version,
      createdAt,
    };
    upsertPackageInstallRecord({
      ...baseRecord,
      status: "installing",
      message: "正在上传并安装…",
      log: "",
    });
    const taskKey = installCtx?.beginExternalTask({
      moduleId,
      name: m?.name || moduleId,
      version: m?.version,
      description: m?.description,
      iconUrl: inspected?.iconUrl,
      phase: "uploading",
      progress: 0.04,
      isUpgrade: Boolean(modules?.some((x) => x.id === moduleId)),
      source: "modules",
    });
    let installTimer: number | undefined;
    let currentProgress = 0.04;

    try {
      const { module, log } = await api.installModule(item.file, item.allowPrivileges, (f) => {
        patch(item.key, f < 1 ? { progress: f } : { progress: 1, status: "installing" });
        if (!taskKey || !installCtx) return;
        if (f < 1) {
          currentProgress = 0.04 + f * 0.51;
          installCtx.updateExternalTask(taskKey, {
            phase: "uploading",
            progress: currentProgress,
            uploadFraction: f,
          });
        } else if (installTimer === undefined) {
          currentProgress = Math.max(currentProgress, 0.56);
          installCtx.updateExternalTask(taskKey, {
            phase: "installing",
            progress: currentProgress,
            uploadFraction: undefined,
          });
          installTimer = window.setInterval(() => {
            currentProgress = Math.min(0.94, currentProgress + (0.94 - currentProgress) * 0.065);
            installCtx.updateExternalTask(taskKey, { progress: currentProgress });
          }, 450);
        }
      });
      if (installTimer !== undefined) window.clearInterval(installTimer);
      if (taskKey && installCtx) {
        installCtx.updateExternalTask(taskKey, {
          moduleId: module.id,
          name: module.name,
          version: module.version,
          description: module.description,
          progress: 0.96,
        });
      }
      const { accessError } = await finalizeModuleInstall(
        module.id,
        module.version,
        canManageAccess ? item.scope : undefined,
      );
      if (taskKey && installCtx) installCtx.completeExternalTask(taskKey);
      upsertPackageInstallRecord({
        ...baseRecord,
        moduleId: module.id,
        moduleName: module.name,
        version: module.version,
        status: "success",
        message: accessError ? `权限范围设置失败：${accessError}` : "",
        log,
      });
      // 安装成功后直接移出待上传列表，记录留在下方“任务记录 → 安装记录”。
      setQueue((q) => q.filter((x) => x.key !== item.key));
    } catch (err) {
      if (installTimer !== undefined) window.clearInterval(installTimer);
      if (taskKey && installCtx) installCtx.abortExternalTask(taskKey);
      if (err instanceof ApiError && err.status === 409) {
        upsertPackageInstallRecord({
          ...baseRecord,
          status: "failed",
          message: "等待确认特权",
          log: "",
        });
        patch(item.key, { status: "confirm", privileges: err.privileges });
      } else {
        const log = err instanceof ApiError ? err.log : "";
        const errMsg = err instanceof Error ? err.message : "安装失败";
        upsertPackageInstallRecord({
          ...baseRecord,
          status: "failed",
          message: errMsg,
          log,
        });
        patch(item.key, { status: "failed", message: errMsg, log });
      }
    } finally {
      load();
    }
  }

  // 重新排队：失败后重试，或者确认特权后带上 allowPrivileges 再装。队列已经停下时重新开始。
  function requeue(item: QueueItem, allowPrivileges = item.allowPrivileges) {
    patch(item.key, { status: "waiting", allowPrivileges, message: "", log: "" });
    setRunning(true);
  }

  async function uninstall(m: InstalledModule) {
    setRemoving(null);
    setUninstalling(true);
    setResult(null);
    try {
      const { log } = await api.uninstallModule(m.id, purge);
      void notifyAppsChanged(m.id);
      setResult({ ok: true, message: purge ? `${m.name} 已卸载，数据已删除。` : `${m.name} 已卸载，数据保留。`, log });
    } catch (err) {
      const log = err instanceof ApiError ? err.log : "";
      setResult({ ok: false, message: err instanceof Error ? err.message : "操作失败", log });
    } finally {
      setUninstalling(false);
      load();
    }
  }

  const waiting = queue.filter((it) => it.status === "waiting").length;
  const inspecting = queue.some((it) => it.status === "inspecting");

  const showBuildInstall = section !== "installed";
  const showInstalled = section !== "build-install";

  return (
    <Flex vertical gap={16}>
      {showBuildInstall && (
        <Card title={canBuild ? "上传源码包或软件包" : "安装或升级应用"}>
          <Flex vertical gap={16}>
            <PackagesDragger
              onAdd={add}
              text={canBuild ? "点击或将源码包 / 软件包拖到这里，自动识别类型" : "点击或把软件包拖到这里，可以多选"}
            />
            {queue.length > 0 && (
              <List
                size="small"
                bordered
                dataSource={queue}
                renderItem={(it) => (
                  <List.Item>
                    <QueueRow
                      item={it}
                      canManageAccess={canManageAccess}
                      canBuild={canBuild}
                      uninstalling={uninstalling}
                      onScopeChange={(scope) => patch(it.key, { scope, scopeTouched: true })}
                      onToggleInstallAfter={(installAfter) => patch(it.key, { installAfter })}
                      onRetry={() => requeue(it)}
                      onConfirm={() => requeue(it, true)}
                      onRemove={() => setQueue((q) => q.filter((x) => x.key !== it.key))}
                    />
                  </List.Item>
                )}
              />
            )}
            {queue.length > 0 && (
              <Space wrap>
                <Button
                  type="primary"
                  onClick={() => setRunning(true)}
                  disabled={running || waiting === 0 || inspecting || uninstalling}
                  loading={running || inspecting}
                >
                  {actionButtonText(queue, running)}
                </Button>
              </Space>
            )}
            {running && (
              <Typography.Text type="secondary">
                上传完成前请勿关闭页面；已开始构建或安装的任务在关闭页面后仍会在后台继续。
              </Typography.Text>
            )}
          </Flex>
        </Card>
      )}

      {showInstalled && result && <ResultAlert result={result} />}

      {showInstalled && (
        <Card title="已安装的应用">
          {error && <Alert type="error" message={error} showIcon style={{ marginBottom: 16 }} />}
          <List
            loading={modules === null && !error}
            dataSource={modules ?? []}
            locale={{ emptyText: "还没有安装任何应用。" }}
            renderItem={(m) => (
              <List.Item>
                <Flex justify="space-between" align="center" gap={12} wrap style={{ width: "100%" }}>
                  <Flex vertical gap={4} style={{ minWidth: 200, flex: 1 }}>
                    <Space size={8} wrap>
                      <Typography.Text strong>{m.name}</Typography.Text>
                      <Tag>{m.version}</Tag>
                      {!m.healthy && <Tag color="error">不可用</Tag>}
                    </Space>
                    <Typography.Text type="secondary">
                      {m.id}
                      {m.requires.length > 0 && ` · 依赖 ${m.requires.join("、")}`}
                      {m.optional.length > 0 && ` · 可选依赖 ${m.optional.join("、")}`}
                      {m.privileges.length > 0 && ` · 特权 ${m.privileges.join("、")}`}
                      {m.requiredBy.length > 0 && ` · 被 ${m.requiredBy.join("、")} 依赖`}
                    </Typography.Text>
                  </Flex>
                  {openModes[m.id] && (
                    <Select
                      aria-label={`${m.name}打开方式`}
                      value={openModes[m.id]}
                      style={{ minWidth: 132 }}
                      disabled={busy || savingOpenMode !== null}
                      loading={savingOpenMode === m.id}
                      onChange={(mode) => changeOpenMode(m.id, mode)}
                      options={appOpenModeOptions}
                    />
                  )}
                  {access[m.id] && (
                    <Select
                      aria-label={`${m.name}访问范围`}
                      value={access[m.id].scope}
                      style={{ minWidth: 124 }}
                      disabled={busy || savingAccess !== null}
                      loading={savingAccess === m.id}
                      onChange={(scope) => changeAccess(m.id, { version: access[m.id].version, scope })}
                      options={appScopeOptions}
                    />
                  )}
                  {removing === m.id ? (
                    <Space wrap>
                      <Checkbox checked={purge} onChange={(e) => setPurge(e.target.checked)}>
                        同时删除数据（无法恢复）
                      </Checkbox>
                      <Button danger type="primary" onClick={() => uninstall(m)} disabled={busy}>
                        确认卸载
                      </Button>
                      <Button onClick={() => setRemoving(null)}>取消</Button>
                    </Space>
                  ) : (
                    <Button
                      disabled={busy || m.requiredBy.length > 0}
                      title={m.requiredBy.length > 0 ? `请先卸载 ${m.requiredBy.join("、")}` : undefined}
                      onClick={() => {
                        setPurge(false);
                        setRemoving(m.id);
                      }}
                    >
                      卸载
                    </Button>
                  )}
                </Flex>
              </List.Item>
            )}
          />
        </Card>
      )}

      {showBuildInstall && canBuild && onBuildSettings && <BuilderHome hideUpload onSettings={onBuildSettings} />}
    </Flex>
  );
}

// QueueRow 是队列里的一个压缩包：包类型标签、文件名、状态、上传进度、源码包构建后安装选项以及按状态能做的操作。
function QueueRow({
  item,
  canManageAccess,
  canBuild,
  uninstalling,
  onScopeChange,
  onToggleInstallAfter,
  onRetry,
  onConfirm,
  onRemove,
}: {
  item: QueueItem;
  canManageAccess: boolean;
  canBuild: boolean;
  uninstalling: boolean;
  onScopeChange: (scope: AppScope) => void;
  onToggleInstallAfter: (installAfter: boolean) => void;
  onRetry: () => void;
  onConfirm: () => void;
  onRemove: () => void;
}) {
  const kTag = kindTag[item.kind];
  const sTag = statusTag[item.status];
  const active = item.status === "uploading" || item.status === "installing" || item.status === "inspecting";
  const maxMB = item.kind === "source" ? maxSourceMB : maxPackageMB;
  const tooLarge = item.file.size > maxMB * 1024 * 1024;
  const canRetry = item.status === "failed" && !tooLarge && item.kind !== "invalid" && !(item.kind === "source" && !canBuild);
  const showScope =
    canManageAccess &&
    ((item.kind === "package" && !tooLarge) || (item.kind === "source" && canBuild && item.installAfter && !tooLarge));

  return (
    <Flex vertical gap={8} style={{ width: "100%" }}>
      <Flex justify="space-between" align="center" gap={12} wrap>
        <Flex vertical gap={4} style={{ minWidth: 200, flex: 1 }}>
          <Space size={8} wrap>
            <Tag color={kTag.color}>{kTag.text}</Tag>
            <Typography.Text strong>{item.file.name}</Typography.Text>
            {item.moduleName && (
              <Typography.Text type="secondary">
                {item.moduleName}
                {item.version ? ` ${item.version}` : ""}
              </Typography.Text>
            )}
            {item.status !== "inspecting" && (
              <Tag className={item.status === "installing" ? "tag-progress" : undefined} color={sTag.color}>
                {sTag.text}
              </Tag>
            )}
          </Space>
          <Typography.Text type="secondary">
            {formatSize(item.file.size)}
            {item.status === "installing" && " · 正在导入镜像并启动，可能需要一两分钟"}
            {item.message && ` · ${item.message}`}
          </Typography.Text>
        </Flex>
        <Space wrap>
          {item.kind === "source" && canBuild && !tooLarge && (
            <Checkbox
              checked={item.installAfter}
              disabled={active || item.status === "done"}
              onChange={(e) => onToggleInstallAfter(e.target.checked)}
            >
              构建后安装
            </Checkbox>
          )}
          {showScope && (
            <Select
              size="small"
              aria-label={`${item.file.name}权限范围`}
              value={item.scope}
              style={{ minWidth: 120 }}
              disabled={active || item.status === "done"}
              onChange={onScopeChange}
              options={appScopeOptions}
            />
          )}
          {canRetry && (
            <Button size="small" onClick={onRetry} disabled={uninstalling}>
              重试
            </Button>
          )}
          {!active && item.status !== "confirm" && (
            <Button size="small" onClick={onRemove}>
              移除
            </Button>
          )}
        </Space>
      </Flex>
      {item.status === "uploading" && <Progress percent={Math.floor(item.progress * 100)} size="small" />}
      {item.status === "confirm" && (
        <Alert
          type="warning"
          showIcon
          message="这个应用需要以下特权，确认后才会安装"
          description={
            <Flex vertical gap={12}>
              <ul style={{ margin: 0, paddingInlineStart: 20 }}>
                {item.privileges.map((p) => (
                  <li key={p}>
                    <code>{p}</code>：{privilegeInfo[p] ?? "平台不认识的特权"}
                  </li>
                ))}
              </ul>
              <Space wrap>
                <Button danger type="primary" onClick={onConfirm} disabled={uninstalling}>
                  确认并安装
                </Button>
                <Button onClick={onRemove}>不装了</Button>
              </Space>
            </Flex>
          }
        />
      )}
      {item.log && <LogCollapse log={item.log} open={item.status === "failed"} />}
    </Flex>
  );
}

function formatSize(bytes: number) {
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}
