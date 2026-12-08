import type { LayerKind } from "../types/graphIr";

export type ThemeId = "executive-white" | "tech-blueprint" | "deep-space";

export interface LayerThemeTokens {
  laneFill: string;
  laneBorder: string;
  badgeFill: string;
  badgeText: string;
  accent: string;
}

export interface GraphThemeTokens {
  id: ThemeId;
  name: string;
  subtitle: string;
  isDark: boolean;
  fontFamily: string;
  monoFontFamily: string;
  canvasBg: string;
  gridColor: string;
  gridOpacity: number;
  headerBg: string;
  headerBorder: string;
  titleColor: string;
  subtitleColor: string;
  nodeBg: string;
  nodeBorder: string;
  nodeSelectedBorder: string;
  nodeShadowColor: string;
  nodeShadowOpacity: number;
  nodeTitleColor: string;
  nodeMetaColor: string;
  pillBg: string;
  pillText: string;
  edgeColor: string;
  edgeCircularColor: string;
  edgeLabelBg: string;
  edgeLabelBorder: string;
  edgeLabelText: string;
  layers: Record<LayerKind, LayerThemeTokens>;
  ui: {
    pageBg: string;
    surfaceBg: string;
    surfaceMuted: string;
    border: string;
    textPrimary: string;
    textSecondary: string;
    accentBg: string;
    accentText: string;
  };
}

const FONT_SANS =
  "'PingFang SC', 'Microsoft YaHei', 'Segoe UI', -apple-system, BlinkMacSystemFont, sans-serif";
const FONT_MONO =
  "'JetBrains Mono', 'Cascadia Code', Consolas, 'Courier New', monospace";

export const GRAPH_THEMES: Record<ThemeId, GraphThemeTokens> = {
  "executive-white": {
    id: "executive-white",
    name: "商务简报白",
    subtitle: "适合 PPT / Word 汇报与评审文档",
    isDark: false,
    fontFamily: FONT_SANS,
    monoFontFamily: FONT_MONO,
    canvasBg: "#FFFFFF",
    gridColor: "#E2E8F0",
    gridOpacity: 0.45,
    headerBg: "#F8FAFC",
    headerBorder: "#E2E8F0",
    titleColor: "#0F172A",
    subtitleColor: "#475569",
    nodeBg: "#FFFFFF",
    nodeBorder: "#CBD5E1",
    nodeSelectedBorder: "#2563EB",
    nodeShadowColor: "#0F172A",
    nodeShadowOpacity: 0.07,
    nodeTitleColor: "#0F172A",
    nodeMetaColor: "#64748B",
    pillBg: "#F1F5F9",
    pillText: "#334155",
    edgeColor: "#64748B",
    edgeCircularColor: "#DC2626",
    edgeLabelBg: "#FFFFFF",
    edgeLabelBorder: "#CBD5E1",
    edgeLabelText: "#334155",
    layers: {
      presentation: {
        laneFill: "#F8FAFC",
        laneBorder: "#CBD5E1",
        badgeFill: "#EFF6FF",
        badgeText: "#1D4ED8",
        accent: "#2563EB",
      },
      interface: {
        laneFill: "#F8FAFC",
        laneBorder: "#CBD5E1",
        badgeFill: "#F0F9FF",
        badgeText: "#0369A1",
        accent: "#0284C7",
      },
      business: {
        laneFill: "#F8FAFC",
        laneBorder: "#CBD5E1",
        badgeFill: "#EEF2FF",
        badgeText: "#4338CA",
        accent: "#4F46E5",
      },
      infrastructure: {
        laneFill: "#F8FAFC",
        laneBorder: "#CBD5E1",
        badgeFill: "#F1F5F9",
        badgeText: "#334155",
        accent: "#475569",
      },
    },
    ui: {
      pageBg: "#F8FAFC",
      surfaceBg: "#FFFFFF",
      surfaceMuted: "#F1F5F9",
      border: "#E2E8F0",
      textPrimary: "#0F172A",
      textSecondary: "#475569",
      accentBg: "#1E40AF",
      accentText: "#FFFFFF",
    },
  },
  "tech-blueprint": {
    id: "tech-blueprint",
    name: "技术蓝图",
    subtitle: "工程网格与深蓝线条，适合架构方案评审",
    isDark: false,
    fontFamily: FONT_SANS,
    monoFontFamily: FONT_MONO,
    canvasBg: "#F0F6FF",
    gridColor: "#BFDBFE",
    gridOpacity: 0.7,
    headerBg: "#E0EEFF",
    headerBorder: "#93C5FD",
    titleColor: "#0C2D57",
    subtitleColor: "#1E4E8C",
    nodeBg: "#FFFFFF",
    nodeBorder: "#60A5FA",
    nodeSelectedBorder: "#1D4ED8",
    nodeShadowColor: "#1E3A8A",
    nodeShadowOpacity: 0.1,
    nodeTitleColor: "#0C2D57",
    nodeMetaColor: "#2B5B9E",
    pillBg: "#DBEAFE",
    pillText: "#1E40AF",
    edgeColor: "#1D4ED8",
    edgeCircularColor: "#EA580C",
    edgeLabelBg: "#EFF6FF",
    edgeLabelBorder: "#93C5FD",
    edgeLabelText: "#1E3A8A",
    layers: {
      presentation: {
        laneFill: "#E8F2FF",
        laneBorder: "#60A5FA",
        badgeFill: "#DBEAFE",
        badgeText: "#1E3A8A",
        accent: "#1D4ED8",
      },
      interface: {
        laneFill: "#E6F4FE",
        laneBorder: "#38BDF8",
        badgeFill: "#E0F2FE",
        badgeText: "#0C4A6E",
        accent: "#0284C7",
      },
      business: {
        laneFill: "#EBF1FF",
        laneBorder: "#818CF8",
        badgeFill: "#E0E7FF",
        badgeText: "#312E81",
        accent: "#4338CA",
      },
      infrastructure: {
        laneFill: "#E7EFF9",
        laneBorder: "#64748B",
        badgeFill: "#CBD5E1",
        badgeText: "#0F172A",
        accent: "#1E293B",
      },
    },
    ui: {
      pageBg: "#EAF2FE",
      surfaceBg: "#F7FAFF",
      surfaceMuted: "#DCEBFF",
      border: "#93C5FD",
      textPrimary: "#0C2D57",
      textSecondary: "#1E4E8C",
      accentBg: "#1D4ED8",
      accentText: "#FFFFFF",
    },
  },
  "deep-space": {
    id: "deep-space",
    name: "深空暗黑",
    subtitle: "高质感暗色大屏风，适合技术分享展示",
    isDark: true,
    fontFamily: FONT_SANS,
    monoFontFamily: FONT_MONO,
    canvasBg: "#0B1120",
    gridColor: "#1E293B",
    gridOpacity: 0.85,
    headerBg: "#111A2E",
    headerBorder: "#1E293B",
    titleColor: "#F8FAFC",
    subtitleColor: "#94A3B8",
    nodeBg: "#131F35",
    nodeBorder: "#334155",
    nodeSelectedBorder: "#38BDF8",
    nodeShadowColor: "#000000",
    nodeShadowOpacity: 0.35,
    nodeTitleColor: "#F1F5F9",
    nodeMetaColor: "#94A3B8",
    pillBg: "#1E293B",
    pillText: "#CBD5E1",
    edgeColor: "#60A5FA",
    edgeCircularColor: "#F87171",
    edgeLabelBg: "#0F172A",
    edgeLabelBorder: "#334155",
    edgeLabelText: "#E2E8F0",
    layers: {
      presentation: {
        laneFill: "#0F1A2E",
        laneBorder: "#1E3A5F",
        badgeFill: "#172554",
        badgeText: "#93C5FD",
        accent: "#38BDF8",
      },
      interface: {
        laneFill: "#0F1B2C",
        laneBorder: "#164E63",
        badgeFill: "#083344",
        badgeText: "#67E8F9",
        accent: "#22D3EE",
      },
      business: {
        laneFill: "#121831",
        laneBorder: "#312E81",
        badgeFill: "#1E1B4B",
        badgeText: "#C7D2FE",
        accent: "#818CF8",
      },
      infrastructure: {
        laneFill: "#111827",
        laneBorder: "#334155",
        badgeFill: "#1E293B",
        badgeText: "#CBD5E1",
        accent: "#94A3B8",
      },
    },
    ui: {
      pageBg: "#080D1A",
      surfaceBg: "#0F172A",
      surfaceMuted: "#1E293B",
      border: "#1E293B",
      textPrimary: "#F8FAFC",
      textSecondary: "#94A3B8",
      accentBg: "#0284C7",
      accentText: "#FFFFFF",
    },
  },
};

export const THEME_LIST: GraphThemeTokens[] = [
  GRAPH_THEMES["executive-white"],
  GRAPH_THEMES["tech-blueprint"],
  GRAPH_THEMES["deep-space"],
];
