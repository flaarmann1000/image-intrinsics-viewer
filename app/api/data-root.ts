import { readdir, stat } from "node:fs/promises";
import path from "node:path";

export async function exists(filePath: string) {
  try {
    await stat(filePath);
    return true;
  } catch {
    return false;
  }
}

async function hasDataset(root: string) {
  return exists(path.join(root, "dataset"));
}

async function siblingSyntheticCtRoots() {
  const parent = path.dirname(process.cwd());

  try {
    const entries = await readdir(parent, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => path.join(parent, entry.name, "synthetic_ct"));
  } catch {
    return [];
  }
}

export async function resolveDataRoot(requestedRoot: string | null | undefined) {
  if (requestedRoot) {
    return path.resolve(requestedRoot);
  }

  const candidates = [
    process.env.SYNTHETIC_CT_ROOT,
    path.resolve(process.cwd(), "synthetic_ct"),
    path.resolve(process.cwd(), "..", "synthetic_ct"),
    ...(await siblingSyntheticCtRoots())
  ].filter((candidate): candidate is string => Boolean(candidate));

  for (const candidate of candidates) {
    const root = path.resolve(candidate);
    if (await hasDataset(root)) {
      return root;
    }
  }

  return path.resolve(process.cwd(), "synthetic_ct");
}
