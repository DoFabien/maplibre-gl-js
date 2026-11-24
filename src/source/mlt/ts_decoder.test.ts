import {describe, expect, test} from 'vitest';
import {encodeTileColumns, GEOMETRY_TYPE} from '@maplibre/mlt';
import {decodeWithTypeScript} from './ts_decoder.ts';
import {readMltTile} from '../../util/test/mlt_columns.ts';

describe('decodeWithTypeScript', () => {
    test('reads a shared dictionary once for the properties of a layer read whole, as when they are all kept', () => {
        const tile = readMltTile('5/22/12.mlt');
        const [place] = decodeWithTypeScript(tile, {layerNames: ['place']});
        const names = place.propertyNames.filter(name => name.startsWith('name:'));
        const [kept] = decodeWithTypeScript(tile, {layerNames: ['place'], propertyNamesByLayer: new Map([['place', new Set(names)]])});

        const dictionaries = new Set(names.map(name => place.property(name)).map(column => column.type === 'dictionary' && column.dictionary));
        const keptDictionaries = new Set(names.map(name => kept.property(name)).map(column => column.type === 'dictionary' && column.dictionary));

        expect(names.length).toBeGreaterThan(60);
        expect(keptDictionaries.size).toBeLessThan(names.length / 4);
        expect(dictionaries.size).toBe(keptDictionaries.size);
    });

    test('rejects a layer whose parts do not span its vertices, when its geometry is read', () => {
        const tile = encodeTileColumns([{
            name: 'polygons',
            extent: 4096,
            featureCount: 1,
            properties: [],
            geometry: {
                types: Uint8Array.of(GEOMETRY_TYPE.POLYGON),
                dimension: 2,
                vertices: Int32Array.of(0, 0, 10, 0, 10, 10, 0, 10),
                partOffsets: Uint32Array.of(0, 1),
                ringOffsets: Uint32Array.of(0, 3),
            },
        }]);

        const [layer] = decodeWithTypeScript(tile);

        expect(layer.featureCount).toBe(1);
        expect(() => layer.geometry).toThrow('Layer "polygons" has no outlines.');
    });
});
