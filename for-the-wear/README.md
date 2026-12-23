# For the Wear

A top-down multiplayer gang game on the real map of Durham, UK. Up to six players, four gangs.
Share a gang and you share cash and turf; pick rival gangs and you fight or deal. Bots run any gang without a player.

## Put it on Vercel

From this folder:

    npx vercel --prod

Or import the repository on vercel.com and set **Root Directory** to `for-the-wear`. The folder has to be on
the branch Vercel deploys, normally `main`. Make it its own project, separate from the app in the repository root.

Then add Redis: in the project open **Storage**, create **Upstash for Redis**, connect it, and redeploy.
Vercel can put two players on different servers, and Redis is how those servers pass messages. Without it, joining
sometimes fails. `https://<your site>/api/ws` answers `{"ok":true,"redis":true}` when it is connected.

Share the project's main address. Vercel puts a login in front of its per-deployment addresses.

## How multiplayer works

- The host's browser runs the city (`web/sim.js`). If the host leaves, a friend can carry on from the last saved copy.
- Players connect browser to browser with WebRTC (`web/net.js`). `api/ws.js` introduces them, and passes the
  game's messages along for anyone whose network blocks direct connections.
- `web/world.js` is the map and rules both sides share. `web/game.js` draws and takes input.
- The host is trusted: someone who edits their own copy of the game can cheat in rooms they host.

## Work on it

    npm install
    npm run dev      # http://localhost:3000, add ?relay to force the fallback route
    npm test         # plays the city without a browser

`durham.blend` holds the level, characters and props. `build/` makes the assets: `pip install bpy shapely scipy pillow
numpy`, then from `build/` run `python3 fetch.py` (OpenStreetMap and elevation), `python3 build.py` (models, collision,
level data), `python3 pack.py` (compress for the web) and `python3 poster.py` (title art; set its scratch folder `T` first).

Map data © OpenStreetMap contributors, ODbL. Elevation: Mapzen/AWS Terrain Tiles.
