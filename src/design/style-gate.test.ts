// @vitest-environment node
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  compareWithBaseline,
  findAntSelectors,
  findUnjustifiedImportant,
  GENERATED_KEY,
  readBaseline,
  scanProject,
} from '../../scripts/style-gate.mjs';
import { buildDesignCss } from './css-variables';

const ROOT = resolve(__dirname, '../..');

function project(files: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), 'stil-kapisi-'));
  for (const [name, text] of Object.entries(files)) {
    const full = join(root, name);
    mkdirSync(join(full, '..'), { recursive: true });
    writeFileSync(full, text);
  }
  return root;
}

describe('stil kapısı: .ant- iç seçicisi', () => {
  it('seçici listesindeki her .ant- seçicisini ayrı sayar', () => {
    const css = ['.a .ant-btn,', '.b,', '.c.ant-input > span {', '  color: red;', '}'].join('\n');
    expect(findAntSelectors(css)).toEqual([
      { selector: '.a .ant-btn', line: 1 },
      { selector: '.c.ant-input > span', line: 3 },
    ]);
  });

  it(':is() içindeki virgül seçiciyi bölmez', () => {
    const found = findAntSelectors('.a :is(.ant-btn, .ant-input) { color: red; }');
    expect(found.map((f) => f.selector)).toEqual(['.a :is(.ant-btn, .ant-input)']);
  });

  it('yorumdaki ve bildirim değerindeki .ant- adını saymaz', () => {
    const css = '/* .ant-app öğesi */\n.a { content: ".ant-x"; }\n';
    expect(findAntSelectors(css)).toEqual([]);
  });

  it('@media içindeki seçiciyi sayar', () => {
    const css = '@media (any-pointer: coarse) {\n  .a .ant-btn { min-height: 1px; }\n}';
    expect(findAntSelectors(css)).toEqual([{ selector: '.a .ant-btn', line: 2 }]);
  });

  it('listede olmayan seçiciyi yeni, bulunmayan kaydı eski sayar', () => {
    const result = compareWithBaseline(['.a .ant-btn', '.b .ant-x'], ['.a .ant-btn', '.c .ant-y']);
    expect(result).toEqual({ added: ['.b .ant-x'], stale: ['.c .ant-y'] });
  });

  it('aynı seçicinin ikinci kopyası yeni sayılır', () => {
    const result = compareWithBaseline(['.a .ant-btn', '.a .ant-btn'], ['.a .ant-btn']);
    expect(result).toEqual({ added: ['.a .ant-btn'], stale: [] });
  });

  it('yeni bir .ant- seçicisi eklenince proje taraması hata verir', () => {
    const root = project({ 'src/a.css': '.a .ant-btn { color: red; }\n.a .ant-tabs { color: red; }\n' });
    const baseline = { css: { 'src/a.css': ['.a .ant-btn'] }, generated: {} };
    const { violations } = scanProject(root, baseline);
    expect(violations).toHaveLength(1);
    expect(violations[0]).toMatchObject({ file: 'src/a.css', line: 2 });
    expect(violations[0]?.reason).toContain('Yeni .ant- seçicisi');
  });

  it('listede dosyası olmayan .ant- seçicisi de hata verir', () => {
    const root = project({ 'src/yeni.css': '.a .ant-btn { color: red; }\n' });
    const { violations } = scanProject(root, { css: {}, generated: {} });
    expect(violations).toHaveLength(1);
  });

  it('silinen seçicinin kaydı listede kalırsa hata verir', () => {
    const root = project({ 'src/a.css': '.a { color: red; }\n' });
    const baseline = { css: { 'src/a.css': ['.a .ant-btn'] }, generated: {} };
    const { violations } = scanProject(root, baseline);
    expect(violations).toHaveLength(1);
    expect(violations[0]?.reason).toContain('Listede eski kayıt');
  });
});

describe('stil kapısı: !important', () => {
  it('gerekçesiz !important kuralını yakalar', () => {
    const found = findUnjustifiedImportant('.a {\n  color: red !important;\n}\n', 'src/a.css');
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ file: 'src/a.css', line: 2 });
  });

  it('aynı satırdaki gerekçeyi kabul eder', () => {
    const css =
      '.a {\n  color: red !important; /* important-gate: neden=satır içi stil bu kuralı ezer */\n}\n';
    expect(findUnjustifiedImportant(css, 'src/a.css')).toEqual([]);
  });

  it('bir üst satırdaki gerekçe yorumunu kabul eder', () => {
    const css =
      '.a {\n  /* important-gate: neden=satır içi stil bu kuralı ezer */\n  color: red !important;\n}\n';
    expect(findUnjustifiedImportant(css, 'src/a.css')).toEqual([]);
  });

  it('kısa gerekçeyi kabul etmez', () => {
    const css = '.a {\n  color: red !important; /* important-gate: neden=gerek */\n}\n';
    expect(findUnjustifiedImportant(css, 'src/a.css')).toHaveLength(1);
  });

  it('gerekçe yalnız kendi satırını kapsar', () => {
    const css = [
      '.a {',
      '  /* important-gate: neden=satır içi stil bu kuralı ezer */',
      '  color: red !important;',
      '  margin: 0 !important;',
      '}',
    ].join('\n');
    const found = findUnjustifiedImportant(css, 'src/a.css');
    expect(found.map((f) => f.line)).toEqual([4]);
  });

  it('yorumda geçen !important sözünü saymaz', () => {
    expect(findUnjustifiedImportant('/* bu kural !important ister */\n', 'src/a.css')).toEqual([]);
    expect(findUnjustifiedImportant('// bu kural !important ister\n', 'src/a.ts')).toEqual([]);
  });

  it('TS içindeki CSS metninde de çalışır', () => {
    const bad = "const css = ['  color: red !important;'];\n";
    const good =
      "const css = [\n  '  color: red !important;', // important-gate: neden=kullanıcı tercihi her kuralı ezer\n];\n";
    expect(findUnjustifiedImportant(bad, 'src/a.ts')).toHaveLength(1);
    expect(findUnjustifiedImportant(good, 'src/a.ts')).toEqual([]);
  });

  it('gerekçesiz yeni !important eklenince proje taraması hata verir', () => {
    const root = project({ 'src/a.css': '.a { color: red !important; }\n' });
    const { violations } = scanProject(root, { css: {}, generated: {} });
    expect(violations).toHaveLength(1);
    expect(violations[0]?.reason).toContain('Gerekçesiz !important');
  });
});

describe('stil kapısı: bu depo', () => {
  it('depo taraması ihlal vermez', () => {
    expect(scanProject(ROOT).violations).toEqual([]);
  });

  it('üretilen tasarım CSS’indeki .ant- seçicileri listeyle aynıdır', () => {
    const found = findAntSelectors(buildDesignCss()).map((f) => f.selector);
    const baseline = readBaseline().generated[GENERATED_KEY] ?? [];
    expect(compareWithBaseline(found, baseline)).toEqual({ added: [], stale: [] });
  });
});
