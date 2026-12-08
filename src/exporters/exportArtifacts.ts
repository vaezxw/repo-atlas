import { GRAPH_THEMES, type ThemeId } from "../themes/tokens";
import type { ProjectGraphIR } from "../types/graphIr";
import { escapeXml } from "../renderer/svgRenderer";
import {
  DEFAULT_MARKDOWN_SECTIONS,
  redactPath,
  type MarkdownReportSections,
} from "./markdownExporter";

export interface OfflineHtmlOptions {
  themeId: ThemeId;
  anonymizeLocalPath?: boolean;
  reportTitle?: string;
  reporter?: string;
  reportDate?: string;
  sections?: Partial<MarkdownReportSections>;
  callFlowSvgMarkup?: string | null;
  displayNames?: Record<string, string>;
}

/**
 * 脱敏本机绝对路径（PRD F5.3 P0 隐私红线）：
 * 默认绝不在导出产物中泄露盘符、用户名或宿主机真实目录结构。
 */
export function sanitizePathForReport(
  rootPath: string,
  projectName: string,
  anonymize = true
): string {
  if (!anonymize) return rootPath;
  return `[workspace]/${projectName}`;
}

/**
 * 生成零外部 CDN 依赖的单文件离线 HTML 汇报页原型：
 * - 不包含任何 http(s):// 外链脚本/样式/字体
 * - 直接内嵌由同一纯矢量 SVG 内核产出的矢量架构图
 * - 自带缩放/平移/适应屏幕交互与模块清单附录
 */
export function buildOfflineHtmlReport(
  svgMarkup: string,
  ir: ProjectGraphIR,
  options: OfflineHtmlOptions
): string {
  const theme = GRAPH_THEMES[options.themeId];
  const anonymize = options.anonymizeLocalPath ?? true;
  const displayPath = sanitizePathForReport(
    ir.rootPath,
    ir.projectName,
    anonymize
  );
  const title = options.reportTitle ?? `${ir.projectName} — 架构分析汇报`;
  const reporter = options.reporter?.trim() || null;
  const reportDate = options.reportDate?.trim() || ir.generatedAt;
  const sections: MarkdownReportSections = {
    ...DEFAULT_MARKDOWN_SECTIONS,
    ...options.sections,
  };
  const showCallFlowSection =
    sections.entryCallFlow && Boolean(options.callFlowSvgMarkup);

  const moduleRows = ir.nodes
    .filter((n) => !n.hidden)
    .map((n) => {
      const displayLabel =
        options.displayNames?.[n.id] ?? n.customName ?? n.label;
      const safeRelPath = n.relativePath
        ? redactPath(n.relativePath, {
            projectRoot: ir.rootPath,
            enabled: anonymize,
          })
        : "-";
      return `<tr>
        <td><strong>${escapeXml(displayLabel)}</strong><div class="mono muted">${escapeXml(n.qualifiedName)}</div></td>
        <td><span class="badge">${escapeXml(n.layer)}</span></td>
        <td>${escapeXml(n.language ?? n.kind)}</td>
        <td class="mono">${escapeXml(safeRelPath)}</td>
        <td class="num">${n.lineCount}</td>
      </tr>`;
    })
    .join("\n");

  const frameworkBadges = [
    ...ir.summary.frameworks,
    ...ir.summary.infrastructure,
  ]
    .map((item) => `<span class="badge">${escapeXml(item)}</span>`)
    .join(" ");

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeXml(title)}</title>
  <style>
    :root {
      --bg: ${theme.ui.pageBg};
      --surface: ${theme.ui.surfaceBg};
      --muted-bg: ${theme.ui.surfaceMuted};
      --border: ${theme.ui.border};
      --text: ${theme.ui.textPrimary};
      --text-sec: ${theme.ui.textSecondary};
      --accent: ${theme.ui.accentBg};
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: ${theme.fontFamily};
      background: var(--bg);
      color: var(--text);
      line-height: 1.5;
    }
    .layout {
      display: grid;
      grid-template-columns: 240px 1fr;
      min-height: 100vh;
    }
    aside {
      background: var(--surface);
      border-right: 1px solid var(--border);
      padding: 20px 16px;
      position: sticky;
      top: 0;
      height: 100vh;
      overflow-y: auto;
    }
    .brand {
      font-weight: 700;
      font-size: 16px;
      margin-bottom: 4px;
    }
    .nav a {
      display: block;
      padding: 8px 10px;
      margin: 4px 0;
      border-radius: 8px;
      text-decoration: none;
      color: var(--text);
      font-size: 13px;
    }
    .nav a:hover { background: var(--muted-bg); }
    main {
      padding: 28px 32px;
      max-width: 1440px;
      width: 100%;
    }
    .card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 20px;
      margin-bottom: 20px;
    }
    .stats {
      display: grid;
      grid-template-columns: repeat(4, minmax(120px, 1fr));
      gap: 12px;
      margin-top: 12px;
    }
    .stat {
      background: var(--muted-bg);
      border-radius: 10px;
      padding: 12px 14px;
    }
    .stat .val { font-size: 22px; font-weight: 700; }
    .stat .lbl { font-size: 12px; color: var(--text-sec); }
    .toolbar {
      display: flex;
      gap: 8px;
      align-items: center;
      margin-bottom: 12px;
    }
    .toolbar button {
      border: 1px solid var(--border);
      background: var(--surface);
      color: var(--text);
      border-radius: 8px;
      padding: 6px 12px;
      font-size: 12px;
      cursor: pointer;
    }
    .toolbar button:hover { background: var(--muted-bg); }
    .viewport {
      border: 1px solid var(--border);
      border-radius: 10px;
      overflow: hidden;
      height: 620px;
      background: ${theme.canvasBg};
      cursor: grab;
      position: relative;
    }
    .viewport:active { cursor: grabbing; }
    .stage {
      transform-origin: 0 0;
      width: max-content;
      height: max-content;
    }
    .badge {
      display: inline-block;
      padding: 2px 8px;
      border-radius: 999px;
      background: var(--muted-bg);
      color: var(--text);
      font-size: 11px;
      font-weight: 600;
      margin: 2px 4px 2px 0;
    }
    .mono { font-family: ${theme.monoFontFamily}; font-size: 11.5px; }
    .muted { color: var(--text-sec); }
    table {
      width: 100%;
      border-collapse: collapse;
      font-size: 13px;
    }
    th, td {
      text-align: left;
      padding: 10px 12px;
      border-bottom: 1px solid var(--border);
    }
    th { color: var(--text-sec); font-weight: 600; }
    td.num { text-align: right; font-variant-numeric: tabular-nums; }
  </style>
</head>
<body>
  <div class="layout">
    <aside>
      <div class="brand">RepoAtlas 离线汇报</div>
      <div class="muted" style="font-size:12px;margin-bottom:16px;">纯离线静态分析 · 零外网依赖</div>
      <nav class="nav">
        ${sections.projectOverview ? '<a href="#overview">1. 项目概览</a>' : ""}
        ${sections.layeredArchitecture ? '<a href="#architecture">2. 分层技术架构图</a>' : ""}
        ${showCallFlowSection ? '<a href="#callflow">3. 核心入口调用流程图</a>' : ""}
        ${sections.moduleApiAppendix ? `<a href="#appendix">${showCallFlowSection ? "4" : "3"}. 核心模块清单</a>` : ""}
      </nav>
    </aside>
    <main>
      ${
        sections.projectOverview
          ? `<section id="overview" class="card">
        <h1 style="margin:0 0 6px 0;font-size:22px;">${escapeXml(title)}</h1>
        <div class="muted" style="font-size:12.5px;">项目路径：<code>${escapeXml(displayPath)}</code>${reporter ? ` · 汇报人：${escapeXml(reporter)}` : ""} · 皮肤：${escapeXml(theme.name)} · 日期：${escapeXml(reportDate)}</div>
        <div style="margin-top:10px;">${frameworkBadges || '<span class="badge">Static Analysis</span>'}</div>
        <div class="stats">
          <div class="stat"><div class="val">${ir.nodes.length}</div><div class="lbl">核心架构节点</div></div>
          <div class="stat"><div class="val">${ir.edges.length}</div><div class="lbl">模块依赖关系</div></div>
          <div class="stat"><div class="val">${ir.summary.analyzedFiles}</div><div class="lbl">已解析源码文件</div></div>
          <div class="stat"><div class="val">${ir.summary.totalLines}</div><div class="lbl">代码总行数</div></div>
        </div>
      </section>`
          : ""
      }

      ${
        sections.layeredArchitecture
          ? `<section id="architecture" class="card">
        <div class="toolbar">
          <strong style="margin-right:auto;">分层技术架构图（纯矢量 SVG）</strong>
          <button type="button" id="btn-zoom-in">放大 +</button>
          <button type="button" id="btn-zoom-out">缩小 -</button>
          <button type="button" id="btn-reset">适应视图</button>
        </div>
        <div class="viewport" id="viewport">
          <div class="stage" id="stage">
            ${svgMarkup}
          </div>
        </div>
      </section>`
          : ""
      }

      ${
        showCallFlowSection
          ? `<section id="callflow" class="card">
        <h2 style="margin:0 0 12px 0;font-size:16px;">核心入口调用流程图（纯矢量 SVG）</h2>
        <div class="viewport" style="height:520px;overflow:auto;cursor:default;">
          ${options.callFlowSvgMarkup}
        </div>
      </section>`
          : ""
      }

      ${
        sections.moduleApiAppendix
          ? `<section id="appendix" class="card">
        <h2 style="margin:0 0 12px 0;font-size:16px;">核心模块与源码路径附录</h2>
        <table>
          <thead>
            <tr>
              <th>模块名称</th>
              <th>架构分层</th>
              <th>语言/类型</th>
              <th>相对路径</th>
              <th style="text-align:right;">代码行数</th>
            </tr>
          </thead>
          <tbody>
            ${moduleRows}
          </tbody>
        </table>
      </section>`
          : ""
      }
    </main>
  </div>
  <script>
    (function () {
      var vp = document.getElementById("viewport");
      var stage = document.getElementById("stage");
      if (!vp || !stage) return;
      var scale = 0.85, tx = 20, ty = 20, dragging = false, sx = 0, sy = 0;
      function apply() {
        stage.style.transform = "translate(" + tx + "px," + ty + "px) scale(" + scale + ")";
      }
      function fit() {
        var svg = stage.querySelector("svg");
        if (!svg) return;
        var sw = Number(svg.getAttribute("width")) || 960;
        var sh = Number(svg.getAttribute("height")) || 600;
        var vw = vp.clientWidth - 24;
        var vh = vp.clientHeight - 24;
        scale = Math.min(1, vw / sw, vh / sh);
        tx = Math.max(12, (vp.clientWidth - sw * scale) / 2);
        ty = 12;
        apply();
      }
      document.getElementById("btn-zoom-in").onclick = function () { scale = Math.min(2.5, scale * 1.15); apply(); };
      document.getElementById("btn-zoom-out").onclick = function () { scale = Math.max(0.3, scale / 1.15); apply(); };
      document.getElementById("btn-reset").onclick = fit;
      vp.addEventListener("wheel", function (e) {
        e.preventDefault();
        scale = Math.max(0.3, Math.min(2.5, scale * (e.deltaY < 0 ? 1.1 : 0.9)));
        apply();
      }, { passive: false });
      vp.addEventListener("mousedown", function (e) { dragging = true; sx = e.clientX - tx; sy = e.clientY - ty; });
      window.addEventListener("mousemove", function (e) { if (!dragging) return; tx = e.clientX - sx; ty = e.clientY - sy; apply(); });
      window.addEventListener("mouseup", function () { dragging = false; });
      fit();
    })();
  </script>
</body>
</html>`;
}

/** 触发浏览器下载本地文件。 */
export function triggerFileDownload(
  content: BlobPart,
  filename: string,
  mimeType: string
): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** 将同一份纯矢量 SVG 源码光栅化导出为 2x 高清 PNG。 */
export async function exportSvgToPng2x(
  svgMarkup: string,
  width: number,
  height: number,
  filename: string,
  backgroundColor?: string
): Promise<void> {
  const scale = 2;
  const svgBlob = new Blob([svgMarkup], {
    type: "image/svg+xml;charset=utf-8",
  });
  const url = URL.createObjectURL(svgBlob);

  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error("SVG 转换为高清 PNG 失败"));
      image.src = url;
    });

    const canvas = document.createElement("canvas");
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("无法获取 2D Canvas 上下文");
    }

    if (backgroundColor) {
      ctx.fillStyle = backgroundColor;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }

    ctx.scale(scale, scale);
    ctx.drawImage(img, 0, 0, width, height);

    const pngBlob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (blob) => {
          if (blob) resolve(blob);
          else reject(new Error("PNG 编码失败"));
        },
        "image/png",
        1.0
      );
    });

    triggerFileDownload(pngBlob, filename, "image/png");
  } finally {
    URL.revokeObjectURL(url);
  }
}
