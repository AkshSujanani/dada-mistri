"""Costumes, tools and supplies. Characters face +Z."""
from math import pi, cos, sin, tau
from mesh import Mesh, Scene, IRON, STONE, WOOD


def bucket(m,x=0,y=0,z=0):
    m.turn(IRON,x,y,z,[(0,.14),(.32,.19),(.34,.19),(.34,.17),(.03,.125)])
    for h,r in [(.035,.15),(.31,.19)]:
        m.ring('silver',x,y+h,z,r,.012,False)
    for s in (-1,1):
        m.box('bronze',x+s*.185,y+.365,z,.023,.19,.03)
    m.box('leather',x,y+.46,z,.39,.035,.035)


def bricks(m):
    for i in range(3):
        for j in range(2):
            m.box(['brick','clay'][(i+j)%2],0,.043+.089*i,.084*(2*j-1),.35,.086,.163)
    for x in (-.107,.107):
        m.box('canvas',x,.133,0,.028,.27,.34)


def hammer(m,x,y,z):
    m.turn('leather',x,y,z,[(-.16,.022),(-.135,.028),(.11,.024),(.16,.032)],n=10)
    m.box(IRON,x,y-.19,z,.26,.083,.075)
    m.box('silver',x-.115,y-.19,z,.045,.097,.088)
    m.box('brass',x,y-.19,z,.064,.091,.08)


def person(ghost):
    scene = Scene()
    body = Mesh()
    skin,suit,hair = ('ash','slate','hair') if ghost else ('skin','blue','coal')
    width = 1.23 if ghost else 1
    # Local limb pivots allow rigid walk cycles without skinning.
    for s,side in [(-1,'right'),(1,'left')]:
        leg = Mesh()
        leg.turn('slate' if not ghost else 'coal',0,0,0,
                 [(-.7,.069),(-.53,.083),(-.4,.077),(-.36,.096),(-.1,.115),(.05,.1)],1.1)
        leg.turn('leather',0,0,0,[(-.82,.085),(-.63,.092),(-.61,.103),(-.585,.1)])
        leg.ball('leather',0,-.79,.044,.096,.069,.156)
        leg.box('coal',0,-.846,.043,.185,.04,.291)
        for j in range(3):
            leg.box('canvas',0,-.72+.03*j,.086,.099,.01,.018)
        scene.node('leg_'+side,(s*.118*width,.866,.04*s),leg)
        arm = Mesh()
        reach = .72 if ghost else .59
        arm.ball(suit,s*.04,-.09,0,.116*width,.19,.123,s*.26)
        arm.turn(suit,s*.077,-.17,0,[(-.19,.083),(-.143,.1),(.08,.115)],tilt=s*.14)
        arm.turn(skin,s*.11,-.3,.04,[(.29-reach,.052),(-.12,.078),(0,.08)],tilt=s*.09)
        arm.turn('canvas',s*.1,-.32,0,[(-.036,.09),(.026,.096)])
        arm.ball(skin,s*.13,-reach,.085,.065,.095,.074)
        arm.ball(skin,s*.077,-reach,.128,.033,.063,.033,s*.38)
        for j in range(4):
            arm.ball(skin,s*.13,-reach+.045-j*.028,.144,.049,.018,.022,n=8)
        if ghost and s==-1:
            hammer(arm,-.13,-reach,.134)
        shoulder = 1.585 if ghost else 1.395
        scene.node('arm_'+side,(s*.234*width,shoulder,0),arm)
    body.turn(suit,0,0,0,[(.77,.23*width),(.92,.22*width),(1.04,.193*width),
              (shoulder-.13,.263*width),(shoulder,.26*width),(shoulder+.055,.118)],.65)
    body.turn('leather',0,.965,0,[(-.036,.238*width),(.036,.229*width)],.69)
    body.box('brass',0,.97,.168*width,.098,.056,.026)
    body.turn(skin,0,shoulder,0,[(0,.09),(.18,.084)])
    head = Mesh()
    head.ball(skin,0,0,0,.14,.175,.142)
    head.ball(skin,0,-.068,.04,.119,.108,.103)
    head.ball(skin,0,-.034,.14,.031,.052,.035)
    for s in (-1,1):
        head.ball(skin,s*.138,-.025,0,.032,.053,.027)
        head.ball('coal',s*.057,.004,.128,.045,.027,.015)
        head.ball('spirit' if ghost else 'ivory',s*.057,.003,.14,.029,.015,.009)
        if not ghost:
            head.ball('coal',s*.057,.003,.148,.011,.014,.004)
        head.ball(hair,s*.057,.036,.133,.056,.014,.017,s*.23)
    if ghost:
        for s in (-1,1):
            head.ball(hair,s*.05,-.09,.145,.065,.024,.019,-s*.32)
            body.box('leather',s*.128,1.491,.179,.045,.295,.042,-s*.23)
            body.box('brass',s*.106,1.38,.216,.026,.026,.02)
        head.turn(hair,0,-.138,.064,[(-.102,.029),(-.055,.092),(.027,.115)],.76)
        head.ball('red',0,.136,0,.174,.119,.168)
        for i in range(4):
            head.ball('red' if i!=1 else 'brick',0,.095+i*.032,0,
                      .186-i*.008,.055,.179-i*.005,(-1)**i*.19)
        head.ball('brass',0,.131,.181,.035,.047,.015)
        head.ball('jade',0,.132,.193,.019,.03,.008)
        body.turn('leather',0,0,.118,[(.565,.255),(.99,.213),(1.39,.157)],.58)
        body.box('bronze',0,1.082,.241,.237,.132,.024)
        for i in range(5):
            body.box('canvas',-.094+i*.047,1.134,.256,.024,.007,.006)
        scene.node('turban_and_beard',(0,1.79,.064),head)
    else:
        head.ball(hair,0,.075,-.047,.157,.133,.162)
        head.ball(hair,.094,.103,.082,.083,.064,.064,-.51)
        head.box('leather',0,-.094,.141,.065,.009,.01)
        body.turn('red',0,1.458,0,[(-.063,.155),(-.025,.185),(.041,.144)],.85)
        body.box('red',.115,1.3,.172,.085,.29,.031,.19)
        body.box('leather',0,1.212,-.186,.358,.42,.183)
        for s in (-1,1):
            body.box('canvas',s*.134,1.22,.146,.041,.407,.022,-s*.17)
        lamp = Mesh()
        lamp.turn('fire',0,0,0,[(-.092,.058),(.019,.058)],n=8)
        for h in (-.109,.025):
            lamp.turn('bronze',0,h,0,[(0,.073),(.028,.061)])
        lamp.ring('brass',0,.082,0,.037,.007)
        scene.node('lantern_attachment',(.369,.715,.129),lamp)
        scene.node('head',(0,1.548,.026),head)
    scene.node('torso',mesh=body)
    scene.save('models/'+('dada_mistri' if ghost else 'survivor')+'.glb')


def generate():
    person(True)
    person(False)

    def save(name,m):
        scene = Scene()
        scene.node(name,mesh=m)
        scene.save('models/'+name+'.glb')

    m = Mesh()
    m.ring('brass',0,.135,0,.078,.014)
    for x in (-.041,.041):
        m.ring('brass',x,.135,0,.034,.007)
    m.ball('spirit',0,.135,0,.022,.029,.017)
    m.turn('brass',0,0,0,[(-.224,.018),(-.211,.024),(-.195,.014),
           (.015,.014),(.027,.029),(.044,.02),(.065,.027)])
    for h in (-.178,-.123):
        m.box('brass',.043,h,0,.085,.029,.029)
        m.box('brass',.078,h+.012,0,.018,.047,.036)
    for h in (-.087,0,.047):
        m.ring('spirit',0,h,0,.019,.005,False)
    save('key_ornate',m)
    m = Mesh()
    bricks(m)
    save('item_bricks',m)
    m = Mesh()
    m.turn('ivory',0,0,0,[(0,.27),(.035,.327),(.123,.341),(.189,.309),(.224,.261)],.58)
    m.box('canvas',0,.224,0,.566,.013,.295)
    m.box('blue',0,.112,.181,.266,.097,.033)
    for j in range(3):
        m.box('ivory',0,.083+.029*j,.201,.145-.032*j,.017,.01)
    save('item_cement',m)
    m = Mesh()
    bucket(m)
    hammer(m,.083,.484,0)
    m.box('silver',-.075,.299,0,.109,.228,.026,.17)
    m.box('leather',-.109,.497,0,.038,.19,.04,.17)
    save('item_mason_tools',m)
    m = Mesh()
    for j in range(4):
        m.ring('jade',0,.029+j*.054,0,.305,.029,False,40)
    m.box('jade',.305,.191,.125,.056,.055,.264)
    m.turn('brass',.305,.191,.243,[(0,.04),(.067,.039),(.075,.046),(.1,.046)],front=True)
    for s in (-1,1):
        m.box('canvas',0,.108,s*.305,.055,.224,.073)
    save('item_hose',m)
    m = Mesh()
    m.turn('jade',0,0,0,[(0,.051),(.012,.061),(.18,.061),(.207,.053),(.242,.026),
                           (.32,.022),(.325,.03),(.346,.03)])
    m.turn('ivory',0,0,0,[(.055,.062),(.154,.062)])
    m.turn('leather',0,0,0,[(.341,.02),(.371,.022)])
    save('item_bottle',m)
    m = Mesh()
    m.turn('canvas',0,0,0,[(0,.094),(.063,.137),(.136,.115),(.215,.043),(.27,.091)],.84,11)
    m.ring('red',0,.21,0,.05,.014,False)
    m.ball('ivory',0,.113,.1,.056,.052,.013)
    save('item_dust_pouch',m)
    save('bridge_deck',bridge())
    save('puzzle_panel',panel())
    save('item_sound_bait',bell())
    save('item_throw_bucket',pail())
    save('item_throw_brick',brick())


def bridge():
    m = Mesh()
    for i in range(16):
        z = (i-7.5)*.2
        m.box(WOOD,0,-.065,z,3.6,.13,.195)
        for x in (-1.48,1.48):
            m.turn('bronze',x,0,z,[(-.01,.033),(.005,.024)],n=6)
    for x in (-1.48,1.48):
        m.box(WOOD,x,-.215,0,.38,.18,3.2)
        # Individual stone wedges under each stringer, deeper at the abutments.
        for i in range(-6,7):
            ends = [(i+d)*3/13 for d in (-.49,.49)]
            left,right = ends
            profile = [(-.55-.36*left**2,left),(-.30,left),
                       (-.30,right),(-.55-.36*right**2,right)]
            rows = [[(x+dx,y,z) for y,z in profile] for dx in (-.22,.22)]
            mat = STONE if i else 'ivory'
            a,b = rows
            m.face(mat,*reversed(a))
            m.face(mat,*b)
            for j in range(4):
                m.face(mat,a[j-1],a[j],b[j],b[j-1])
    return m


def panel():
    m = Mesh()
    m.box(IRON,0,0,.032,.65,.85,.064)
    for s in (-1,1):
        m.box('brass',0,s*.385,.069,.59,.018,.02)
        m.box('brass',s*.285,0,.069,.018,.77,.02)
        for t in (-1,1):
            m.box('bronze',s*.28,t*.38,.078,.062,.062,.028,pi/4)
            m.ball('brass',s*.28,t*.38,.092,.018,.018,.012,n=8)
    m.turn('coal',0,.075,.061,[(0,.23),(.021,.23)],front=True,n=32)
    m.ring('brass',0,.075,.082,.218,.012)
    for i in range(12):
        a = i*tau/12
        m.box('brass',.18*cos(a),.075+.18*sin(a),.09,.033,.012,.017,a)
    m.box('brass',.04,.115,.103,.19,.025,.017,pi/4)
    m.ball('jade',0,.075,.101,.037,.037,.019)
    for i in range(-1,2):
        m.box('bronze',i*.159,-.253,.087,.14,.14,.05)
        for j in range(i+2):
            m.box('brass',i*.159+(j-(i+1)/2)*.03,-.253,.115,.012,.064,.01)
    return m


def bell():
    m = Mesh()
    m.turn('coal',0,0,0,[(0,.127),(.018,.14),(.043,.122),(.055,.085),(.13,.021)])
    m.ring('brass',0,.026,0,.133,.006,False)
    m.turn('brass',0,0,0,[(.079,.123),(.092,.126),(.108,.105),(.167,.088),
                           (.19,.074),(.209,.046),(.215,.018)],n=24)
    m.ring('bronze',0,.135,0,.098,.005,False)
    m.turn('bronze',0,0,0,[(.21,.012),(.257,.012)])
    for x in (-.023,.023):
        m.ring('brass',x,.252,0,.022,.006,n=12)
    return m


def pail():
    m = Mesh()
    # A crease in the front wall tapers away towards the rolled rims.
    rows = []
    for y,r,dent in [(0,.13,0),(.15,.15,.036),(.31,.17,0),(.31,.16,0),
                     (.15,.14,.036),(.014,.12,0)]:
        row = []
        for i in range(24):
            radius = r-dent*max(0,1-abs(i-5)/3)
            row.append((radius*cos(i*tau/24),y,radius*sin(i*tau/24)))
        if rows:
            prev = rows[-1]
            for i in range(24):
                m.face(IRON,prev[i-1],row[i-1],row[i],prev[i])
        rows.append(row)
    m.face(IRON,*rows[0])
    m.face(IRON,*reversed(rows[-1]))
    for y,r in [(.014,.133),(.31,.168)]:
        m.ring('silver',0,y,0,r,.01,False)
    for s in (-1,1):
        m.ball('bronze',s*.163,.261,0,.018,.021,.021,n=8)
        m.box('silver',s*.174,.228,.082,.009,.009,.18)
        m.box('silver',s*.174,.247,0,.009,.038,.009)
    m.box('silver',0,.228,.17,.355,.009,.009)
    m.box('leather',0,.228,.17,.13,.024,.024)
    return m


def brick():
    m = Mesh()
    outline = [(-.12,-.049),(-.111,-.056),(.106,-.056),(.12,-.043),
               (.12,.048),(.113,.056),(-.098,.056),(-.12,.04)]
    rows = [[(x*k,y,z*k) for x,z in outline]
            for y,k in [(0,.93),(.005,1),(.064,1),(.07,.92)]]
    m.face('brick',*rows[0])
    m.face('brick',*reversed(rows[-1]))
    for a,b in zip(rows,rows[1:]):
        for i in range(8):
            m.face('clay' if i%2==0 else 'brick',a[i-1],b[i-1],b[i],a[i])
    return m
