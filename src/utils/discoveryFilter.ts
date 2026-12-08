import type { DiscoveredProject } from "../types/graphIr";

const LANGUAGE_PALETTE: Record<string, string> = {
  TypeScript: "#3178c6",
  JavaScript: "#f0db4f",
  Vue: "#41b883",
  Python: "#3572a5",
  Rust: "#dea584",
  Go: "#00add8",
  Java: "#b07219",
  "C#": "#178600",
  Kotlin: "#a97bff",
  PHP: "#4f5d95",
  Ruby: "#701516",
  "C++": "#f34b7d",
  C: "#555555",
  SQL: "#e38c00",
  Shell: "#89e051",
};

export function getLanguageColor(language: string): string {
  return LANGUAGE_PALETTE[language] ?? "#64748b";
}

export interface LanguageFilterFacet {
  language: string;
  count: number;
}

/** 汇总所有已发现项目中涉及的语言列表（按项目数量降序）。 */
export function collectLanguageFacets(
  projects: DiscoveredProject[]
): LanguageFilterFacet[] {
  const counts = new Map<string, number>();
  for (const proj of projects) {
    const seenInProject = new Set<string>();
    for (const share of proj.languages) {
      if (!seenInProject.has(share.language)) {
        seenInProject.add(share.language);
        counts.set(share.language, (counts.get(share.language) ?? 0) + 1);
      }
    }
  }
  return Array.from(counts.entries())
    .map(([language, count]) => ({ language, count }))
    .sort((a, b) => b.count - a.count || a.language.localeCompare(b.language));
}

/** 根据语言胶囊筛选与关键字搜索过滤项目资产卡片。 */
export function filterDiscoveredProjects(
  projects: DiscoveredProject[],
  selectedLanguage: string | null,
  query: string
): DiscoveredProject[] {
  const q = query.trim().toLowerCase();
  return projects.filter((proj) => {
    if (
      selectedLanguage &&
      !proj.languages.some((l) => l.language === selectedLanguage)
    ) {
      return false;
    }
    if (!q) return true;
    const haystack = [
      proj.name,
      proj.relativePath,
      proj.rootPath,
      proj.gitBranch ?? "",
      ...proj.frameworks,
      ...proj.infrastructure,
      ...proj.languages.map((l) => l.language),
    ]
      .join(" ")
      .toLowerCase();
    return haystack.includes(q);
  });
}
