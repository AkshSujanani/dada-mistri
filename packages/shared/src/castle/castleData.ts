import rawCastle from './castle-data.json' with { type: 'json' };
import type { CastleData } from './types.js';

// The JSON import widens tuples and literals, so it needs a cast. `validateCastle` checks the real
// file in this package's tests and whenever the exporter writes it.
export const CASTLE_DATA = rawCastle as unknown as CastleData;
