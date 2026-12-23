// Local server: the static game plus the same room relay Vercel runs. npm run dev, then open the address.
import fs from 'node:fs';import path from 'node:path';
import server from './api/ws.js';
const root=path.join(import.meta.dirname,'web'),type={'.html':'text/html','.js':'text/javascript','.css':'text/css','.json':'application/json','.jpg':'image/jpeg'};
server.removeAllListeners('request');
server.on('request',(q,r)=>{const u=new URL(q.url,'http://x').pathname,f=path.join(root,u==='/'?'index.html':decodeURIComponent(u));if(!f.startsWith(root)||!fs.existsSync(f)){r.writeHead(404);return r.end();}r.writeHead(200,{'content-type':type[path.extname(f)]||'application/octet-stream','cache-control':'no-store'});fs.createReadStream(f).pipe(r);});
server.listen(process.env.PORT||3000,()=>console.log('http://localhost:'+server.address().port));
