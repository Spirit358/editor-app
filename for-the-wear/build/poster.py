"""Renders the title poster in Blender Cycles from ../durham.blend (flat two-tone ink shading)."""
import bpy,math,os,sys,random
import numpy as np
from mathutils import Vector,Matrix
from PIL import Image,ImageDraw,ImageFilter,ImageChops
T='/tmp/claude-0/s/304053115291/scratchpad/'
bpy.ops.wm.open_mainfile(filepath=os.path.abspath('../durham.blend'))
INK=(.075,.06,.055);CREAM=(.94,.86,.67);RED=(.70,.11,.09);WOOD=(.50,.28,.13)
lin=lambda c:tuple(((v+.055)/1.055)**2.4 if v>.04 else v/12.92 for v in c)
def mat(name,lit,dark,L,thr,win=0):
    m=bpy.data.materials.new(name);m.use_nodes=True;n=m.node_tree;n.nodes.clear()
    g=n.nodes.new('ShaderNodeNewGeometry');d=n.nodes.new('ShaderNodeVectorMath');d.operation='DOT_PRODUCT';d.inputs[1].default_value=Vector(L).normalized()
    c=n.nodes.new('ShaderNodeValToRGB');c.color_ramp.interpolation='CONSTANT';c.color_ramp.elements[0].color=(*lin(dark),1);c.color_ramp.elements[1].position=thr;c.color_ramp.elements[1].color=(*lin(lit),1)
    e=n.nodes.new('ShaderNodeEmission');o=n.nodes.new('ShaderNodeOutputMaterial')
    n.links.new(g.outputs['True Normal'],d.inputs[0]);n.links.new(d.outputs['Value'],c.inputs[0]);out=c.outputs[0]
    if win:   # lancet windows from the metre-scaled UVs
        uv=n.nodes.new('ShaderNodeUVMap');uv.uv_map='UVMap';sp=n.nodes.new('ShaderNodeSeparateXYZ');n.links.new(uv.outputs[0],sp.inputs[0])
        def mth(op,a,b):
            q=n.nodes.new('ShaderNodeMath');q.operation=op
            for i,v in enumerate((a,b)):
                if hasattr(v,'node'):n.links.new(v,q.inputs[i])
                else:q.inputs[i].default_value=v
            return q.outputs[0]
        a=mth('LESS_THAN',mth('ABSOLUTE',mth('SUBTRACT',mth('FLOORED_MODULO',sp.outputs[0],4.2),2.1),0),.75);b_=mth('LESS_THAN',mth('ABSOLUTE',mth('SUBTRACT',mth('FLOORED_MODULO',sp.outputs[1],13),7),0),3.6)
        mx=n.nodes.new('ShaderNodeMix');mx.data_type='RGBA';n.links.new(mth('MULTIPLY',a,b_),mx.inputs[0]);n.links.new(out,mx.inputs[6]);mx.inputs[7].default_value=(*lin(INK if win==1 else CREAM),1);out=mx.outputs[2]
    n.links.new(out,e.inputs[0]);n.links.new(e.outputs[0],o.inputs[0]);return m
def dress(o,L,thr=.18,pal=None):
    pal=pal or [RED,RED,CREAM,INK,CREAM,RED,CREAM,WOOD,CREAM];o.data=o.data.copy();o.data.materials.clear()
    for k,c in enumerate(pal):o.data.materials.append(mat(f'{o.name}{k}',c,INK if k!=6 else (.62,.44,.28),L,thr,1 if o.name.startswith('cathedral') and k==4 else 0))
    uv=o.data.uv_layers['Kind'].data
    for p in o.data.polygons:p.material_index=int(round(uv[p.loop_start].uv[1]))
sc=bpy.context.scene;sc.render.engine='CYCLES';sc.cycles.samples=24;sc.cycles.use_denoising=False;sc.render.film_transparent=True;sc.view_settings.view_transform='Standard'
sc.world=bpy.data.worlds.new('w');cam=bpy.data.objects.new('cam',bpy.data.cameras.new('cam'));sc.collection.objects.link(cam);sc.camera=cam;cam.data.clip_end=4000
O=bpy.data.objects
def shot(names,pos,look,lens,w,h,f):
    for o in O:o.hide_render=o.name not in names and o!=cam
    cam.location=pos;cam.rotation_euler=(Vector(look)-Vector(pos)).to_track_quat('-Z','Y').to_euler();cam.data.lens=lens
    sc.render.resolution_x,sc.render.resolution_y=w,h;sc.render.filepath=T+f;bpy.ops.render.render(write_still=True)
WW,HH=2000,1250
dress(O['cathedral'],(-1,.12,.3),.3,[CREAM]*3+[INK]+[CREAM]*5)
shot(['cathedral'],(-170,-330,72),(50,-150,92),38,WW,HH,'p_cath.png')
hero=['torso','head','hat1','arms','leg'];L=(-.65,.55,.5)
for n in hero:dress(O[n],L)
l2=O['leg'].copy();sc.collection.objects.link(l2);l2.name='leg2'
O['leg'].location=(.24,.12,.95);l2.location=(-.24,-.1,.95);O['leg'].rotation_euler=(.25,0,0);l2.rotation_euler=(-.2,0,0)
O['arms'].rotation_euler=(0,0,.0);O['head'].rotation_euler=(0,0,.12);O['hat1'].rotation_euler=(0,0,.12)
shot(hero+['leg2'],(-1.75,3.7,1.35),(-.12,.2,1.72),40,1250,1250,'p_hero.png')
# ---- composite ----
rnd=np.random.default_rng(3);c8=lambda c:tuple(int(v*255) for v in c);NAVY=(.13,.13,.36)
bg=Image.new('RGB',(WW*2,HH*2),c8(NAVY));d=ImageDraw.Draw(bg);cx,cy=880*2,760*2
for i in range(18):
    a=i*math.tau/18+.06;b=a+math.tau/36*.9;d.polygon([(cx,cy),(cx+6000*math.cos(a),cy+6000*math.sin(a)),(cx+6000*math.cos(b),cy+6000*math.sin(b))],fill=c8(CREAM))
d.ellipse((cx-760,cy-760,cx+760,cy+760),fill=c8(RED));bg=bg.resize((WW,HH),Image.LANCZOS)
def outline(im,r,col):
    a=im.getchannel('A').filter(ImageFilter.MaxFilter(r));o=Image.new('RGBA',im.size,(*c8(col),0));o.putalpha(a);return Image.alpha_composite(o,im)
ca=outline(Image.open(T+'p_cath.png').convert('RGBA'),7,INK);bg.paste(ca,(-150,40),ca)
d=ImageDraw.Draw(bg);random.seed(2)            # wooded bank and river in ink
pts=[(0,HH)]+[(x,930+60*math.sin(x/210)+random.uniform(-34,18)) for x in range(0,WW+40,34)]+[(WW,HH)];d.polygon(pts,fill=c8(INK))
for i in range(46):
    x=random.uniform(0,WW);y=random.uniform(1075,1240);w=random.uniform(50,240);d.polygon([(x,y),(x+w/2,y-3),(x+w,y),(x+w/2,y+4)],fill=c8(CREAM))
he=outline(outline(Image.open(T+'p_hero.png').convert('RGBA'),9,INK),15,CREAM);bg.paste(he,(890,60),he)
a=np.asarray(bg).astype(float)                 # print wear and paper grain
g=np.asarray(Image.fromarray((rnd.random((HH//3+1,WW//3+1))*255).astype('uint8')).resize((WW,HH),Image.BICUBIC)).astype(float)/255
f=np.asarray(Image.fromarray((rnd.random((14,22))*255).astype('uint8')).resize((WW,HH),Image.BICUBIC)).astype(float)/255
worn=((g>.86)&(f>.55))[...,None];a=np.where(worn,a*.72+np.array(c8(CREAM))*.28,a)*(1-.10*(f[...,None]-.4))+rnd.normal(0,4,(HH,WW,1))
Image.fromarray(a.clip(0,255).astype('uint8')).save('../web/assets/poster.jpg',quality=84)
