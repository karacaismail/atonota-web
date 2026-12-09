#!/usr/bin/env node
/**
 * Style gate (standard rules AD-2 and AD-3). It checks two things under `src/`:
 *
 * 1. `.ant-` inner selectors. Every selector that names an antd inner class must be listed in
 *    `scripts/style-gate.baseline.json`. A selector that is not listed is a violation, so a new
 *    `.ant-` selector fails the gate. A listed selector that no longer exists is a violation too,
 *    so the list only shrinks. Use a token, `classNames` or `styles` instead of a new selector.
 * 2. `!important`. Every declaration with `!important` needs a reason comment on the same line or
 *    on the comment lines directly above it: `important-gate: neden=<at least 10 characters>`
 *    (`neden` = reason). The comment covers one declaration only.
 *
 * CSS files are scanned for both checks. TS and TSX files are scanned for `!important` only.
 * The CSS text that `src/design/css-variables.ts` builds is checked by `src/design/style-gate.test.ts`
 * against the `generated` part of the list.
 *
 * Usage: node scripts/style-gate.mjs [root] [--prune]
 * `--prune` removes list entries that no longer exist. It never adds an entry.
 */
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const SKIP_DIRS = new Set(['node_modules', 'dist', 'coverage', '.git']);
const BASELINE_PATH = join(dirname(fileURLToPath(import.meta.url)), 'style-gate.baseline.json');

/** List key of the CSS text built by the token layer. */
export const GENERATED_KEY = 'src/design/css-variables.ts';

const ANT_CLASS = /\.ant-[\w-]+/;
const REASON = /important-gate:\s*neden=(.*)/;
const MIN_REASON = 10;

/** Replaces CSS comments with spaces. Line breaks stay, so line numbers do not move. */
function stripCssComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
}

/** Splits a selector list on top-level commas. Commas inside `:is(...)` do not split. */
function splitSelectors(prelude, startLine) {
  const out = [];
  let depth = 0;
  let current = '';
  let line = startLine;
  let currentLine = null;
  const push = () => {
    const selector = current.replace(/\s+/g, ' ').trim();
    if (selector) out.push({ selector, line: currentLine ?? line });
    current = '';
    currentLine = null;
  };
  for (const ch of prelude) {
    if (ch === '(' || ch === '[') depth += 1;
    else if (ch === ')' || ch === ']') depth -= 1;
    if (ch === ',' && depth === 0) push();
    else {
      if (currentLine === null && !/\s/.test(ch)) currentLine = line;
      current += ch;
    }
    if (ch === '\n') line += 1;
  }
  push();
  return out;
}

/**
 * Finds selectors that name an antd inner class.
 * @param {string} css
 * @returns {{ selector: string, line: number }[]}
 */
export function findAntSelectors(css) {
  const text = stripCssComments(css);
  const out = [];
  let prelude = '';
  let preludeLine = 1;
  let line = 1;
  let quote = '';
  for (const ch of text) {
    if (quote) {
      if (ch === quote) quote = '';
      prelude += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      prelude += ch;
    } else if (ch === '{') {
      if (!prelude.trim().startsWith('@')) {
        for (const item of splitSelectors(prelude, preludeLine)) {
          if (ANT_CLASS.test(item.selector)) out.push(item);
        }
      }
      prelude = '';
      preludeLine = line;
    } else if (ch === '}' || ch === ';') {
      prelude = '';
      preludeLine = line;
    } else {
      if (!prelude) preludeLine = line;
      prelude += ch;
    }
    if (ch === '\n') line += 1;
  }
  return out;
}

/**
 * Compares found selectors with the list. Both sides are multisets: a second copy of a listed selector is new.
 * @param {string[]} found
 * @param {string[]} baseline
 * @returns {{ added: string[], stale: string[] }}
 */
export function compareWithBaseline(found, baseline) {
  const left = [...baseline];
  const added = [];
  for (const selector of found) {
    const at = left.indexOf(selector);
    if (at === -1) added.push(selector);
    else left.splice(at, 1);
  }
  return { added, stale: left };
}

function hasReason(line) {
  const match = REASON.exec(line);
  if (!match) return false;
  return match[1].replace(/\*\/.*$/, '').trim().length >= MIN_REASON;
}

/**
 * Finds `!important` declarations without a reason comment.
 * @param {string} text
 * @param {string} file
 * @returns {{ file: string, line: number, text: string, reason: string }[]}
 */
export function findUnjustifiedImportant(text, file) {
  const isCss = file.endsWith('.css');
  const raw = text.split('\n');
  const code = isCss
    ? stripCssComments(text).split('\n')
    : raw.map((l) => (/^\s*(\/\/|\/\*|\*)/.test(l) ? '' : l.replace(/(^|\s)\/\/.*$/, '')));
  const commentOnly = (i) => raw[i].trim() !== '' && code[i].trim() === '';
  const out = [];
  for (let i = 0; i < raw.length; i += 1) {
    if (!code[i].includes('!important')) continue;
    let ok = hasReason(raw[i]);
    for (let j = i - 1; !ok && j >= 0 && commentOnly(j); j -= 1) ok = hasReason(raw[j]);
    if (!ok) {
      out.push({
        file,
        line: i + 1,
        text: raw[i].trim(),
        reason: `Gerekçesiz !important. Kuralı kaldırın ya da yanına "important-gate: neden=<en az ${MIN_REASON} harf>" yorumu yazın.`,
      });
    }
  }
  return out;
}

/** Reads the selector list. `css` holds stylesheet files, `generated` holds CSS built in code. */
export function readBaseline(file = BASELINE_PATH) {
  if (!existsSync(file)) return { css: {}, generated: {} };
  const data = JSON.parse(readFileSync(file, 'utf8'));
  return { css: data.css ?? {}, generated: data.generated ?? {} };
}

function walk(dir, root, acc) {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, root, acc);
    else acc.push(relative(root, full).split(sep).join('/'));
  }
  return acc;
}

const isTest = (f) => /\.(test|spec)\.[cm]?[jt]sx?$/.test(f) || /\/e2e\//.test(f);

/**
 * Scans the project.
 * @returns {{ violations: { file: string, line: number, text: string, reason: string }[], found: Record<string, string[]> }}
 */
export function scanProject(root = process.cwd(), baseline = readBaseline()) {
  const files = walk(join(root, 'src'), root, []).sort();
  const violations = [];
  const found = {};
  for (const file of files) {
    const isCss = file.endsWith('.css');
    if (!isCss && !(/\.tsx?$/.test(file) && !isTest(file))) continue;
    const text = readFileSync(join(root, file), 'utf8');
    violations.push(...findUnjustifiedImportant(text, file));
    if (!isCss) continue;
    const selectors = findAntSelectors(text);
    if (selectors.length) found[file] = selectors.map((s) => s.selector);
    const { added } = compareWithBaseline(found[file] ?? [], baseline.css[file] ?? []);
    const pending = [...added];
    for (const item of [...selectors].reverse()) {
      const at = pending.lastIndexOf(item.selector);
      if (at === -1) continue;
      pending.splice(at, 1);
      violations.push({
        file,
        line: item.line,
        text: item.selector,
        reason:
          'Yeni .ant- seçicisi. Token, `classNames` ya da `styles` kullanın. Zorunluysa seçiciyi scripts/style-gate.baseline.json listesine gerekçesiyle ekleyin.',
      });
    }
  }
  for (const [file, listed] of Object.entries(baseline.css)) {
    for (const selector of compareWithBaseline(found[file] ?? [], listed).stale) {
      violations.push({
        file,
        line: 0,
        text: selector,
        reason:
          'Listede eski kayıt. Seçici artık yok. Kaydı silin: node scripts/style-gate.mjs --prune',
      });
    }
  }
  violations.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
  return { violations, found };
}

/** Removes list entries that no longer exist. Never adds an entry. */
function prune(root) {
  const baseline = readBaseline();
  const { found } = scanProject(root, baseline);
  const css = {};
  for (const [file, listed] of Object.entries(baseline.css)) {
    const { stale } = compareWithBaseline(found[file] ?? [], listed);
    const kept = [...listed];
    for (const selector of stale) kept.splice(kept.lastIndexOf(selector), 1);
    if (kept.length) css[file] = kept;
  }
  const data = JSON.parse(readFileSync(BASELINE_PATH, 'utf8'));
  writeFileSync(BASELINE_PATH, `${JSON.stringify({ ...data, css }, null, 2)}\n`);
}

const isMain =
  process.argv[1] &&
  import.meta.url.endsWith(process.argv[1].split(sep).join('/').replace(/^.*\//, ''));
if (isMain) {
  const args = process.argv.slice(2);
  const root = args.find((a) => !a.startsWith('--')) ?? process.cwd();
  if (args.includes('--prune')) prune(root);
  const baseline = readBaseline();
  const { violations, found } = scanProject(root, baseline);
  const total = Object.values(found).reduce((n, list) => n + list.length, 0);
  const generated = Object.values(baseline.generated).reduce((n, list) => n + list.length, 0);
  if (violations.length) {
    console.error(`Stil kapısı: ${violations.length} ihlal.`);
    for (const v of violations)
      console.error(`  ${v.file}${v.line ? `:${v.line}` : ''}  ${v.reason}\n      ${v.text}`);
    process.exit(1);
  }
  console.log(
    `Stil kapısı: ihlal yok. CSS dosyalarında ${total}, üretilen CSS'te ${generated} .ant- seçicisi listeli.`,
  );
}
