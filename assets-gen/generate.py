"""Run with python3 -B assets-gen/generate.py from the repository root.

Set ASSETS_ICONS_ONLY=1 to refresh icons and the manifest with existing models and textures.
"""
import json
import os
import castle
import icons
import models
import textures
from mesh import OUT

if __name__ == '__main__':
    icons_only = os.getenv('ASSETS_ICONS_ONLY') == '1'
    (OUT/'icons').mkdir(exist_ok=True,parents=True)
    icons.generate(OUT/'icons')
    if not icons_only:
        for folder in ('textures','models'):
            (OUT/folder).mkdir(exist_ok=True)
        textures.generate(OUT/'textures')
        models.generate()
        count = castle.generate()
    files = sorted(str(p.relative_to(OUT)) for p in OUT.rglob('*') if p.suffix in ('.glb','.png','.svg'))
    manifest = dict(files=files, units='metres', up='+Y', characterForward='+Z',
                    storeyElevations={str(s):4*s-4 for s in range(1,6)},
                    slabThickness=.25, footprint=dict(x=[-18,18],z=[-14,14]),
                    materials=textures.MATERIALS, rooms=castle.ROOMS,
                    placement={
        'bridge_deck':'Top centre at bridge_site. Span 3.2 m along Z, width 3.6 m along X. For progress fraction p, scale Z by p and place at z = 8.9 + 1.6*p. Hide at zero.',
        'puzzle_panel':'Origin at centre of mounting surface, face toward +Z.'
    }, nodes={
        'col_wall_<storey>_<kind>_<serial>':'Solid AABB within the named storey.',
        'vis_slab_<storey>_<serial>':'Decorative floor and ceiling from floorY - 0.25 through floorY.',
        'room_<storey>_<id>':'Transparent zone mesh, world floor at node origin Y.',
        'tunnel_<storey>_<id>':'Transparent survivor-only crawl AABB. Clearance 0.84 m.',
        'stair_shaft_<id>':'Single flight at lowest allowed landing. Pivot around local Y. extras.flights gives world start and end per flight.',
        'wall_phase_<fromRoomId>__<toRoomId>':'Directed marker in extras.wallId. Split on double underscore after removing wall_phase_. Both IDs include room_<storey>_.',
        'prop_small_<id>':'Light movable prop.',
        'prop_heavy_<id>':'Heavy movable prop.',
        'door_faucet_1':'Outer door, hinge origin.',
        'door_faucet_2':'Inner door, hinge origin.',
        'faucet_socket':'Hose attachment at floor level.',
        'bridge_site':'Transparent chasm bounds at floor level. extras.gapZ and extras.exit give world crossing coordinates.',
        'cell_<storey>_<id>':'Capture cage and lock.',
        'vis_<id>':'Decorative mesh only.'
    })
    (OUT/'assets-manifest.json').write_text(json.dumps(manifest,indent=2)+'\n')
    if icons_only:
        print(f'Generated {len(icons.GLYPHS)} SVG icons and assets-manifest.json.')
    else:
        print(f'Generated {len(files)} assets and assets-manifest.json ({count} castle nodes).')
