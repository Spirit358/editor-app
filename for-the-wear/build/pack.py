"""Packs the binary assets (gzip + base64 in JSON) so they are served as page data. Run after build.py."""
import gzip,base64,json,os
A='../web/assets/'
for f in('city.glb','kit.glb','walk.bin','height.bin'):
    if os.path.exists(A+f):
        json.dump(base64.b64encode(gzip.compress(open(A+f,'rb').read(),9)).decode(),open(A+f+'.json','w'));os.remove(A+f)
