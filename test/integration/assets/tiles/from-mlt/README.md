# Vector tiles read from MLT tiles

These vector tiles hold the features of MLT tiles of the test assets that came without the vector tile they were
encoded from: `omt/` those of `tiles/mlt/{z}/{x}/{y}.mlt` (OpenMapTiles), `synthetic/` those of
`tiles/mlt/synthetic`. Each was written from the features the TypeScript decoder reads from its MLT tile, with
`fromVectorTileJs` of `@maplibre/vt-pbf`, so that the tests that drew these MLT tiles draw vector tiles and
compare their MLT twins with them.

The polygon of `synthetic/0/0/poly_tes.mvt` is wound the other way than in its MLT tile, which winds it as a hole,
so that the vector tile follows the specification and its twins hold the same ring.
