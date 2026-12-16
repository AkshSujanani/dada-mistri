"""Strict checks for the generator's flat, translated, indexed GLB format."""
import io
from itertools import product
import json
import math
from pathlib import Path
import struct
import xml.etree.ElementTree as ET
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]/'apps/client/public/assets'
MODELS = 'dada_mistri survivor key_ornate item_bricks item_cement item_mason_tools item_hose item_bottle item_dust_pouch'.split()
SIZES = {'bridge_deck':(3.6,1.36,3.2), 'puzzle_panel':(.65,.85,.12),
         'item_sound_bait':(.28,.28,.28), 'item_throw_bucket':(.36,.32,.36),
         'item_throw_brick':(.24,.07,.112)}
ICONS = ('key bricks cement mason_tools hose bottle dust_pouch sound_bait bucket brick '
         'ping_danger ping_dada ping_help ping_item voice_on voice_off crest cam_eye '
         'symbol_trowel symbol_hammer symbol_compass symbol_square symbol_plumb '
         'symbol_arch symbol_keystone symbol_brick').split()
ROOMS = ['foyer courtyard antechamber faucet_vault alcove','quarters dining gallery','workshop kiln supply',
         'hall_north hall_south hidden_stash','attic_west belfry']
TUNNELS = '1_crypt_bypass 2_portrait_crawl 3_flue_crawl 4_vent_a 4_vent_b 5_rafter_crawl'.split()


def check(ok, context):
    if not ok:
        raise ValueError(context)


def png(source, size, mode):
    with Image.open(source) as image:
        check(image.format=='PNG' and image.size==(size,size) and image.mode==mode,source)
        image.load()
        if mode=='RGBA':
            alpha = image.getchannel('A')
            check(alpha.getextrema()[1]>100 and all(0<v<size for v in alpha.getbbox()),source)
        check(any(low<high for low,high in image.getextrema()) if mode!='L'
              else image.getextrema()[0]<image.getextrema()[1],source)


def glb(path):
    raw = path.read_bytes()
    check(struct.unpack_from('<4sII',raw)==(b'glTF',2,len(raw)),path)
    offset = 12
    chunks = []
    for expected in (b'JSON',b'BIN\0'):
        length,kind = struct.unpack_from('<I4s',raw,offset)
        offset += 8
        check(kind==expected and length%4==0 and offset+length<=len(raw), (path,kind))
        chunks.append(raw[offset:offset+length])
        offset += length
    check(offset==len(raw),path)
    doc = json.loads(chunks[0])
    binary = chunks[1]
    check(doc['asset']['version']=='2.0' and doc['buffers']==[{'byteLength':len(binary)}],path)
    views = []
    for view in doc['bufferViews']:
        start,length = view.get('byteOffset',0),view['byteLength']
        check(view['buffer']==0 and start%4==0 and start>=0 and 0<length<=len(binary)-start,view)
        views.append(memoryview(binary)[start:start+length])
    for image in doc.get('images',[]):
        data = views[image['bufferView']]
        check(image['mimeType']=='image/png',image)
        png(io.BytesIO(data),512,'L' if image['name'].endswith('_roughness') else 'RGB')
        check(data==(ROOT/'textures'/(image['name']+'.png')).read_bytes(),image)
    arrays = doc['accessors']
    for i,a in enumerate(arrays):
        fmt = '<'+{5126:'f',5123:'H',5125:'I'}[a['componentType']]*{'SCALAR':1,'VEC2':2,'VEC3':3}[a['type']]
        data = views[a['bufferView']]
        check(a.get('byteOffset',0)==0 and len(data)==a['count']*struct.calcsize(fmt)>0,(path,i))
        cols = list(zip(*struct.iter_unpack(fmt,data)))
        check(all(math.isfinite(v) for col in cols for v in col),(path,i))
        for field,fn in [('min',min),('max',max)]:
            check(a[field]==[fn(c) for c in cols],(path,i,field))
    nodes = {}
    bounds = {}
    check(doc['scenes'][doc['scene']]['nodes']==list(range(len(doc['nodes']))),path)
    for node in doc['nodes']:
        name = node['name']
        check(name not in nodes and not {'matrix','scale','rotation','children'}.intersection(node),name)
        nodes[name] = node
        xyz = node['translation']
        check(len(xyz)==3 and all(map(math.isfinite,xyz)),name)
        if 'mesh' not in node:
            continue
        positions = []
        for p in doc['meshes'][node['mesh']]['primitives']:
            check(0<=p['material']<len(doc['materials']),name)
            attrs = p['attributes']
            pos = arrays[attrs['POSITION']]
            idx = arrays[p['indices']]
            check(idx['type']=='SCALAR' and idx['count']%3==0 and idx['max'][0]<pos['count'],name)
            for attr,kind in [('POSITION','VEC3'),('NORMAL','VEC3'),('TEXCOORD_0','VEC2')]:
                a = arrays[attrs[attr]]
                check(a['count']==pos['count'] and a['type']==kind and a['componentType']==5126,name)
            positions.append(pos)
        bounds[name] = tuple(tuple(xyz[k]+fn(a[field][k] for a in positions) for k in range(3))
                             for field,fn in [('min',min),('max',max)])
    return nodes,bounds


def overlaps(a,b):
    return all(min(a[1][i],b[1][i])-max(a[0][i],b[0][i])>1e-5 for i in range(3))


def check_shafts(nodes,bounds):
    expected = {
        'west_north': (-13.3,[0,4]), 'west_south': (-10.7,[8,12]),
        'central_north': (-1.3,[0,4,8,12]), 'central_south': (1.3,[0,4,8,12]),
        'east_north': (10.7,[4,8]), 'east_south': (13.3,[0,4,8,12])
    }
    shafts = {k.removeprefix('stair_shaft_'):v for k,v in nodes.items() if k.startswith('stair_shaft_')}
    check(shafts.keys()==expected.keys(),shafts.keys())
    choices = []
    for name,(x,levels) in expected.items():
        node = shafts[name]
        check(node['translation']==[x,levels[0],-5],name)
        flights = node['extras']['flights']
        check(flights==[dict(start=[x,y,-8],end=[x,y+4,-2]) for y in levels],name)
        choices.append([f['start'][1] for f in flights])
        low,high = bounds['stair_shaft_'+name]
        check(abs(low[0]-x+.95)<1e-5 and abs(high[0]-x-.95)<1e-5,name)
        check(abs(low[2]+8)<1e-5 and abs(high[2]+2)<1e-5,name)
        # Allow stringers below the first tread and handrails above the last.
        check(-.3<=low[1]-levels[0]<=0 and 4<=high[1]-levels[0]<5.2,name)
    check(any(set(combo)=={0,4,8,12} for combo in product(*choices)),'Disconnected stair options')


def check_vault(nodes,bounds):
    for name,lo,hi in [
        ('room_1_antechamber',(6.2,0,2.2),(17.6,3.75,6.2)),
        ('room_1_faucet_vault',(6.2,0,6.6),(17.6,3.75,13.6)),
        ('bridge_site',(-5.8,0,9),(5.8,2.5,12))
    ]:
        check(nodes[name]['extras']['boundsOnly'] is True,name)
        check(all(math.dist(a,b)<1e-5 for a,b in zip(bounds[name],(lo,hi))),name)
    bridge = nodes['bridge_site']
    check(bridge['translation']==[0,0,10.5] and bridge['extras']['gapZ']==[9,12]
          and bridge['extras']['exit']==[0,0,13],'bridge_site')
    check(nodes['faucet_socket']['translation']==[12,0,10],'faucet_socket')
    for i,z in enumerate((2,6.4),1):
        door = f'door_faucet_{i}'
        check(nodes[door]['translation']==[10.85,0,z],door)
        check(not any(overlaps(bounds[door],b) for k,b in bounds.items()
                      if k.startswith('col_wall_1_')),door)
    phase = 'wall_phase_room_1_courtyard__room_1_faucet_vault'
    check(nodes[phase]['translation']==[6,1.4,10],phase)


def castle(nodes,bounds):
    required = {'faucet_socket','bridge_site','door_faucet_1','door_faucet_2',
                'cell_1_vault','cell_2_pantry','cell_3_workshop'}
    check_shafts(nodes,bounds)
    check_vault(nodes,bounds)
    required.update('tunnel_'+t for t in TUNNELS)
    required.update(f'room_{s}_{r}' for s,row in enumerate(ROOMS,1) for r in row.split())
    check(required<=nodes.keys(),required-nodes.keys())
    for prefix in ('col_wall_','prop_small_','prop_heavy_','wall_phase_','vis_'):
        check(any(n.startswith(prefix) for n in nodes),prefix)
    walls = {k:b for k,b in bounds.items() if k.startswith('col_wall_')}
    for s in range(1,6):
        outer = [b for k,b in walls.items() if k.startswith(f'col_wall_{s}_outer_')]
        check(len(outer)==4 and all(abs(b[0][1]-4*(s-1))<1e-6 for b in outer),s)
        for name,(lo,hi) in walls.items():
            if name.startswith(f'col_wall_{s}_'):
                check('_slab_' not in name and 4*s-4-1e-5<=lo[1]<hi[1]<=4*s+1e-5,name)
        slabs = [b for k,b in bounds.items() if k.startswith(f'vis_slab_{s}_')]
        check(slabs and all(b[0][1]==4*s-4.25 and b[1][1]==4*s-4 for b in slabs),s)
        check(len(slabs)==(5 if s==1 else 6),s)
        if s==1:
            gap = ((-5.8,-.25,9),(5.8,0,12))
            check(not any(overlaps(gap,b) for b in slabs),'bridge gap')
        if s==5:
            roof = [b for k,b in walls.items() if k.startswith('col_wall_5_roof_')]
            check(len(roof)==1 and roof[0][0][1]==19.75 and roof[0][1][1]==20,'roof')
        if s>1:
            corridor = sorted((lo[0],hi[0]) for lo,hi in slabs if lo[2]==-8 and hi[2]==-2)
            expected = [(-18,-14.4),(-9.6,-2.4),(2.4,9.6),(14.4,18)]
            check(len(corridor)==4 and all(math.dist(a,b)<1e-5 for a,b in zip(corridor,expected)),s)
            for x in (-12,0,12):
                opening = ((x-2.4,4*s-4.25,-8),(x+2.4,4*s-4,-2))
                check(not any(overlaps(opening,b) for b in slabs),(s,x))
    for name,node in nodes.items():
        x,y,z = node['translation']
        if name in ('faucet_socket','bridge_site'):
            check(y==0,name)
        elif name.startswith(('room_','tunnel_')):
            low,high = bounds[name]
            check(low[1]==4*(int(name.split('_')[1])-1),name)
            if name.startswith('tunnel_'):
                check(0<high[1]-low[1]<=.85,name)
                check(not any(overlaps((low,high),b) for b in walls.values()),name)
        elif name.startswith('wall_phase_'):
            src,dst = name.removeprefix('wall_phase_').split('__')
            check(src!=dst and 'tunnel' not in name and all(r.startswith('room_') and r in bounds
                  for r in (src,dst)),name)
            extra = node['extras']
            check((src,dst)==(extra['fromRoomId'],extra['toRoomId']),name)
            lo,hi = walls[extra['wallId']]
            check(all(a<b<c for a,b,c in zip(lo,(x,y,z),hi)),name)
            for r in (src,dst):
                low,high = bounds[r]
                check(all(a-.21<=b<=c+.21 for a,b,c in zip(low,(x,y,z),high)),name)
        elif name.startswith('prop_'):
            check(not overlaps(bounds[name],bounds['bridge_site']),name)
            for k,b in walls.items():
                check(not overlaps(bounds[name],b),(name,k))
    print(f'Castle OK: {len(nodes)} nodes, {len(walls)} solids, '+
          ', '.join(f'{sum(n.startswith(p+"_") for n in nodes)} {p}s'
                    for p in ['room','tunnel','stair_shaft','wall_phase']))


def main():
    manifest = json.loads((ROOT/'assets-manifest.json').read_text())
    files = sorted(str(p.relative_to(ROOT)) for p in ROOT.rglob('*') if p.suffix in ('.png','.glb','.svg'))
    check(files==manifest['files'],'manifest')
    textures = ['stone_masonry','wet_mortar','wood_scaffolding','rusted_iron','plaster_worn']
    expected = {'textures/lime_dust.png','textures/mortar_fog.png','castle-visual.glb'}
    expected.update(f'icons/{name}.svg' for name in ICONS)
    expected.update(f'models/{m}.glb' for m in [*MODELS,*SIZES])
    expected.update(f'textures/{m}_{k}.png' for m in textures for k in ('albedo','normal','roughness'))
    check(set(files)==expected,set(files)^expected)
    for f in files:
        if f.endswith('.svg'):
            svg = ET.parse(ROOT/f).getroot()
            ns = '{http://www.w3.org/2000/svg}'
            check(svg.tag==ns+'svg' and svg.get('viewBox')=='0 0 32 32',f)
            check(any(p.get('d','').startswith('M') and p.get('stroke')=='#e7ba72'
                      and p.get('fill')=='none' and p.get('stroke-width')=='2'
                      for p in svg.findall(ns+'path')),f)
            continue
        if f.endswith('.png'):
            dust = f.endswith(('lime_dust.png','mortar_fog.png'))
            png(ROOT/f,256 if dust else 512,'RGBA' if dust else 'L' if f.endswith('_roughness.png') else 'RGB')
            continue
        nodes,bounds = glb(ROOT/f)
        if f=='castle-visual.glb':
            castle(nodes,bounds)
        elif Path(f).stem in SIZES:
            name = Path(f).stem
            lo,hi = bounds[name]
            size = tuple(b-a for a,b in zip(lo,hi))
            check(math.dist(size,SIZES[name])<.02,(name,size))
        else:
            height = max(b[1][1] for b in bounds.values())-min(b[0][1] for b in bounds.values())
            target = {'dada_mistri':2.05,'survivor':1.75,'key_ornate':.45}.get(Path(f).stem)
            if target:
                check(abs(height-target)<.035,(f,height))
    print(f'Verified {1+len(MODELS)+len(SIZES)} GLB files, {2+3*len(textures)} PNG textures, '
          f'{len(ICONS)} SVG icons and assets-manifest.json.')


if __name__=='__main__':
    main()
