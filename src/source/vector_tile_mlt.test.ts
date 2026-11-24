import {afterEach, describe, expect, test, vi} from 'vitest';
import {getColumnarLayer, MLTVectorTile} from './vector_tile_mlt.ts';
import {setMltDecoder} from './mlt/mlt_decoder.ts';
import {decodeWithTypeScript} from './mlt/ts_decoder.ts';
import {encodeMltBuffer} from '../util/test/mlt_synthetic.ts';

/** The bytes of an MLT tile with a road in one layer and a lake in another. */
function encodeRoadsAndWater(): ArrayBuffer {
    return encodeMltBuffer([
        {name: 'roads', features: [{id: 1, geometry: {type: 'LineString', coordinates: [[0, 0], [10, 10]]}, properties: {class: 'street', name: 'Main'}}]},
        {name: 'water', features: [{id: 2, geometry: {type: 'Polygon', coordinates: [[[0, 0], [10, 0], [10, 10]]]}, properties: {kind: 'lake'}}]},
    ]);
}

describe('MLTVectorTile', () => {
    afterEach(() => {
        setMltDecoder(null);
    });

    test('reads features as vector tile features', () => {
        const feature = new MLTVectorTile(encodeRoadsAndWater()).layers.roads.feature(0);

        expect(feature.id).toBe(1);
        expect(feature.type).toBe(2);
        expect(feature.properties).toEqual({class: 'street', name: 'Main'});
        expect(feature.loadGeometry().map(ring => ring.map(({x, y}) => [x, y]))).toEqual([[[0, 0], [10, 10]]]);
    });

    test('throws for a feature index out of the bounds of its layer, as a vector tile layer does', () => {
        const roads = new MLTVectorTile(encodeRoadsAndWater()).layers.roads;

        expect(() => roads.feature(1)).toThrow('feature index out of bounds');
        expect(() => roads.feature(-1)).toThrow('feature index out of bounds');
    });

    test('decodes only the listed layers and keeps only the listed properties', () => {
        const tile = new MLTVectorTile(encodeRoadsAndWater(), {layerNames: ['roads'], propertyNamesByLayer: new Map([['roads', new Set(['class'])]])});

        expect(Object.keys(tile.layers)).toEqual(['roads']);
        expect(getColumnarLayer(tile.layers.roads).propertyNames).toEqual(['class']);
        expect(tile.layers.roads.feature(0).properties).toEqual({class: 'street'});
    });

    test('decodes when its layers are first read, and again once undecoded', () => {
        const decode = vi.fn(decodeWithTypeScript);
        setMltDecoder(decode);
        const options = {layerNames: ['roads']};
        const tile = new MLTVectorTile(encodeRoadsAndWater(), options);
        expect(decode).not.toHaveBeenCalled();

        expect(tile.layers).toBe(tile.layers);
        expect(decode).toHaveBeenCalledTimes(1);

        const undecoded = tile.undecoded();
        expect(decode).toHaveBeenCalledTimes(1);
        expect(Object.keys(undecoded.layers)).toEqual(['roads']);
        expect(decode).toHaveBeenCalledTimes(2);
        expect(decode.mock.lastCall[1]).toBe(options);
    });
});
