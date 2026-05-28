import { NextResponse } from "next/server";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { exists, resolveDataRoot } from "../data-root";
import type { LightEntry, LightTypeEntry, RenderConfig, ResultEntry, SceneEntry } from "../../types";

async function listDirs(dirPath: string) {
  if (!(await exists(dirPath))) {
    return [];
  }

  return (await readdir(dirPath, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .sort((a, b) => a.name.localeCompare(b.name));
}

async function listPngs(dirPath: string) {
  if (!(await exists(dirPath))) {
    return [];
  }

  return (await readdir(dirPath, { withFileTypes: true }))
    .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith(".png"))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));
}

async function readJson<T>(filePath: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(filePath, "utf8")) as T;
  } catch {
    return null;
  }
}

async function getRoots(request: Request) {
  const requestedRoot = new URL(request.url).searchParams.get("root");
  const dataRoot = await resolveDataRoot(requestedRoot);

  return {
    dataRoot,
    datasetRoot: path.join(dataRoot, "dataset"),
    resultsRoot: path.join(dataRoot, "results")
  };
}

function toAssetPath(dataRoot: string, absPath: string) {
  return path.relative(dataRoot, absPath).split(path.sep).join("/");
}

async function optionalAsset(dataRoot: string, absPath: string) {
  return (await exists(absPath)) ? toAssetPath(dataRoot, absPath) : null;
}

function parseSceneId(sceneId: string) {
  const [mesh, maybeShader, ...materialParts] = sceneId.split("_");
  const shader = maybeShader === "phong" ? "phong" : "ct";

  return {
    mesh: mesh || sceneId,
    shader,
    materialId: shader === "phong"
      ? materialParts.join("_") || "default"
      : [maybeShader, ...materialParts].filter(Boolean).join("_") || "default"
  };
}

function parseAngle(lightId: string, config: RenderConfig | null) {
  if (typeof config?.light?.angle_deg === "number") {
    return config.light.angle_deg;
  }

  const match = lightId.match(/light_(\d+)deg/i);
  return match ? Number(match[1]) : null;
}

function parseResultMethod(method: string) {
  const [baseMethod, params] = method.split("_op=");

  return {
    baseMethod,
    optimizedParams: params ? params.split(",").filter(Boolean) : []
  };
}

function isLightMapName(name: string) {
  return /^(sh_)?env_map(_\d+deg|_avg)?\.png$/i.test(name);
}

async function scanLightType(dataRoot: string, sceneDir: string, type: string, lightId: string): Promise<LightTypeEntry | null> {
  const typeDir = path.join(sceneDir, type, lightId);

  if (!(await exists(typeDir))) {
    return null;
  }

  const renderFile = path.join(typeDir, "render.png");
  const lightMapFile = path.join(typeDir, type.endsWith("_env") || type === "env" ? "env_map.png" : "sh_env_map.png");
  const configFile = path.join(typeDir, "config.json");
  const componentsDir = path.join(typeDir, "components");
  const config = await readJson<RenderConfig>(configFile);
  const components = (await listPngs(componentsDir)).map((name) => `components/${name}`);

  return {
    type,
    renderPath: await optionalAsset(dataRoot, renderFile),
    lightMapPath: await optionalAsset(dataRoot, lightMapFile),
    configPath: await optionalAsset(dataRoot, configFile),
    components,
    config
  };
}

async function scanResults(dataRoot: string, resultsRoot: string, sceneId: string): Promise<Record<string, ResultEntry>> {
  const sceneResultsDir = path.join(resultsRoot, sceneId);
  const methodDirs = await listDirs(sceneResultsDir);
  const results: Record<string, ResultEntry> = {};

  for (const methodDirEntry of methodDirs) {
    const method = methodDirEntry.name;
    const methodDir = path.join(sceneResultsDir, method);
    const metricsFile = path.join(methodDir, "metrics.json");
    const materialFile = path.join(methodDir, "material_est.json");
    const reconDir = path.join(methodDir, "reconstructions");
    const parsedMethod = parseResultMethod(method);
    const estimates: Record<string, string> = {};
    const lightMaps: Record<string, string> = {};
    const reconstructions: Record<string, string> = {};
    const reconstructionErrors: Record<string, string> = {};

    for (const name of await listPngs(methodDir)) {
      const key = name.replace(/\.png$/i, "");
      const target = isLightMapName(name) ? lightMaps : estimates;
      target[key] = toAssetPath(dataRoot, path.join(methodDir, name));
    }

    for (const name of await listPngs(reconDir)) {
      const key = name.replace(/\.png$/i, "");
      const target = name.startsWith("recon_err_") ? reconstructionErrors : reconstructions;
      target[key] = toAssetPath(dataRoot, path.join(reconDir, name));
    }

    results[method] = {
      method,
      baseMethod: parsedMethod.baseMethod,
      optimizedParams: parsedMethod.optimizedParams,
      metricsPath: await optionalAsset(dataRoot, metricsFile),
      materialPath: await optionalAsset(dataRoot, materialFile),
      metrics: await readJson<Record<string, unknown>>(metricsFile),
      material: await readJson<Record<string, unknown>>(materialFile),
      estimates,
      lightMaps,
      reconstructions,
      reconstructionErrors
    };
  }

  return results;
}

async function scanScene(dataRoot: string, resultsRoot: string, sceneDir: string, sceneId: string): Promise<SceneEntry> {
  const parsed = parseSceneId(sceneId);
  const renderTypeDirs = (await listDirs(sceneDir))
    .map((entry) => entry.name)
    .filter((name) => name !== "gt");

  const typeLightDirs = await Promise.all(
    renderTypeDirs.map(async (type) => ({
      type,
      lights: await listDirs(path.join(sceneDir, type))
    }))
  );

  const lightIds = Array.from(
    new Set(typeLightDirs.flatMap(({ lights }) => lights.map((entry) => entry.name)))
  ).sort((a, b) => a.localeCompare(b));

  const lights: LightEntry[] = [];
  let material = null;

  for (const lightId of lightIds) {
    const types: Record<string, LightTypeEntry> = {};
    let angleDeg: number | null = null;

    for (const type of renderTypeDirs) {
      const lightType = await scanLightType(dataRoot, sceneDir, type, lightId);
      if (!lightType) {
        continue;
      }

      types[type] = lightType;
      angleDeg ??= parseAngle(lightId, lightType.config);
      material ??= lightType.config?.material ?? null;
    }

    lights.push({ id: lightId, angleDeg, types });
  }

  const gtDir = path.join(sceneDir, "gt");
  const gtAssets: Record<string, string> = {};
  for (const name of await listPngs(gtDir)) {
    gtAssets[name.replace(/\.png$/i, "")] = toAssetPath(dataRoot, path.join(gtDir, name));
  }

  return {
    id: sceneId,
    mesh: parsed.mesh,
    shader: parsed.shader,
    materialId: parsed.materialId,
    material,
    groundTruth: {
      assets: gtAssets,
      albedoPath: await optionalAsset(dataRoot, path.join(gtDir, "albedo.png")),
      metallicPath: await optionalAsset(dataRoot, path.join(gtDir, "metallic.png")),
      normalsPath: await optionalAsset(dataRoot, path.join(gtDir, "normals.png")),
      roughnessPath: await optionalAsset(dataRoot, path.join(gtDir, "roughness.png"))
    },
    results: await scanResults(dataRoot, resultsRoot, sceneId),
    lights
  };
}

export async function GET(request: Request) {
  const { dataRoot, datasetRoot, resultsRoot } = await getRoots(request);

  if (!(await exists(datasetRoot))) {
    return NextResponse.json(
      {
        root: dataRoot,
        datasetRoot,
        generatedAt: new Date().toISOString(),
        scenes: [],
        error: "The selected folder does not contain a dataset directory"
      },
      { status: 404 }
    );
  }

  const sceneDirs = await listDirs(datasetRoot);
  const scenes = await Promise.all(
    sceneDirs.map((entry) => scanScene(dataRoot, resultsRoot, path.join(datasetRoot, entry.name), entry.name))
  );

  return NextResponse.json({
    root: dataRoot,
    datasetRoot,
    resultsRoot,
    generatedAt: new Date().toISOString(),
    scenes
  });
}
