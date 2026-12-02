#!/usr/bin/env node
/**
 * Fixed wait gate (AJA-4775). Fails if a test waits for a fixed time.
 *
 * A test must wait for a condition. Example: `await expect(row).toBeVisible()`.
 * A fixed wait is slow on a fast machine and too short on a loaded one.
 *
 * Violations in test files:
 * - `waitForTimeout(...)`: every call.
 * - `setTimeout(...)` and `setInterval(...)`: every call whose delay is not the literal `0`.
 *   A missing delay is a violation too; write `0` to show that the call only yields.
 *
 * Not a violation: `test.setTimeout(...)` (a time limit), `{ timeout: ... }` options, the fake
 * clock (`page.clock.runFor`, `vi.advanceTimersByTime`). The fake clock moves time; it does not wait.
 *
 * Calls are found with the `typescript` parser. Text inside quotes, comments and JSX is not a call.
 * There is no allowance comment. Use a condition or the fake clock.
 *
 * Usage: node scripts/fixed-wait-gate.mjs [root]
 */
import { readdirSync, readFileSync } from 'node:fs';
import { extname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import ts from 'typescript';

const SCAN_EXT = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs']);
const SKIP_DIRS = new Set([
  'node_modules',
  'dist',
  'coverage',
  'playwright-report',
  'test-results',
  'blob-report',
  'all-blob-reports',
  'worktrees',
  '.git',
  '.pane',
  '.serena',
]);

const TIMER_CALLS = new Set(['setTimeout', 'setInterval']);
/** Objects whose `setTimeout` is the real timer. `test.setTimeout` is a time limit and is not listed. */
const TIMER_OWNERS = new Set(['globalThis', 'window', 'self']);

/** Test files: unit tests, browser tests, their helpers and the shared test folders. */
export function isTestFile(file) {
  const f = file.split(sep).join('/');
  return (
    /\.(test|spec)\.[cm]?[jt]sx?$/.test(f) ||
    /(^|\/)e2e\//.test(f) ||
    f.startsWith('tests/') ||
    f.startsWith('src/testing/')
  );
}

function scriptKind(file) {
  const ext = extname(file);
  if (ext === '.tsx') return ts.ScriptKind.TSX;
  if (ext === '.jsx') return ts.ScriptKind.JSX;
  if (ext === '.ts') return ts.ScriptKind.TS;
  return ts.ScriptKind.JS;
}

/** Returns the called name if the call is a real timer or a Playwright fixed wait. */
function waitName(callee) {
  if (ts.isIdentifier(callee)) return TIMER_CALLS.has(callee.text) ? callee.text : null;
  if (!ts.isPropertyAccessExpression(callee)) return null;
  const name = callee.name.text;
  if (name === 'waitForTimeout') return name;
  if (!TIMER_CALLS.has(name)) return null;
  const owner = callee.expression;
  return ts.isIdentifier(owner) && TIMER_OWNERS.has(owner.text) ? name : null;
}

function isZero(node) {
  return node !== undefined && ts.isNumericLiteral(node) && Number(node.text) === 0;
}

/**
 * Finds fixed waits in one file's text.
 * @returns {{ line: number, call: string, text: string }[]}
 */
export function findFixedWaits(text, file) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, scriptKind(file));
  const hits = [];
  const visit = (node) => {
    if (ts.isCallExpression(node)) {
      const call = waitName(node.expression);
      if (call && (call === 'waitForTimeout' || !isZero(node.arguments[1]))) {
        const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
        hits.push({ line: line + 1, call, text: node.getText(source).split('\n')[0] ?? '' });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return hits;
}

function* walk(dir, root) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) yield* walk(join(dir, entry.name), root);
    } else if (SCAN_EXT.has(extname(entry.name))) {
      yield relative(root, join(dir, entry.name));
    }
  }
}

/** Scans every test file under `root`. */
export function scanFixedWaits(root) {
  const found = [];
  for (const file of walk(root, root)) {
    if (!isTestFile(file)) continue;
    for (const hit of findFixedWaits(readFileSync(join(root, file), 'utf8'), file)) {
      found.push({ file: file.split(sep).join('/'), ...hit });
    }
  }
  return found.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const root = process.argv[2] ?? process.cwd();
  const found = scanFixedWaits(root);
  if (found.length > 0) {
    for (const hit of found) console.error(`${hit.file}:${hit.line}  ${hit.call}  ${hit.text}`);
    console.error(
      `\nSabit bekleme kapısı: ${found.length} sabit süre beklemesi bulundu. ` +
        'Süre yerine koşul bekleyin. Örnek: await expect(satir).toBeVisible().',
    );
    process.exit(1);
  }
  console.log('Sabit bekleme kapısı: testlerde sabit süre beklemesi yok.');
}
