"use client";

import { BarChart3, ChevronLeft, ChevronRight, Eye, FolderOpen, Grid3X3, ImageIcon, Images, MessageSquare, RefreshCw, SlidersHorizontal, Star, Trash2, X } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import type { LightTypeEntry, ResultEntry, SceneEntry, StudyIndex, TransformSetEntry } from "./types";

const ASSET_PREFIX = "/api/asset/";

type FolderEntry = {
  name: string;
  path: string;
};

type FolderListing = {
  path: string | null;
  parent: string | null;
  directories: FolderEntry[];
  isSyntheticCt: boolean;
  error?: string;
};

type Note = {
  id: string;
  createdAt: string;
  sceneId: string;
  mesh: string;
  shader: string;
  materialId: string;
  transformSet: string | null;
  resultMethod: string | null;
  baseMethod: string | null;
  optimizedParams: string[];
  estimateFilter: string | null;
  lightIndex: number;
  angleDeg: number | null;
  text: string;
  starred?: boolean;
};

// Migrate notes created before the transform-set level was introduced.
// Old notes had resultMethod like "ct_env"; new ones have "all_transforms/ct_env".
function migrateNote(n: Note): Note {
  const hasTs = !!n.transformSet;
  const hasPrefix = n.resultMethod ? n.resultMethod.includes("/") : true;
  if (hasTs && hasPrefix) return n;
  return {
    ...n,
    transformSet: n.transformSet ?? "all_transforms",
    resultMethod: !hasPrefix && n.resultMethod ? `all_transforms/${n.resultMethod}` : n.resultMethod,
  };
}

function loadSavedNotes(): Note[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem("syntheticCtNotes");
    return raw ? (JSON.parse(raw) as Note[]).map(migrateNote) : [];
  } catch {
    return [];
  }
}

function rootQuery(root: string | null) {
  return root ? `?root=${encodeURIComponent(root)}` : "";
}

function assetUrl(path: string | null | undefined, root: string | null) {
  return path ? `${ASSET_PREFIX}${path.split("/").map(encodeURIComponent).join("/")}${rootQuery(root)}` : "";
}

function formatNumber(value: unknown, digits = 4) {
  return typeof value === "number" ? value.toFixed(digits).replace(/\.?0+$/, "") : "n/a";
}

function formatScientific(value: unknown, digits = 2) {
  return typeof value === "number" ? value.toExponential(digits) : "n/a";
}

function formatCardMetric(v: number): string {
  if (v === 0) return "0";
  const abs = Math.abs(v);
  if (abs < 0.001 || abs >= 1000) return v.toExponential(2);
  return parseFloat(v.toPrecision(3)).toString();
}

function getCardMetrics(
  baseName: string,
  metrics: Record<string, unknown> | null | undefined,
): { label: string; value: number }[] {
  if (!metrics) return [];
  const chips: { label: string; value: number }[] = [];
  const rmse = metrics[`${baseName}_rmse`];
  if (typeof rmse === "number") chips.push({ label: "RMSE", value: rmse });
  const estMean = metrics[`${baseName}_est_mean`];
  if (typeof estMean === "number") chips.push({ label: "est", value: estMean });
  const gt = metrics[`${baseName}_gt`];
  if (typeof gt === "number") chips.push({ label: "GT", value: gt });
  return chips;
}

function vectorLabel(value: unknown) {
  return Array.isArray(value) ? value.map((item) => formatNumber(item, 2)).join(", ") : "n/a";
}

function prettyName(value: string) {
  return value.replaceAll("_", " ");
}

function metricLabel(value: string) {
  return value.replaceAll("_", " ");
}

function parseBaseMethod(base: string): { shader: string; lighting: "sh" | "env" | null } {
  if (base.endsWith("_sh")) return { shader: base.slice(0, -3), lighting: "sh" };
  if (base.endsWith("_env")) return { shader: base.slice(0, -4), lighting: "env" };
  return { shader: base, lighting: null };
}

function resultMethodLabel(result: ResultEntry | undefined, method: string) {
  const base = result?.baseMethod ?? (method.includes("/") ? method.split("/").slice(1).join("/") : method);
  if (!result?.optimizedParams.length) {
    return base.toUpperCase();
  }
  return `${base.toUpperCase()} / ${result.optimizedParams.join(", ")}`;
}

function materialSuffix(scene: SceneEntry) {
  const shaderPrefix = `${scene.mesh}_${scene.shader}_`;
  const genericPrefix = `${scene.mesh}_`;

  if (scene.id.startsWith(shaderPrefix)) {
    return scene.id.slice(shaderPrefix.length);
  }

  if (scene.id.startsWith(genericPrefix)) {
    return scene.id.slice(genericPrefix.length);
  }

  return scene.materialId;
}

function numericMetricKeys(result: ResultEntry | undefined) {
  return Object.entries(result?.metrics ?? {})
    .filter(([, value]) => typeof value === "number")
    .map(([key]) => key)
    .sort((a, b) => a.localeCompare(b));
}

function escHtml(s: string) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function generateReport(scenes: SceneEntry[], notes: Note[], dataRoot: string | null) {
  const origin = window.location.origin;

  function absUrl(path: string | null | undefined) {
    return path ? `${origin}${assetUrl(path, dataRoot)}` : null;
  }

  function imgHtml(path: string | null | undefined, caption: string) {
    const url = absUrl(path);
    if (!url) return "";
    return `<figure><img src="${url}" alt="${escHtml(caption)}" loading="lazy"><figcaption>${escHtml(caption)}</figcaption></figure>`;
  }

  // Group by (mesh, materialId)
  const groupMap = new Map<string, SceneEntry[]>();
  for (const s of scenes) {
    const k = `${s.mesh}\x00${s.materialId}`;
    if (!groupMap.has(k)) groupMap.set(k, []);
    groupMap.get(k)!.push(s);
  }

  const sceneSections = Array.from(groupMap.values()).map((group) => {
    // Skip groups that have no notes at all
    if (!group.some((s) => notes.some((n) => n.sceneId === s.id))) return null;
    const rep = group[0];

    const gtHtml = Object.entries(rep.groundTruth.assets).map(([n, p]) => imgHtml(p, n)).join("");

    const matHtml = rep.material
      ? `<p class="material-values">Albedo: ${escHtml(vectorLabel(rep.material.albedo))} &nbsp;|&nbsp; `
          + `${rep.shader === "phong" ? "Ks" : "Metallic"}: ${formatNumber(rep.material.metallic ?? rep.material.ks)} &nbsp;|&nbsp; `
          + `${rep.shader === "phong" ? "Shininess" : "Roughness"}: ${formatNumber(rep.material.roughness ?? rep.material.shininess)}</p>`
      : "";

    const shaderBlocks = [...group]
      .sort((a, b) => a.shader.localeCompare(b.shader))
      .map((scene) => {
        // Skip shaders with no notes
        if (!notes.some((n) => n.sceneId === scene.id)) return null;
        const allResults = Object.entries(scene.results);
        const shResults = allResults.filter(([, r]) => r.baseMethod.endsWith("_sh"));
        const envResults = allResults.filter(([, r]) => r.baseMethod.endsWith("_env"));

        function lightBlock(label: string, results: [string, ResultEntry][], suffix: "sh" | "env") {
          const blockNotes = notes.filter((n) =>
            n.sceneId === scene.id &&
            (suffix === "sh" ? n.baseMethod?.endsWith("_sh") : n.baseMethod?.endsWith("_env"))
          );
          if (!blockNotes.length) return "";
          const best = results.find(([, r]) => !r.optimizedParams.length) ?? results[0];
          if (!best) return "";
          const [, result] = best;
          const light = scene.lights[0];
          const ltype = light?.types[result.baseMethod];

          const renderRow = imgHtml(ltype?.renderPath, `${scene.shader.toUpperCase()} ${label} render`)
            + (ltype?.lightMapPath ? imgHtml(ltype.lightMapPath, `${label} GT lightmap`) : "");

          const estPairs = Object.entries(result.estimates)
            .filter(([k]) => k.endsWith("_est"))
            .map(([name, estPath]) => {
              const base = name.replace(/_est$/, "");
              return `<div class="est-pair">${imgHtml(scene.groundTruth.assets[base], `${base} GT`)}${imgHtml(estPath, `${base} est`)}</div>`;
            })
            .join("");

          const reconKey = `recon_${String(light?.angleDeg ?? 0).padStart(2, "0")}deg`;
          const reconPath = result.reconstructions[reconKey] ?? null;
          const reconBlock = (reconPath || ltype?.renderPath)
            ? `<div class="est-pair">${imgHtml(ltype?.renderPath, "recon GT")}${imgHtml(reconPath, "reconstruction")}</div>`
            : "";

          const numMetrics = Object.entries(result.metrics ?? {}).filter(([, v]) => typeof v === "number");
          const metricsHtml = numMetrics.length
            ? `<table class="metrics-table"><thead><tr><th>Metric</th><th>Value</th></tr></thead><tbody>${
                numMetrics.map(([k, v]) => `<tr><td>${escHtml(k.replace(/_/g, " "))}</td><td>${typeof v === "number" ? v.toExponential(3) : ""}</td></tr>`).join("")
              }</tbody></table>`
            : "";

          const notesHtml = blockNotes.length
            ? `<div class="notes-block"><h5>Notes</h5><ul>${blockNotes.map((n) => {
                const params = n.optimizedParams.length ? n.optimizedParams.join(", ") : "base";
                const ctx = [params, n.estimateFilter, n.angleDeg !== null ? `${n.angleDeg}°` : `#${n.lightIndex + 1}`].filter(Boolean).join(" · ");
                return `<li${n.starred ? ' class="starred-note"' : ""}>${n.starred ? "★ " : ""}<strong>${escHtml(n.text)}</strong> <small class="note-meta">${escHtml(ctx)} — ${new Date(n.createdAt).toLocaleDateString()}</small></li>`;
              }).join("")}</ul></div>`
            : "";

          return `<section class="lighting-section">
<h4>${label}</h4>
<div class="render-row">${renderRow}</div>
${estPairs || reconBlock ? `<div class="estimates-section"><h5>Estimates vs Ground Truth</h5><div class="estimates-grid">${estPairs}${reconBlock}</div></div>` : ""}
${metricsHtml}${notesHtml}
</section>`;
        }

        return `<section class="shader-section">
<h3>${escHtml(scene.shader.toUpperCase())}</h3>
${lightBlock("SH", shResults, "sh")}
${lightBlock("ENV", envResults, "env")}
</section>`;
      })
      .filter(Boolean)
      .join("");

    return `<section class="report-scene">
<h2>${escHtml(rep.mesh)} — ${escHtml(rep.materialId)}</h2>
${matHtml}
${gtHtml ? `<div class="gt-section"><h3>Ground Truth</h3><div class="image-grid">${gtHtml}</div></div>` : ""}
${shaderBlocks}
</section>`;
  }).filter(Boolean).join("\n");

  const date = new Date().toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" });

  const css = `
* { box-sizing: border-box; margin: 0; padding: 0; }
body { font-family: Georgia, serif; font-size: 13px; line-height: 1.65; color: #111; background: #fff; padding: 40px 32px; max-width: 1200px; margin: 0 auto; }
h1 { font-size: 28px; }
h2 { font-size: 18px; margin: 36px 0 8px; border-bottom: 2px solid #1a5c77; padding-bottom: 5px; }
h3 { font-size: 14px; margin: 18px 0 8px; color: #1a5c77; font-family: Arial, sans-serif; font-weight: 700; }
h4 { font-size: 13px; margin: 12px 0 6px; background: #e8f4f9; padding: 4px 10px; border-radius: 3px; font-family: Arial, sans-serif; font-weight: 700; }
h5 { font-size: 11px; margin: 8px 0 4px; color: #555; font-family: Arial, sans-serif; font-weight: 700; text-transform: uppercase; letter-spacing: .04em; }
.report-header { border-bottom: 3px solid #1a5c77; padding-bottom: 14px; margin-bottom: 36px; }
.report-date { color: #666; margin-top: 5px; font-family: Arial, sans-serif; }
.print-btn { margin-top: 12px; padding: 7px 18px; background: #1a5c77; color: #fff; border: none; border-radius: 5px; cursor: pointer; font-family: Arial, sans-serif; font-size: 13px; }
.print-btn:hover { background: #134a61; }
.material-values { font-family: monospace; font-size: 12px; color: #444; margin-bottom: 8px; }
.gt-section { margin: 10px 0 16px; }
.image-grid { display: flex; flex-wrap: wrap; gap: 10px; margin: 6px 0; }
.image-grid figure, .render-row figure, .est-pair figure { display: flex; flex-direction: column; align-items: center; }
.image-grid figure img { width: 130px; height: 130px; object-fit: contain; background: #111; image-rendering: pixelated; display: block; }
.render-row { display: flex; flex-wrap: wrap; gap: 12px; margin: 6px 0 10px; }
.render-row figure img { width: 190px; height: 190px; object-fit: contain; background: #111; image-rendering: pixelated; display: block; }
figcaption { font-size: 11px; color: #666; text-align: center; margin-top: 3px; font-family: Arial, sans-serif; }
.estimates-section { margin: 8px 0; }
.estimates-grid { display: flex; flex-wrap: wrap; gap: 14px; }
.est-pair { display: flex; gap: 5px; align-items: flex-start; }
.est-pair figure img { width: 110px; height: 110px; object-fit: contain; background: #111; image-rendering: pixelated; display: block; }
.metrics-table { font-size: 11px; border-collapse: collapse; margin: 8px 0 4px; font-family: monospace; }
.metrics-table th { background: #eef2f4; padding: 2px 10px; border: 1px solid #ccc; font-size: 10px; text-transform: uppercase; letter-spacing: .05em; text-align: left; }
.metrics-table td { padding: 2px 10px; border: 1px solid #e0e0e0; }
.metrics-table tr:nth-child(even) td { background: #fafafa; }
.notes-block { margin: 10px 0 0; padding: 8px 12px; background: #fffbec; border-left: 3px solid #c9a400; }
.notes-block h5 { color: #7a6000; margin-bottom: 5px; }
.notes-block ul { padding-left: 16px; }
.notes-block li { margin: 4px 0; }
.note-meta { color: #999; margin-left: 6px; font-family: monospace; font-size: 11px; }
.starred-note::before { content: "★ "; color: #c9a400; }
.shader-section { margin: 16px 0; }
.lighting-section { margin: 8px 0; padding: 10px 12px; border: 1px solid #dde; border-radius: 4px; background: #fdfdff; }
.report-scene { padding-top: 4px; }
@media print {
  body { padding: 12px; }
  .print-btn { display: none; }
  .report-scene { break-before: page; }
  .report-scene:first-of-type { break-before: avoid; }
  .lighting-section { break-inside: avoid; }
}`;

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Decomposition Report — ${escHtml(date)}</title>
<style>${css}
</style>
</head>
<body>
<header class="report-header">
  <h1>Decomposition Report</h1>
  <p class="report-date">${escHtml(date)}</p>
  <button class="print-btn" onclick="window.print()">Print / Save as PDF</button>
</header>
${sceneSections}
</body>
</html>`;

  const win = window.open("", "_blank");
  if (win) { win.document.write(html); win.document.close(); }
}

function SceneThumb({ scene, selected, root }: { scene: SceneEntry; selected: boolean; root: string | null }) {
  const firstRender = Object.values(scene.lights[0]?.types ?? {}).find((entry) => entry.renderPath)?.renderPath;

  return (
    <>
      <div className="thumbFrame">
        {firstRender ? <img src={assetUrl(firstRender, root)} alt="" /> : <ImageIcon size={20} />}
      </div>
      <div className="sceneText">
        <span className="sceneName">{scene.id}</span>
        <span className="sceneMeta">
          {scene.mesh} / {scene.shader} / {scene.materialId}
        </span>
      </div>
      {selected ? <Eye size={16} className="selectedIcon" /> : null}
    </>
  );
}

function RenderCard({
  title,
  path,
  entry,
  root,
  captionAction,
  captionMetrics,
}: {
  title: string;
  path?: string | null;
  entry?: LightTypeEntry;
  root: string | null;
  captionAction?: ReactNode;
  captionMetrics?: { label: string; value: number }[];
}) {
  const image = path ?? entry?.renderPath ?? null;

  return (
    <figure className="renderCard">
      <div className="imageStage">
        {image ? (
          <img src={assetUrl(image, root)} alt={title} />
        ) : (
          <div className="missingImage">
            <ImageIcon size={26} />
            <span>Missing</span>
          </div>
        )}
      </div>
      <figcaption>
        <div className="captionRow">
          <span>{title}</span>
          {captionAction}
        </div>
        {captionMetrics && captionMetrics.length > 0 ? (
          <div className="captionMetrics">
            {captionMetrics.map(({ label, value }) => (
              <span key={label} className="captionMetric">
                <span className="captionMetricLabel">{label}</span>
                <span className="captionMetricValue">{formatCardMetric(value)}</span>
              </span>
            ))}
          </div>
        ) : null}
      </figcaption>
    </figure>
  );
}

function MetricsTable({ result }: { result: ResultEntry | undefined }) {
  if (!result?.metrics) {
    return <p className="mutedText">No metrics for this result.</p>;
  }

  const lossHistory = Array.isArray(result.metrics.loss_history)
    ? result.metrics.loss_history.filter((value): value is number => typeof value === "number" && Number.isFinite(value))
    : [];

  return (
    <>
      <dl className="metricsList">
        {Object.entries(result.metrics)
          .filter(([, value]) => typeof value === "number" || typeof value === "string")
          .map(([key, value]) => (
            <div key={key}>
              <dt>{metricLabel(key)}</dt>
              <dd>{typeof value === "number" ? formatScientific(value) : String(value)}</dd>
            </div>
          ))}
      </dl>
      {lossHistory.length > 1 ? <LossPlot values={lossHistory} /> : null}
    </>
  );
}

function LossPlot({ values }: { values: number[] }) {
  const width = 300;
  const height = 120;
  const padding = 10;
  const minValue = Math.min(...values);
  const maxValue = Math.max(...values);
  const span = maxValue - minValue || 1;
  const points = values.map((value, index) => {
    const x = padding + (index / Math.max(values.length - 1, 1)) * (width - padding * 2);
    const y = padding + (1 - (value - minValue) / span) * (height - padding * 2);
    return `${x.toFixed(2)},${y.toFixed(2)}`;
  });

  return (
    <div className="lossPlot">
      <div className="lossPlotHeader">
        <span>Loss history</span>
        <span>{values.length} steps</span>
      </div>
      <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Loss history plot">
        <polyline points={points.join(" ")} />
      </svg>
      <div className="lossPlotScale">
        <span>{formatScientific(maxValue)}</span>
        <span>{formatScientific(minValue)}</span>
      </div>
    </div>
  );
}

function AnalysisView({
  scenes,
  selectedScene,
  compareBy,
  analysisShader,
  availableShaders,
  selectedMethod,
  selectedMetric,
  onCompareByChange,
  onAnalysisShaderChange,
  onMethodChange,
  onMetricChange,
  onSelectScene,
}: {
  scenes: SceneEntry[];
  selectedScene: SceneEntry | null;
  compareBy: "material" | "optimization" | "mesh";
  analysisShader: string | null;
  availableShaders: string[];
  selectedMethod: string | null;
  selectedMetric: string | null;
  onCompareByChange: (v: "material" | "optimization" | "mesh") => void;
  onAnalysisShaderChange: (shader: string) => void;
  onMethodChange: (method: string) => void;
  onMetricChange: (metric: string) => void;
  onSelectScene: (sceneId: string) => void;
}) {
  type AnalysisRow = { key: string; label: string; value: number | null; sceneId: string | null; methodKey?: string };

  const [optBaseType, setOptBaseType] = useState<string | null>(null);

  const effectiveShader = analysisShader ?? selectedScene?.shader ?? null;

  const materialScenes = useMemo(() => {
    if (!selectedScene) return [];
    return scenes
      .filter((s) => s.mesh === selectedScene.mesh && s.shader === effectiveShader)
      .sort((a, b) => materialSuffix(a).localeCompare(materialSuffix(b)) || a.id.localeCompare(b.id));
  }, [scenes, selectedScene, effectiveShader]);

  const optimizationScene = useMemo(() => {
    if (!selectedScene) return null;
    return (
      scenes.find(
        (s) => s.mesh === selectedScene.mesh && s.shader === effectiveShader && s.materialId === selectedScene.materialId
      ) ?? selectedScene
    );
  }, [scenes, selectedScene, effectiveShader]);

  const optMethods = useMemo(
    () => (optimizationScene ? Object.keys(optimizationScene.results).sort() : []),
    [optimizationScene]
  );

  const optBaseTypes = useMemo(() => {
    return Array.from(
      new Set(
        optMethods.map((m) => {
          const base = optimizationScene?.results[m]?.baseMethod ?? m;
          if (base.endsWith("_sh")) return "sh";
          if (base.endsWith("_env")) return "env";
          return base;
        })
      )
    ).sort();
  }, [optMethods, optimizationScene]);

  const effectiveOptBaseType = optBaseType && optBaseTypes.includes(optBaseType) ? optBaseType : optBaseTypes[0] ?? null;

  const filteredOptMethods = useMemo(
    () =>
      optMethods.filter((m) => {
        const base = optimizationScene?.results[m]?.baseMethod ?? m;
        if (!effectiveOptBaseType) return true;
        return effectiveOptBaseType === "sh" ? base.endsWith("_sh") : base.endsWith("_env");
      }),
    [optMethods, optimizationScene, effectiveOptBaseType]
  );

  const meshScenes = useMemo(() => {
    if (!selectedScene) return [];
    return scenes
      .filter((s) => s.shader === effectiveShader && s.materialId === selectedScene.materialId)
      .sort((a, b) => a.mesh.localeCompare(b.mesh));
  }, [scenes, selectedScene, effectiveShader]);

  const baseScenes = useMemo(
    () => (compareBy === "material" ? materialScenes : compareBy === "mesh" ? meshScenes : []),
    [compareBy, materialScenes, meshScenes]
  );

  const methodOptions = useMemo(() => {
    if (compareBy === "optimization") return [];
    return Array.from(new Set(baseScenes.flatMap((s) => Object.keys(s.results)))).sort();
  }, [compareBy, baseScenes]);

  const activeMethod = selectedMethod && methodOptions.includes(selectedMethod) ? selectedMethod : methodOptions[0] ?? null;

  const metricOptions = useMemo(() => {
    if (compareBy === "optimization") {
      return Array.from(
        new Set(filteredOptMethods.flatMap((m) => numericMetricKeys(optimizationScene?.results[m])))
      ).sort();
    }
    return Array.from(
      new Set(baseScenes.flatMap((s) => numericMetricKeys(activeMethod ? s.results[activeMethod] : undefined)))
    ).sort();
  }, [compareBy, baseScenes, activeMethod, filteredOptMethods, optimizationScene]);

  const activeMetric = selectedMetric && metricOptions.includes(selectedMetric) ? selectedMetric : metricOptions[0] ?? null;

  const rows = useMemo((): AnalysisRow[] => {
    function safeNum(v: unknown): number | null {
      return typeof v === "number" ? v : null;
    }
    if (compareBy === "material") {
      return materialScenes
        .map((s) => ({
          key: s.id,
          label: prettyName(materialSuffix(s)),
          value: activeMethod && activeMetric ? safeNum(s.results[activeMethod]?.metrics?.[activeMetric]) : null,
          sceneId: s.id,
        }))
        .filter((r) => r.value !== null);
    }
    if (compareBy === "optimization") {
      return filteredOptMethods
        .map((m) => {
          const params = optimizationScene?.results[m]?.optimizedParams ?? [];
          return {
            key: m,
            label: params.length ? params.join(", ") : "All params",
            value: activeMetric ? safeNum(optimizationScene?.results[m]?.metrics?.[activeMetric]) : null,
            sceneId: optimizationScene?.id ?? null,
            methodKey: m,
          };
        })
        .filter((r) => r.value !== null);
    }
    if (compareBy === "mesh") {
      return meshScenes
        .map((s) => ({
          key: s.id,
          label: s.mesh,
          value: activeMethod && activeMetric ? safeNum(s.results[activeMethod]?.metrics?.[activeMetric]) : null,
          sceneId: s.id,
        }))
        .filter((r) => r.value !== null);
    }
    return [];
  }, [compareBy, materialScenes, meshScenes, filteredOptMethods, optimizationScene, activeMethod, activeMetric]);

  const maxValue = Math.max(...rows.map((r) => r.value ?? 0), 0);

  useEffect(() => {
    if (activeMethod && activeMethod !== selectedMethod) {
      onMethodChange(activeMethod);
    }
  }, [activeMethod, onMethodChange, selectedMethod]);

  useEffect(() => {
    if (activeMetric && activeMetric !== selectedMetric) {
      onMetricChange(activeMetric);
    }
  }, [activeMetric, onMetricChange, selectedMetric]);

  if (!selectedScene) {
    return <div className="emptyState">No scene selected.</div>;
  }

  const contextLabel =
    compareBy === "material"
      ? `${selectedScene.mesh} / ${effectiveShader?.toUpperCase()}`
      : compareBy === "optimization"
      ? `${selectedScene.mesh} / ${effectiveShader?.toUpperCase()} / ${selectedScene.materialId}`
      : `${effectiveShader?.toUpperCase()} / ${selectedScene.materialId}`;

  return (
    <section className="analysisPanel">
      <div className="analysisHeader">
        <div>
          <p className="eyebrow">Analysis</p>
          <h3>{contextLabel}</h3>
        </div>
        <div className="analysisControls">
          <div className="segmented">
            {(["material", "optimization", "mesh"] as const).map((mode) => (
              <button key={mode} className={compareBy === mode ? "active" : ""} onClick={() => onCompareByChange(mode)}>
                {mode === "material" ? "Materials" : mode === "optimization" ? "Optimization" : "Meshes"}
              </button>
            ))}
          </div>
          {availableShaders.length > 1 ? (
            <div className="segmented">
              {availableShaders.map((shader) => (
                <button
                  key={shader}
                  className={effectiveShader === shader ? "active" : ""}
                  onClick={() => onAnalysisShaderChange(shader)}
                >
                  {shader.toUpperCase()}
                </button>
              ))}
            </div>
          ) : null}
          {compareBy === "optimization" && optBaseTypes.length > 1 ? (
            <div className="segmented">
              {optBaseTypes.map((type) => (
                <button
                  key={type}
                  className={effectiveOptBaseType === type ? "active" : ""}
                  onClick={() => setOptBaseType(type)}
                >
                  {type === "sh" ? "SH" : type === "env" ? "ENV" : type.toUpperCase()}
                </button>
              ))}
            </div>
          ) : null}
          {compareBy !== "optimization" && methodOptions.length > 0 ? (
            <label>
              Result
              <select value={activeMethod ?? ""} onChange={(event) => onMethodChange(event.target.value)}>
                {methodOptions.map((m) => (
                  <option key={m} value={m}>
                    {resultMethodLabel(baseScenes.find((s) => s.results[m])?.results[m], m)}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          <label>
            Metric
            <select value={activeMetric ?? ""} onChange={(event) => onMetricChange(event.target.value)}>
              {metricOptions.map((m) => (
                <option key={m} value={m}>
                  {metricLabel(m)}
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>

      {rows.length > 0 && activeMetric ? (
        <div className="analysisChart">
          {rows.map(({ key, label, value, sceneId, methodKey }) => (
            <button
              key={key}
              className={`analysisRow ${
                (compareBy === "optimization" ? methodKey === selectedMethod : sceneId === selectedScene.id) ? "active" : ""
              }`}
              onClick={() => {
                if (compareBy === "optimization") {
                  if (methodKey) onMethodChange(methodKey);
                  if (sceneId && sceneId !== selectedScene.id) onSelectScene(sceneId);
                } else if (sceneId) {
                  onSelectScene(sceneId);
                }
              }}
            >
              <span className="analysisMaterial">{label}</span>
              <span className="analysisBarTrack">
                <span className="analysisBar" style={{ width: `${maxValue ? ((value ?? 0) / maxValue) * 100 : 0}%` }} />
              </span>
              <span className="analysisValue">{formatScientific(value)}</span>
            </button>
          ))}
        </div>
      ) : (
        <div className="emptyState">No numeric metrics found for the selected configuration.</div>
      )}
    </section>
  );
}

function NotesView({
  notes,
  scenes,
  dataRoot,
  onNavigate,
  onDelete,
  onToggleStar,
}: {
  notes: Note[];
  scenes: SceneEntry[];
  dataRoot: string | null;
  onNavigate: (note: Note) => void;
  onDelete: (id: string) => void;
  onToggleStar: (id: string) => void;
}) {
  const [filterMesh, setFilterMesh] = useState("");
  const [filterShader, setFilterShader] = useState("");
  const [filterMaterial, setFilterMaterial] = useState("");
  const [filterTransformSet, setFilterTransformSet] = useState("");
  const [filterMethod, setFilterMethod] = useState("");
  const [filterOutput, setFilterOutput] = useState("");
  const [filterStarred, setFilterStarred] = useState(false);

  function methodLabel(note: Note) {
    if (!note.baseMethod) return note.resultMethod?.split("/").slice(1).join("/") ?? "—";
    const family = note.baseMethod.endsWith("_sh") ? "SH" : "ENV";
    return note.optimizedParams.length ? `${family} / ${note.optimizedParams.join(", ")}` : family;
  }

  function lightLabel(note: Note) {
    return note.angleDeg !== null ? `${note.angleDeg}°` : `#${note.lightIndex + 1}`;
  }

  const uniq = <T,>(arr: T[]) => [...new Set(arr)].sort() as T[];
  const meshOptions         = uniq(notes.map((n) => n.mesh));
  const shaderOptions       = uniq(notes.map((n) => n.shader));
  const materialOptions     = uniq(notes.map((n) => n.materialId));
  const transformSetOptions = uniq(notes.map((n) => n.transformSet ?? "all_transforms"));
  const methodOptions       = uniq(notes.map((n) => methodLabel(n)));
  const outputOptions       = uniq(notes.map((n) => n.estimateFilter ?? "All"));

  const filtered = notes.filter((n) =>
    (!filterMesh         || n.mesh === filterMesh) &&
    (!filterShader       || n.shader === filterShader) &&
    (!filterMaterial     || n.materialId === filterMaterial) &&
    (!filterTransformSet || (n.transformSet ?? "all_transforms") === filterTransformSet) &&
    (!filterMethod       || methodLabel(n) === filterMethod) &&
    (!filterOutput       || (n.estimateFilter ?? "All") === filterOutput) &&
    (!filterStarred      || !!n.starred)
  );

  const sorted = [...filtered].sort((a, b) => {
    if (a.starred === b.starred) return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
    return a.starred ? -1 : 1;
  });

  function exportCsv() {
    const headers = ["Starred", "Mesh", "Shader", "Material", "Transforms", "Method", "Output", "Light", "Note", "Date"];
    const rows = sorted.map((n) => [
      n.starred ? "★" : "",
      n.mesh, n.shader, n.materialId,
      n.transformSet ?? "all_transforms",
      methodLabel(n), n.estimateFilter ?? "All",
      lightLabel(n), n.text,
      new Date(n.createdAt).toLocaleDateString(),
    ]);
    const esc = (v: string) => `"${v.replace(/"/g, '""')}"`;
    const csv = [headers, ...rows].map((row) => row.map(esc).join(",")).join("\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    Object.assign(document.createElement("a"), { href: url, download: "notes.csv" }).click();
    URL.revokeObjectURL(url);
  }

  function exportMarkdown() {
    const headers = ["", "Mesh", "Shader", "Material", "Transforms", "Method", "Output", "Light", "Note", "Date"];
    const rows = sorted.map((n) => [
      n.starred ? "★" : "",
      n.mesh, n.shader, n.materialId,
      n.transformSet ?? "all_transforms",
      methodLabel(n), n.estimateFilter ?? "All",
      lightLabel(n), n.text.replace(/\|/g, "\\|"),
      new Date(n.createdAt).toLocaleDateString(),
    ]);
    const toRow = (cells: string[]) => `| ${cells.join(" | ")} |`;
    const sep = headers.map(() => "---");
    void navigator.clipboard.writeText([toRow(headers), toRow(sep), ...rows.map(toRow)].join("\n"));
  }

  function exportMetricsJson() {
    const output = scenes.map((scene) => ({
      scene: scene.id,
      mesh: scene.mesh,
      shader: scene.shader,
      materialId: scene.materialId,
      results: Object.fromEntries(
        Object.entries(scene.results).map(([method, result]) => [method, result.metrics ?? {}])
      ),
    }));
    const url = URL.createObjectURL(new Blob([JSON.stringify(output, null, 2)], { type: "application/json" }));
    Object.assign(document.createElement("a"), { href: url, download: "metrics.json" }).click();
    URL.revokeObjectURL(url);
  }

  if (notes.length === 0) {
    return (
      <div className="emptyState">
        No notes yet. Add notes in the viewer to bookmark interesting configurations.
      </div>
    );
  }

  function FilterSelect({ value, onChange, options }: { value: string; onChange: (v: string) => void; options: string[] }) {
    return (
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">All</option>
        {options.map((o) => <option key={o} value={o}>{o}</option>)}
      </select>
    );
  }

  return (
    <div className="notesPanel">
      <div className="notesToolbar">
        <button
          className={`modeButton${filterStarred ? " active" : ""}`}
          onClick={() => setFilterStarred((v) => !v)}
          title="Show only starred"
        >
          <Star size={15} fill={filterStarred ? "currentColor" : "none"} />
          Starred only
        </button>
        <span className="notesCount">{sorted.length} / {notes.length}</span>
        <div className="notesToolbarSpacer" />
        <button className="modeButton" onClick={exportCsv} title="Download filtered notes as CSV">CSV ↓</button>
        <button className="modeButton" onClick={exportMarkdown} title="Copy filtered notes as Markdown">MD ⎘</button>
        <button className="modeButton" onClick={exportMetricsJson} title="Download all result metrics as JSON">Metrics JSON ↓</button>
        <button className="modeButton" onClick={() => generateReport(scenes, notes, dataRoot)} title="Generate PDF report in new tab">Report ↗</button>
      </div>
      <table className="notesTable">
        <thead>
          <tr>
            <th></th>
            <th>Mesh</th>
            <th>Shader</th>
            <th>Material</th>
            <th>Transforms</th>
            <th>Method</th>
            <th>Output</th>
            <th>Light</th>
            <th>Note</th>
            <th>Date</th>
            <th></th>
          </tr>
          <tr className="notesFilterRow">
            <th></th>
            <th><FilterSelect value={filterMesh}         onChange={setFilterMesh}         options={meshOptions} /></th>
            <th><FilterSelect value={filterShader}       onChange={setFilterShader}       options={shaderOptions} /></th>
            <th><FilterSelect value={filterMaterial}     onChange={setFilterMaterial}     options={materialOptions} /></th>
            <th><FilterSelect value={filterTransformSet} onChange={setFilterTransformSet} options={transformSetOptions} /></th>
            <th><FilterSelect value={filterMethod}       onChange={setFilterMethod}       options={methodOptions} /></th>
            <th><FilterSelect value={filterOutput}       onChange={setFilterOutput}       options={outputOptions} /></th>
            <th></th>
            <th></th>
            <th></th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          {sorted.map((note) => (
            <tr key={note.id} className={`notesRow${note.starred ? " starred" : ""}`} onClick={() => onNavigate(note)}>
              <td className="noteStarCell">
                <button
                  className={`starNoteButton${note.starred ? " starred" : ""}`}
                  title={note.starred ? "Unmark as interesting" : "Mark as interesting"}
                  onClick={(e) => { e.stopPropagation(); onToggleStar(note.id); }}
                >
                  <Star size={13} fill={note.starred ? "currentColor" : "none"} />
                </button>
              </td>
              <td>{note.mesh}</td>
              <td>{note.shader.toUpperCase()}</td>
              <td>{note.materialId}</td>
              <td>{note.transformSet ?? "all_transforms"}</td>
              <td>{methodLabel(note)}</td>
              <td>{note.estimateFilter ?? "All"}</td>
              <td className="noteDate">{lightLabel(note)}</td>
              <td><span className="noteText">{note.text}</span></td>
              <td className="noteDate">{new Date(note.createdAt).toLocaleDateString()}</td>
              <td>
                <button
                  className="deleteNoteButton"
                  title="Delete note"
                  onClick={(e) => { e.stopPropagation(); onDelete(note.id); }}
                >
                  <Trash2 size={13} />
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {sorted.length === 0 ? (
        <div className="notesEmptyFilter">No notes match the current filters.</div>
      ) : null}
    </div>
  );
}

export default function Home() {
  const [study, setStudy] = useState<StudyIndex | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [dataRoot, setDataRoot] = useState<string | null>(null);
  const [folderOpen, setFolderOpen] = useState(false);
  const [folderListing, setFolderListing] = useState<FolderListing | null>(null);
  const [folderLoading, setFolderLoading] = useState(false);
  const [folderError, setFolderError] = useState<string | null>(null);
  const [meshFilter, setMeshFilter] = useState("all");
  const [shaderFilter, setShaderFilter] = useState("all");
  const [materialFilter, setMaterialFilter] = useState("all");
  const [sceneId, setSceneId] = useState<string | null>(null);
  const [lightIndex, setLightIndex] = useState(0);
  const [renderFamily, setRenderFamily] = useState<string | null>(null);
  const [componentType, setComponentType] = useState<string | null>(null);
  const [component, setComponent] = useState<string | null>(null);
  const [resultMethod, setResultMethod] = useState<string | null>(null);
  const [workspaceMode, setWorkspaceMode] = useState<"viewer" | "analysis" | "notes">("viewer");
  const [analysisMetric, setAnalysisMetric] = useState<string | null>(null);
  const [analysisCompareBy, setAnalysisCompareBy] = useState<"material" | "optimization" | "mesh">("material");
  const [analysisShader, setAnalysisShader] = useState<string | null>(null);
  const [transformSet, setTransformSet] = useState<string | null>(null);
  const [estimateFilter, setEstimateFilter] = useState<string | null>(null);
  const [gtShownNames, setGtShownNames] = useState<Set<string>>(new Set());
  const [notes, setNotes] = useState<Note[]>([]);
  const notesLoaded = useRef(false);
  const [noteText, setNoteText] = useState("");
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const pendingNoteConfig = useRef<{ resultMethod: string | null; estimateFilter: string | null; lightIndex: number } | null>(null);

  useEffect(() => {
    setNotes(loadSavedNotes());
    notesLoaded.current = true;
  }, []);

  useEffect(() => {
    if (!notesLoaded.current) return;
    window.localStorage.setItem("syntheticCtNotes", JSON.stringify(notes));
  }, [notes]);

  function addNote() {
    if (!noteText.trim() || !selectedScene || !selectedLight) return;
    const note: Note = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
      createdAt: new Date().toISOString(),
      sceneId: selectedScene.id,
      mesh: selectedScene.mesh,
      shader: selectedScene.shader,
      materialId: selectedScene.materialId,
      transformSet: activeTransformSet,
      resultMethod: activeResultMethod ?? null,
      baseMethod: activeResult?.baseMethod ?? null,
      optimizedParams: activeResult?.optimizedParams ?? [],
      estimateFilter,
      lightIndex,
      angleDeg: selectedLight.angleDeg,
      text: noteText.trim(),
    };
    setNotes((prev) => [...prev, note]);
    setNoteText("");
  }

  function deleteNote(id: string) {
    setNotes((prev) => prev.filter((n) => n.id !== id));
  }

  function updateNoteText(id: string, text: string) {
    const trimmed = text.trim();
    if (trimmed) {
      setNotes((prev) => prev.map((n) => (n.id === id ? { ...n, text: trimmed } : n)));
    } else {
      deleteNote(id);
    }
    setEditingNoteId(null);
  }

  function toggleNoteStarred(id: string) {
    setNotes((prev) => prev.map((n) => n.id === id ? { ...n, starred: !n.starred } : n));
  }

  function changeTransformSet(ts: string) {
    setTransformSet(ts);
    // Preserve base+params within the new transform set
    const currentBase = activeResult?.baseMethod ?? null;
    const currentParams = (activeResult?.optimizedParams ?? []).join(",");
    const next =
      resultMethods.find((m) => {
        if (!m.startsWith(`${ts}/`)) return false;
        const r = selectedScene?.results[m];
        return r?.baseMethod === currentBase && r.optimizedParams.join(",") === currentParams;
      }) ?? resultMethods.find((m) => m.startsWith(`${ts}/`)) ?? null;
    setResultMethod(next);
  }

  function navigateToNote(note: Note) {
    setWorkspaceMode("viewer");
    if (note.transformSet) setTransformSet(note.transformSet);
    if (note.sceneId !== sceneId) {
      pendingNoteConfig.current = {
        resultMethod: note.resultMethod,
        estimateFilter: note.estimateFilter,
        lightIndex: note.lightIndex,
      };
      setSceneId(note.sceneId);
    } else {
      setResultMethod(note.resultMethod);
      setEstimateFilter(note.estimateFilter);
      setLightIndex(note.lightIndex);
    }
  }

  async function loadStudy(rootOverride = dataRoot) {
    setLoading(true);
    setError(null);

    try {
      let response = await fetch(`/api/studies${rootQuery(rootOverride)}`, { cache: "no-store" });
      let payload = (await response.json()) as StudyIndex & { error?: string };

      if (!response.ok && rootOverride) {
        window.localStorage.removeItem("syntheticCtRoot");
        setDataRoot(null);
        response = await fetch("/api/studies", { cache: "no-store" });
        payload = (await response.json()) as StudyIndex & { error?: string };
      }

      if (!response.ok) {
        throw new Error(payload.error ?? "Failed to load studies");
      }

      setStudy(payload);
      setDataRoot(payload.root);
      window.localStorage.setItem("syntheticCtRoot", payload.root);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load studies");
    } finally {
      setLoading(false);
    }
  }

  async function loadFolder(path: string | null) {
    setFolderLoading(true);
    setFolderError(null);

    try {
      const response = await fetch(`/api/folders${path ? `?path=${encodeURIComponent(path)}` : ""}`, { cache: "no-store" });
      const payload = (await response.json()) as FolderListing;

      if (!response.ok) {
        throw new Error(payload.error ?? "Failed to read folders");
      }

      setFolderListing(payload);
    } catch (err) {
      setFolderError(err instanceof Error ? err.message : "Failed to read folders");
    } finally {
      setFolderLoading(false);
    }
  }

  function openFolderBrowser() {
    setFolderOpen(true);
    void loadFolder(dataRoot);
  }

  async function selectFolder(path: string) {
    setDataRoot(path);
    setFolderOpen(false);
    setSceneId(null);
    await loadStudy(path);
  }

  useEffect(() => {
    const savedRoot = window.localStorage.getItem("syntheticCtRoot");
    if (savedRoot) {
      setDataRoot(savedRoot);
    }
    void loadStudy(savedRoot);
  }, []);

  const scenes = study?.scenes ?? [];
  const meshOptions = useMemo(() => Array.from(new Set(scenes.map((scene) => scene.mesh))).sort(), [scenes]);
  const shaderOptions = useMemo(() => Array.from(new Set(scenes.map((scene) => scene.shader))).sort(), [scenes]);
  const materialOptions = useMemo(
    () =>
      Array.from(
        new Set(
          scenes
            .filter((scene) => shaderFilter === "all" || scene.shader === shaderFilter)
            .map((scene) => scene.materialId)
        )
      ).sort(),
    [scenes, shaderFilter]
  );

  const filteredScenes = useMemo(
    () =>
      scenes.filter((scene) => {
        return (
          (meshFilter === "all" || scene.mesh === meshFilter) &&
          (shaderFilter === "all" || scene.shader === shaderFilter) &&
          (materialFilter === "all" || scene.materialId === materialFilter)
        );
      }),
    [materialFilter, meshFilter, scenes, shaderFilter]
  );

  const selectedScene = useMemo(() => {
    return scenes.find((scene) => scene.id === sceneId) ?? filteredScenes[0] ?? scenes[0] ?? null;
  }, [filteredScenes, sceneId, scenes]);

  useEffect(() => {
    const selectedStillVisible = filteredScenes.some((scene) => scene.id === sceneId);
    const nextScene = selectedStillVisible ? null : filteredScenes[0] ?? scenes[0] ?? null;
    if (nextScene) {
      setSceneId(nextScene.id);
    }
  }, [filteredScenes, sceneId, scenes]);

  useEffect(() => {
    if (materialFilter !== "all" && !materialOptions.includes(materialFilter)) {
      setMaterialFilter("all");
    }
  }, [materialFilter, materialOptions]);

  useEffect(() => {
    setLightIndex(0);
    setComponent(null);
    setComponentType(null);
    setRenderFamily(null);
    setResultMethod(null);
    setAnalysisMetric(null);
    setEstimateFilter(null);
    setGtShownNames(new Set());
  }, [selectedScene?.id]);

  // Apply config stored before a cross-scene navigation (runs after the reset effect above)
  useEffect(() => {
    if (pendingNoteConfig.current) {
      const cfg = pendingNoteConfig.current;
      pendingNoteConfig.current = null;
      setResultMethod(cfg.resultMethod);
      setEstimateFilter(cfg.estimateFilter);
      setLightIndex(cfg.lightIndex);
    }
  }, [selectedScene?.id]);

  const selectedLight = selectedScene?.lights[Math.min(lightIndex, Math.max((selectedScene?.lights.length ?? 1) - 1, 0))];
  const renderTypes = useMemo(() => Object.keys(selectedLight?.types ?? {}).sort(), [selectedLight]);
  const renderFamilies = useMemo(() => {
    const families = new Set<string>();
    for (const type of renderTypes) {
      if (type.endsWith("_sh")) {
        families.add(type.slice(0, -3));
      } else if (type.endsWith("_env")) {
        families.add(type.slice(0, -4));
      } else if (type === "sh" || type === "env") {
        families.add("");
      }
    }
    return Array.from(families).sort();
  }, [renderTypes]);
  const activeRenderFamily = renderFamily && renderFamilies.includes(renderFamily)
    ? renderFamily
    : renderFamilies[0] ?? "";
  const shType = activeRenderFamily ? `${activeRenderFamily}_sh` : "sh";
  const envType = activeRenderFamily ? `${activeRenderFamily}_env` : "env";
  const shEntry = selectedLight?.types[shType];
  const envEntry = selectedLight?.types[envType];
  const resultMethods = selectedScene ? Object.keys(selectedScene.results).sort() : [];
  const transformSets: TransformSetEntry[] = study?.transformSets ?? [];
  const allTransformSets = useMemo(
    () => Array.from(new Set(resultMethods.map((m) => m.split("/")[0]))).sort(),
    [resultMethods]
  );
  const activeTransformSet =
    transformSet && allTransformSets.includes(transformSet) ? transformSet : allTransformSets[0] ?? null;
  const activeTransformSetConfig =
    transformSets.find((ts) => ts.id === activeTransformSet)?.config ?? null;
  const filteredResultMethods = useMemo(
    () =>
      activeTransformSet
        ? resultMethods.filter((m) => m.startsWith(`${activeTransformSet}/`))
        : resultMethods,
    [resultMethods, activeTransformSet]
  );
  const preferredResultMethod =
    filteredResultMethods.find((m) => selectedScene?.results[m]?.baseMethod === shType) ??
    filteredResultMethods.find((m) => selectedScene?.results[m]?.baseMethod === activeRenderFamily) ??
    filteredResultMethods.find((m) => selectedScene?.results[m]?.baseMethod?.endsWith("_sh")) ??
    filteredResultMethods[0] ??
    null;
  const activeResultMethod =
    resultMethod && filteredResultMethods.includes(resultMethod) ? resultMethod : preferredResultMethod;
  const activeResult = activeResultMethod && selectedScene ? selectedScene.results[activeResultMethod] : undefined;
  const config = shEntry?.config ?? envEntry?.config;
  const activeComponentType = componentType && selectedLight?.types[componentType] ? componentType : shType;
  const componentEntry = selectedLight?.types[activeComponentType];
  const componentPath =
    component && selectedScene && selectedLight && componentEntry?.components.includes(component)
      ? `dataset/${selectedScene.id}/${activeComponentType}/${selectedLight.id}/${component}`
      : null;
  const groundTruthCards = Object.entries(selectedScene?.groundTruth.assets ?? {});
  const estimateCards = Object.entries(activeResult?.estimates ?? {})
    .filter(([key]) => key.endsWith("_est") || key === "albedo_est")
    .sort(([a], [b]) => a.localeCompare(b));
  const estimateErrorCards = Object.entries(activeResult?.estimates ?? {})
    .filter(([key]) => key.endsWith("_err"))
    .sort(([a], [b]) => a.localeCompare(b));
  const lightMapAngleKey = `${String(selectedLight?.angleDeg ?? 0).padStart(2, "0")}deg`;
  const estimatedLightMapCards = Object.entries(activeResult?.lightMaps ?? {})
    .filter(([key]) => key.endsWith(`_${lightMapAngleKey}`) || key.endsWith("_avg"))
    .sort(([a], [b]) => {
      if (a.endsWith("_avg")) return 1;
      if (b.endsWith("_avg")) return -1;
      return a.localeCompare(b);
    });
  const uniqueBaseMethodNames = Array.from(
    new Set(filteredResultMethods.map((m) => selectedScene?.results[m]?.baseMethod ?? m))
  ).sort();
  const activeBaseMethodName = activeResult?.baseMethod ?? uniqueBaseMethodNames[0] ?? null;
  const { shader: activeShader, lighting: activeLighting } = parseBaseMethod(activeBaseMethodName ?? "");
  const uniqueShaders = Array.from(new Set(uniqueBaseMethodNames.map((b) => parseBaseMethod(b).shader))).sort();
  const uniqueLightingTypes = Array.from(
    new Set(uniqueBaseMethodNames.map((b) => parseBaseMethod(b).lighting).filter((l): l is "sh" | "env" => l !== null))
  ).sort();
  const methodsForActiveBase = filteredResultMethods.filter(
    (m) => (selectedScene?.results[m]?.baseMethod ?? m) === activeBaseMethodName
  );
  const optimizationOptions = methodsForActiveBase.map((m) => {
    const params = selectedScene?.results[m]?.optimizedParams ?? [];
    return { method: m, label: params.length ? params.join(", ") : "All params" };
  });
  const outputNames = Array.from(
    new Set(
      Object.keys(activeResult?.estimates ?? {})
        .filter((k) => k.endsWith("_est") || k.endsWith("_err"))
        .map((k) => k.replace(/_(?:est|err)$/, ""))
    )
  ).sort();
  const visibleEstimateCards = estimateFilter && estimateFilter !== "lightmaps" && estimateFilter !== "recon"
    ? estimateCards.filter(([key]) => key.startsWith(`${estimateFilter}_`))
    : estimateCards;
  const visibleEstimateErrorCards = estimateFilter && estimateFilter !== "lightmaps" && estimateFilter !== "recon"
    ? estimateErrorCards.filter(([key]) => key.startsWith(`${estimateFilter}_`))
    : estimateErrorCards;
  const showLightmaps = !estimateFilter || estimateFilter === "lightmaps";
  const showEstimates = !estimateFilter || (estimateFilter !== "lightmaps" && estimateFilter !== "recon");
  const showRecon = !estimateFilter || estimateFilter === "recon";
  const reconPath = activeResult?.reconstructions[`recon_${String(selectedLight?.angleDeg ?? 0).padStart(2, "0")}deg`] ?? null;
  const reconGtPath = activeBaseMethodName ? (selectedLight?.types[activeBaseMethodName]?.renderPath ?? null) : null;
  const reconShowGt = gtShownNames.has("recon");
  const sceneNotes = notes
    .filter((n) => n.sceneId === selectedScene?.id && n.resultMethod === activeResultMethod)
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

  useEffect(() => {
    if (activeResultMethod && !resultMethods.includes(activeResultMethod)) {
      setResultMethod(resultMethods[0] ?? null);
    }
  }, [activeResultMethod, resultMethods]);

  useEffect(() => {
    function shouldIgnoreHotkey(target: EventTarget | null) {
      return target instanceof HTMLElement && Boolean(target.closest("input, select, textarea, button"));
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (shouldIgnoreHotkey(event.target) || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
        return;
      }

      if (event.key.toLowerCase() === "c" || event.key.toLowerCase() === "p") {
        const nextShader = event.key.toLowerCase() === "c" ? "ct" : "phong";
        const currentMaterial = selectedScene ? materialSuffix(selectedScene) : null;
        const nextScene = scenes.find((scene) => {
          const sameMesh = selectedScene ? scene.mesh === selectedScene.mesh : true;
          const sameMaterial = currentMaterial ? materialSuffix(scene) === currentMaterial : true;
          const matchesMeshFilter = meshFilter === "all" || scene.mesh === meshFilter;
          return scene.shader === nextShader && sameMesh && sameMaterial && matchesMeshFilter;
        }) ?? scenes.find((scene) => {
          const sameMesh = selectedScene ? scene.mesh === selectedScene.mesh : true;
          const matchesMeshFilter = meshFilter === "all" || scene.mesh === meshFilter;
          return scene.shader === nextShader && sameMesh && matchesMeshFilter;
        }) ?? scenes.find((scene) => scene.shader === nextShader);

        if (nextScene) {
          event.preventDefault();
          setShaderFilter(nextShader);
          setMaterialFilter("all");
          setSceneId(nextScene.id);
        }
        return;
      }

      if (event.key.toLowerCase() === "l") {
        if (uniqueLightingTypes.length <= 1) return;
        event.preventDefault();
        const currentIdx = activeLighting ? uniqueLightingTypes.indexOf(activeLighting) : -1;
        const nextLighting = uniqueLightingTypes[(currentIdx + 1) % uniqueLightingTypes.length];
        const newBase = `${activeShader}_${nextLighting}`;
        const currentParams = (activeResult?.optimizedParams ?? []).join(",");
        const matching =
          filteredResultMethods.find((m) => {
            const r = selectedScene?.results[m];
            return r?.baseMethod === newBase && r.optimizedParams.join(",") === currentParams;
          }) ?? filteredResultMethods.find((m) => selectedScene?.results[m]?.baseMethod === newBase);
        if (matching) setResultMethod(matching);
        return;
      }

      if (event.key.toLowerCase() === "t") {
        if (allTransformSets.length <= 1) return;
        event.preventDefault();
        const currentIdx = activeTransformSet ? allTransformSets.indexOf(activeTransformSet) : -1;
        const nextTs = allTransformSets[(currentIdx + 1) % allTransformSets.length];
        setTransformSet(nextTs);
        const currentBase = activeResult?.baseMethod ?? null;
        const currentParams = (activeResult?.optimizedParams ?? []).join(",");
        const next =
          resultMethods.find((m) => {
            if (!m.startsWith(`${nextTs}/`)) return false;
            const r = selectedScene?.results[m];
            return r?.baseMethod === currentBase && r.optimizedParams.join(",") === currentParams;
          }) ?? resultMethods.find((m) => m.startsWith(`${nextTs}/`)) ?? null;
        setResultMethod(next);
        return;
      }

      if (event.key === "ArrowLeft") {
        event.preventDefault();
        setLightIndex((value) => Math.max(value - 1, 0));
        return;
      }

      if (event.key === "ArrowRight") {
        event.preventDefault();
        setLightIndex((value) => Math.min(value + 1, Math.max((selectedScene?.lights.length ?? 1) - 1, 0)));
        return;
      }

      if (event.key === "PageDown" || event.key === "PageUp") {
        if (!selectedScene) return;
        event.preventDefault();
        const currentTs = resultMethod?.split("/")[0] ?? null;
        const allMethods = Object.keys(selectedScene.results)
          .filter((m) => !currentTs || m.startsWith(`${currentTs}/`))
          .sort();
        const currentActive = resultMethod && allMethods.includes(resultMethod) ? resultMethod : allMethods[0] ?? null;
        const currentBase = currentActive ? (selectedScene.results[currentActive]?.baseMethod ?? currentActive) : null;
        const baseOptions = allMethods.filter((m) => (selectedScene.results[m]?.baseMethod ?? m) === currentBase);
        const currentIndex = currentActive ? baseOptions.indexOf(currentActive) : -1;
        if (currentIndex < 0 || baseOptions.length <= 1) return;
        const next = event.key === "PageDown"
          ? Math.min(currentIndex + 1, baseOptions.length - 1)
          : Math.max(currentIndex - 1, 0);
        if (next !== currentIndex) setResultMethod(baseOptions[next]);
        return;
      }

      if (!selectedScene || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) {
        return;
      }

      const materialScenes = scenes
        .filter((scene) => {
          const sameMesh = scene.mesh === selectedScene.mesh;
          const sameShader = scene.shader === selectedScene.shader;
          const matchesMeshFilter = meshFilter === "all" || scene.mesh === meshFilter;
          const matchesShaderFilter = shaderFilter === "all" || scene.shader === shaderFilter;
          return sameMesh && sameShader && matchesMeshFilter && matchesShaderFilter;
        })
        .sort((a, b) => a.materialId.localeCompare(b.materialId) || a.id.localeCompare(b.id));

      const currentIndex = materialScenes.findIndex((scene) => scene.id === selectedScene.id);
      if (currentIndex < 0 || materialScenes.length <= 1) {
        return;
      }

      event.preventDefault();
      const direction = event.key === "ArrowDown" ? 1 : -1;
      const nextIndex = Math.min(Math.max(currentIndex + direction, 0), materialScenes.length - 1);
      setMaterialFilter("all");
      setSceneId(materialScenes[nextIndex].id);
    }

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [meshFilter, resultMethod, scenes, selectedScene, shaderFilter, activeShader, activeLighting, uniqueLightingTypes, allTransformSets, activeTransformSet, activeResult, filteredResultMethods, resultMethods]);

  return (
    <main className="shell">
      <aside className="sidebar">
        <div className="brandBlock">
          <div className="brandIcon">
            <Grid3X3 size={18} />
          </div>
          <div>
            <h1>Decomposition Viewer</h1>
            <p>{scenes.length} scenes indexed</p>
          </div>
        </div>

        <section className="dataPanel">
          <label>
            Data folder
            <input value={dataRoot ?? ""} readOnly title={dataRoot ?? ""} />
          </label>
          <div className="dataActions">
            <button className="modeButton" onClick={openFolderBrowser}>
              <FolderOpen size={16} />
              Browse
            </button>
          </div>
        </section>

        <section className="filterPanel">
          <div className="panelTitle">
            <SlidersHorizontal size={16} />
            <span>Filters</span>
          </div>
          <label>
            Mesh
            <select value={meshFilter} onChange={(event) => setMeshFilter(event.target.value)}>
              <option value="all">All meshes</option>
              {meshOptions.map((mesh) => (
                <option key={mesh} value={mesh}>
                  {mesh}
                </option>
              ))}
            </select>
          </label>
          <label>
            Shader
            <select value={shaderFilter} onChange={(event) => setShaderFilter(event.target.value)}>
              <option value="all">All shaders</option>
              {shaderOptions.map((shader) => (
                <option key={shader} value={shader}>
                  {shader.toUpperCase()}
                </option>
              ))}
            </select>
          </label>
          <label>
            Material
            <select value={materialFilter} onChange={(event) => setMaterialFilter(event.target.value)}>
              <option value="all">All materials</option>
              {materialOptions.map((material) => (
                <option key={material} value={material}>
                  {prettyName(material)}
                </option>
              ))}
            </select>
          </label>
        </section>

        <div className="sceneList" aria-label="Scenes">
          {filteredScenes.map((scene) => (
            <button
              key={scene.id}
              className={`sceneButton ${scene.id === selectedScene?.id ? "active" : ""}`}
              onClick={() => setSceneId(scene.id)}
            >
              <SceneThumb scene={scene} selected={scene.id === selectedScene?.id} root={dataRoot} />
            </button>
          ))}
        </div>
      </aside>

      <section className="workspace">
        <header className="topbar">
          <div>
            <p className="eyebrow">Study export</p>
            <h2>{selectedScene ? selectedScene.id : "No scene selected"}</h2>
          </div>
          <button className="iconButton" title="Refresh dataset index" onClick={() => void loadStudy()}>
            <RefreshCw size={17} />
          </button>
        </header>

        <section className="modeSwitch">
          <button className={workspaceMode === "viewer" ? "active" : ""} onClick={() => setWorkspaceMode("viewer")}>
            <Images size={16} />
            Viewer
          </button>
          <button className={workspaceMode === "analysis" ? "active" : ""} onClick={() => setWorkspaceMode("analysis")}>
            <BarChart3 size={16} />
            Analysis
          </button>
          <button className={workspaceMode === "notes" ? "active" : ""} onClick={() => setWorkspaceMode("notes")}>
            <MessageSquare size={16} />
            Notes
            {notes.length > 0 ? <span className="notesBadge">{notes.length}</span> : null}
          </button>
        </section>

        {loading ? <div className="emptyState">Loading synthetic_ct...</div> : null}
        {error ? <div className="emptyState errorState">{error}</div> : null}

        {workspaceMode === "notes" ? (
          <NotesView notes={notes} scenes={scenes} dataRoot={dataRoot} onNavigate={navigateToNote} onDelete={deleteNote} onToggleStar={toggleNoteStarred} />
        ) : null}

        {workspaceMode === "analysis" && !loading && !error ? (
          <AnalysisView
            scenes={scenes}
            selectedScene={selectedScene}
            compareBy={analysisCompareBy}
            analysisShader={analysisShader}
            availableShaders={shaderOptions}
            selectedMethod={activeResultMethod}
            selectedMetric={analysisMetric}
            onCompareByChange={setAnalysisCompareBy}
            onAnalysisShaderChange={setAnalysisShader}
            onMethodChange={setResultMethod}
            onMetricChange={setAnalysisMetric}
            onSelectScene={setSceneId}
          />
        ) : null}

        {workspaceMode === "viewer" && selectedScene && selectedLight ? (
          <>
            <section className="controlBand twoColumnControls">
              <div className="lightStepper">
                <button
                  className="iconButton"
                  title="Previous light"
                  onClick={() => setLightIndex((value) => Math.max(value - 1, 0))}
                  disabled={lightIndex <= 0}
                >
                  <ChevronLeft size={18} />
                </button>
                <div className="angleReadout">
                  <span>{selectedLight.angleDeg ?? lightIndex} deg</span>
                  <small>
                    Light {lightIndex + 1} of {selectedScene.lights.length}
                  </small>
                </div>
                <button
                  className="iconButton"
                  title="Next light"
                  onClick={() => setLightIndex((value) => Math.min(value + 1, selectedScene.lights.length - 1))}
                  disabled={lightIndex >= selectedScene.lights.length - 1}
                >
                  <ChevronRight size={18} />
                </button>
              </div>

              <div className="angleStrip">
                {selectedScene.lights.map((light, index) => (
                  <button
                    key={light.id}
                    className={index === lightIndex ? "active" : ""}
                    onClick={() => setLightIndex(index)}
                  >
                    {light.angleDeg ?? light.id}
                  </button>
                ))}
              </div>
            </section>

            {renderFamilies.length > 1 ? (
              <section className="resultsHeader compactHeader">
                <div>
                  <h3>Render Shader</h3>
                  <p className="mutedText">Showing paired SH and ENV renders.</p>
                </div>
                <div className="segmented">
                  {renderFamilies.map((family) => (
                    <button
                      key={family || "default"}
                      className={activeRenderFamily === family ? "active" : ""}
                      onClick={() => {
                        setRenderFamily(family);
                        setComponentType(null);
                      }}
                    >
                      {(family || "render").toUpperCase()}
                    </button>
                  ))}
                </div>
              </section>
            ) : null}

            <section className="viewerGrid two">
              <RenderCard title={`${shType.toUpperCase()} render`} entry={shEntry} root={dataRoot} />
              <RenderCard title={`${envType.toUpperCase()} render`} entry={envEntry} root={dataRoot} />
            </section>

            <section className={`viewerGrid ${groundTruthCards.length > 2 ? "four" : "two"}`}>
              {groundTruthCards.map(([name, path]) => (
                <RenderCard key={name} title={`GT ${prettyName(name)}`} path={path} root={dataRoot} />
              ))}
              {groundTruthCards.length === 0 ? <RenderCard title="GT" root={dataRoot} /> : null}
            </section>

            <section className="detailsGrid">
              <div className="detailsColumn">
                <div className="detailPanel">
                  <h3>Material</h3>
                  <dl>
                    <div>
                      <dt>Albedo</dt>
                      <dd>{vectorLabel(selectedScene.material?.albedo)}</dd>
                    </div>
                    <div>
                      <dt>{selectedScene.shader === "phong" ? "Ks" : "Metallic"}</dt>
                      <dd>{formatNumber(selectedScene.material?.metallic ?? selectedScene.material?.ks)}</dd>
                    </div>
                    <div>
                      <dt>{selectedScene.shader === "phong" ? "Shininess" : "Roughness"}</dt>
                      <dd>{formatNumber(selectedScene.material?.roughness ?? selectedScene.material?.shininess)}</dd>
                    </div>
                  </dl>
                </div>

                <div className="detailPanel">
                  <h3>Light</h3>
                  <dl>
                    <div>
                      <dt>Direction</dt>
                      <dd>{vectorLabel(config?.light?.direction)}</dd>
                    </div>
                    <div>
                      <dt>Color</dt>
                      <dd>{vectorLabel(config?.light?.color)}</dd>
                    </div>
                    <div>
                      <dt>Intensity</dt>
                      <dd>{formatNumber(config?.light?.intensity)}</dd>
                    </div>
                  </dl>
                </div>
              </div>

              <div className="detailPanel">
                <h3>Transforms <span className="transformSetBadge">{activeTransformSet ?? "—"}</span></h3>
                {activeTransformSetConfig ? (
                  <dl>
                    {Object.entries(activeTransformSetConfig).map(([param, fn]) => (
                      <div key={param}>
                        <dt>{prettyName(param)}</dt>
                        <dd>{fn}</dd>
                      </div>
                    ))}
                  </dl>
                ) : <p className="mutedText">No configuration.</p>}
              </div>

              <div className="detailPanel">
                <h3>Metrics</h3>
                <MetricsTable result={activeResult} />
              </div>
            </section>

            <section className="detailPanel componentsPanel">
              <div className="componentHeader">
                <h3>Components</h3>
                <div className="segmented">
                  {renderTypes.map((type) => (
                    <button
                      key={type}
                      className={activeComponentType === type ? "active" : ""}
                      onClick={() => setComponentType(type)}
                      disabled={!selectedLight.types[type]}
                    >
                      {type.toUpperCase()}
                    </button>
                  ))}
                </div>
              </div>
              <div className="componentList">
                {(componentEntry?.components ?? []).map((name) => (
                  <button
                    key={name}
                    className={component === name ? "active" : ""}
                    onClick={() => setComponent((current) => (current === name ? null : name))}
                  >
                    {name.replace("components/", "").replace(".png", "")}
                  </button>
                ))}
                {(componentEntry?.components.length ?? 0) === 0 ? <p className="mutedText">No components found.</p> : null}
              </div>
              {componentPath ? (
                <div className="componentPreview">
                  <RenderCard title="Selected component" path={componentPath} root={dataRoot} />
                </div>
              ) : null}
            </section>

            <section className="resultsHeader">
              <div>
                <h3>Estimations</h3>
                <p className="mutedText">
                  {resultMethods.length > 0 ? `${filteredResultMethods.length} method(s)` : "No result folder for this scene."}
                </p>
              </div>
              {filteredResultMethods.length > 0 ? (
                <div className="estimationsControls">
                  {allTransformSets.length > 0 ? (
                    <div className="segmented">
                      {allTransformSets.map((ts) => (
                        <button key={ts} className={activeTransformSet === ts ? "active" : ""} onClick={() => changeTransformSet(ts)}>
                          {ts}
                        </button>
                      ))}
                    </div>
                  ) : null}
                  {uniqueShaders.length > 1 ? (
                    <div className="segmented">
                      {uniqueShaders.map((shader) => (
                        <button
                          key={shader}
                          className={activeShader === shader ? "active" : ""}
                          onClick={() => {
                            const newBase = `${shader}_${activeLighting ?? "sh"}`;
                            const currentParams = (activeResult?.optimizedParams ?? []).join(",");
                            const matching =
                              filteredResultMethods.find((m) => {
                                const r = selectedScene.results[m];
                                return r?.baseMethod === newBase && r.optimizedParams.join(",") === currentParams;
                              }) ?? filteredResultMethods.find((m) => selectedScene.results[m]?.baseMethod === newBase);
                            setResultMethod(matching ?? null);
                          }}
                        >
                          {shader.toUpperCase()}
                        </button>
                      ))}
                    </div>
                  ) : null}
                  {uniqueLightingTypes.length > 0 ? (
                    <div className="segmented">
                      {uniqueLightingTypes.map((lighting) => (
                        <button
                          key={lighting}
                          className={activeLighting === lighting ? "active" : ""}
                          onClick={() => {
                            const newBase = `${activeShader}_${lighting}`;
                            const currentParams = (activeResult?.optimizedParams ?? []).join(",");
                            const matching =
                              filteredResultMethods.find((m) => {
                                const r = selectedScene.results[m];
                                return r?.baseMethod === newBase && r.optimizedParams.join(",") === currentParams;
                              }) ?? filteredResultMethods.find((m) => selectedScene.results[m]?.baseMethod === newBase);
                            setResultMethod(matching ?? null);
                          }}
                        >
                          {lighting.toUpperCase()}
                        </button>
                      ))}
                    </div>
                  ) : null}
                  <select value={activeResultMethod ?? ""} onChange={(e) => setResultMethod(e.target.value)}>
                    {optimizationOptions.map(({ method, label }) => (
                      <option key={method} value={method}>
                        {label}
                      </option>
                    ))}
                  </select>
                  <select value={estimateFilter ?? ""} onChange={(e) => setEstimateFilter(e.target.value || null)}>
                    <option value="">All outputs</option>
                    {outputNames.map((name) => (
                      <option key={name} value={name}>
                        {prettyName(name)}
                      </option>
                    ))}
                    <option value="lightmaps">Lightmaps</option>
                    <option value="recon">Reconstruction</option>
                  </select>
                </div>
              ) : null}
            </section>

            <div className="noteInputRow">
              <input
                type="text"
                className="noteInput"
                placeholder="Add a note for this configuration…"
                value={noteText}
                onChange={(e) => setNoteText(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") { addNote(); e.preventDefault(); } }}
              />
              <button className="modeButton" onClick={addNote} disabled={!noteText.trim()}>
                <MessageSquare size={15} />
                Add note
              </button>
            </div>

            {sceneNotes.length > 0 ? (
              <div className="sceneNotesList">
                {sceneNotes.map((note) => {
                  const isEditing = editingNoteId === note.id;
                  return (
                    <div key={note.id} className={`sceneNote active${note.starred ? " starred" : ""}`}>
                      {isEditing ? (
                        <input
                          className="sceneNoteEditInput"
                          autoFocus
                          defaultValue={note.text}
                          onBlur={(e) => updateNoteText(note.id, e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") updateNoteText(note.id, (e.target as HTMLInputElement).value);
                            if (e.key === "Escape") setEditingNoteId(null);
                          }}
                        />
                      ) : (
                        <span
                          className="sceneNoteText"
                          onClick={() => setEditingNoteId(note.id)}
                          title="Click to edit"
                        >
                          {note.text}
                        </span>
                      )}
                      <button
                        className={`starNoteButton${note.starred ? " starred" : ""}`}
                        title={note.starred ? "Unmark as interesting" : "Mark as interesting"}
                        onClick={() => toggleNoteStarred(note.id)}
                      >
                        <Star size={12} fill={note.starred ? "currentColor" : "none"} />
                      </button>
                      <button className="deleteNoteButton" onClick={() => deleteNote(note.id)} title="Delete note">
                        <Trash2 size={12} />
                      </button>
                    </div>
                  );
                })}
              </div>
            ) : null}

            {showLightmaps ? (
              <>
                <section className="resultsHeader compactHeader">
                  <div>
                    <h3>Lightmaps</h3>
                    <p className="mutedText">Ground truth and active optimization output for the selected light.</p>
                  </div>
                </section>

                <section className="viewerGrid four">
                  <RenderCard title={`${shType.toUpperCase()} GT lightmap`} path={shEntry?.lightMapPath} root={dataRoot} />
                  <RenderCard title={`${envType.toUpperCase()} GT lightmap`} path={envEntry?.lightMapPath} root={dataRoot} />
                  {estimatedLightMapCards.map(([name, path]) => (
                    <RenderCard key={name} title={`${prettyName(name)} est`} path={path} root={dataRoot} />
                  ))}
                  {estimatedLightMapCards.length === 0 ? <RenderCard title="Estimated lightmap" root={dataRoot} /> : null}
                </section>
              </>
            ) : null}

            {showEstimates ? (
              <section className="viewerGrid four">
                {visibleEstimateCards.map(([name, estPath]) => {
                  const baseName = name.replace(/_est$/, "");
                  const gtPath = selectedScene.groundTruth.assets[baseName] ?? null;
                  const showGt = gtShownNames.has(baseName);
                  return (
                    <RenderCard
                      key={name}
                      title={showGt ? `${prettyName(baseName)} GT` : prettyName(name)}
                      path={showGt && gtPath ? gtPath : estPath}
                      root={dataRoot}
                      captionMetrics={getCardMetrics(baseName, activeResult?.metrics)}
                      captionAction={
                        gtPath ? (
                          <button
                            className={`cardToggle${showGt ? " active" : ""}`}
                            title={showGt ? "Show estimate" : "Show ground truth"}
                            onClick={() =>
                              setGtShownNames((prev) => {
                                const next = new Set(prev);
                                next.has(baseName) ? next.delete(baseName) : next.add(baseName);
                                return next;
                              })
                            }
                          >
                            GT
                          </button>
                        ) : undefined
                      }
                    />
                  );
                })}
                {visibleEstimateErrorCards.map(([name, path]) => (
                  <RenderCard key={name} title={prettyName(name)} path={path} root={dataRoot} />
                ))}
                {visibleEstimateCards.length + visibleEstimateErrorCards.length === 0 ? <RenderCard title="Estimates" root={dataRoot} /> : null}
              </section>
            ) : null}

            {showRecon ? (
              <section className="viewerGrid single">
                <RenderCard
                  title={reconShowGt ? "Reconstruction GT" : "Reconstruction"}
                  path={reconShowGt && reconGtPath ? reconGtPath : reconPath}
                  root={dataRoot}
                  captionMetrics={getCardMetrics("recon", activeResult?.metrics)}
                  captionAction={
                    reconGtPath ? (
                      <button
                        className={`cardToggle${reconShowGt ? " active" : ""}`}
                        title={reconShowGt ? "Show reconstruction" : "Show ground truth"}
                        onClick={() =>
                          setGtShownNames((prev) => {
                            const next = new Set(prev);
                            next.has("recon") ? next.delete("recon") : next.add("recon");
                            return next;
                          })
                        }
                      >
                        GT
                      </button>
                    ) : undefined
                  }
                />
              </section>
            ) : null}
          </>
        ) : null}
      </section>

      {folderOpen ? (
        <div className="modalBackdrop" role="dialog" aria-modal="true" aria-label="Select synthetic_ct folder">
          <div className="folderDialog">
            <div className="folderDialogHeader">
              <div>
                <h3>Select synthetic_ct folder</h3>
                <p className="mutedText">{folderListing?.path ?? "Computer"}</p>
              </div>
              <button className="iconButton" title="Close folder picker" onClick={() => setFolderOpen(false)}>
                <X size={17} />
              </button>
            </div>

            <div className="folderToolbar">
              <button
                className="modeButton"
                disabled={!folderListing?.parent || folderLoading}
                onClick={() => void loadFolder(folderListing?.parent ?? null)}
              >
                <ChevronLeft size={16} />
                Up
              </button>
              <button
                className="modeButton"
                disabled={!folderListing?.path || !folderListing.isSyntheticCt || folderLoading}
                onClick={() => folderListing?.path && void selectFolder(folderListing.path)}
              >
                Select this folder
              </button>
            </div>

            {folderLoading ? <div className="emptyState">Loading folders...</div> : null}
            {folderError ? <div className="emptyState errorState">{folderError}</div> : null}

            <div className="folderList">
              {(folderListing?.directories ?? []).map((folder) => (
                <button key={folder.path} className="folderRow" onClick={() => void loadFolder(folder.path)}>
                  <FolderOpen size={16} />
                  <span>{folder.name}</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      ) : null}
    </main>
  );
}
