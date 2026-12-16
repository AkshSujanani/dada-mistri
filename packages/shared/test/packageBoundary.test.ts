import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

// Browser and Node globals are already rejected by tsconfig.json. This covers imports.
it('INV-04: src imports nothing from outside the package', () => {
  const root = join(import.meta.dirname, '../src');
  const files = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((file) => file.endsWith('.ts'));
  expect(files.length).toBeGreaterThan(10);
  const external = files.flatMap((file) =>
    [...readFileSync(join(root, file), 'utf8').matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)]
      .map((match) => match[1]!)
      .filter((specifier) => !specifier.startsWith('.'))
      .map((specifier) => `${file}: ${specifier}`));
  expect(external).toEqual([]);
});
