import type { ItemKind, MasonSymbol } from '@dada-mistri/shared';

/** Everything below `apps/client/public/assets`, as listed in `assets-manifest.json`. */
const ASSET_ROOT = `${import.meta.env?.BASE_URL ?? '/'}assets/`;

export const assetUrl = (path: string): string => ASSET_ROOT + path;
export const iconUrl = (name: string): string => assetUrl(`icons/${name}.svg`);
export const symbolIconUrl = (symbol: MasonSymbol): string => iconUrl(`symbol_${symbol}`);

export const CASTLE_VISUAL_URL = assetUrl('castle-visual.glb');

interface ItemArt { model: string; icon: string; label: string }

export const ITEM_ART: Readonly<Record<ItemKind, ItemArt>> = {
  key_1: { model: 'key_ornate', icon: 'key', label: 'Outer vault key' },
  key_2: { model: 'key_ornate', icon: 'key', label: 'Inner vault key' },
  bricks: { model: 'item_bricks', icon: 'bricks', label: 'Brick stack' },
  cement: { model: 'item_cement', icon: 'cement', label: 'Cement sack' },
  mason_tools: { model: 'item_mason_tools', icon: 'mason_tools', label: 'Mason tools' },
  hose: { model: 'item_hose', icon: 'hose', label: 'Hose' },
  throw_brick: { model: 'item_throw_brick', icon: 'brick', label: 'Loose brick' },
  throw_bucket: { model: 'item_throw_bucket', icon: 'bucket', label: 'Metal bucket' },
  throw_bottle: { model: 'item_bottle', icon: 'bottle', label: 'Glass bottle' },
  dust_pouch: { model: 'item_dust_pouch', icon: 'dust_pouch', label: 'Dust pouch' },
  sound_bait: { model: 'item_sound_bait', icon: 'sound_bait', label: 'Sound bait' },
};

export const MODEL_NAMES = [
  ...new Set(Object.values(ITEM_ART).map(({ model }) => model)),
  'dada_mistri', 'survivor', 'bridge_deck', 'puzzle_panel',
] as const;
export const modelUrl = (name: string): string => assetUrl(`models/${name}.glb`);
