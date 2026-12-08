import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const HERE = dirname(fileURLToPath(import.meta.url));
const PRESETS_DIR = join(HERE, "presets");
const SCHEMA_PATH = join(HERE, "schema/framework-rule.schema.json");

type FrameworkRulePack = {
  schemaVersion: string;
  id: string;
  language: string;
  frameworks: Array<{
    id: string;
    displayName: string;
    category: string;
    detect: Record<string, unknown>;
    entryPointPatterns?: unknown[];
    defaultLayer?: string;
  }>;
  layerHints: Record<string, string[]>;
};

const ALLOWED_LANGUAGES = new Set([
  "typescript",
  "javascript",
  "python",
  "java",
  "go",
  "csharp",
  "rust",
  "generic",
]);

const ALLOWED_CATEGORIES = new Set([
  "ui",
  "web-backend",
  "orm",
  "database",
  "cache",
  "queue",
  "build-tool",
  "testing",
]);

const ALLOWED_LAYERS = new Set([
  "presentation",
  "interface",
  "business",
  "infrastructure",
]);

const REQUIRED_FRAMEWORK_IDS = [
  "react",
  "vue",
  "nextjs",
  "nestjs",
  "express",
  "fastify",
  "koa",
  "fastapi",
  "flask",
  "django",
  "postgresql",
  "mysql",
  "mongodb",
  "redis",
  "mqtt",
  "rabbitmq",
  "kafka",
  "docker",
  "nginx",
];

function loadJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, "utf8")) as T;
}

function assertValidPack(pack: FrameworkRulePack, fileName: string): void {
  expect(pack.schemaVersion, fileName).toBe("1.0");
  expect(pack.id).toMatch(/^[a-z0-9-]+$/);
  expect(ALLOWED_LANGUAGES.has(pack.language)).toBe(true);
  expect(Array.isArray(pack.frameworks)).toBe(true);
  expect(pack.frameworks.length).toBeGreaterThan(0);
  expect(pack.layerHints).toBeTypeOf("object");

  for (const fw of pack.frameworks) {
    expect(fw.id.length).toBeGreaterThan(0);
    expect(fw.displayName.length).toBeGreaterThan(0);
    expect(ALLOWED_CATEGORIES.has(fw.category)).toBe(true);
    expect(fw.detect).toBeTypeOf("object");
    if (fw.defaultLayer) {
      expect(ALLOWED_LAYERS.has(fw.defaultLayer)).toBe(true);
    }
    if (fw.entryPointPatterns) {
      expect(Array.isArray(fw.entryPointPatterns)).toBe(true);
    }
  }
}

describe("rules/ presets validation (PRD 六.4)", () => {
  it("ships JSON schema draft with required top-level keys", () => {
    const schema = loadJson<{ required?: string[] }>(SCHEMA_PATH);
    expect(schema.required).toEqual(
      expect.arrayContaining([
        "schemaVersion",
        "id",
        "language",
        "frameworks",
        "layerHints",
      ])
    );
  });

  it("parses every preset JSON and covers required frameworks / middleware", () => {
    const files = readdirSync(PRESETS_DIR).filter((name: string) =>
      name.endsWith(".json")
    );
    expect(files.sort()).toEqual(
      ["infra-middleware.json", "python-web.json", "typescript-web.json"].sort()
    );

    const seen = new Set<string>();
    for (const file of files) {
      const pack = loadJson<FrameworkRulePack>(join(PRESETS_DIR, file));
      assertValidPack(pack, file);
      for (const fw of pack.frameworks) {
        seen.add(fw.id);
      }
    }

    for (const id of REQUIRED_FRAMEWORK_IDS) {
      expect(seen.has(id), `missing framework preset: ${id}`).toBe(true);
    }
  });
});
