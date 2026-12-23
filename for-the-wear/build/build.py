"""Builds the Durham level and character kit in Blender (bpy) from data/ -> ../web/assets, ../durham.blend
World: metres, x east, y north, z up, origin at map centre. TEXCOORD_0 = metres along/down a face,
TEXCOORD_1 = (turf index, material kind) which the game's poster shader reads."""
import json,math,random,struct,os
import numpy as np,bpy
from mathutils import Vector
from mathutils.geometry import tessellate_polygon
from shapely.geometry import Polygon,LineString,Point,MultiPolygon,box
from shapely.ops import unary_union,linemerge,polygonize
from shapely.strtree import STRtree
from shapely import affinity
from PIL import Image,ImageDraw
from scipy.ndimage import map_coordinates,gaussian_filter,distance_transform_edt,label
random.seed(7);OUT="../web/assets/"
ROOF,WALL,LIP,INK,STONE,TEAM,SKIN,WOOD,SPIRE=range(9)
S,W,N,E=54.7695,-1.5875,54.7805,-1.5670
LA,LO=(S+N)/2,(W+E)/2;KX=111320*math.cos(math.radians(LA));KY=111320
HX,HY=656,608
P=lambda g:((g['lon']-LO)*KX,(g['lat']-LA)*KY)
els=json.load(open('data/osm.json'))['elements']
def polys(e):
    if 'members' in e:
        o=[LineString([P(g) for g in m['geometry']]) for m in e['members'] if m.get('role')!='inner' and len(m['geometry'])>1]
        i=[LineString([P(g) for g in m['geometry']]) for m in e['members'] if m.get('role')=='inner' and len(m['geometry'])>1]
        a=unary_union(list(polygonize(unary_union(o)))) if o else Polygon()
        if i:a=a.difference(unary_union(list(polygonize(unary_union(i)))))
    else:
        p=[P(g) for g in e.get('geometry',[])]
        if len(p)<4 or p[0]!=p[-1]:return []
        a=Polygon(p)
    a=a.buffer(0)
    return [g for g in getattr(a,'geoms',[a]) if g.area>3]
frame=box(-HX,-HY,HX,HY)

# ---------- turf ----------
TURF=[ # name, x, y, starting owner (0 nobody,1 you,2 Bailey Boys,3 Claypath Firm,4 Elvet Mob), hq
("The Viaduct",-420,215,1,1),("North Road",-240,245,0,0),("Crossgate",-215,108,0,0),("South Street",-172,-85,0,0),
("Hawthorn Terrace",-560,20,0,0),("Prebends",-235,-300,0,0),("The Station",-250,430,0,0),("Millburngate",-95,205,0,0),
("Market Place",112,212,0,0),("Claypath",345,400,3,1),("The Sands",105,520,3,0),("Palace Green",80,-60,2,1),
("South Bailey",118,-330,2,0),("Old Elvet",420,45,4,1),("New Elvet",345,-110,4,0),("Hallgarth",385,-330,4,0)]
def turf_at(x,y):return min(range(len(TURF)),key=lambda i:(TURF[i][1]-x)**2+(TURF[i][2]-y)**2)

# ---------- terrain ----------
z=np.load('data/dem.npz');DEM=z['h'];n=2**14
def demv(x,y):
    lo=np.asarray(x)/KX+LO;la=np.radians(np.asarray(y)/KY+LA)
    return map_coordinates(DEM,[((1-np.arcsinh(np.tan(la))/math.pi)/2*n-z['y0'])*256-.5,((lo+180)/360*n-z['x0'])*256-.5],order=1,mode='nearest')
lines=[LineString([P(g) for g in m['geometry']]) for e in els if e.get('tags',{}).get('natural')=='water' for m in e.get('members',[]) if len(m['geometry'])>1]
rv=next(e for e in els if e.get('id')==4260705);river=LineString([P(g) for g in rv['geometry']])
cells=list(polygonize(unary_union(lines+[frame.exterior])))
water=unary_union([c for c in cells if c.intersection(river).length>.6*math.sqrt(c.area) and c.area<120000]).buffer(.1)
print('water area',water.area)
WL=30.5
G=6;nx,ny=int(2*HX/G)+1,int(2*HY/G)+1
gx,gy=np.meshgrid(np.linspace(-HX,HX,nx),np.linspace(-HY,HY,ny))
hh=gaussian_filter(demv(gx,gy),1.1)
def raster(geoms,w,h,pad=0):
    im=Image.new('L',(w,h));d=ImageDraw.Draw(im)
    T=lambda c:[((x+HX)/(2*HX)*w,(HY-y)/(2*HY)*h) for x,y in c]
    for g in geoms:
        for p in getattr(g,'geoms',[g]):
            if p.is_empty or p.geom_type!='Polygon':continue
            if p.interiors:
                m=Image.new('L',(w,h));k=ImageDraw.Draw(m);k.polygon(T(p.exterior.coords),fill=255)
                for r in p.interiors:k.polygon(T(r.coords),fill=0)
                im.paste(255,mask=m)
            else:d.polygon(T(p.exterior.coords),fill=255)
    return np.array(im)>127
wm=raster([water],nx*4,ny*4)[::-1]
dist=distance_transform_edt(~wm)*G/4;din=distance_transform_edt(wm)*G/4
dw=(dist-din)[2::4,2::4][:ny,:nx]
bank=WL+1.0+np.clip(dw-2,0,None)*.85
hh=np.where(dw<=1,WL-1.5-np.clip(-dw,0,4)*.4,np.clip(np.maximum(hh,WL+1),None,np.maximum(bank,WL+1)))
hh=hh.astype(np.float32)
def ground(x,y):
    a=min(max((x+HX)/(2*HX)*(nx-1),0),nx-1.001);b=min(max((y+HY)/(2*HY)*(ny-1),0),ny-1.001)
    i,j=int(a),int(b);u,v=a-i,b-j
    p,q,r,s=hh[j,i],hh[j,i+1],hh[j+1,i],hh[j+1,i+1]
    return float(p+(q-p)*u+(s-q)*v if u>v else p+(s-r)*u+(r-p)*v)  # same split as the mesh

# ---------- mesh helper ----------
class M:
    def __init__(s,t=0):s.v=[];s.f=[];s.a=[];s.b=[];s.t=t
    def poly(s,pts,uv,k,t=None):
        i=len(s.v);s.v+=pts;s.f.append(tuple(range(i,i+len(pts))));s.a+=uv;s.b+=[(s.t if t is None else t,k)]*len(pts)
    def quad(s,a,b,c,d,k,h=None):
        l=(Vector(b)-Vector(a)).length;h=h or (Vector(d)-Vector(a)).length
        s.poly([a,b,c,d],[(0,h),(l,h),(l,0),(0,0)],k)
    def box(s,x0,y0,z0,x1,y1,z1,k,top=None,R=lambda p:p):
        c=[(x0,y0),(x1,y0),(x1,y1),(x0,y1)]
        for i in range(4):
            a,b=c[i],c[(i+1)%4];s.quad(R((*a,z0)),R((*b,z0)),R((*b,z1)),R((*a,z1)),k)
        s.poly([R((*p,z1)) for p in c],[(9,9)]*4,k if top is None else top)
        s.poly([R((*p,z0)) for p in c[::-1]],[(9,9)]*4,INK)
    def cone(s,cx,cy,z0,z1,r0,r1,n,k,cap=None,rot=0,R=lambda p:p,sx=1,sy=1):
        q=lambda r,i,zz:R((cx+sx*r*math.cos(rot+i*2*math.pi/n),cy+sy*r*math.sin(rot+i*2*math.pi/n),zz))
        for i in range(n):
            if r1>.01:s.quad(q(r0,i,z0),q(r0,i+1,z0),q(r1,i+1,z1),q(r1,i,z1),k)
            else:s.poly([q(r0,i,z0),q(r0,i+1,z0),q(0,0,z1)],[(0,9),(1,9),(.5,0)],k)
        if r1>.01:s.poly([q(r1,i,z1) for i in range(n)],[(9,9)]*n,k if cap is None else cap)
        s.poly([q(r0,i,z0) for i in range(n)][::-1],[(9,9)]*n,k)
    def flat(s,pg,zz,k):
        rs=[[Vector((x,y,0)) for x,y in r.coords[:-1]] for r in [pg.exterior,*pg.interiors]]
        al=[v for r in rs for v in r]
        for t in tessellate_polygon(rs):
            a,b,c=[al[i] for i in t]
            if (b-a).cross(c-a).z<0:b,c=c,b
            s.poly([(p.x,p.y,zz) for p in(a,b,c)],[(9,9)]*3,k)
    def obj(s,name):
        me=bpy.data.meshes.new(name);me.from_pydata(s.v,[],s.f);
        for nm,dat in(('UVMap',s.a),('Kind',s.b)):
            l=me.uv_layers.new(name=nm)
            vi=np.empty(len(me.loops),int);me.loops.foreach_get('vertex_index',vi)
            l.data.foreach_set('uv',np.array(dat,np.float32)[vi].ravel())
        o=bpy.data.objects.new(name,me);bpy.context.scene.collection.objects.link(o)
        mt=bpy.data.materials.get('poster') or bpy.data.materials.new('poster');me.materials.append(mt);return o
bpy.ops.wm.read_factory_settings(use_empty=True)

# ---------- buildings ----------
SPECIAL={3584722,81522967}
B=[];shadow=[];solid=[]
for e in els:
    t=e.get('tags',{})
    if 'building' not in t or t.get('building') in('roof','no'):continue
    for g in polys(e):
        if not frame.contains(g.centroid) or g.area<12:continue
        lv=t.get('building:levels','');k=t['building'];A=g.area
        try:h=float(lv)*3
        except ValueError:h=5.5 if k in('house','terrace','semidetached_house','detached') else 3 if k in('garage','shed','garages','hut') else 6.5 if A<250 else 9 if A<1500 else 11
        B.append(dict(id=e['id'],g=g.simplify(.35),h=min(h,18),k=k,n=t.get('name','')))
tree=STRtree([b['g'] for b in B])
chunks={}
def chunk(x,y):
    k=(int((x+HX)//220),int((y+HY)//210));return chunks.setdefault(k,M())
def walls(m,g,z0,z1,k=WALL):
    from shapely.geometry.polygon import orient
    for r in [orient(g).exterior,*orient(g).interiors]:
        c=list(r.coords);u=0
        for a,b in zip(c,c[1:]):
            l=math.dist(a,b)
            m.poly([(*a,z0),(*b,z0),(*b,z1),(*a,z1)],[(u,z1-z0),(u+l,z1-z0),(u+l,0),(u,0)],k);u+=l
def sweep(g,l):
    v=(l*.62,-l*.5);c=list(g.exterior.coords);o=[g,affinity.translate(g,*v)]
    for a,b in zip(c,c[1:]):
        q=Polygon([a,b,(b[0]+v[0],b[1]+v[1]),(a[0]+v[0],a[1]+v[1])])
        if q.area>.01:o.append(q.buffer(0))
    return unary_union(o)
gab=0
for bi,b in enumerate(B):
    g=b['g'];c=g.centroid
    if b['id'] in SPECIAL:continue
    m=chunk(c.x,c.y);m.t=turf_at(c.x,c.y)
    hs=[ground(x,y) for x,y in g.exterior.coords];z0=min(hs)-1.5;ze=max(np.mean(hs)+b['h'],max(hs)+2.5)
    R=g.minimum_rotated_rectangle;church=b['k'] in('church','chapel')
    if R.geom_type=='Polygon' and g.area/R.area>(.62 if church else .8) and g.area<(1500 if church else 480) and min(math.dist(R.exterior.coords[0],R.exterior.coords[1]),math.dist(R.exterior.coords[1],R.exterior.coords[2]))<16:
        gab+=1;q=list(R.exterior.coords)[:4]
        if Polygon(q).exterior.is_ccw is False:q=q[::-1]
        ax=0 if math.dist(q[0],q[1])>=math.dist(q[1],q[2]) else 1
        if b['k'] in('terrace','house') or g.area<130:   # terraces: ridge runs along the row
            for j in tree.query(g.buffer(.3)):
                if j==bi:continue
                s=g.buffer(.3).intersection(B[j]['g'].buffer(.3))
                if s.is_empty or s.area<2.4:continue
                r=s.minimum_rotated_rectangle
                if r.geom_type!='Polygon':continue
                rc=list(r.exterior.coords);e1=(rc[1][0]-rc[0][0],rc[1][1]-rc[0][1]);e2=(rc[2][0]-rc[1][0],rc[2][1]-rc[1][1])
                d=e1 if math.hypot(*e1)>math.hypot(*e2) else e2;L=math.hypot(*d) or 1
                dot=lambda a,bb:abs((bb[0]-a[0])*d[0]+(bb[1]-a[1])*d[1])/L/(math.dist(a,bb) or 1)
                ax=0 if dot(q[0],q[1])<dot(q[1],q[2]) else 1;break
        if ax:q=q[1:]+q[:1]
        a,bb,cc,d=q;w=math.dist(bb,cc);rise=w*(.75 if church else .42)
        if church:ze+=3
        walls(m,Polygon(q),z0,ze,STONE if church else WALL)
        r0=((a[0]+d[0])/2,(a[1]+d[1])/2,ze+rise);r1=((bb[0]+cc[0])/2,(bb[1]+cc[1])/2,ze+rise)
        m.quad((*a,ze),(*bb,ze),r1,r0,ROOF);m.quad((*cc,ze),(*d,ze),r0,r1,ROOF)
        for p,s_,r in((bb,cc,r1),(d,a,r0)):m.poly([(*p,ze),(*s_,ze),r],[(0,rise),(w,rise),(w/2,0)],STONE if church else WALL)
        if not church and g.area>35 and g.area<260: # chimney
            f=.12;x=r0[0]+(r1[0]-r0[0])*f;y=r0[1]+(r1[1]-r0[1])*f;m.box(x-.5,y-.5,ze+rise*.5,x+.5,y+.5,ze+rise+1.5,WALL,INK)
        if church: # tower and spire at one end
            x=r0[0]+(r1[0]-r0[0])*.06;y=r0[1]+(r1[1]-r0[1])*.06;a_=math.atan2(r1[1]-r0[1],r1[0]-r0[0])
            m.cone(x,y,z0,ze+rise+6,4.6,4.6,4,STONE,LIP,a_+math.pi/4);m.cone(x,y,ze+rise+6,ze+rise+22,3.6,0,8,SPIRE)
        b['s']=ze+rise*.6-np.mean(hs)
    else:
        walls(m,g,z0,ze+.6);inn=g.buffer(-.7)
        for q in getattr(inn,'geoms',[inn]):
            if q.is_empty:continue
            m.flat(q,ze,ROOF)
        lip=g.difference(inn)
        for q in getattr(lip,'geoms',[lip]):
            if q.geom_type=='Polygon' and q.area>.05:m.flat(q,ze+.6,LIP)
        b['s']=b['h']
    shadow.append(sweep(g,b['s']));solid.append(g)
print('buildings',len(B),'gabled',gab)

# ---------- cathedral ----------
def landmark(name,t):m=M(t);return m
cat=landmark('cathedral',turf_at(80,-60));foot=next(b for b in B if b['id']==3584722)['g'];foots=[b for b in B if b['id']==3584722]
GZ=64.;ang=math.atan2(-19,145);ca,sa=math.cos(ang),math.sin(ang)
R=lambda p:(-20+p[0]*ca-p[1]*sa,-154+p[0]*sa+p[1]*ca,GZ+p[2])     # local: x along nave eastward
for b in foots:
    walls(cat,b['g'],GZ-4,GZ+9,STONE);inn=b['g'].buffer(-.8)
    for q in getattr(inn,'geoms',[inn]):cat.flat(q,GZ+8.4,ROOF)
    for q in getattr(b['g'].difference(inn),'geoms',[b['g'].difference(inn)]):
        if q.geom_type=='Polygon' and q.area>.05:cat.flat(q,GZ+9,LIP)
def hall(x0,x1,y0,y1,h,rise,along):
    c=[(x0,y0),(x1,y0),(x1,y1),(x0,y1)]
    for i in range(4):
        a,b=c[i],c[(i+1)%4];cat.quad(R((*a,0)),R((*b,0)),R((*b,h)),R((*a,h)),STONE)
    if along:q=[(x0,y0),(x1,y0),(x1,y1),(x0,y1)]
    else:q=[(x1,y0),(x1,y1),(x0,y1),(x0,y0)]
    a,b,cc,d=q;r0=((a[0]+d[0])/2,(a[1]+d[1])/2,h+rise);r1=((b[0]+cc[0])/2,(b[1]+cc[1])/2,h+rise)
    cat.quad(R((*a,h)),R((*b,h)),R(r1),R(r0),ROOF);cat.quad(R((*cc,h)),R((*d,h)),R(r0),R(r1),ROOF)
    for p,s,r in((b,cc,r1),(d,a,r0)):cat.poly([R((*p,h)),R((*s,h)),R(r)],[(0,rise),(9,rise),(4.5,0)],STONE)
def tower(cx,cy,w,h,pin):
    w/=2;cat.box(cx-w,cy-w,0,cx+w,cy+w,h,STONE,INK,R)
    cat.box(cx-w-.5,cy-w-.5,h*.62,cx+w+.5,cy+w+.5,h*.62+1.2,LIP,LIP,R)
    for i in range(4):                                   # battlements
        for j in np.linspace(-w,w-1.2,5):
            a=[(j,-w),(w-.8,j),(j,w-.8),(-w,j)][i];cat.box(cx+a[0],cy+a[1],h,cx+a[0]+(1.2 if i%2==0 else .8),cy+a[1]+(.8 if i%2==0 else 1.2),h+2,LIP,LIP,R)
    for sx in(-1,1):
        for sy in(-1,1):cat.cone(cx+sx*w,cy+sy*w,h*.2,h+2.5,1.3,1.3,6,STONE,LIP,0,R);cat.cone(cx+sx*w,cy+sy*w,h+2.5,h+2.5+pin,1.3,0,6,SPIRE,None,0,R)
hall(8,82,-15,15,13,1.5,True);hall(6,136,-6.5,6.5,23,5,True);hall(80,92,-29,29,22,5,False);hall(92,130,-13,13,13,1.5,True);hall(131,143,-21,21,22,4,False)
tower(12,-10.5,10,44,5);tower(12,10.5,10,44,5);tower(86,0,14.5,66,5)
cat.obj('cathedral')
hulls=[(foot,9)]+[(Polygon([R((x,y,0))[:2] for x,y in((x0,y0),(x1,y0),(x1,y1),(x0,y1))]),h) for x0,x1,y0,y1,h in((6,136,-7,7,24),(80,92,-29,29,23),(7,17,-16,16,44),(79,93,-7,7,66),(131,143,-21,21,24))]
for g,h in hulls:shadow.append(sweep(g,min(h,40)))
solid+=[b['g'] for b in foots]+[h[0] for h in hulls]

# ---------- castle ----------
cs=landmark('castle',turf_at(80,-60))
for b in [b for b in B if b['id']==81522967]:
    g=b['g'];z0,z1=50,76;walls(cs,g,z0,z1,STONE);inn=g.buffer(-1)
    for q in getattr(inn,'geoms',[inn]):cs.flat(q,z1-1,ROOF)
    r=g.exterior;d=0
    while d<r.length:
        p=r.interpolate(d);cs.box(p.x-.8,p.y-.8,z1-1.2,p.x+.8,p.y+.8,z1+1.2,LIP);d+=3.2
    shadow.append(sweep(g,13));solid.append(g)
cs.cone(101,46,58,92,14,13,8,STONE,INK,.3)
for i in range(24):
    a=i*math.pi/12;cs.box(101+12.6*math.cos(a)-.8,46+12.6*math.sin(a)-.8,92,101+12.6*math.cos(a)+.8,46+12.6*math.sin(a)+.8,94,LIP)
k=Point(101,46).buffer(13);shadow.append(sweep(k,26));solid.append(k);cs.obj('castle')

# ---------- bridges ----------
def wayline(ids):
    l=linemerge([LineString([P(g) for g in e['geometry']]) for e in els if e['type']=='way' and e['id'] in ids]) if len(ids)>1 else LineString([P(g) for g in next(e for e in els if e['type']=='way' and e['id']==ids[0])['geometry']])
    return l
BR=[("Prebends",[4803275],5.5,3,4),("Framwellgate",[4810544],8,2,6),("Elvet",[24731673],9,5,4),("New Elvet",[4801664,502978860],13,3,9),
("Milburngate",None,17,3,9),("Pennyferry",[22762406],5,1,99),("Kingsgate",[13784785],4.5,2,16),("Baths",[4859914],4.5,1,99)]
bridges=[];decks=[];rails=[]
br=M(0)
for name,ids,w,na,_ in BR:
    if ids:l=wayline(ids)
    else:l=LineString([(-62,330),(48,316)])
    # push ends out until they rest on the bank
    c=list(l.coords)
    def ext(a,b):
        d=math.dist(a,b);u=((b[0]-a[0])/d,(b[1]-a[1])/d);k=0
        while k<25 and water.distance(Point(b[0]+u[0]*k,b[1]+u[1]*k))<5:k+=1
        return (b[0]+u[0]*k,b[1]+u[1]*k)
    c=[ext(c[1],c[0])]+c[1:-1]+[ext(c[-2],c[-1])];l=LineString(c);L=l.length
    h0,h1=ground(*c[0])+.15,ground(*c[-1])+.15
    bridges.append(dict(n=name,p=[[round(x,2),round(y,2)] for x,y in c],w=w,h=[round(h0,2),round(h1,2)]))
    decks.append(l.buffer(w/2,cap_style=2));rails+=[l.parallel_offset(w/2+.6,s).buffer(.75,cap_style=2) for s in('left','right')]
    shadow.append(affinity.translate(l.buffer(w/2+.5,cap_style=2),6,-5))
    k=max(8,int(L/2));pts=[];br.t=turf_at(*l.interpolate(L/2).coords[0])
    for i in range(k+1):
        s=L*i/k;p=l.interpolate(s);q=l.interpolate(min(s+.5,L));o=l.interpolate(max(s-.5,0));dx,dy=q.x-o.x,q.y-o.y;dd=math.hypot(dx,dy)
        zt=h0+(h1-h0)*i/k;f=(i/k*na)%1 if i<k else 1;arch=math.sqrt(max(0,1-(2*f-1)**2)) if .06<f<.94 else 0
        zb=(WL-3)+(zt-1.6-(WL-3))*arch;pts.append((p.x,p.y,-dy/dd,dx/dd,zt,zb,s))
    e=w/2
    for A_,B_ in zip(pts,pts[1:]):
        q=lambda T,o,zz:(T[0]+T[2]*o,T[1]+T[3]*o,zz)
        br.quad(q(A_,-e,A_[4]),q(B_,-e,B_[4]),q(B_,e,B_[4]),q(A_,e,A_[4]),SKIN)
        for sgn in(1,-1):
            o=e*sgn;oo=(e+.7)*sgn
            fa=[q(A_,oo,A_[5]),q(B_,oo,B_[5]),q(B_,oo,B_[4]+1.1),q(A_,oo,A_[4]+1.1)];uv=[(A_[6],A_[4]+1.1-A_[5]),(B_[6],B_[4]+1.1-B_[5]),(B_[6],0),(A_[6],0)]
            inr=[q(A_,o,A_[4]),q(B_,o,B_[4]),q(B_,o,B_[4]+1.1),q(A_,o,A_[4]+1.1)];top=[q(A_,oo,A_[4]+1.1),q(B_,oo,B_[4]+1.1),q(B_,o,B_[4]+1.1),q(A_,o,A_[4]+1.1)]
            if sgn>0:fa,uv,top=fa[::-1],uv[::-1],top[::-1]
            else:inr=inr[::-1]
            br.poly(fa,uv,STONE);br.poly(inr,[(9,9)]*4,INK);br.poly(top,[(9,9)]*4,LIP)
        br.quad(q(A_,e,A_[5]),q(B_,e,B_[5]),q(B_,-e,B_[5]),q(A_,-e,A_[5]),INK)
br.obj('bridges')

# ---------- viaduct + railway ----------
rl=wayline([23967914]);c=list(rl.coords)
rails_all=linemerge([LineString([P(g) for g in e['geometry']]) for e in els if e.get('tags',{}).get('railway')=='rail' and e.get('tags',{}).get('name')=='East Coast Main Line' and 'geometry' in e])
c0,c1=c[0],c[-1];ux=lambda a,b,k:(b[0]+(b[0]-a[0])/math.dist(a,b)*k,b[1]+(b[1]-a[1])/math.dist(a,b)*k)
full=LineString([(-700,120),(-600,190),*c,ux(c[-2],c1,60),ux(c[-2],c1,120),ux(c[-2],c1,260)])
L=full.length;s0,s1=full.project(Point(c0)),full.project(Point(c1));TZ=71.5;v=M(0);K=int(L/2);pts=[]
nA=11;pier=[]
for i in range(K+1):
    s=L*i/K;p=full.interpolate(s);q=full.interpolate(min(s+1,L));o=full.interpolate(max(s-1,0));dx,dy=q.x-o.x,q.y-o.y;dd=math.hypot(dx,dy)
    gz=ground(p.x,p.y)-3
    if s0<s<s1:
        f=((s-s0)/(s1-s0)*nA)%1;ar=math.sqrt(max(0,1-(2*f-1)**2/.77)) if .07<f<.93 else 0;gz=gz if ar==0 else TZ-10+8*ar
        if ar==0:pier.append(p.buffer(4.6))
    pts.append((p.x,p.y,-dy/dd,dx/dd,gz,s))
e=4.5
for A_,B_ in zip(pts,pts[1:]):
    v.t=turf_at(A_[0],A_[1]);q=lambda T,o,zz:(T[0]+T[2]*o,T[1]+T[3]*o,zz)
    if max(ground(A_[0],A_[1]),ground(B_[0],B_[1]))>TZ+1:pass
    v.quad(q(A_,-e+.8,TZ),q(B_,-e+.8,TZ),q(B_,e-.8,TZ),q(A_,e-.8,TZ),INK)
    for r in(-2.6,-1.2,1.2,2.6):v.quad(q(A_,r-.12,TZ+.12),q(B_,r-.12,TZ+.12),q(B_,r+.12,TZ+.12),q(A_,r+.12,TZ+.12),LIP)
    for g_ in(-1,1):
        fa=[q(A_,e*g_,A_[4]),q(B_,e*g_,B_[4]),q(B_,e*g_,TZ+1.2),q(A_,e*g_,TZ+1.2)];uv=[(A_[5],TZ-A_[4]),(B_[5],TZ-B_[4]),(B_[5],0),(A_[5],0)]
        tp=[q(A_,e*g_,TZ+1.2),q(B_,e*g_,TZ+1.2),q(B_,(e-.8)*g_,TZ+1.2),q(A_,(e-.8)*g_,TZ+1.2)]
        if g_>0:fa,uv,tp=fa[::-1],uv[::-1],tp[::-1]
        v.poly(fa,uv,STONE);v.poly(tp,[(9,9)]*4,LIP)
    v.quad(q(A_,e,A_[4]),q(B_,e,B_[4]),q(B_,-e,B_[4]),q(A_,-e,A_[4]),INK)
v.obj('viaduct')
solid+=pier
for a,b in((0,s0),(s1,L)):
    from shapely.ops import substring
    sg=substring(full,a,b).buffer(5,cap_style=2);solid.append(sg);shadow.append(sweep(sg,8))
via=substring(full,s0,s1);shadow.append(affinity.translate(via.buffer(4.5,cap_style=2),13,-10))

# ---------- roads, masks ----------
WD=dict(trunk=10,primary=9,secondary=8.5,tertiary=8,unclassified=7,residential=7,living_street=7,pedestrian=7,service=4.5,trunk_link=6,footway=2.8,path=2.4,steps=3,cycleway=3,track=3)
roads=[]
for e in els:
    t=e.get('tags',{});h=t.get('highway')
    if h in WD and 'geometry' in e and len(e['geometry'])>1:
        if t.get('tunnel') in('yes','building_passage') :continue
        g=[P(q) for q in e['geometry']]
        if t.get('area')=='yes' and len(g)>3:roads.append(Polygon(g).buffer(0));continue
        roads.append(LineString(g).buffer(WD[h]/2,cap_style=1))
for n_,x,y,*_ in TURF:roads.append(Point(x,y).buffer(11))
roads=unary_union(roads).union(unary_union(decks).buffer(.2));solidu=unary_union([s.buffer(0) for s in solid])
RX,RY=4096,3796
sdf=lambda m,k:np.clip(128+(distance_transform_edt(m)-distance_transform_edt(~m))*(2*HX/RX)*k,0,255).astype(np.uint8)
rr,ww,ss=[raster([u],RX,RY) for u in(roads,water,unary_union([s.buffer(0) for s in shadow]))]
img=np.dstack([sdf(a,k) for a,k in((rr,26),(ww,20),(ss,26))])
Image.fromarray(img).resize((2048,1898),Image.BOX).save(OUT+'ground.jpg',quality=88,subsampling=0)
MW,MH=2*HX,2*HY
bl=raster([solidu.buffer(-.25)],MW,MH);wt=raster([water.buffer(.3)],MW,MH);dk=raster([unary_union(decks)],MW,MH);rl_=raster([unary_union(rails)],MW,MH)
ends=raster([Point(b['p'][i]).buffer(b['w']/2+1.2) for b in bridges for i in(0,-1)],MW,MH)
free=~(bl|wt)|dk;free&=~(rl_&~ends)
free[:3]=free[-3:]=False;free[:,:3]=free[:,-3:]=False
lab,_=label(free);ids=[]
for i,(n_,x,y,o,hq) in enumerate(TURF):   # snap flags to open ground with elbow room
    room=distance_transform_edt(free);best=None
    for r in range(MH):pass
    Y,X=np.mgrid[0:MH,0:MW];d=np.hypot(X-(x+HX),Y-(HY-y));sc=np.where(room>5,d,1e9);j=np.unravel_index(sc.argmin(),sc.shape)
    TURF[i]=(n_,float(j[1]-HX),float(HY-j[0]),o,hq);ids.append(int(lab[j]))
print('components',ids,[(t[0],round(t[1]),round(t[2])) for t in TURF])
main=max(set(ids),key=ids.count);free=lab==main
open(OUT+'walk.bin','wb').write(np.packbits(free).tobytes())
open(OUT+'height.bin','wb').write(np.round(hh*100).astype('<u2').tobytes())

# ---------- terrain mesh ----------
tv=[(float(gx[j,i]),float(gy[j,i]),float(hh[j,i])) for j in range(ny) for i in range(nx)];tf=[]
for j in range(ny-1):
    for i in range(nx-1):a=j*nx+i;tf+=[(a,a+1,a+nx+1),(a,a+nx+1,a+nx)]
me=bpy.data.meshes.new('terrain');me.from_pydata(tv,[],tf);o=bpy.data.objects.new('terrain',me);bpy.context.scene.collection.objects.link(o)
for (i,j),m in chunks.items():m.obj(f'city_{i}_{j}')

# ---------- trees ----------
wood=[g for e in els if e.get('tags',{}).get('natural') in('wood','scrub') or e.get('tags',{}).get('landuse')=='forest' for g in polys(e)]
gorge=water.buffer(42).intersection(box(-300,-608,330,60)).difference(water.buffer(5))
zone=unary_union(wood+[gorge]).intersection(frame);block=unary_union([solidu.buffer(3),roads.buffer(1.8),water.buffer(2.5),unary_union([Point(t[1],t[2]).buffer(16) for t in TURF]),full.buffer(8)])
zone=zone.difference(block);trees=[]
for y in np.arange(-HY,HY,8.5):
    for x in np.arange(-HX,HX,8.5):
        p=Point(x+random.uniform(-3.4,3.4),y+random.uniform(-3.4,3.4))
        if zone.contains(p):trees.append(p)
for e in els:
    if e.get('tags',{}).get('natural')=='tree' and 'lat' in e:
        p=Point(P(e))
        if frame.contains(p) and not block.contains(p):trees.append(p)
trees=[[round(p.x,1),round(p.y,1),round(ground(p.x,p.y),1),round(random.uniform(.75,1.35),2),random.randrange(2)] for p in trees]
print('trees',len(trees))
json.dump(dict(hx=HX,hy=HY,grid=G,nx=nx,ny=ny,water=WL,turf=[dict(name=t[0],x=t[1],y=t[2],owner=t[3],hq=t[4]) for t in TURF],bridges=bridges,rail=[[round(x,1),round(y,1)] for x,y in full.coords],railZ=TZ,trees=trees),open(OUT+'level.json','w'),separators=(',',':'))
def export(f,names):
    bpy.ops.object.select_all(action='DESELECT')
    for o in bpy.data.objects:o.select_set(names(o.name))
    bpy.ops.export_scene.gltf(filepath=OUT+f,use_selection=True,export_normals=False,export_materials='PLACEHOLDER',export_animations=False,export_yup=True)
export('city.glb',lambda n:True);cityobs={o.name for o in bpy.data.objects}

# ---------- kit: characters and props ----------
def rx(a,o):  # rotate about x axis at origin o
    c,s=math.cos(a),math.sin(a);return lambda p:(p[0],o[1]+(p[1]-o[1])*c-(p[2]-o[2])*s,o[2]+(p[1]-o[1])*s+(p[2]-o[2])*c)
t=M() # torso, stands on z=0 hip line .95; faces +y
t.cone(0,0,.9,1.25,.40,.44,8,TEAM,None,math.pi/8,sy=.72);t.cone(0,0,1.25,1.85,.44,.52,8,TEAM,None,math.pi/8,sy=.68);t.cone(0,0,1.85,2.0,.52,.2,8,TEAM,None,math.pi/8,sy=.68)
t.cone(0,0,.62,.95,.5,.42,8,TEAM,INK,math.pi/8,sy=.8);t.box(-.42,-.31,.92,.42,.31,1.04,INK)
for s in(-1,1):t.box(s*.22-.05,.3,1.02,s*.22+.05,.37,1.86,SKIN);t.box(s*.22-.05,-.37,1.02,s*.22+.05,-.3,1.86,SKIN)
t.box(-.12,.335,1.5,.12,.39,1.9,INK);t.obj('torso')
hd=M();hd.cone(0,0,2.0,2.1,.17,.17,6,SKIN);hd.cone(0,.02,2.08,2.24,.2,.33,8,SKIN,None,math.pi/8);hd.cone(0,.02,2.24,2.62,.33,.31,8,SKIN,None,math.pi/8)
hd.box(-.27,.2,2.38,.27,.355,2.52,INK);hd.box(-.06,.3,2.26,.06,.42,2.4,SKIN);hd.box(-.13,.27,2.16,.13,.325,2.2,INK);hd.cone(0,-.02,2.3,2.6,.35,.34,8,INK,None,math.pi/8,sy=.92);hd.obj('head')
h=M();h.cone(0,0,2.55,2.66,.4,.5,10,TEAM);h.cone(0,-.03,2.66,2.86,.5,.36,10,TEAM);h.box(-.3,.3,2.53,.3,.66,2.6,INK);h.cone(0,-.03,2.86,2.92,.07,.05,5,LIP);h.obj('hat1') # pitman's flat cap
h=M();h.cone(0,0,2.55,2.61,.58,.58,12,INK);h.cone(0,0,2.61,2.74,.37,.38,10,LIP);h.cone(0,0,2.74,3.2,.37,.42,10,TEAM);h.obj('hat2')    # top hat
h=M();h.cone(0,0,2.52,2.58,.5,.5,10,TEAM);h.cone(0,0,2.58,2.78,.42,.36,10,TEAM);h.cone(0,0,2.78,2.94,.36,.16,10,TEAM);h.box(-.06,-.38,2.6,.06,.38,2.98,LIP);h.obj('hat3') # hard hat
h=M();h.cone(0,0,2.54,2.6,.54,.56,12,TEAM);h.cone(0,0,2.6,2.68,.37,.37,10,INK);h.cone(0,0,2.68,2.86,.38,.34,10,TEAM);h.cone(0,0,2.86,2.98,.34,.12,10,TEAM);h.obj('hat4') # bowler
h=M();h.cone(0,0,2.55,2.74,.36,.3,8,WOOD);h.cone(0,0,2.74,2.82,.3,.1,8,WOOD);h.obj('hat0') # locals: woolly hat
l=M();l.box(-.17,-.17,-.55,.17,.17,.05,INK);l.box(-.15,-.14,-.8,.15,.14,-.5,INK);l.box(-.18,-.2,-.95,.18,.32,-.76,WOOD);l.obj('leg') # hip at origin
a=M() # arms and gun, pivot at shoulder height 1.7
def limb(p,q,r,k):
    p,q=Vector(p),Vector(q);d=(q-p).normalized();u=d.orthogonal().normalized();w_=d.cross(u);c=lambda b,i:tuple(b+(u*math.cos(i*math.pi/3)+w_*math.sin(i*math.pi/3))*r)
    for i in range(6):a.quad(c(p,i),c(p,i+1),c(q,i+1),c(q,i),k)
    a.poly([c(q,i) for i in range(6)],[(9,9)]*6,k)
limb((.5,0,1.74),(.46,.3,1.42),.15,TEAM);limb((.46,.3,1.42),(.16,.55,1.42),.12,TEAM);limb((.16,.5,1.42),(.08,.6,1.42),.11,SKIN)
limb((-.5,0,1.74),(-.42,.5,1.46),.15,TEAM);limb((-.42,.5,1.46),(0,.98,1.44),.12,TEAM);limb((-.06,.94,1.44),(.03,1.03,1.44),.11,SKIN)
a.box(.0,.1,1.36,.14,.62,1.52,WOOD);a.box(.0,.6,1.42,.13,1.2,1.56,INK);a.cone(.07,.8,1.18,1.42,.2,.2,10,INK,None,0);a.box(.03,.88,1.34,.11,1.12,1.44,WOOD);a.box(.045,1.2,1.47,.095,1.75,1.53,INK);a.box(.035,1.55,1.45,.105,1.75,1.55,LIP);a.obj('arms')
b=M() # miners' gala style banner
for s in(-1,1):b.box(s*2.2-.09,-.09,0,s*2.2+.09,.09,8.2,WOOD);b.cone(s*2.2,0,8.2,8.9,.24,0,6,LIP)
b.box(-2.4,-.08,7.7,2.4,.08,7.9,WOOD);b.obj('poles')
b=M();b.box(-2.0,-.06,3.0,2.0,.06,7.6,TEAM);b.box(-2.15,-.05,2.8,2.15,.05,3.0,LIP);b.box(-2.15,-.05,7.5,2.15,.05,7.68,LIP)
for s in(-1,1):
    b.box(s*2.05-.1,-.05,2.8,s*2.05+.1,.05,7.68,LIP)
    Q=lambda p:(p[0],p[2]*s,5.3+p[1]*s) if s>0 else (p[0],-p[2],5.3+p[1])
    n_=16
    b.poly([(1.25*math.cos(i*math.tau/n_)*-s,.09*s,5.4+1.25*math.sin(i*math.tau/n_)) for i in range(n_)],[(9,9)]*n_,SKIN)
    st=[((1.05 if i%2==0 else .42)*math.sin(i*math.pi/5)*-s*-1,.12*s,5.4+(1.05 if i%2==0 else .42)*math.cos(i*math.pi/5)) for i in range(10)]
    for i in range(10):
        q=[(0,.12*s,5.4),st[i],st[(i+1)%10]];b.poly(q,[(9,9)]*3,INK);b.poly(q[::-1],[(9,9)]*3,INK)
b.obj('cloth')
b=M();b.cone(0,0,0,.35,1.5,1.35,10,WOOD);b.cone(0,0,.35,.75,1.3,1.15,10,WOOD,INK);b.box(-.12,-.12,.7,.12,.12,1.35,INK);b.obj('nest')
b=M();b.box(-.2,-.55,1.25,.2,.45,1.6,TEAM);b.box(-.07,.45,1.36,.07,1.75,1.5,INK);b.box(-.45,.1,1.05,.45,.2,1.9,TEAM);b.obj('gun')
b=M();b.box(-.75,-.75,0,.75,.75,1.35,WOOD);
for zz in(0,1.15):b.box(-.8,-.8,zz,.8,.8,zz+.2,INK)
b.obj('crate')
b=M();b.cone(0,0,0,.18,.6,.5,10,INK,TEAM);b.cone(0,0,.18,.3,.2,.16,8,LIP);b.obj('mine')
b=M();b.box(-1.7,-.9,.8,1.7,.9,1.0,WOOD)
for x in(-1.6,1.5):
    for y in(-.85,.75):b.box(x,y,0,x+.12,y+.12,2.7,INK)
for i in range(6):
    x=-1.95+i*.65;b.quad((x,-1.3,2.5),(x+.65,-1.3,2.5),(x+.65,0,3.1),(x,0,3.1),TEAM if i%2 else LIP);b.quad((x+.65,1.3,2.5),(x,1.3,2.5),(x,0,3.1),(x+.65,0,3.1),TEAM if i%2 else LIP)
b.obj('stall')
for i,(s,q) in enumerate(((1,7),(.8,6))):
    b=M();b.cone(0,0,-1,2.6,.28,.2,5,INK);b.cone(0,0,1.6,4.6,2.0*s,2.7*s,q,WOOD,None,.4);b.cone(0,0,4.6,7.2,2.7*s,1.7*s,q,WOOD,None,.4);b.cone(0,0,7.2,8.6,1.7*s,.5,q,WOOD,None,.4);b.obj(f'tree{i}')
b=M();b.box(-1.4,-10,.6,1.4,10,3.6,TEAM,LIP);b.box(-1.42,-10.02,1.9,1.42,10.02,2.8,INK);b.box(-1.2,-9.5,0,1.2,9.5,.6,INK);b.obj('carriage')
export('kit.glb',lambda n:n not in cityobs)
bpy.ops.wm.save_as_mainfile(filepath=os.path.abspath('../durham.blend'),compress=True)
