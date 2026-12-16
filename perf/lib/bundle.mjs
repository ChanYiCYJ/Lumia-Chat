// 首屏 bundle 基线：用与 npm run build 完全相同的 vite.config.ts 构建，
// 通过 generateBundle 钩子拿到每个 chunk 内各模块的渲染字节数（仅测量，不改产物）。
import { readFile, readdir, stat } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { gzipSync, brotliCompressSync, constants as zlibConstants } from "node:zlib";
import { build } from "vite";

const INITIAL_HTML = "index.html";
const BROTLI_PARAM_QUALITY = zlibConstants.BROTLI_PARAM_QUALITY;

function normalizeModuleId(id, root) {
  const posixId = id.replaceAll("\\", "/");
  const absRoot = (root.replaceAll("\\", "/").endsWith("/") ? root.replaceAll("\\", "/") : root.replaceAll("\\", "/") + "/");
  if (posixId.startsWith(absRoot)) {
    const rel = posixId.slice(absRoot.length);
    if (rel.startsWith("node_modules/")) {
      const parts = rel.split("/");
      const pkg = parts[1]?.startsWith("@") ? `${parts[1]}/${parts[2]}` : parts[1];
      return `node_modules/${pkg}`;
    }
    return rel;
  }
  if (id.startsWith("\0")) return "[virtual] " + id.slice(1, 80);
  return id;
}

export async function buildBundle({ root, distDir, skipBuild = false, log = console.log }) {
  let moduleReport = [];
  const distInfo = await stat(distDir).catch(() => null);
  const needBuild = !skipBuild || !distInfo;

  if (needBuild) {
    log("[bundle] vite build (with module report)…");
    const started = Date.now();
    await build({
      root,
      configFile: join(root, "vite.config.ts"),
      logLevel: "warn",
      build: { outDir: distDir, emptyOutDir: true },
      plugins: [
        {
          name: "lumia-perf-module-report",
          generateBundle(_options, bundle) {
            moduleReport = Object.values(bundle)
              .filter((item) => item.type === "chunk")
              .map((chunk) => ({
                file: chunk.fileName,
                codeLen: chunk.code.length,
                modules: Object.entries(chunk.modules || {}).map(([id, info]) => ({
                  id,
                  name: normalizeModuleId(id, root),
                  len: info.renderedLength ?? info.code?.length ?? 0,
                })),
              }));
          },
        },
      ],
    });
    log(`[bundle] build done in ${Date.now() - started}ms`);
  }

  const htmlPath = join(distDir, INITIAL_HTML);
  const html = await readFile(htmlPath, "utf8");
  const scriptSrcs = [...html.matchAll(/<script[^>]+src="([^"]+)"/g)].map((m) => m[1]);
  const preloads = [...html.matchAll(/<link[^>]+rel="modulepreload"[^>]+href="([^"]+)"/g)].map((m) => m[1]);
  const styles = [...html.matchAll(/<link[^>]+rel="stylesheet"[^>]+href="([^"]+)"/g)].map((m) => m[1]);
  const initialPaths = [...new Set([...scriptSrcs, ...preloads, ...styles])].map((p) => p.replace(/^\//, ""));

  async function measure(relPath) {
    const buf = await readFile(join(distDir, relPath));
    return {
      file: relPath,
      rawBytes: buf.length,
      gzipBytes: gzipSync(buf, { level: 9 }).length,
      brotliBytes: brotliCompressSync(buf, { params: { [BROTLI_PARAM_QUALITY]: 9 } }).length,
    };
  }

  const initialFiles = [];
  for (const rel of initialPaths) {
    try {
      initialFiles.push(await measure(rel));
    } catch {
      /* 引用的资源不存在则跳过 */
    }
  }

  const assetsDir = join(distDir, "assets");
  const entries = await readdir(assetsDir, { withFileTypes: true }).catch(() => []);
  const allChunks = [];
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    if (!/\.(js|css)$/.test(entry.name)) continue;
    const rel = `assets/${entry.name}`;
    const item = await measure(rel);
    allChunks.push(item);
  }
  allChunks.sort((a, b) => b.rawBytes - a.rawBytes);

  const initialJs = initialFiles.filter((f) => f.file.endsWith(".js"));
  const initialCss = initialFiles.filter((f) => f.file.endsWith(".css"));
  const initialJsFiles = new Set(initialJs.map((f) => f.file));

  const moduleTotals = new Map();
  for (const chunk of moduleReport) {
    if (!initialJsFiles.has(chunk.file)) continue;
    for (const mod of chunk.modules) {
      const key = mod.name;
      moduleTotals.set(key, (moduleTotals.get(key) || 0) + mod.len);
    }
  }
  const topInitialModules = [...moduleTotals.entries()]
    .map(([name, bytes]) => ({ name, bytes }))
    .sort((a, b) => b.bytes - a.bytes)
    .slice(0, 20);

  const sum = (list, key) => list.reduce((acc, item) => acc + item[key], 0);

  return {
    critical: {
      files: initialFiles,
      js: {
        rawBytes: sum(initialJs, "rawBytes"),
        gzipBytes: sum(initialJs, "gzipBytes"),
        brotliBytes: sum(initialJs, "brotliBytes"),
      },
      css: {
        rawBytes: sum(initialCss, "rawBytes"),
        gzipBytes: sum(initialCss, "gzipBytes"),
        brotliBytes: sum(initialCss, "brotliBytes"),
      },
      total: {
        rawBytes: sum(initialFiles, "rawBytes"),
        gzipBytes: sum(initialFiles, "gzipBytes"),
        brotliBytes: sum(initialFiles, "brotliBytes"),
      },
    },
    topInitialModules,
    chunks: allChunks.slice(0, 15).map((c) => ({
      file: c.file,
      rawBytes: c.rawBytes,
      gzipBytes: c.gzipBytes,
      initial: initialPaths.includes(c.file),
    })),
    chunkCount: allChunks.length,
    allJsRawBytes: sum(allChunks.filter((c) => c.file.endsWith(".js")), "rawBytes"),
    buildCommand: "node perf/run.mjs --only bundle",
    distDir: relative(root, distDir).split(sep).join("/"),
    note: "critical = index.html 直接引用/预加载的 JS+CSS；不含按需 chunk、字体与图片。",
  };
}
