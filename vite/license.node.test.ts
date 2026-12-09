// @vitest-environment node
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

const LICENSE_PATH = resolve(process.cwd(), 'LICENSE');

/** Reads the licence file. A missing file gives an empty text, so each test fails with a clear message. */
function readLicense(): string {
  return existsSync(LICENSE_PATH) ? readFileSync(LICENSE_PATH, 'utf8') : '';
}

describe('LICENSE: depo lisansı', () => {
  it('depo kökünde LICENSE dosyası vardır', () => {
    // The repository is public. Without a licence file nobody may legally reuse the code (G-118).
    expect(existsSync(LICENSE_PATH)).toBe(true);
  });

  it('lisans MIT lisansıdır', () => {
    const text = readLicense();
    expect(text.split('\n')[0]).toBe('MIT License');
    expect(text).toContain(
      'Permission is hereby granted, free of charge, to any person obtaining a copy',
    );
    expect(text).toContain('THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND');
  });

  it('telif satırı yılı ve sahibi taşır', () => {
    expect(readLicense()).toMatch(/^Copyright \(c\) \d{4} \S.*$/m);
  });
});
