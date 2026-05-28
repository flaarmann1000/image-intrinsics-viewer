import { NextResponse } from "next/server";
import { readdir, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

async function exists(filePath: string) {
  try {
    await stat(filePath);
    return true;
  } catch {
    return false;
  }
}

async function listWindowsDrives() {
  const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("");
  const roots = await Promise.all(
    letters.map(async (letter) => {
      const drive = `${letter}:\\`;
      return (await exists(drive)) ? drive : null;
    })
  );

  return roots.filter((drive): drive is string => Boolean(drive));
}

async function listDirs(dirPath: string) {
  return (await readdir(dirPath, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));
}

export async function GET(request: Request) {
  const requestedPath = new URL(request.url).searchParams.get("path");

  if (!requestedPath) {
    const roots = os.platform() === "win32" ? await listWindowsDrives() : [path.parse(process.cwd()).root || "/"];
    return NextResponse.json({
      path: null,
      parent: null,
      directories: roots.map((root) => ({ name: root, path: root })),
      isSyntheticCt: false
    });
  }

  const currentPath = path.resolve(requestedPath);

  try {
    const currentStat = await stat(currentPath);
    if (!currentStat.isDirectory()) {
      return NextResponse.json({ error: "Path is not a directory" }, { status: 400 });
    }

    const root = path.parse(currentPath).root;
    const parent = currentPath === root ? null : path.dirname(currentPath);
    const directoryNames = await listDirs(currentPath);

    return NextResponse.json({
      path: currentPath,
      parent,
      directories: directoryNames.map((name) => ({ name, path: path.join(currentPath, name) })),
      isSyntheticCt: await exists(path.join(currentPath, "dataset"))
    });
  } catch {
    return NextResponse.json({ error: "Folder not found or cannot be read" }, { status: 404 });
  }
}
