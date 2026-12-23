"""Fetch central Durham from OpenStreetMap (ODbL) and elevation from AWS terrain tiles."""
import json,math,os,urllib.parse,urllib.request,io
import numpy as np
from PIL import Image
S,W,N,E=54.7695,-1.5875,54.7805,-1.5670
UA={"User-Agent":"for-the-wear-prototype/0.1"}
def get(u,d=None):return urllib.request.urlopen(urllib.request.Request(u,d,UA),timeout=180).read()
os.makedirs("data",exist_ok=True)
nodes={};ways={};rels={}
# the OSM API caps each request, so fetch a 3x3 grid and merge
for i in range(3):
  for j in range(3):
    w,e=W+(E-W)*i/3,W+(E-W)*(i+1)/3; s,t=S+(N-S)*j/3,S+(N-S)*(j+1)/3
    for o in json.loads(get(f"https://api.openstreetmap.org/api/0.6/map.json?bbox={w:.5f},{s:.5f},{e:.5f},{t:.5f}"))["elements"]:
      {"node":nodes,"way":ways,"relation":rels}[o["type"]][o["id"]]=o
def geom(w):return [{"lat":nodes[n]["lat"],"lon":nodes[n]["lon"]} for n in w["nodes"] if n in nodes]
out=[o for o in nodes.values() if o.get("tags")]
for w in ways.values():
  if w.get("tags"):out.append({**w,"geometry":geom(w)})
for r in rels.values():
  t=r.get("tags",{})
  if t.get("type")!="multipolygon":continue
  out.append({**r,"members":[{**m,"geometry":geom(ways[m["ref"]])} for m in r["members"] if m["type"]=="way" and m["ref"] in ways]})
json.dump({"elements":out},open("data/osm.json","w"))
z=14;n=2**z
fx=lambda lo:(lo+180)/360*n
fy=lambda la:(1-math.asinh(math.tan(math.radians(la)))/math.pi)/2*n
x0,x1,y0,y1=int(fx(W)),int(fx(E)),int(fy(N)),int(fy(S))
im=np.zeros(((y1-y0+1)*256,(x1-x0+1)*256),float)
for x in range(x0,x1+1):
  for y in range(y0,y1+1):
    a=np.array(Image.open(io.BytesIO(get(f"https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"))).convert("RGB"),float)
    im[(y-y0)*256:(y-y0+1)*256,(x-x0)*256:(x-x0+1)*256]=a[...,0]*256+a[...,1]+a[...,2]/256-32768
np.savez("data/dem.npz",h=im,x0=x0,y0=y0,z=z)
print(im.min(),im.max(),im.shape)
