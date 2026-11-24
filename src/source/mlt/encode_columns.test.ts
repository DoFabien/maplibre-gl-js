import {describe, expect, test} from 'vitest';
import {encodeColumnarLayers} from './encode_columns.ts';
import {MLTVectorTile, getColumnarLayer} from '../vector_tile_mlt.ts';
import {readColumns} from '../../util/test/mlt_columns.ts';
import {encodeMltLayer} from '../../util/test/mlt_synthetic.ts';

describe('encodeColumnarLayers', () => {
    test('encodes layers that decode back to the same columns, for every geometry type and kind of column', () => {
        const layer = encodeMltLayer({name: 'mixed', extent: 8192, features: [
            {id: 1, geometry: {type: 'Point', coordinates: [10, 10]}, properties: {class: 'a', rank: 1, area: 0.5, open: true}},
            {id: 2, geometry: {type: 'MultiPoint', coordinates: [[20, 20], [30, 30]]}, properties: {class: 'b', rank: 2}},
            {geometry: {type: 'LineString', coordinates: [[0, 0], [40, 40], [80, 0]]}, properties: {class: 'a', open: false}},
            {id: 4, geometry: {type: 'MultiLineString', coordinates: [[[0, 50], [50, 50]], [[0, 60], [50, 60]]]}, properties: {name: 'two lines'}},
            {id: 5, geometry: {type: 'Polygon', coordinates: [[[0, 0], [100, 0], [100, 100], [0, 100]], [[20, 20], [20, 40], [40, 40], [40, 20]]]}, properties: {class: 'c'}},
            {id: 6, geometry: {type: 'MultiPolygon', coordinates: [
                [[[200, 200], [300, 200], [300, 300], [200, 300]], [[220, 220], [220, 240], [240, 240], [240, 220]]],
                [[[400, 400], [500, 400], [500, 500], [400, 500]]],
            ]}, properties: {class: 'b', rank: 6}},
        ]}, {stringEncodings: {class: 'dictionary'}});

        const bytes = encodeColumnarLayers([layer]);
        const decoded = getColumnarLayer(new MLTVectorTile(bytes).layers.mixed);

        expect(readColumns(decoded)).toEqual(readColumns(layer));
    });
});
