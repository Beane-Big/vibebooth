// 软件包直接安装的任务记录：保存在本地浏览器中，展示在「构建和安装 → 任务记录 → 安装记录」里。

export type PackageInstallStatus = "installing" | "success" | "failed";

export type PackageInstallRecord = {
  id: string;
  fileName: string;
  moduleId?: string;
  moduleName: string;
  version?: string;
  status: PackageInstallStatus;
  message: string;
  log: string;
  createdAt: string;
};

const STORAGE_KEY = "vb:pkg-install-records";
const CHANGE_EVENT = "vb:pkg-install-records-changed";
const MAX_RECORDS = 20;

export function loadPackageInstallRecords(): PackageInstallRecord[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (x): x is PackageInstallRecord =>
        Boolean(x) && typeof x === "object" && typeof (x as PackageInstallRecord).id === "string",
    );
  } catch {
    return [];
  }
}

function savePackageInstallRecords(items: PackageInstallRecord[]) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(items.slice(0, MAX_RECORDS)));
  } catch {
    // 忽略存储受限错误。
  }
  window.dispatchEvent(new CustomEvent(CHANGE_EVENT));
}

export function upsertPackageInstallRecord(record: PackageInstallRecord) {
  const list = loadPackageInstallRecords();
  const idx = list.findIndex((item) => item.id === record.id);
  const next = idx >= 0 ? list.map((item, i) => (i === idx ? record : item)) : [record, ...list];
  savePackageInstallRecords(next);
}

export function removePackageInstallRecord(id: string) {
  const next = loadPackageInstallRecords().filter((item) => item.id !== id);
  savePackageInstallRecords(next);
}

export function subscribePackageInstallRecords(onChange: (records: PackageInstallRecord[]) => void): () => void {
  const sync = () => onChange(loadPackageInstallRecords());
  const onStorage = (e: StorageEvent) => {
    if (e.key === STORAGE_KEY) sync();
  };
  window.addEventListener(CHANGE_EVENT, sync);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(CHANGE_EVENT, sync);
    window.removeEventListener("storage", onStorage);
  };
}
