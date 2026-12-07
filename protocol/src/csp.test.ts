import { it, expect, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// Packaged builds run under a CSP without 'unsafe-eval'; a validator that
// compiles code at runtime leaves the whole app as a blank window.
it('validates without eval or the Function constructor', async () => {
  const refuse = function () { throw new EvalError('Refused by the desktop Content Security Policy'); };
  vi.stubGlobal('Function', refuse);
  vi.stubGlobal('eval', refuse);
  try {
    const { validate } = await import('./index');
    expect(() => validate('completion', { v: 1, snapshot: 's1', suffix: ' and record it.' })).not.toThrow();
    expect(() => validate('completion', { v: 1, snapshot: 's1', suffix: 'x', code: 'unexpected' }))
      .toThrow('data must NOT have additional properties');
  } finally {
    vi.unstubAllGlobals();
  }
});

it('ships validators generated from the current schemas', () => {
  const generator = fileURLToPath(new URL('../generate-validators.mjs', import.meta.url));
  expect(() => execFileSync(process.execPath, [generator, '--check'], { stdio: 'pipe' })).not.toThrow();
});
