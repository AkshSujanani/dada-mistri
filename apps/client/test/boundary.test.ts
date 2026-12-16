import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';
import { MASON_SYMBOLS } from '@dada-mistri/shared';
import { describe, expect, it } from 'vitest';
import { PING_ART } from '../src/ui/GameHUD.js';
import { ITEM_ART, MODEL_NAMES } from '../src/util/assets.js';

const root = join(import.meta.dirname, '../src');
const files = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((file) => file.endsWith('.ts'));
const imports = files.flatMap((file) =>
  [...readFileSync(join(root, file), 'utf8').matchAll(/(?:\bfrom|\bimport)\s*\(?\s*['"]([^'"]+)['"]/g)]
    .map((match) => ({ file, specifier: match[1]! })));

describe('INV-04: package boundary of the client', () => {
  it('imports only the shared package, Babylon.js and its own files', () => {
    expect(files.length).toBeGreaterThan(20);
    expect(imports.length).toBeGreaterThan(50);
    expect(imports.filter(({ specifier }) => !/^(\.\.?\/|@babylonjs\/(core|loaders)\/|@dada-mistri\/shared$)/.test(specifier))).toEqual([]);
  });

  it('never reaches the server or Node.js modules', () => {
    const forbidden = imports.filter(({ file, specifier }) => {
      if (specifier.startsWith('node:') || builtinModules.includes(specifier) || specifier.includes('server')) return true;
      return specifier.startsWith('.') && relative(root, resolve(root, dirname(file), specifier)).startsWith('..');
    });
    expect(forbidden).toEqual([]);
  });
});

it('only refers to assets that are in the manifest', () => {
  const assets = join(import.meta.dirname, '../public/assets');
  const { files: listed } = JSON.parse(readFileSync(join(assets, 'assets-manifest.json'), 'utf8')) as { files: string[] };
  const used = [
    'castle-visual.glb', 'textures/lime_dust.png', 'textures/mortar_fog.png',
    ...MODEL_NAMES.map((name) => `models/${name}.glb`),
    ...MASON_SYMBOLS.map((symbol) => `icons/symbol_${symbol}.svg`),
    ...[...Object.values(ITEM_ART), ...Object.values(PING_ART)].map(({ icon }) => `icons/${icon}.svg`),
    ...['crest', 'cam_eye', 'voice_on', 'voice_off'].map((name) => `icons/${name}.svg`),
  ];
  expect(used.filter((file) => !listed.includes(file) || !existsSync(join(assets, file)))).toEqual([]);
});
