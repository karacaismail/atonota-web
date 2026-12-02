// @vitest-environment node
// Test for the fixed wait gate (AJA-4775).
//
// A test must wait for a condition, not for a fixed time. The gate reads test files with the
// `typescript` parser. Text inside quotes and comments is not a call.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { findFixedWaits, isTestFile } from '../../scripts/fixed-wait-gate.mjs';

const ROOT = join(import.meta.dirname, '..', '..');
const SCRIPT = join(ROOT, 'scripts', 'fixed-wait-gate.mjs');

function run(root: string) {
  return spawnSync(process.execPath, [SCRIPT, root], { encoding: 'utf8' });
}

describe('sabit bekleme kapısı: test dosyası tanıma', () => {
  it('birim testini, tarayıcı testini ve test klasörlerini test dosyası sayar', () => {
    expect(isTestFile('src/shell/Shell.test.tsx')).toBe(true);
    expect(isTestFile('src/ci/x.node.test.ts')).toBe(true);
    expect(isTestFile('src/shell/e2e/shell.spec.ts')).toBe(true);
    expect(isTestFile('src/shell/e2e/helpers.ts')).toBe(true);
    expect(isTestFile('tests/setup/playwright-fixtures.ts')).toBe(true);
    expect(isTestFile('src/testing/gilt/playwright.ts')).toBe(true);
  });

  it('uygulama kodunu ve betikleri test dosyası saymaz', () => {
    expect(isTestFile('src/ai/agent/runAgent.ts')).toBe(false);
    expect(isTestFile('src/mocks/handlers.ts')).toBe(false);
    expect(isTestFile('scripts/initial-load.mjs')).toBe(false);
  });
});

describe('sabit bekleme kapısı: beklemeyi bulma', () => {
  it('waitForTimeout çağrısını yakalar', () => {
    const hits = findFixedWaits('await page.waitForTimeout(400);\n', 'a.spec.ts');
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ line: 1, call: 'waitForTimeout' });
  });

  it('süreli setTimeout ve setInterval çağrısını yakalar', () => {
    const text = [
      'await new Promise((resolve) => setTimeout(resolve, 30));',
      'await new Promise((resolve) => globalThis.setTimeout(resolve, 1_300));',
      'setInterval(tick, DELAY);',
      'setTimeout(done);',
    ].join('\n');
    expect(findFixedWaits(text, 'a.test.ts').map((hit) => hit.line)).toEqual([1, 2, 3, 4]);
  });

  it('süresi açıkça 0 yazılan setTimeout çağrısına izin verir', () => {
    // A zero delay only yields to the task queue. It is not a fixed time wait.
    expect(findFixedWaits('await new Promise((r) => setTimeout(r, 0));', 'a.test.ts')).toEqual([]);
  });

  it('tırnak ve yorum içindeki metni çağrı saymaz', () => {
    const text = [
      "const sample = 'await page.waitForTimeout(400)';",
      '// setTimeout(fn, 300)',
      '/* page.waitForTimeout(1) */',
      'const html = `setTimeout(fn, 5)`;',
    ].join('\n');
    expect(findFixedWaits(text, 'a.test.ts')).toEqual([]);
  });

  it('test süre sınırını ve sahte saati bekleme saymaz', () => {
    const text = [
      'test.setTimeout(90_000);',
      'await page.clock.runFor(400);',
      'await vi.advanceTimersByTimeAsync(1_000);',
      'await expect(row).toBeVisible({ timeout: 15_000 });',
    ].join('\n');
    expect(findFixedWaits(text, 'a.spec.ts')).toEqual([]);
  });

  it('TSX dosyasını da okur', () => {
    const text = 'const view = <p>setTimeout(fn, 9)</p>;\nsetTimeout(fn, 9);\n';
    expect(findFixedWaits(text, 'a.test.tsx').map((hit) => hit.line)).toEqual([2]);
  });
});

describe('sabit bekleme kapısı: komut', () => {
  let dir = '';

  function write(file: string, text: string) {
    const path = join(dir, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  }

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'fixed-wait-gate-'));
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('test dosyasına sabit bekleme eklenince 1 koduyla çıkar ve yeri yazar', () => {
    write('src/a/e2e/a.spec.ts', 'await page.waitForTimeout(250);\n');
    write('src/a/a.ts', 'setTimeout(run, 250);\n');
    const result = run(dir);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('src/a/e2e/a.spec.ts:1');
    expect(result.stderr).not.toContain('src/a/a.ts');
  });

  it('sabit bekleme yoksa 0 koduyla çıkar', () => {
    rmSync(join(dir, 'src'), { recursive: true, force: true });
    write('src/a/a.test.ts', 'await expect(row).toBeVisible();\n');
    expect(run(dir).status).toBe(0);
  });

  it('bu depodaki testlerde sabit bekleme yoktur', () => {
    const result = run(ROOT);
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
  });
});
