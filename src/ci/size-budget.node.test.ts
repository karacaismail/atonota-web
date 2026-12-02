// @vitest-environment node
// Tests for the bundle size budget gate (AJA-5583, parent AJA-1313).
//
// The approach is the same as the metafrappe/frontend gate (AJA-1570):
// - Initial load, the largest single chunk and the total are measured separately.
// - Sizes are gzip (level 9). JS, CSS and HTML are measured separately.
// - A shared chunk is counted once.
// - When a limit is exceeded the gate fails (exit code 1).
// The limits live in one file: scripts/size-budget.json.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';

import { afterEach, describe, expect, it } from 'vitest';

import {
  LIMIT_KEYS,
  computeBuildMetrics,
  evaluateBudget,
  formatBudgetReport,
  readBudgetFile,
  readBuildSizes,
} from '../../scripts/size-budget.mjs';

const ROOT = resolve(import.meta.dirname, '..', '..');
const SCRIPT = join(ROOT, 'scripts', 'size-budget.mjs');
const BUDGET_FILE = join(ROOT, 'scripts', 'size-budget.json');

const manifest = {
  'index.html': {
    file: 'assets/index.js',
    isEntry: true,
    imports: ['_react.js', '_shared.js'],
    dynamicImports: ['src/pages/Report.tsx'],
    css: ['assets/index.css'],
    assets: ['assets/outfit.woff2'],
  },
  '_react.js': { file: 'assets/react.js' },
  '_shared.js': { file: 'assets/shared.js', imports: ['_react.js'] },
  'src/pages/Report.tsx': {
    file: 'assets/report.js',
    isDynamicEntry: true,
    imports: ['_shared.js'],
    css: ['assets/report.css'],
  },
};

const sizes = {
  'index.html': { rawBytes: 900, gzipBytes: 400 },
  'assets/index.js': { rawBytes: 10_000, gzipBytes: 4_000 },
  'assets/index.css': { rawBytes: 3_000, gzipBytes: 1_000 },
  'assets/react.js': { rawBytes: 140_000, gzipBytes: 45_000 },
  'assets/shared.js': { rawBytes: 20_000, gzipBytes: 7_000 },
  'assets/report.js': { rawBytes: 60_000, gzipBytes: 20_000 },
  'assets/report.css': { rawBytes: 5_000, gzipBytes: 1_500 },
  'assets/outfit.woff2': { rawBytes: 30_000, gzipBytes: 30_000 },
};

/** Limits high enough for the fixture above. */
const roomyLimits = Object.fromEntries(LIMIT_KEYS.map((key) => [key, 1_000_000]));

describe('computeBuildMetrics', () => {
  it('measures initial load, single chunk and total separately, raw and gzip', () => {
    const metrics = computeBuildMetrics(manifest, sizes);

    // Initial load: HTML + entry + static imports. react.js is imported twice but counted once.
    // The lazy report page is not part of the initial load.
    expect(metrics.initial.js).toEqual({ rawBytes: 170_000, gzipBytes: 56_000 });
    expect(metrics.initial.css).toEqual({ rawBytes: 3_000, gzipBytes: 1_000 });
    expect(metrics.initial.all.gzipBytes).toBe(400 + 56_000 + 1_000 + 30_000);
    expect(metrics.initial.files).not.toContain('assets/report.js');

    expect(metrics.single.js).toEqual({
      file: 'assets/react.js',
      rawBytes: 140_000,
      gzipBytes: 45_000,
    });
    expect(metrics.single.css.file).toBe('assets/report.css');

    expect(metrics.total.js.gzipBytes).toBe(4_000 + 45_000 + 7_000 + 20_000);
    expect(metrics.total.css.gzipBytes).toBe(2_500);
    expect(metrics.total.html.gzipBytes).toBe(400);
  });
});

describe('evaluateBudget', () => {
  it('passes when every value is within its limit', () => {
    const result = evaluateBudget(computeBuildMetrics(manifest, sizes), roomyLimits);
    expect(result.ok).toBe(true);
    expect(result.violations).toEqual([]);
    expect(result.checks.map((check) => check.id)).toEqual(LIMIT_KEYS);
  });

  it('fails and names the limit when a value is over it', () => {
    const result = evaluateBudget(computeBuildMetrics(manifest, sizes), {
      ...roomyLimits,
      singleJsGzipBytes: 44_999,
    });
    expect(result.ok).toBe(false);
    expect(result.violations).toHaveLength(1);
    expect(result.violations[0]).toContain('singleJsGzipBytes');
    expect(formatBudgetReport(result)).toContain('AŞILDI');
  });

  it('treats a missing limit as a violation, so a typo cannot switch a check off', () => {
    const { totalHtmlGzipBytes: _removed, ...limits } = roomyLimits;
    const result = evaluateBudget(computeBuildMetrics(manifest, sizes), limits);
    expect(result.ok).toBe(false);
    expect(result.violations[0]).toContain('totalHtmlGzipBytes: sınır dosyada yok');
  });
});

describe('budget file', () => {
  it('holds every limit in one file with the rule text', () => {
    const budget = readBudgetFile(BUDGET_FILE);
    for (const key of LIMIT_KEYS) {
      const limit = budget.limits[key] ?? 0;
      expect(Number.isInteger(limit) && limit > 0, key).toBe(true);
    }
    expect(Object.keys(budget.limits).sort()).toEqual([...LIMIT_KEYS].sort());
  });
});

describe('gate script (exit code)', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  /** A small fake build: dist/ with a manifest, and a budget file next to it. */
  function fakeBuild(limits: Record<string, number>) {
    const dir = mkdtempSync(join(tmpdir(), 'size-budget-'));
    dirs.push(dir);
    const out = join(dir, 'dist');
    const files: Record<string, string> = {
      'index.html': '<!doctype html><script type="module" src="/assets/index.js"></script>',
      'assets/index.js': 'console.log("giriş");'.repeat(200),
      'assets/index.css': 'body{margin:0}'.repeat(50),
      '.vite/manifest.json': JSON.stringify({
        'index.html': { file: 'assets/index.js', isEntry: true, css: ['assets/index.css'] },
      }),
    };
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(dirname(join(out, name)), { recursive: true });
      writeFileSync(join(out, name), text);
    }
    const budget = JSON.parse(readFileSync(BUDGET_FILE, 'utf8'));
    const limitsPath = join(dir, 'size-budget.json');
    writeFileSync(limitsPath, JSON.stringify({ ...budget, limits }));
    return { out, limitsPath };
  }

  function run(out: string, limitsPath: string) {
    return spawnSync(process.execPath, [SCRIPT, '--out', out, '--limits', limitsPath], {
      cwd: ROOT,
      encoding: 'utf8',
    });
  }

  it('exits with code 1 when a low limit is exceeded', () => {
    const { out, limitsPath } = fakeBuild({ ...roomyLimits, initialJsGzipBytes: 1 });
    const result = run(out, limitsPath);
    expect(result.status).toBe(1);
    expect(result.stdout + result.stderr).toContain('initialJsGzipBytes');
  });

  it('exits with code 0 when the build is within the limits', () => {
    const { out, limitsPath } = fakeBuild(roomyLimits);
    const result = run(out, limitsPath);
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Sınır içinde.');
  });

  it('exits with code 2 when there is no build manifest', () => {
    const { out, limitsPath } = fakeBuild(roomyLimits);
    rmSync(join(out, '.vite'), { recursive: true });
    expect(run(out, limitsPath).status).toBe(2);
  });

  it('measures gzip level 9 and skips the .vite folder', () => {
    const { out } = fakeBuild(roomyLimits);
    const measured = readBuildSizes(out);
    expect(Object.keys(measured).some((name) => name.startsWith('.vite/'))).toBe(false);
    const html = readFileSync(join(out, 'index.html'));
    expect(measured['index.html']).toEqual({
      rawBytes: html.length,
      gzipBytes: gzipSync(html, { level: 9 }).length,
    });
  });
});
