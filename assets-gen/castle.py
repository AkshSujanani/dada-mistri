"""Castle plan. Horizontal walls run along X. A vertical wall runs along Z."""
from math import pi, sin, cos, tau, atan2, hypot
from mesh import Scene, Mesh, STONE, WOOD, IRON, WET, LIME
from models import bucket, bricks

ROOMS = [
    ['foyer','alcove','courtyard','antechamber','faucet_vault'],
    ['quarters','dining','gallery'],
    ['workshop','kiln','supply'],
    ['hall_north','hall_south','hidden_stash'],
    ['attic_west','belfry']
]
# X centre and allowed departure storeys, in ascending order.
SHAFTS = {
    'west_north': (-13.3, (1,2)),
    'west_south': (-10.7, (3,4)),
    'central_north': (-1.3, (1,2,3,4)),
    'central_south': (1.3, (1,2,3,4)),
    'east_north': (10.7, (2,3)),
    'east_south': (13.3, (1,2,3,4)),
}


def block(m,w,h,d):
    mesh = Mesh()
    mesh.box(m,0,h/2,0,w,h,d)
    return mesh


def gear(mesh,x,y,z,r,teeth):
    mesh.ring('bronze',x,y,z,r*.85,r*.106)
    mesh.turn('brass',x,y,z,[(-.11,.21*r),(.11,.21*r)],front=True)
    for i in range(teeth):
        a = i*tau/teeth
        mesh.box(IRON,x+r*cos(a),y+r*sin(a),z,r*.21,2.8*r/teeth,.16,a)
        if i%2==0:
            mesh.box('bronze',x+.48*r*cos(a),y+.48*r*sin(a),z,r*.76,.071,.086,a)


def stringer(m,material,x,y,z,run,rise,width,height):
    # Rotate a rectangular beam about X, from the lower to the upper landing.
    a = atan2(rise,run)
    c,s = cos(a),sin(a)
    length = hypot(run,rise)
    temp = Mesh()
    temp.box(material,0,0,0,width,height,length)
    points = [(x+i,y+j*c+k*s,z-j*s+k*c) for i,j,k in temp.parts[material][0]]
    for i in range(0,len(points),4):
        m.face(material,*points[i:i+4])


def stairs(scene):
    for name,(x,storeys) in SHAFTS.items():
        m = Mesh()
        for sign in (-1,1):
            stringer(m,WOOD,sign*.78,1.84,0,5.86,3.91,.17,.21)
            stringer(m,WOOD,sign*.89,2.96,0,5.85,3.9,.103,.092)
            stringer(m,IRON,sign*.89,2.49,0,5.79,3.86,.035,.035)
        for i in range(20):
            y,z = i*.2,i*.3-2.85
            m.box(WOOD,0,y+.1,z,1.9,.2,.3)
            m.box('bronze',0,y+.199,z-.133,1.9,.004,.026)
            if i%4==0 or i==19:
                for sign in (-1,1):
                    m.box(IRON,sign*.89,y+.579,z,.064,1.06,.064)
                    m.box('brass',sign*.89,y+1.045,z,.103,.117,.115)
        flights = [dict(start=[x,4*s-4,-8],end=[x,4*s,-2]) for s in storeys]
        scene.node('stair_shaft_'+name,(x,4*storeys[0]-4,-5),m,
                   flights=flights,pivotAxis=[0,1,0])


def cell():
    m = Mesh()
    m.box(WET,0,1.34,-1.12,2.5,2.68,.23)
    for s in (-1,1):
        m.box(STONE,s*1.14,1.34,0,.23,2.68,2.24)
    for h in (.125,2.55):
        m.box(STONE,0,h,1.08,2.5,.25,.28)
    for i in range(-5,6):
        m.turn(IRON,i*.19,0,1.08,[(.22,.037),(2.46,.037)],n=8)
    for h in (.51,1.23,2.19):
        m.box(IRON,0,h,1.08,2.17,.084,.094)
    m.box('brass',.37,1.23,1.13,.245,.303,.065)
    m.box('coal',.37,1.23,1.17,.059,.125,.028)
    return m


class Floor:
    def __init__(self,scene,s):
        self.scene,self.s,self.y = scene,s,(s-1)*4
        self.trim = Mesh()
        self.finish = LIME if s>=4 else STONE
        self.serial = 0

    def put(self,name,x,y,z,m=None,**extra):
        self.scene.node(name,(x,self.y+y,z),m,storey=self.s,**extra)

    def solid(self,tag,material,x,y,z,w,h,d):
        self.serial += 1
        name = f'col_wall_{self.s}_{tag}_{self.serial:02}'
        self.put(name,x,y,z,block(material,w,h,d),kind=tag)
        return name

    def room(self,id,x0,x1,z0,z1):
        self.put(f'room_{self.s}_{id}',(x0+x1)/2,0,(z0+z1)/2,
                 block('zone',x1-x0,3.75,z1-z0),boundsOnly=True)

    def shell(self):
        s = self.s
        for sign in (-1,1):
            self.solid('outer',self.finish,0,0,13.8*sign,36,3.75,.4)
            self.solid('outer',self.finish,17.8*sign,0,0,.4,3.75,27.2)
        # Disjoint rectangles avoid solid collision across the stairwells.
        def slab(x0,x1,z0,z1):
            mat = WOOD if s==5 else WET if s==1 and z0>=2 else STONE
            self.serial += 1
            self.put(f'vis_slab_{s}_{self.serial:02}',(x0+x1)/2,-.25,(z0+z1)/2,
                     block(mat,x1-x0,.25,z1-z0),kind='slab')

        if s==1:
            slab(-18,18,-14,2)
            slab(-18,-5.8,2,14)
            slab(5.8,18,2,14)
            slab(-5.8,5.8,2,9)
            slab(-5.8,5.8,12,14)
        else:
            slab(-18,18,-14,-8)
            slab(-18,18,-2,14)
            for a,b in [(-18,-14.4),(-9.6,-2.4),(2.4,9.6),(14.4,18)]:
                slab(a,b,-8,-2)
        if s==5:
            self.solid('roof',WOOD,0,3.75,0,36,.25,28)
        m = self.trim
        for sign in (-1,1):
            for h,width in [(.18,.28),(3.39,.16),(3.59,.22)]:
                m.box(WOOD if s>=4 else WET,0,h,sign*13.55,35.2,width,.145)
                m.box(WOOD if s>=4 else WET,sign*17.55,h,0,.145,width,27.2)
            for x in (-16,-9,-4,4,9,16):
                z = sign*13.41
                m.box(WOOD if s>=3 else STONE,x,1.84,z,.46,3.68,.38)
                for y in (.28,3.28):
                    m.box('bronze',x,y,z,.55,.14,.47)
                m.box(IRON,x,2.16,sign*13.09,.084,.113,.71)
                m.turn('bronze',x,2.15,sign*12.81,[(0,.069),(.16,.173)])
                m.ball('fire',x,2.43,sign*12.81,.087,.19,.087,n=8)
        # Moonlit recesses with stone sills and iron mullions on the long walls.
        for sign in (-1,1):
            for z in (-9,-3,3,9):
                x = 17.53*sign
                m.box(WET,x,1.96,z,.18,2.33,1.53)
                m.box('moon',x-.095*sign,2,z,.021,1.9,1.04)
                m.box(STONE,x,.84,z,.42,.19,1.76)
                for h in (1.48,2.46):
                    m.box(IRON,x-.117*sign,h,z,.054,.049,1.13)
                for offset in (-.41,-.2,0,.2,.41):
                    m.box(IRON,x-.117*sign,2,z+offset,.05,1.96,.041)
        # Colour and brass stud count distinguish the floor at the landing.
        for x in (-12,0,12):
            z = 13.4
            cloth = ['red','blue','leather','jade','slate'][s-1]
            m.box('brass',x,3.05,z,1.68,.063,.063)
            m.box(cloth,x,2.13,z,1.28,1.83,.036)
            m.face(cloth,(x-.64,1.22,z),(x+.64,1.22,z),(x,.69,z))
            for j in range(s):
                m.box('brass',x+.174*(j-(s-1)/2),1.53,z-.027,.091,.091,.025,pi/4)
            for angle in (-pi/4,pi/4):
                m.box('canvas',x,2.27,z-.026,.84,.056,.024,angle)
            m.ring('brass',x,2.27,z-.052,.313,.021)
        if s==5:
            for x in range(-15,16,5):
                m.box(WOOD,x,3.53,0,.27,.42,27.2)
                for z in (-12,-6,0,6,12):
                    m.box(IRON,x,3.53,z,.3,.45,.13)

    def partition(self,fixed,start,end,gaps,vertical=False,phase=None,depth=.4,mat=None):
        def xyz(u,y,v=0):
            return (fixed+v,y,u) if vertical else (u,y,fixed+v)

        def size(w,h,d):
            return (d,h,w) if vertical else (w,h,d)

        def segment(a,b,y,thickness,tag):
            return self.solid(tag,mat or self.finish,*xyz((a+b)/2,y),*size(b-a,3.75-y,thickness))

        left = start
        for u,tunnel in sorted(gaps)+[(end,None)]:
            half = 0 if u==end else .68 if tunnel else 1.15
            if u-half>left:
                wall = segment(left,u-half,0,depth,'partition')
                if phase and left<phase[0]<u-half:
                    pos,a,b = phase
                    for src,dst in [(a,b),(b,a)]:
                        first,last = [f'room_{self.s}_{id}' for id in (src,dst)]
                        self.put('wall_phase_'+first+'__'+last,*xyz(pos,1.4),
                                 fromRoomId=first,toRoomId=last,wallId=wall)
            if u==end:
                break
            left = u+half
            if tunnel:
                segment(u-half,u+half,.84,1.8,'crawl_lintel')
                for sign in (-1,1):
                    self.solid('crawl_jamb',WET,*xyz(u+sign*.78,0),*size(.2,.84,1.8))
                self.put(f'tunnel_{self.s}_{tunnel}',*xyz(u,0),block('zone',*size(1.36,.84,1.8)),
                         boundsOnly=True)
            else:
                segment(u-half,u+half,2.68,depth,'lintel')
                # Voussoirs on both faces, with a protruding brass keystone.
                for i in range(13):
                    a = (i+.5)*pi/13
                    for side in (-1,1):
                        x,y,z = xyz(u+1.22*cos(a),2.6+.79*sin(a),side*(depth/2+.055))
                        w,h = .3,.27
                        if vertical:
                            self.trim.box('brass' if i==6 else WET,x,y,z,.13,h,w)
                        else:
                            self.trim.box('brass' if i==6 else WET,x,y,z,w,h,.13,a)
                for sign in (-1,1):
                    self.trim.box(WET,*xyz(u+1.23*sign,1.32),*size(.175,2.64,depth+.19))

    def plan(self):
        s = self.s
        names = ROOMS[s-1]
        if s==1:
            self.room('foyer',-17.6,17.6,-13.6,1.8)
            self.room('alcove',-17.6,-6.2,2.2,13.6)
            self.room('courtyard',-5.8,5.8,2.2,13.6)
            self.room('antechamber',6.2,17.6,2.2,6.2)
            self.room('faucet_vault',6.2,17.6,6.6,13.6)
            self.partition(2,-17.6,17.6,[(-11,''),(0,''),(12,'')],phase=(-15,'foyer','alcove'))
            self.partition(-6,2.2,13.6,[(4,''),(7,'crypt_bypass')],True,(8.35,'alcove','courtyard'))
            self.partition(6,2.2,13.6,[],True,(10,'courtyard','faucet_vault'),mat=WET)
            self.partition(6.4,6.2,17.6,[(12,'')],mat=WET)
            self.vault()
        elif s==5:
            self.room(names[0],-17.6,5.8,-13.6,13.6)
            self.room(names[1],6.2,17.6,-13.6,13.6)
            self.partition(6,-13.6,13.6,[(-10,''),(2,''),(9,'rafter_crawl')],True,(-5,*names))
        else:
            for x,id in zip([-12,0,12],names):
                self.room(id,x-5.8,x+5.8,-13.6,13.6)
            crawls = {2:['portrait_crawl',None],3:[None,'flue_crawl'],4:['vent_a','vent_b']}
            for i,x in enumerate((-6,6)):
                gaps = [(-10,''),(2+i*2,'')]
                if crawls[s][i]:
                    gaps.append((9,crawls[s][i]))
                self.partition(x,-13.6,13.6,gaps,True,(-5,names[i],names[i+1]))
            if s==4:
                for x in (-12,0,12):
                    self.partition(6,x-5.8,x+5.8,[(x+2,'')])
                    self.partition(10.8,x-5.8,x+5.8,[(x-2,'')])
                    self.partition(-.4,x-5.8,x+5.8,[(x-2,'')])

    def vault(self):
        for i,z in enumerate((2,6.4),1):
            m = Mesh()
            for k in range(10):
                m.box(WOOD,.115+k*.23,1.34,0,.228,2.68,.18)
            for h in (.31,1.46,2.35):
                m.box(IRON,1.15,h,0,2.3,.145,.224)
                for j in range(7):
                    m.turn('brass',.17+j*.321,h,0,[(-.13,.03),(.13,.03)],n=8,front=True)
            m.box('bronze',1.87,1.12,-.111,.31,.44,.063)
            m.box('coal',1.87,1.12,-.154,.061,.141,.033)
            gear(m,.88,1.71,-.21,.41,12)
            self.put(f'door_faucet_{i}',10.85,0,z,m)
        m = Mesh()
        m.turn(IRON,0,0,0,[(0,.18),(.14,.18),(.21,.091),(1.2,.091)])
        m.turn('brass',0,1,0,[(-.47,.078),(.08,.094)],front=True)
        m.turn('bronze',0,.79,-.45,[(0,.084),(.24,.084)])
        m.ring('red',0,1.24,0,.23,.033,False)
        for a in (0,pi/2):
            m.box('red',0,1.24,0,.43 if a else .036,.044,.036 if a else .43)
        self.put('faucet_socket',12,0,10,m)
        self.put('bridge_site',0,0,10.5,block('zone',11.6,2.5,3),
                 boundsOnly=True,exit=[0,0,13],gapZ=[9,12])
        m = Mesh()
        for z in (9,12):
            m.box(WET,0,-3.12,z,11.6,5.74,.34)
        for x in (-5.8,5.8):
            m.box(WET,x,-3.12,10.5,.32,5.74,3)
        for s in (-1,1):
            for j in range(4):
                m.box(STONE,s*(1.75+j*1.13),.09,8.86,1.11,.18,.46)
        m.box('coal',0,-6,10.5,11.6,.2,3)
        self.put('vis_chasm',0,0,0,m)

    def furnish(self):
        s = self.s
        if s<=3:
            self.put(['cell_1_vault','cell_2_pantry','cell_3_workshop'][s-1],
                     -15,0,-11.9,cell())
        def prop(kind,x,z,m,heavy=False,y=0):
            tier = 'heavy' if heavy else 'small'
            self.put(f'prop_{tier}_{kind}_{s}_{x}_{z}',x,y,z,m)

        for x,z in [(-9,-4),(4,-7),(15,-6),(-16,4),(9,5)]:
            if s==1 and x==9:
                continue
            m = Mesh()
            m.turn(WOOD,0,0,0,[(.42,.25),(.49,.25)],n=10)
            for i in (-1,1):
                for j in (-1,1):
                    m.box(WOOD,i*.132,.21,j*.132,.056,.42,.056)
            prop('stool',x,z,m)
        for x,z in [(-16,-6),(3,-4),(14,-10)]:
            m = Mesh()
            bucket(m)
            prop('bucket',x,z,m,True)
            prop('brick',x+1,z,block('brick',.34,.09,.17))
        for x,z in [(-9,12),(16,-2),(4,7)]:
            m = Mesh()
            m.box(WOOD,0,1.05,-.29,1.58,2.1,.08)
            for sign in (-1,1):
                m.box(WOOD,sign*.76,1.05,0,.09,2.1,.61)
            for j in range(5):
                m.box(WOOD,0,.046+j*.5,0,1.65,.09,.66)
                if j<4:
                    for k in range(6):
                        m.box(['red','blue','leather'][k%3],-.56+k*.14,.26+j*.5,0,.125,.33,.31)
            prop('cabinet',x,z,m,True)
        if s in (3,5):
            for x in (-13,-9,12):
                m = Mesh()
                for i in range(4):
                    for j in range(3):
                        m.box(WOOD,0,.1+i*.205,j*.22,2.9,.2,.216)
                prop('timber',x,7,m,True)
        if s==2:
            m = Mesh()
            m.box(WOOD,0,.96,0,2.5,.13,6)
            m.box('red',0,1.033,0,.73,.013,6.04)
            for sign in (-1,1):
                for z in (-2.6,2.6):
                    m.turn(WOOD,sign,0,z,[(0,.139),(.1,.145),(.22,.082),(.69,.093),(.9,.164)])
                for z in range(2,8):
                    bowl = Mesh()
                    bowl.turn('ivory',0,0,0,[(0,.084),(.1,.174),(.11,.16),(.02,.073)])
                    prop('bowl',sign,z,bowl,y=1.025)
            self.put('vis_banquet_table',0,0,4.6,m)
            for x in (-12,-7,0,7,12):
                m = Mesh()
                m.box('brass',0,0,0,1.73,2.4,.078)
                m.box('leather',0,0,.05,1.58,2.24,.05)
                m.ball('coal',0,-.58,.085,.65,.51,.024)
                m.ball('canvas',0,.17,.09,.357,.478,.033)
                m.ball('red',0,.584,.096,.458,.211,.045,.16)
                self.put(f'vis_portrait_{x}',x,1.99,-13.55,m)
        if s==3:
            m = Mesh()
            for x in (-2,0,2):
                for z in (-.7,.7):
                    m.box(WOOD,x,1.59,z,.145,3.18,.145)
            for z in (-.7,.7):
                m.box(WOOD,0,1.53,z,4.89,.145,.163,.61)
                m.box(WOOD,0,1.53,z,4.89,.145,.163,-.61)
            for h in (.43,1.67,2.86):
                m.box(WOOD,0,h,0,4.37,.14,1.56)
            self.put('vis_workshop_scaffolding',-12,0,3,m)
            m = Mesh()
            bricks(m)
            prop('bundle',-11,3,m,True,.5)
            m = Mesh()
            m.turn(WET,0,0,0,[(0,1.34),(1.35,1.34),(2.1,.71),(2.4,.39),(3.75,.39)])
            m.box('coal',0,.64,1.28,1.14,.88,.16)
            m.box('fire',0,.59,1.377,.95,.62,.03)
            for i in range(-3,4):
                m.box(IRON,i*.136,.62,1.41,.053,.74,.06)
            self.put('vis_kiln',0,0,9,m)
        if s==5:
            m = Mesh()
            for x,y,r in [(-2,2,1.23),(0,1.25,.82),(1.79,1.94,1.02)]:
                gear(m,x,y,0,r,20)
                m.box(IRON,x,2,-.24,.19,3.48,.14)
            for x in (-3.7,3.7):
                m.box(IRON,x,2,0,.039,3.47,.039)
                m.turn('bronze',x,.31,0,[(0,.26),(.71,.26),(.9,.075)])
            self.put('vis_belfry_clockwork',12,0,10,m)
        self.put(f'vis_arches_sconces_{s}',0,0,0,self.trim)


def generate():
    scene = Scene()
    for s in range(1,6):
        floor = Floor(scene,s)
        floor.shell()
        floor.plan()
        floor.furnish()
    stairs(scene)
    scene.save('castle-visual.glb')
    return len(scene.doc['nodes'])
