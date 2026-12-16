import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

it('INV-04: src only imports the shared package, ws and Node modules', () => {
  const root = join(import.meta.dirname, '../src');
  const files = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((file) => file.endsWith('.ts'));
  expect(files.length).toBeGreaterThan(15);
  const forbidden = files.flatMap((file) =>
    [...readFileSync(join(root, file), 'utf8').matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)]
      .map((match) => match[1]!)
      .filter((specifier) => !/^(\.\.?\/|node:|ws$|@dada-mistri\/shared$)/.test(specifier) || specifier.includes('client'))
      .map((specifier) => `${file}: ${specifier}`));
  expect(forbidden).toEqual([]);
});
