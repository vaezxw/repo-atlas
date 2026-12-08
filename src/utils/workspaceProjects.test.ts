import { describe, expect, it } from "vitest";
import { FALLBACK_DEMO_GRAPH_IR } from "../data/demoGraphIr";
import type { ProjectGraphIR } from "../types/graphIr";
import {
  canonicalizeProjectPath,
  findWorkspaceProject,
  loadWorkspaceProjectsFromStorage,
  removeWorkspaceProject,
  saveWorkspaceProjectsToStorage,
  upsertWorkspaceProject,
  WORKSPACE_PROJECTS_STORAGE_KEY,
  type WorkspaceProjectEntry,
} from "./workspaceProjects";

function makeIr(
  rootPath: string,
  overrides: Partial<ProjectGraphIR> = {}
): ProjectGraphIR {
  const name =
    rootPath.replace(/[/\\]+$/, "").split(/[/\\]/).filter(Boolean).pop() ??
    "project";
  return {
    ...FALLBACK_DEMO_GRAPH_IR,
    projectId: `proj_${name}`,
    projectName: name,
    rootPath,
    ...overrides,
  };
}

describe("workspaceProjects multi-import upsert", () => {
  it("import A then B keeps both projects present", () => {
    const irA = makeIr("E:\\code\\alpha-service");
    const irB = makeIr("E:\\code\\beta-service");

    let projects: WorkspaceProjectEntry[] = [];
    projects = upsertWorkspaceProject(projects, irA);
    projects = upsertWorkspaceProject(projects, irB);

    expect(projects).toHaveLength(2);
    expect(projects.map((p) => p.projectName).sort()).toEqual([
      "alpha-service",
      "beta-service",
    ]);
    expect(findWorkspaceProject(projects, "E:/code/alpha-service")?.ir).toBe(
      irA
    );
    expect(findWorkspaceProject(projects, "E:\\code\\beta-service")?.ir).toBe(
      irB
    );
  });

  it("re-import A updates the same entry without duplicating", () => {
    const irA1 = makeIr("E:\\code\\alpha-service", {
      generatedAt: "2026-01-01T00:00:00.000Z",
      warnings: ["first"],
    });
    const irA2 = makeIr("E:/code/alpha-service/", {
      generatedAt: "2026-02-02T00:00:00.000Z",
      warnings: ["second"],
      projectId: "proj_alpha_updated",
    });
    const irB = makeIr("E:\\code\\beta-service");

    let projects: WorkspaceProjectEntry[] = [];
    projects = upsertWorkspaceProject(projects, irA1, "2026-01-01T00:00:00.000Z");
    projects = upsertWorkspaceProject(projects, irB, "2026-01-02T00:00:00.000Z");
    projects = upsertWorkspaceProject(projects, irA2, "2026-02-02T00:00:00.000Z");

    expect(projects).toHaveLength(2);
    const alpha = findWorkspaceProject(projects, "e:\\code\\alpha-service");
    expect(alpha).toBeDefined();
    expect(alpha?.ir.warnings).toEqual(["second"]);
    expect(alpha?.ir.generatedAt).toBe("2026-02-02T00:00:00.000Z");
    expect(alpha?.importedAt).toBe("2026-01-01T00:00:00.000Z");
    expect(alpha?.updatedAt).toBe("2026-02-02T00:00:00.000Z");
    expect(alpha?.canonicalPath).toBe("e:/code/alpha-service");
  });

  it("canonicalizeProjectPath normalizes separators, case, and trailing slashes", () => {
    expect(canonicalizeProjectPath("E:\\Code\\My-App\\")).toBe(
      "e:/code/my-app"
    );
    expect(canonicalizeProjectPath("E:/Code/My-App")).toBe("e:/code/my-app");
    expect(canonicalizeProjectPath("/home/user/App")).toBe("/home/user/App");
  });

  it("removeWorkspaceProject only drops the explicit target", () => {
    let projects = upsertWorkspaceProject(
      [],
      makeIr("E:\\code\\alpha-service")
    );
    projects = upsertWorkspaceProject(projects, makeIr("E:\\code\\beta-service"));
    projects = removeWorkspaceProject(projects, "E:/code/alpha-service");
    expect(projects).toHaveLength(1);
    expect(projects[0].projectName).toBe("beta-service");
  });

  it("persists and reloads the workspace list via storage", () => {
    const memory = new Map<string, string>();
    const storage = {
      getItem: (key: string) => memory.get(key) ?? null,
      setItem: (key: string, value: string) => {
        memory.set(key, value);
      },
      removeItem: (key: string) => {
        memory.delete(key);
      },
    };

    let projects = upsertWorkspaceProject(
      [],
      makeIr("E:\\code\\alpha-service")
    );
    projects = upsertWorkspaceProject(projects, makeIr("E:\\code\\beta-service"));
    saveWorkspaceProjectsToStorage(projects, storage);

    expect(memory.has(WORKSPACE_PROJECTS_STORAGE_KEY)).toBe(true);
    const reloaded = loadWorkspaceProjectsFromStorage(storage);
    expect(reloaded).toHaveLength(2);
    expect(reloaded.map((p) => p.projectName).sort()).toEqual([
      "alpha-service",
      "beta-service",
    ]);
  });
});
