/**
 * Bundle size budget gate (AJA-5583, parent AJA-1313).
 * Adapted from the metafrappe/frontend gate (AJA-1570, scripts/size-budget.mjs). Same rules:
 * - Initial load, the largest single chunk and the total are measured separately.
 * - Sizes are gzip level 9. JS, CSS and HTML are measured separately.
 * - A shared file is counted once. When a limit is exceeded the gate fails.
 * - The limits live in scripts/size-budget.json. Only the system architect raises them.
 * This repository has no capability engine and no wide-screen chunk, so those rows are not here.
 * The real network transfer is not measured here: scripts/initial-load.mjs measures it.
 * Unit: bytes. In reports 1 KB = 1,000 bytes.
 *
 * Usage: node scripts/size-budget.mjs [--out dist] [--limits scripts/size-budget.json]
 * Exit codes: 0 within the limits, 1 a limit is exceeded, 2 the build or budget file is unreadable.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

export const BYTES_PER_KB = 1000;
export const LIMIT_RULE = 'Sınırı yalnız sistem mimarı yükseltir.';

/** Every limit the gate checks. A missing limit is a violation, so a typo cannot switch a check off. */
export const LIMIT_KEYS = [
  'initialJsGzipBytes',
  'initialCssGzipBytes',
  'initialAllGzipBytes',
  'singleJsGzipBytes',
  'singleCssGzipBytes',
  'totalJsGzipBytes',
  'totalCssGzipBytes',
  'totalHtmlGzipBytes',
  'totalAllGzipBytes',
];

/** @param {number} bytes */
export function kb(bytes) {
  return `${(bytes / BYTES_PER_KB).toFixed(1)} KB`;
}

/**
 * Reads the budget file and checks its shape.
 * @param {string} path
 * @returns {{ rule: string; date: string; limits: Record<string, number> }}
 */
export function readBudgetFile(path) {
  const budget = JSON.parse(readFileSync(path, 'utf8'));
  if (budget.rule !== LIMIT_RULE) throw new Error(`${path}: "rule" alanı "${LIMIT_RULE}" olmalı.`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(budget.date)))
    throw new Error(`${path}: "date" alanı YYYY-AA-GG biçiminde olmalı.`);
  if (typeof budget.limits !== 'object' || budget.limits === null)
    throw new Error(`${path}: "limits" alanı yok.`);
  return budget;
}

/**
 * Raw and gzip (level 9) size of every file in the build folder. `.vite/` (the manifest) is skipped:
 * the browser never downloads it.
 * @param {string} outDir
 * @returns {Record<string, { rawBytes: number; gzipBytes: number }>}
 */
export function readBuildSizes(outDir) {
  /** @type {Record<string, { rawBytes: number; gzipBytes: number }>} */
  const sizes = {};
  for (const entry of readdirSync(outDir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const name = relative(outDir, join(entry.parentPath, entry.name)).split(sep).join('/');
    if (name.startsWith('.vite/')) continue;
    const data = readFileSync(join(outDir, name));
    sizes[name] = { rawBytes: data.length, gzipBytes: gzipSync(data, { level: 9 }).length };
  }
  return sizes;
}

/**
 * Files the given chunks load before any lazy `import()`: the chunks, static imports (recursive),
 * their CSS and assets. Each file is collected once.
 * @param {Record<string, { file?: string; isEntry?: boolean; imports?: string[]; css?: string[]; assets?: string[] }>} manifest
 * @param {string[]} keys
 */
function staticFiles(manifest, keys) {
  const queue = [...keys];
  const seen = new Set();
  /** @type {Set<string>} */
  const files = new Set();
  while (queue.length > 0) {
    const key = /** @type {string} */ (queue.shift());
    if (seen.has(key)) continue;
    seen.add(key);
    const chunk = manifest[key];
    if (!chunk) continue;
    if (chunk.file) files.add(chunk.file);
    for (const file of [...(chunk.css ?? []), ...(chunk.assets ?? [])]) files.add(file);
    queue.push(...(chunk.imports ?? []));
  }
  return files;
}

/**
 * @param {Iterable<string>} files
 * @param {Record<string, { rawBytes: number; gzipBytes: number }>} sizes
 * @param {(file: string) => boolean} match
 */
function sum(files, sizes, match) {
  let rawBytes = 0;
  let gzipBytes = 0;
  for (const file of new Set(files)) {
    const size = sizes[file];
    if (!size || !match(file)) continue;
    rawBytes += size.rawBytes;
    gzipBytes += size.gzipBytes;
  }
  return { rawBytes, gzipBytes };
}

/**
 * @param {Record<string, { rawBytes: number; gzipBytes: number }>} sizes
 * @param {string} extension
 */
function largest(sizes, extension) {
  let best = { file: '', rawBytes: 0, gzipBytes: 0 };
  for (const [file, size] of Object.entries(sizes)) {
    if (file.endsWith(extension) && size.gzipBytes > best.gzipBytes) best = { file, ...size };
  }
  return best;
}

const isJs = (/** @type {string} */ f) => f.endsWith('.js');
const isCss = (/** @type {string} */ f) => f.endsWith('.css');
const isHtml = (/** @type {string} */ f) => f.endsWith('.html');
const any = () => true;

/**
 * Build metrics from the Vite manifest and file sizes. Shared files are counted once.
 * The initial load includes `index.html`. Fonts listed by the entry CSS are counted in full here;
 * the browser downloads only the subsets it needs.
 * @param {Record<string, { file?: string; isEntry?: boolean; imports?: string[]; css?: string[]; assets?: string[] }>} manifest
 * @param {Record<string, { rawBytes: number; gzipBytes: number }>} sizes
 */
export function computeBuildMetrics(manifest, sizes) {
  const entries = Object.keys(manifest).filter((key) => manifest[key]?.isEntry === true);
  const files = [...staticFiles(manifest, entries)];
  if (sizes['index.html']) files.unshift('index.html');
  const all = Object.keys(sizes);
  return {
    initial: {
      files,
      js: sum(files, sizes, isJs),
      css: sum(files, sizes, isCss),
      all: sum(files, sizes, any),
    },
    single: { js: largest(sizes, '.js'), css: largest(sizes, '.css') },
    total: {
      js: sum(all, sizes, isJs),
      css: sum(all, sizes, isCss),
      html: sum(all, sizes, isHtml),
      all: sum(all, sizes, any),
    },
  };
}

/**
 * Compares the metrics with the limits.
 * @param {ReturnType<typeof computeBuildMetrics>} metrics
 * @param {Record<string, number>} limits
 */
export function evaluateBudget(metrics, limits) {
  const checks = [
    ['initialJsGzipBytes', 'İlk açılış JS (gzip)', metrics.initial.js.gzipBytes],
    ['initialCssGzipBytes', 'İlk açılış CSS (gzip)', metrics.initial.css.gzipBytes],
    ['initialAllGzipBytes', 'İlk açılış tüm dosyalar (gzip)', metrics.initial.all.gzipBytes],
    [
      'singleJsGzipBytes',
      `En büyük JS parçası, ${metrics.single.js.file || '-'} (gzip)`,
      metrics.single.js.gzipBytes,
    ],
    [
      'singleCssGzipBytes',
      `En büyük CSS parçası, ${metrics.single.css.file || '-'} (gzip)`,
      metrics.single.css.gzipBytes,
    ],
    ['totalJsGzipBytes', 'Toplam JS (gzip)', metrics.total.js.gzipBytes],
    ['totalCssGzipBytes', 'Toplam CSS (gzip)', metrics.total.css.gzipBytes],
    ['totalHtmlGzipBytes', 'Toplam HTML (gzip)', metrics.total.html.gzipBytes],
    ['totalAllGzipBytes', 'Toplam tüm dosyalar (gzip)', metrics.total.all.gzipBytes],
  ].map(([id, label, actual]) => {
    const limit = limits[/** @type {string} */ (id)];
    const known = Number.isInteger(limit) && /** @type {number} */ (limit) > 0;
    return {
      id: /** @type {string} */ (id),
      label: /** @type {string} */ (label),
      actualBytes: /** @type {number} */ (actual),
      limitBytes: known ? /** @type {number} */ (limit) : null,
      ok: known && /** @type {number} */ (actual) <= /** @type {number} */ (limit),
    };
  });
  const violations = checks
    .filter((check) => !check.ok)
    .map((check) =>
      check.limitBytes === null
        ? `${check.id}: sınır dosyada yok (${check.label})`
        : `${check.id}: ${check.label} ${kb(check.actualBytes)}, sınır ${kb(check.limitBytes)}`,
    );
  return { ok: violations.length === 0, checks, violations };
}

/**
 * Report lines: measured value, limit and remaining room for each check.
 * @param {ReturnType<typeof evaluateBudget>} result
 */
export function formatBudgetReport(result) {
  const lines = ['== Boyut sınırı (1 KB = 1.000 bayt) =='];
  for (const check of result.checks) {
    const limit = check.limitBytes === null ? 'yok' : kb(check.limitBytes);
    const room = check.limitBytes === null ? '-' : kb(check.limitBytes - check.actualBytes);
    lines.push(
      `${check.ok ? 'geçti ' : 'AŞILDI'}  ${check.label}: ${kb(check.actualBytes)}, sınır ${limit}, kalan pay ${room}`,
    );
  }
  lines.push(
    result.ok
      ? 'Sınır içinde.'
      : `Sınır aşıldı:\n- ${result.violations.join('\n- ')}\n${LIMIT_RULE} Önce kodu küçültün.`,
  );
  return lines.join('\n');
}

/** @param {string[]} argv */
function main(argv) {
  /** @param {string} name @param {string} fallback */
  const option = (name, fallback) => {
    const index = argv.indexOf(`--${name}`);
    return index >= 0 && argv[index + 1] ? argv[index + 1] : fallback;
  };
  const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
  const outDir = resolve(root, option('out', 'dist'));
  const limitsPath = resolve(root, option('limits', 'scripts/size-budget.json'));

  const manifestPath = join(outDir, '.vite', 'manifest.json');
  if (!existsSync(manifestPath)) {
    console.error(`Derleme listesi yok: ${manifestPath}. Önce "npm run build" çalıştırın.`);
    return 2;
  }
  let budget;
  try {
    budget = readBudgetFile(limitsPath);
  } catch (error) {
    console.error(`Sınır dosyası okunamadı: ${/** @type {Error} */ (error).message}`);
    return 2;
  }
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const result = evaluateBudget(
    computeBuildMetrics(manifest, readBuildSizes(outDir)),
    budget.limits,
  );
  console.log(formatBudgetReport(result));
  return result.ok ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
