import {describe, expect, test} from 'vitest';
import {sliceColumnarLayer, sliceVectorTileLayer} from './vector_tile_overzoomed.ts';
import {MLTVectorTile} from './vector_tile_mlt.ts';
import {loadGeometry} from '../data/load_geometry.ts';
import {loadRowGeometry} from '../data/columnar/row_geometry.ts';
import {ColumnarGeometryType, columnValue, featureId, type ColumnarLayer} from '../data/columnar/columnar_layer.ts';
import {CanonicalTileID} from '../tile/tile_id.ts';
import {encodeMltLayer} from '../util/test/mlt_synthetic.ts';

import type {VectorTileLayerLike} from '@maplibre/vt-pbf';

/**
 * Features of every geometry type in a tile of extent 4096, sliced for its child at the upper left: a point and a
 * polygon within the child, a line that leaves and enters it again, a polygon across its edge, and a point and a
 * polygon far outside it. The rows outside have no id and the line no name.
 */
function createLayer(): ColumnarLayer {
    return encodeMltLayer({name: 'mixed', extent: 4096, features: [
        {id: 1, geometry: {type: 'Point', coordinates: [100, 100]}, properties: {name: 'inside', rank: 1}},
        {geometry: {type: 'Point', coordinates: [4000, 4000]}, properties: {name: 'outside', rank: 2}},
        {id: 3, geometry: {type: 'LineString', coordinates: [[100, 500], [3000, 500], [3000, 900], [100, 900]]}, properties: {rank: 3}},
        {id: 4, geometry: {type: 'Polygon', coordinates: [[[200, 200], [600, 200], [600, 600], [200, 600]]]}, properties: {name: 'square', rank: 4}},
        {id: 5, geometry: {type: 'Polygon', coordinates: [[[1500, 1500], [3001, 1500], [3001, 2500], [1500, 2500]]]}, properties: {name: 'across', rank: 5}},
        {geometry: {type: 'Polygon', coordinates: [[[3500, 3500], [3900, 3500], [3900, 3900], [3500, 3900]]]}, properties: {name: 'far', rank: 6}},
    ]});
}

/** A columnar layer as the vector tile layer an MLT tile holding it gives. */
function vectorTileLayerOf(layer: ColumnarLayer): VectorTileLayerLike {
    return MLTVectorTile.withColumns(new ArrayBuffer(0), [layer]).layers[layer.name];
}

/** Each feature of a vector tile layer as its id, its name and its geometry in the common extent. */
function featuresOf(layer: VectorTileLayerLike): unknown[] {
    return Array.from({length: layer.length}, (_, i) => {
        const feature = layer.feature(i);
        return [feature.id, feature.properties.name, loadGeometry(feature)];
    });
}

/** Each row of a columnar layer as its id, its name and its geometry. */
function rowsOf(layer: ColumnarLayer): unknown[] {
    return Array.from({length: layer.featureCount}, (_, row) => [featureId(layer, row), columnValue(layer.property('name'), row), loadRowGeometry(layer, row)]);
}

describe('sliceColumnarLayer', () => {
    const parent = new CanonicalTileID(14, 100, 200);
    const child = new CanonicalTileID(15, 200, 400);

    test('keeps the rows that reach the child tile, with the geometry buckets load of the features sliceVectorTileLayer makes of them', () => {
        const layer = createLayer();

        const sliced = sliceColumnarLayer(layer, parent, child);
        const expected = sliceVectorTileLayer(vectorTileLayerOf(layer), parent, child);

        expect(rowsOf(sliced)).toEqual(featuresOf(expected));
        expect(sliced.featureCount).toBe(4);
        expect(sliced.extent).toBe(8192);
    });

    test('makes a line clipped into two parts a multi line string, and keeps the type of a polygon', () => {
        const sliced = sliceColumnarLayer(createLayer(), parent, child);

        expect(Array.from(sliced.geometry.types)).toEqual([
            ColumnarGeometryType.Point,
            ColumnarGeometryType.MultiLineString,
            ColumnarGeometryType.Polygon,
            ColumnarGeometryType.Polygon,
        ]);
    });
});
