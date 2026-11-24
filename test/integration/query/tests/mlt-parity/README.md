# Query tests written for their MLT twins

With `RUN_MLT_TWINS=1`, every query test that reads vector tiles of the test assets also runs from the same tiles
encoded as MLT, as `mlt-twin/<test>`, and must return what the test expects of vector tiles. Without it, neither the
twins nor the tests of this folder run. See `test/integration/render/tests/mlt/README.md`.

A test that shows a source past its maxzoom is compared within a pixel on the vertices of its features: the tile that
answers its queries is cut from the maxzoom tile and encoded again, and the vector tile encoder moves the vertices
that follow a cut, which the MLT encoder does not (see `twinGivesExpected` in `test/integration/lib/mlt-twins.ts`).
`line-width-features-in/tilt-inside` has no twin: that shift carries a feature out of the box it queries.

The tests of this folder read OpenMapTiles vector tiles, and were written for what their twins cover: fills,
buildings, roads and names, after a style change, overzoomed and on the globe.
