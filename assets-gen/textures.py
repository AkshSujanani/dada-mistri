"""Periodic material synthesis. All relief and colour share the same masks."""
from PIL import Image, ImageDraw
from math import sin, cos, pi, hypot, exp, sqrt
from random import Random

N = 512
MATERIALS = ['stone_masonry', 'wet_mortar', 'wood_scaffolding', 'rusted_iron', 'plaster_worn']


def noise(rng, w, h=None):
    # Interpolate through a halo of wrapped samples, including at corners.
    h = h or w
    grid = Image.frombytes('L', (w, h), rng.randbytes(w*h))
    tile = Image.new('L', (3*w, 3*h))
    for i in range(3):
        for j in range(3):
            tile.paste(grid, (i*w, j*h))
    return [v/127.5-1 for v in tile.resize((N,N), Image.Resampling.BICUBIC,
                                           box=(w,h,2*w,2*h)).tobytes()]


def cracks(rng):
    mask = Image.new('L', (N,N))
    pen = ImageDraw.Draw(mask)

    def branch(x,y,a,length):
        for _ in range(length):
            a += rng.uniform(-.43,.43)
            b = a + rng.uniform(-.65,.65)
            u,v = x+5*cos(b), y+5*sin(b)
            for dx in (-N,0,N):
                for dy in (-N,0,N):
                    pen.line((x+dx,y+dy,u+dx,v+dy), 240, 1+(length>30))
            if length>20 and rng.random()<.1:
                branch(x,y,a+1, rng.randrange(4,20))
            x,y = u,v
    for _ in range(13):
        branch(rng.randrange(N),rng.randrange(N),rng.random()*6,42)
    return mask


def clip(v):
    return min(1,max(0,v))


def byte(v):
    return int(min(255,max(0,v)))


def generate(path):
    rng = Random(1905)
    cloud, patch, grit, sand, grain = [noise(rng,s) for s in (5,17,62,177,N)]
    flow, fiber, rings = noise(rng,64,5), noise(rng,9,4), noise(rng,250,6)
    fissure = list(cracks(rng).tobytes())
    blocks = [rng.uniform(-17,17) for _ in range(32)]
    for material in MATERIALS:
        rgb, rough, relief = bytearray(), bytearray(), []
        for i in range(N*N):
            y,x = divmod(i,N)
            a,b,c,d,e = cloud[i],patch[i],grit[i],sand[i],grain[i]
            f = a*.42+b*.26+c*.17+d*.1+e*.05
            l = 42*f+9*d+8*e
            h = 2*f+.45*d+.22*e
            r = 195+45*f+15*e
            if material in MATERIALS[:2]:
                v = (y+1.7*c+d+.45*e)%N
                row = int(v//64)
                u = (x+64*(row%2)+2*b+1.6*d+.6*e)%N
                edge = min(32-abs(v%64-32),64-abs(u%128-64))
                face = clip((edge-1.2)/4)
                l += blocks[row*4+int(u//128)]*face-60*(1-face)+12*exp(-abs(edge-6))
                h += 7*face
                base = (144+9*b,132,114-10*a)
                if material=='wet_mortar':
                    wet = clip(.45+flow[i]*.67+fiber[i]*.63+a*.4)
                    moss = clip(2*f+.2+flow[i]*.34)
                    base = (101-24*moss,107+4*moss,99-46*moss)
                    l -= 16*wet
                    r -= 146*wet
                    h += moss*2
            elif material=='wood_scaffolding':
                v = y%64
                seam = clip(min(v,64-v)/3)
                knot = hypot((x+row_offset(y))%512-256,(v-32)*3)
                line = sin((y+4*fiber[i]+2*b+9*exp(-knot/20))*pi/2)
                streak = rings[(x*N+y)%len(rings)]
                l += 19*line+24*streak-63*(1-seam)-40*exp(-knot/10)+blocks[y//64]
                h += .9*line+streak+seam*6
                base = (142,94,56)
                nail = hypot(abs(x-256)-242,v-32)
                if nail<5:
                    base = (49,43,36)
                    l = 8*e+58*(nail<3)
                    h = 2-nail
                    r = 93
            elif material=='rusted_iron':
                rust = clip(4*f+.55*d+.38*e-.22)
                pit = clip(3*d+1.6*e-2)
                base = (58+86*rust,65+4*rust,71-44*rust)
                r = 82+138*rust+23*d
                l -= 41*pit
                h += 2*rust-3*pit
            else:
                crack = fissure[i]/255
                chip = clip(-5*f+d-1.85)
                base = (215,204,180-16*b)
                l -= 100*crack+53*chip
                h -= 3*crack+4*chip
            rgb.extend(byte(k+l) for k in base)
            rough.append(byte(r))
            relief.append(h)
        normal = bytearray()
        for i in range(N*N):
            y,x = divmod(i,N)
            dx = relief[y*N+(x-1)%N]-relief[y*N+(x+1)%N]
            dy = relief[(i-N)%(N*N)]-relief[(i+N)%(N*N)]
            scale = 127/sqrt(dx*dx+dy*dy+16)
            normal.extend(byte(128+k*scale) for k in (dx,dy,4))
        for suffix,mode,data in [('albedo','RGB',rgb),('normal','RGB',normal),('roughness','L',rough)]:
            # Keep the required 512px RGB/L format. Repeated texels compress well
            # and preserve the filtered samples without quantizing normal vectors.
            image = Image.frombytes(mode,(N,N),bytes(data))
            filtered = image.resize((256,256), Image.Resampling.LANCZOS)
            filtered.resize(image.size, Image.Resampling.NEAREST).save(
                path/f'{material}_{suffix}.png', optimize=True)
    dust = Image.new('RGBA',(256,256))
    for y in range(256):
        for x in range(256):
            i = 2*(x+N*y)
            density = .65+.31*cloud[i]+.23*patch[i]+.17*grit[i]+.08*grain[i]
            fade = clip(1-hypot(x-127.5,y-127.5)/126)
            dust.putpixel((x,y),(250,239,208,byte(283*density*fade**1.6)))
    dust.save(path/'lime_dust.png')

    # Twist the underlying noise more tightly near the cloud's centre.
    fog = Image.new('RGBA',(256,256))
    for y in range(256):
        for x in range(256):
            u,v = (x-127.5)/126,(y-127.5)/126
            r = hypot(u,v)
            angle = 4*exp(-2*r*r)
            a,b = cos(angle),sin(angle)
            i = int(256+212*(a*u-b*v))+N*int(256+212*(b*u+a*v))
            density = clip(.58+.48*cloud[i]+.31*patch[i]+.16*grit[i]+.04*grain[i])
            fade = clip((1-r)*1.55)
            light = int(44*density)
            fog.putpixel((x,y),(200+light,211+light,184+light,byte(240*density*fade**2*(3-2*fade))))
    fog.save(path/'mortar_fog.png')


def row_offset(y):
    return (y//64)*173
