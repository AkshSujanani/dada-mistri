"""Small indexed glTF writer. Geometry is node-local, in metres."""
from math import cos, sin, tau, hypot
import struct
import json
from pathlib import Path
from textures import MATERIALS

OUT = Path(__file__).resolve().parents[1]/'apps/client/public/assets'
STONE, WET, WOOD, IRON, LIME = MATERIALS
# RGB, metalness, roughness, optional emission
palette = {
    'brass': ('dca453',.78,.31), 'bronze': ('865130',.64,.4),
    'coal': ('242027',.12,.69), 'slate': ('38434c',.1,.72),
    'ivory': ('edd8aa',0,.61), 'brick': ('ae482b',0,.88),
    'clay': ('d67245',0,.84), 'leather': ('724032',0,.78),
    'jade': ('236456',.23,.19), 'canvas': ('b79569',0,.9),
    'red': ('9d352b',0,.79), 'blue': ('28505c',0,.81),
    'skin': ('a56042',0,.82), 'ash': ('7a958b',0,.86),
    'silver': ('abc1bf',.57,.32), 'hair': ('cad0bb',0,.8),
    'moon': ('6685a5',0,.35,[.055,.12,.215]),
    'fire': ('ffd582',0,.38,[1,.395,.08]),
    'spirit': ('d4fffa',.14,.2,[.49,1,.9]),
    'zone': ('ffffff',0,1)
}


def sub(a,b):
    return tuple(x-y for x,y in zip(a,b))


def cross(a,b):
    x,y,z = a
    u,v,w = b
    return y*w-z*v,z*u-x*w,x*v-y*u


def unit(a):
    length = hypot(*a)
    return tuple(x/length for x in a)


class Mesh:
    def __init__(self):
        self.parts = {}

    def face(self,m,*points):
        pos,norm,uv,idx = self.parts.setdefault(m,([],[],[],[]))
        n = unit(cross(sub(points[1],points[0]),sub(points[2],points[0])))
        axis = max(range(3),key=lambda i:abs(n[i]))
        start = len(pos)
        for p in points:
            x,y,z = p
            pos.append(p)
            norm.append(n)
            u,v = [(z,-y),(x,z),(x,-y)][axis]
            repeat = 2 if m in (IRON,WOOD) else 4
            uv.append((u/repeat,v/repeat))
        for k in range(2,len(points)):
            idx.extend([(start,),(start+k-1,),(start+k,)])

    def box(self,m,x,y,z,w,h,d,angle=0):
        # Rotate around the local Z axis.
        c,s = cos(angle),sin(angle)
        p = [(x+i*w*c-j*h*s,y+j*h*c+i*w*s,z+k*d)
             for k in (-.5,.5) for i,j in ((-.5,-.5),(.5,-.5),(.5,.5),(-.5,.5))]
        for ids in ((3,2,1,0),(4,5,6,7),(0,1,5,4),(1,2,6,5),(2,3,7,6),(3,0,4,7)):
            self.face(m,*(p[i] for i in ids))

    def turn(self,m,x,y,z,profile,depth=1,n=16,front=False,tilt=0,caps=True):
        """Lathe a sequence of (height, radius) points about Y or Z."""
        rows = []
        for height,r in profile:
            row = []
            for i in range(n):
                u,v = r*cos(tau*i/n),r*sin(tau*i/n)*depth
                a,b = (-v,height) if front else (height,v)
                row.append((x+u*cos(tilt)-a*sin(tilt),y+a*cos(tilt)+u*sin(tilt),z+b))
            if rows:
                prev = rows[-1]
                for i in range(n):
                    self.face(m,prev[i-1],row[i-1],row[i],prev[i])
            rows.append(row)
        if caps:
            self.face(m,*rows[0])
            self.face(m,*reversed(rows[-1]))

    def ball(self,m,x,y,z,w,h,d,tilt=0,n=12):
        self.turn(m,x,y,z,[(h*sin(i*.35),w*cos(i*.35)) for i in range(-4,5)],
                  d/w,n,tilt=tilt)

    def ring(self,m,x,y,z,r,t,front=True,n=24):
        self.turn(m,x,y,z,[(t*sin(i*tau/8),r+t*cos(i*tau/8)) for i in range(9)],
                  n=n,front=front,caps=False)


class Scene:
    def __init__(self):
        self.doc = dict(asset=dict(version='2.0',generator='Dada Mistri masonry works'),
                        scene=0,scenes=[dict(nodes=[])],nodes=[],meshes=[],materials=[],
                        bufferViews=[],accessors=[])
        self.data = bytearray()
        self.ids = {}

    def add(self,key,value):
        items = self.doc.setdefault(key,[])
        items.append(value)
        return len(items)-1

    def view(self,data,**kwargs):
        start = len(self.data)
        self.data.extend(data)
        self.data.extend(bytes(-len(data)%4))
        return self.add('bufferViews',dict(buffer=0,byteOffset=start,byteLength=len(data),**kwargs))

    def texture(self,name):
        img = self.add('images',dict(name=name,mimeType='image/png',
                       bufferView=self.view((OUT/'textures'/f'{name}.png').read_bytes())))
        return dict(index=self.add('textures',dict(source=img)))

    def material(self,m):
        if m in self.ids:
            return self.ids[m]
        pbr = {}
        mat = dict(name=m,pbrMetallicRoughness=pbr)
        if m in MATERIALS:
            pbr.update(baseColorTexture=self.texture(m+'_albedo'),
                       metallicRoughnessTexture=self.texture(m+'_roughness'),
                       metallicFactor=.74 if m==IRON else 0)
            mat['normalTexture'] = self.texture(m+'_normal')
        else:
            color,metal,rough,*light = palette[m]
            rgb = [(v/255)**2.2 for v in bytes.fromhex(color)]
            pbr.update(baseColorFactor=rgb+[int(m!='zone')],roughnessFactor=rough,metallicFactor=metal)
            if light:
                mat['emissiveFactor'] = light[0]
            if m=='zone':
                mat['alphaMode'] = 'BLEND'
        self.ids[m] = self.add('materials',mat)
        return self.ids[m]

    def array(self,rows):
        size = len(rows[0])
        index = size==1
        fmt = ('H' if max(rows)[0]<65535 else 'I') if index else 'f'
        values = [v for row in rows for v in row]
        raw = struct.pack(f'<{len(values)}{fmt}',*values)
        cols = list(zip(*struct.iter_unpack('<'+fmt*size,raw)))
        return self.add('accessors',dict(bufferView=self.view(raw,target=34963 if index else 34962),
                        count=len(rows),type=['','SCALAR','VEC2','VEC3'][size],
                        componentType=dict(f=5126,H=5123,I=5125)[fmt],
                        min=list(map(min,cols)),max=list(map(max,cols))))

    def node(self,name,xyz=(0,0,0),mesh=None,**extras):
        node = dict(name=name,translation=xyz,extras=extras)
        if mesh:
            parts = []
            for m,(p,n,t,f) in mesh.parts.items():
                attrs = dict(POSITION=self.array(p),NORMAL=self.array(n),TEXCOORD_0=self.array(t))
                parts.append(dict(attributes=attrs,indices=self.array(f),material=self.material(m)))
            node['mesh'] = self.add('meshes',dict(name=name,primitives=parts))
        self.doc['scenes'][0]['nodes'].append(self.add('nodes',node))

    def save(self,path):
        self.doc['buffers'] = [dict(byteLength=len(self.data))]
        raw = json.dumps(self.doc,separators=(',',':'),allow_nan=False).encode()
        raw += b' '*(-len(raw)%4)
        with (OUT/path).open('wb') as out:
            out.write(struct.pack('<4s4I',b'glTF',2,28+len(raw)+len(self.data),len(raw),0x4e4f534a))
            out.write(raw)
            out.write(struct.pack('<I4s',len(self.data),b'BIN\0'))
            out.write(self.data)
