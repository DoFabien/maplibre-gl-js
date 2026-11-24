import {describe, expect, test} from 'vitest';
import {createSyntheticMltTile, syntheticPolygonLayer} from '../../util/test/mlt_synthetic.ts';
import {getColumnarLayer} from '../../source/vector_tile_mlt.ts';
import {loadGeometry} from '../load_geometry.ts';
import {loadRowGeometry} from './row_geometry.ts';
import {ColumnarGeometryType, type ColumnarLayer} from './columnar_layer.ts';

describe('loadRowGeometry', () => {
    test('matches the geometry of the vector tile feature', () => {
        const layer = createSyntheticMltTile().layers[syntheticPolygonLayer];
        const columns = getColumnarLayer(layer);
        expect(loadRowGeometry(columns, 0)).toEqual(loadGeometry(layer.feature(0)).map(part => part.map(point => point.div(8192 / columns.extent))));
    });

    test('scales the vertices of the parts of a feature and closes the rings of a polygon', () => {
        const layer = {
            geometry: {
                types: Uint8Array.of(ColumnarGeometryType.LineString, ColumnarGeometryType.Polygon),
                vertices: Int32Array.of(1, 2, 3, 4, 0, 0, 10, 0, 10, 10),
                featureParts: Uint32Array.of(0, 1, 2),
                partVertices: Uint32Array.of(0, 2, 5),
            },
        } as ColumnarLayer;

        expect(loadRowGeometry(layer, 0, 2).map(part => part.map(({x, y}) => [x, y]))).toEqual([[[2, 4], [6, 8]]]);
        expect(loadRowGeometry(layer, 1).map(part => part.map(({x, y}) => [x, y]))).toEqual([[[0, 0], [10, 0], [10, 10], [0, 0]]]);
    });
});
