import AdmZip from "adm-zip";
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { exists } from "../data-root";

export const runtime = "nodejs";

const UPLOAD_ROOT = path.resolve(process.cwd(), ".viewer_uploads");

function safeEntryPath(entryName: string) {
  const normalized = entryName.replaceAll("\\", "/");

  if (
    normalized.startsWith("/") ||
    normalized.includes(":") ||
    normalized.split("/").some((part) => part === "..")
  ) {
    return null;
  }

  return normalized;
}

async function findDatasetRoot(extractRoot: string) {
  if (await exists(path.join(extractRoot, "dataset"))) {
    return extractRoot;
  }

  const directSyntheticCt = path.join(extractRoot, "synthetic_ct");
  if (await exists(path.join(directSyntheticCt, "dataset"))) {
    return directSyntheticCt;
  }

  const entries = await readdir(extractRoot, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory()) {
      continue;
    }

    const candidate = path.join(extractRoot, entry.name);
    if (await exists(path.join(candidate, "dataset"))) {
      return candidate;
    }
  }

  return null;
}

export async function POST(request: Request) {
  const formData = await request.formData();
  const file = formData.get("file");

  if (!(file instanceof File)) {
    return Response.json({ error: "Upload a .zip file" }, { status: 400 });
  }

  if (!file.name.toLowerCase().endsWith(".zip")) {
    return Response.json({ error: "Only .zip files are supported" }, { status: 400 });
  }

  const uploadId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const extractRoot = path.join(UPLOAD_ROOT, uploadId);

  try {
    await mkdir(extractRoot, { recursive: true });
    const zip = new AdmZip(Buffer.from(await file.arrayBuffer()));

    for (const entry of zip.getEntries()) {
      const safePath = safeEntryPath(entry.entryName);
      if (!safePath || entry.isDirectory) {
        continue;
      }

      const target = path.resolve(extractRoot, safePath);
      const relative = path.relative(extractRoot, target);

      if (relative.startsWith("..") || path.isAbsolute(relative)) {
        continue;
      }

      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, entry.getData());
    }

    const dataRoot = await findDatasetRoot(extractRoot);
    if (!dataRoot) {
      await rm(extractRoot, { recursive: true, force: true });
      return Response.json(
        { error: "The zip must contain a synthetic_ct folder or a dataset directory" },
        { status: 400 }
      );
    }

    return Response.json({ root: dataRoot });
  } catch (err) {
    await rm(extractRoot, { recursive: true, force: true });
    return Response.json(
      { error: err instanceof Error ? err.message : "Failed to extract zip" },
      { status: 500 }
    );
  }
}
