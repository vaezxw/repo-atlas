import type { ProjectGraphIR } from "../types/graphIr";

/** localStorage key for persisted workspace project list (metadata + IR). */
export const WORKSPACE_PROJECTS_STORAGE_KEY = "repoatlas.workspace.projects.v1";

export interface WorkspaceProjectEntry {
  canonicalPath: string;
  rootPath: string;
  projectName: string;
  projectId: string;
  ir: ProjectGraphIR;
  importedAt: string;
  updatedAt: string;
}

/**
 * Normalize a filesystem path for upsert / Junction-style dedupe keys.
 * Absolute paths stay absolute; separators become `/`; trailing slashes drop;
 * Windows paths are lowercased for case-insensitive identity.
 */
export function canonicalizeProjectPath(path: string): string {
  const trimmed = path.trim().replace(/[/\\]+$/, "");
  if (!trimmed) return "";
  const withForwardSlashes = trimmed.replace(/\\/g, "/");
  const collapsed = withForwardSlashes.replace(/\/{2,}/g, "/");
  const looksWindows =
    /^[a-zA-Z]:\//.test(collapsed) || collapsed.startsWith("//");
  return looksWindows ? collapsed.toLowerCase() : collapsed;
}

export function upsertWorkspaceProject(
  projects: WorkspaceProjectEntry[],
  ir: ProjectGraphIR,
  now = new Date().toISOString()
): WorkspaceProjectEntry[] {
  const canonicalPath = canonicalizeProjectPath(ir.rootPath);
  if (!canonicalPath) {
    return projects;
  }

  const existingIdx = projects.findIndex(
    (entry) => entry.canonicalPath === canonicalPath
  );
  const entry: WorkspaceProjectEntry = {
    canonicalPath,
    rootPath: ir.rootPath,
    projectName: ir.projectName,
    projectId: ir.projectId,
    ir,
    importedAt:
      existingIdx >= 0 ? projects[existingIdx].importedAt : now,
    updatedAt: now,
  };

  if (existingIdx >= 0) {
    const next = projects.slice();
    next[existingIdx] = entry;
    return next;
  }
  return [...projects, entry];
}

export function removeWorkspaceProject(
  projects: WorkspaceProjectEntry[],
  pathOrCanonical: string
): WorkspaceProjectEntry[] {
  const key = canonicalizeProjectPath(pathOrCanonical);
  if (!key) return projects;
  return projects.filter((entry) => entry.canonicalPath !== key);
}

export function findWorkspaceProject(
  projects: WorkspaceProjectEntry[],
  pathOrCanonical: string
): WorkspaceProjectEntry | undefined {
  const key = canonicalizeProjectPath(pathOrCanonical);
  if (!key) return undefined;
  return projects.find((entry) => entry.canonicalPath === key);
}

export function loadWorkspaceProjectsFromStorage(
  storage: Pick<Storage, "getItem"> | null | undefined = typeof localStorage !==
  "undefined"
    ? localStorage
    : null
): WorkspaceProjectEntry[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(WORKSPACE_PROJECTS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isWorkspaceProjectEntry);
  } catch {
    return [];
  }
}

export function saveWorkspaceProjectsToStorage(
  projects: WorkspaceProjectEntry[],
  storage: Pick<Storage, "setItem" | "removeItem"> | null | undefined = typeof localStorage !==
  "undefined"
    ? localStorage
    : null
): void {
  if (!storage) return;
  try {
    if (projects.length === 0) {
      storage.removeItem(WORKSPACE_PROJECTS_STORAGE_KEY);
      return;
    }
    storage.setItem(WORKSPACE_PROJECTS_STORAGE_KEY, JSON.stringify(projects));
  } catch {
    // Quota / private mode — keep in-memory list only.
  }
}

function isWorkspaceProjectEntry(value: unknown): value is WorkspaceProjectEntry {
  if (!value || typeof value !== "object") return false;
  const entry = value as Record<string, unknown>;
  return (
    typeof entry.canonicalPath === "string" &&
    typeof entry.rootPath === "string" &&
    typeof entry.projectName === "string" &&
    typeof entry.projectId === "string" &&
    typeof entry.importedAt === "string" &&
    typeof entry.updatedAt === "string" &&
    entry.ir !== null &&
    typeof entry.ir === "object"
  );
}
