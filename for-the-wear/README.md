# For the Wear

A top-down third-person gang game on the real map of Durham, UK.

- `web/` is the game (plain HTML, CSS and one three.js module). Serve the folder and open it.
- `durham.blend` holds the level, characters and props.
- `build/` makes the assets: `pip install bpy shapely scipy pillow numpy`, then from `build/` run
  `python3 fetch.py` (OpenStreetMap and elevation), `python3 build.py` (models, collision, level data)
  `python3 pack.py` (compress for the web) and `python3 poster.py` (title art; set its scratch folder `T` first).

Map data © OpenStreetMap contributors, ODbL. Elevation: Mapzen/AWS Terrain Tiles.
