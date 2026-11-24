# MLT render tests

## MLT twins

With `RUN_MLT_TWINS=1`, every render test that draws from vector tiles of the test assets also runs from the same
tiles encoded as MLT, as `mlt-twin/<test>`, and is compared with its own expected images: an MLT twin passes when
MLT tiles draw what vector tiles draw. Without it, neither the twins nor the tests of this folder run, since these
read vector tiles only.

Nothing is written for a twin, and no tile is kept for it: the test server encodes each vector tile as MLT when its
twin is requested, with the TypeScript encoder of `@maplibre/mlt` (see `test/integration/lib/mlt-twins.ts`), so that
adding a render test with a vector source adds its twin. A string column whose values repeat is written as a
dictionary, the others plainly. The encoder refuses a layer where a property holds values of several types, which a
column of an MLT tile cannot hold: the twin of a test that reads such a tile fails on the request of that tile.
`test/integration/mlt/tile_twins.test.ts` checks that every vector tile of the assets is read back from its twin
with the same features.

A twin never updates the expected images, which are what vector tiles draw. The label that `debug` draws on each
tile ends with the size of the tile in kilobytes, which an MLT twin does not share with its vector tile: a test
whose view shows such a label fails as a twin for that alone.

Every render test that draws from GeoJSON sources also runs as `mlt-geojson-twin/<test>`: the test server cuts
each GeoJSON source into tiles as the worker does, encodes each tile as MLT when it is requested, and the twin
reads them through a vector source, so that the filters, expressions, labels and feature states of the GeoJSON
tests run on MLT tiles too. A `null` value is written as a missing one and an id that is not an unsigned integer is
left out, as a vector tile leaves them out. A test has no such twin when MLT tiles cannot draw its features as its GeoJSON sources draw them:
clustered sources, nested values, a property with values of several types, line metrics, or a projection that cuts
tiles in its own coordinates (see `test/integration/lib/geojson-mlt-twins.ts`). The query tests run the same twins.

```bash
RUN_MLT_TWINS=1 npx vitest run test/integration/render/render.test.ts -t "twin/"
```

The render and query tests read MLT tiles with the built-in decoder. The unit tests run with the WebAssembly decoder
too when `MLT_DECODER=wasm` is set in front of their command.

## The tests of this folder

Every test of this folder reads vector tiles and is written for what its twins cover. The `parity-*` folders read
OpenMapTiles vector tiles under OSM Bright: fills, lines, symbols, patterns, style changes, the globe and terrain.
`render-layers` and `synthetic-smoke` draw each kind of layer from the vector tiles of the test assets,
`filter-parity` runs filters that the columns of a tile run in part, and `heatmap-globals` heatmaps and circles
that read zoom, script and feature state.
