import {describe, expect, test} from 'vitest';
import {featureFilter, type FilterSpecification} from '@maplibre/maplibre-gl-style-spec';
import {filterRows} from './row_filter.ts';
import {RowView} from './row_view.ts';
import {toEvaluationFeature} from '../evaluation_feature.ts';
import {ColumnarGeometryType, columnValue, featureId, type ColumnarColumn, type ColumnarLayer} from './columnar_layer.ts';
import {getColumnarLayer} from '../../source/vector_tile_mlt.ts';
import {CanonicalTileID} from '../../tile/tile_id.ts';
import {loadMltTile} from '../../util/test/mlt_columns.ts';
import {
    createSyntheticLineLayer,
    createSyntheticPointLayer,
    createSyntheticPolygonLayer,
    encodeMltLayer,
    signedMltFeatureId,
} from '../../util/test/mlt_synthetic.ts';

import type {FeatureInput} from '@maplibre/mlt';

/** The presence bits of a column of five rows whose last row has no value. */
const lastOfFiveMissing = Uint8Array.of(0b01111);

/** A layer of points with the given property columns, or of features of the given geometry types, each of one vertex. */
function createLayer(featureCount: number, columns: ColumnarColumn[], types: number[] = new Array(featureCount).fill(ColumnarGeometryType.Point)): ColumnarLayer {
    const oneEach = Uint32Array.from({length: featureCount + 1}, (_, i) => i);
    return {
        name: 'layer',
        extent: 4096,
        featureCount,
        geometry: {types: Uint8Array.from(types), vertices: new Int32Array(featureCount * 2), featureParts: oneEach, partVertices: oneEach},
        propertyNames: columns.map(column => column.name),
        property: name => columns.find(column => column.name === name),
    };
}

/** The rows of a layer that a filter selects, in the order of the selection. */
function selectRows(layer: ColumnarLayer, filter: FilterSpecification, globalState?: Record<string, unknown>): number[] {
    return Array.from(filterRows(layer, filter, globalState).rows());
}

/** Eight points whose `visible` column is true, false or missing, next to an integer `rank` column. */
function createBooleanLayer(): ColumnarLayer {
    const visible = [true, false, true, false, true, null, false, true];
    return encodeMltLayer({name: 'booleans', features: visible.map((value, i) => ({
        geometry: {type: 'Point', coordinates: [100 + i * 20, 110 + i * 20]},
        properties: {visible: value, rank: i + 1},
    }))});
}

/** Points, lines and polygons in one layer, with a dictionary string column. */
function createMixedGeometryLayer(): ColumnarLayer {
    const geometries: Array<FeatureInput['geometry']> = [
        {type: 'Point', coordinates: [10, 10]},
        {type: 'LineString', coordinates: [[0, 0], [20, 20]]},
        {type: 'Polygon', coordinates: [[[0, 0], [30, 0], [30, 30]]]},
        {type: 'MultiPoint', coordinates: [[40, 40], [50, 50]]},
        {type: 'MultiLineString', coordinates: [[[0, 40], [40, 0]], [[60, 60], [70, 70]]]},
    ];
    return encodeMltLayer({name: 'mixed', features: geometries.map((geometry, i) => ({
        id: i + 1, geometry, properties: {class: i % 2 ? 'road' : 'park', rank: i},
    }))}, {stringEncodings: {class: 'dictionary'}});
}

/** A polygon around the whole Web Mercator world. */
const world = {type: 'Polygon', coordinates: [[[-180, -85], [180, -85], [180, 85], [-180, 85], [-180, -85]]]};

/** The global state the generated filters read. */
const generatedFilterGlobalState = {flag: true, count: 3, list: ['x']};

/** Up to three distinct values of a column, as vector tiles decode them. */
function sampleValues(layer: ColumnarLayer, name: string): unknown[] {
    const column = layer.property(name);
    const values = new Set<unknown>();
    for (let i = 0; i < layer.featureCount && values.size < 3; i++) {
        const value = columnValue(column, i);
        if (value !== undefined) values.add(value);
    }
    return [...values];
}

/**
 * Filters built from the first three columns of a layer: leaves with matching, mismatched and null values, in the
 * legacy and in the expression syntax, their negations and combinations, and expressions that only the style
 * specification evaluates. Some are not valid filters, see {@link isValidStyleFilter}.
 */
function generateFilters(layer: ColumnarLayer): unknown[] {
    const filters: unknown[] = [];
    const leaves: unknown[] = [
        ['==', ['geometry-type'], 'LineString'], ['==', ['id'], 1], ['has', '$id'], ['==', '$type', 'Polygon'],
        ['==', ['geometry-type'], 'MultiLineString'], ['in', '$type', 'Unknown', 'Polygon'], ['!=', '$type', 'Unknown'],
        ['>=', ['geometry-type'], 'Point'],
    ];
    for (const name of layer.propertyNames.slice(0, 3)) {
        const values = sampleValues(layer, name);
        const value = values[0] ?? 'x';
        const other = typeof value === 'number' ? 'text' : 3;
        for (const op of ['==', '!=', '<', '<=', '>', '>=']) {
            leaves.push([op, ['get', name], value], [op, ['get', name], other]);
        }
        leaves.push(
            ['==', ['get', name], null], ['!=', ['get', name], null],
            ['in', ['get', name], ['literal', values.length ? values : ['x']]],
            ['!', ['in', ['get', name], ['literal', values.slice(0, 1)]]],
            ['has', name], ['!', ['has', name]],
            ['match', ['get', name], values.length ? values.slice(0, 2) : ['x'], true, false],
            ['coalesce', ['get', name], false], ['coalesce', ['get', name], true],
        );
        filters.push(
            ['==', name, value], ['!=', name, value], ['<', name, value], ['in', name, ...values], ['!in', name, ...values],
            ['has', name], ['!has', name], ['all', ['==', name, value], ['has', name]], ['none', ['==', name, value]],
            ['!', ['==', name, value]], ['all', ['==', name, value], ['==', ['get', name], value]],
            ['let', 'value', ['get', name], ['==', ['var', 'value'], value]],
            ['==', ['get', name], String(value).toUpperCase(), ['collator', {'case-sensitive': false}]],
            ['==', ['feature-state', name], null],
            ['case', ['has', name], ['==', ['typeof', ['get', name]], 'string'], false],
            ['has', ['literal', name]], ['match', ['get', name], [value, 'x'], false, true], ['match', ['get', name], value, true, false],
            ['case', ['==', ['get', name], value], false, false], ['!in', ['get', name], ['literal', values]],
            ['case', ['==', ['get', name], value], false, ['has', name], true, false],
            ['all', ['==', ['get', name], value], ['in', ['geometry-type'], ['literal', ['Point', 'LineString']]]],
            ['all', ['has', name], ['!=', '$type', 'Polygon']], ['all', ['has', name], ['==', '$type', 'Point']],
            ['all', ['has', name], ['all', ['==', ['get', name], value], ['==', ['to-string', ['get', name]], 'x']]],
            ['any', false, ['==', name, value]], ['all', true, ['==', name, value]],
            ['all', ['has', name], ['>=', ['get', name], value]], ['all', ['has', name], ['<', name, value]],
            ['==', ['get', name], ['global-state', 'list']],
        );
    }
    filters.push(
        true, false, ['literal', true], ['global-state', 'flag'], ['global-state', 'count'], ['all'], ['any'], ['has', '$type'], ['!has', '$type'],
        ['==', ['get', 'missing'], 1], ['!=', 'missing', 1], ['in', 'missing', 1], ['!in', 'missing', 1], ['has', 'missing'], ['!has', 'missing'],
        ['all', ['has', '$id'], ['!=', ['get', 'missing'], 1]], ['all', ['has', '$id'], ['==', 'missing', 1]],
        ['within', world], ['!', ['within', world]], ['<', ['distance', {type: 'Point', coordinates: [0, 0]}], 1e7],
    );
    filters.push(...leaves);
    for (let i = 0; i + 1 < leaves.length; i += 3) {
        const [a, b, c] = [leaves[i], leaves[i + 1], leaves[i + 2] ?? leaves[i]];
        filters.push(
            ['all', a, b], ['any', a, b], ['!', ['all', a, b]], ['!', ['any', a, b]], ['case', a, true, b, false, true],
            ['all', a, ['any', b, c]], ['all', a, ['!', ['any', b, c]]], ['any', a, ['all', b, ['any', c, a]]],
            ['all', a, ['>=', ['zoom'], ['step', ['zoom'], 5, 10, 20]]],
            ['any', a, ['<', ['length', ['to-string', ['get', 'class']]], 5]],
        );
    }
    return filters;
}

/** Whether the style specification takes a generated filter: one that mixes the two syntaxes, for instance, it rejects. */
function isValidStyleFilter(filter: unknown): filter is FilterSpecification {
    try {
        featureFilter(filter as FilterSpecification, 'validation');
        return true;
    } catch {
        return false;
    }
}

/** The rows the filter of the style specification selects, each row read as a vector tile feature of the given tile. */
function styleSelection(layer: ColumnarLayer, filter: FilterSpecification, canonical: CanonicalTileID): number[] {
    const reference = featureFilter(filter, 'reference', generatedFilterGlobalState);
    const view = new RowView(layer);
    const selected: number[] = [];
    for (let i = 0; i < layer.featureCount; i++) {
        view.at(i);
        const feature = {
            type: view.type,
            id: featureId(layer, i),
            properties: view.properties,
            geometry: reference.needGeometry ? toEvaluationFeature(view, true).geometry : [],
        };
        if (reference.filter({zoom: canonical.z}, feature, canonical)) selected.push(i);
    }
    return selected;
}

/** The filters that do not select of a layer the rows the style specification selects, each with what it selects instead. */
function filtersThatDiffer(layer: ColumnarLayer, filters: FilterSpecification[], canonical: CanonicalTileID): string[] {
    const differences: string[] = [];
    for (const filter of filters) {
        const selected = Array.from(filterRows(layer, filter, generatedFilterGlobalState, canonical, {zoom: canonical.z}).rows());
        const expected = styleSelection(layer, filter, canonical);
        if (selected.join() !== expected.join()) differences.push(`${JSON.stringify(filter)}: rows ${selected.join()} instead of ${expected.join()}`);
    }
    return differences;
}

describe('filterRows', () => {
    test('selects every row without a filter', () => {
        const layer = createLayer(3, []);

        expect(Array.from(filterRows(layer, undefined).rows())).toEqual([0, 1, 2]);
    });

    test('selects the rows whose entry of a dictionary column is one of the values, and a row without a value only when negated', () => {
        const layer = createLayer(5, [
            {name: 'class', type: 'dictionary', codes: Uint32Array.of(0, 1, 0, 2, 0), dictionary: ['park', 'road', 'water'], present: lastOfFiveMissing},
        ]);

        expect(selectRows(layer, ['==', ['get', 'class'], 'park'])).toEqual([0, 2]);
        expect(selectRows(layer, ['in', ['get', 'class'], ['literal', ['road', 'water']]])).toEqual([1, 3]);
        expect(selectRows(layer, ['!=', ['get', 'class'], 'park'])).toEqual([1, 3, 4]);
        expect(selectRows(layer, ['!in', 'class', 'park', 'road'])).toEqual([3, 4]);
    });

    test('selects no row for a value no entry of a dictionary column equals, and every row when negated', () => {
        const layer = createLayer(5, [
            {name: 'class', type: 'dictionary', codes: Uint32Array.of(0, 1, 0, 2, 0), dictionary: ['park', 'road', 'water'], present: lastOfFiveMissing},
        ]);

        expect(selectRows(layer, ['==', ['get', 'class'], 'forest'])).toEqual([]);
        expect(selectRows(layer, ['!=', ['get', 'class'], 'forest'])).toEqual([0, 1, 2, 3, 4]);
    });

    test('selects the rows whose value of a string, a number or a boolean column is one of the values', () => {
        const layer = createLayer(5, [
            {name: 'name', type: 'string', values: ['a', 'b', 'a', 'c', ''], present: lastOfFiveMissing},
            {name: 'rank', type: 'number', values: Int32Array.of(1, 2, 3, 2, 0), present: lastOfFiveMissing},
            {name: 'open', type: 'boolean', values: Uint8Array.of(1, 0, 1, 0, 0), present: lastOfFiveMissing},
        ]);

        expect(selectRows(layer, ['==', ['get', 'name'], 'a'])).toEqual([0, 2]);
        expect(selectRows(layer, ['!in', 'name', 'a', 'b'])).toEqual([3, 4]);
        expect(selectRows(layer, ['in', 'rank', 2, 3])).toEqual([1, 2, 3]);
        expect(selectRows(layer, ['!=', ['get', 'rank'], 2])).toEqual([0, 2, 4]);
        expect(selectRows(layer, ['==', ['get', 'open'], true])).toEqual([0, 2]);
    });

    test('selects no row for an equality with a value of another type than the column, and every row for its negation', () => {
        const layer = createLayer(3, [{name: 'rank', type: 'number', values: Int32Array.of(1, 2, 3)}]);

        expect(selectRows(layer, ['==', ['get', 'rank'], '2'])).toEqual([]);
        expect(selectRows(layer, ['!=', ['get', 'rank'], '2'])).toEqual([0, 1, 2]);
        expect(selectRows(layer, ['in', 'rank', '2', 3])).toEqual([2]);
    });

    test('selects the rows whose number or string compares to a value of its type, and none of those without a value', () => {
        const layer = createLayer(5, [
            {name: 'rank', type: 'number', values: Int32Array.of(1, 2, 3, 2, 0), present: lastOfFiveMissing},
            {name: 'name', type: 'string', values: ['a', 'b', 'a', 'c', ''], present: lastOfFiveMissing},
            {name: 'class', type: 'dictionary', codes: Uint32Array.of(0, 1, 0, 2, 0), dictionary: ['park', 'road', 'water'], present: lastOfFiveMissing},
        ]);

        expect(selectRows(layer, ['<', ['get', 'rank'], 3])).toEqual([0, 1, 3]);
        expect(selectRows(layer, ['>=', 'rank', 2])).toEqual([1, 2, 3]);
        expect(selectRows(layer, ['>', ['get', 'name'], 'a'])).toEqual([1, 3]);
        expect(selectRows(layer, ['<=', ['get', 'class'], 'road'])).toEqual([0, 1, 2]);
    });

    test('selects no row for an ordering comparison with a value of another type than the column', () => {
        const layer = createLayer(3, [
            {name: 'rank', type: 'number', values: Int32Array.of(1, 2, 3)},
            {name: 'name', type: 'string', values: ['a', 'b', 'c']},
        ]);

        expect(selectRows(layer, ['<', ['get', 'rank'], 'text'])).toEqual([]);
        expect(selectRows(layer, ['>', 'name', 0])).toEqual([]);
    });

    test('orders booleans in a legacy filter, false before true, and selects no row for an ordering comparison with a boolean in an expression', () => {
        const layer = createBooleanLayer();

        expect(selectRows(layer, ['<', 'visible', true])).toEqual([1, 3, 6]);
        expect(selectRows(layer, ['<=', ['get', 'visible'], ['global-state', 'limit']], {limit: true})).toEqual([]);
    });

    test('selects the rows that have a value with has, and those that have none with !has', () => {
        const layer = createLayer(5, [{name: 'name', type: 'string', values: ['a', 'b', 'a', 'c', ''], present: lastOfFiveMissing}]);

        expect(selectRows(layer, ['has', 'name'])).toEqual([0, 1, 2, 3]);
        expect(selectRows(layer, ['!has', 'name'])).toEqual([4]);
        expect(selectRows(layer, ['!', ['has', 'name']])).toEqual([4]);
    });

    test('selects by geometry type, a multi-part geometry having the type of its parts', () => {
        const layer = createLayer(6, [], [
            ColumnarGeometryType.Point,
            ColumnarGeometryType.LineString,
            ColumnarGeometryType.Polygon,
            ColumnarGeometryType.MultiPoint,
            ColumnarGeometryType.MultiLineString,
            ColumnarGeometryType.MultiPolygon,
        ]);

        expect(selectRows(layer, ['==', '$type', 'LineString'])).toEqual([1, 4]);
        expect(selectRows(layer, ['==', ['geometry-type'], 'Polygon'])).toEqual([2, 5]);
        expect(selectRows(layer, ['in', '$type', 'Point', 'Polygon'])).toEqual([0, 2, 3, 5]);
        expect(selectRows(layer, ['!=', ['geometry-type'], 'Point'])).toEqual([1, 2, 4, 5]);
        expect(selectRows(layer, ['==', ['geometry-type'], 'MultiLineString'])).toEqual([]);
    });

    test('selects no row for a test of a column the layer does not have, and every row for a negated one', () => {
        const layer = createLayer(2, [{name: 'rank', type: 'number', values: Int32Array.of(1, 2)}]);

        expect(selectRows(layer, ['==', ['get', 'missing'], 1])).toEqual([]);
        expect(selectRows(layer, ['in', 'missing', 1])).toEqual([]);
        expect(selectRows(layer, ['has', 'missing'])).toEqual([]);
        expect(selectRows(layer, ['!=', 'missing', 1])).toEqual([0, 1]);
        expect(selectRows(layer, ['!in', 'missing', 1])).toEqual([0, 1]);
        expect(selectRows(layer, ['!has', 'missing'])).toEqual([0, 1]);
    });

    test('narrows the rows with each child of an all in turn, down to those every child keeps', () => {
        const layer = createLayer(5, [
            {name: 'class', type: 'dictionary', codes: Uint32Array.of(0, 1, 1, 2, 1), dictionary: ['park', 'road', 'water']},
            {name: 'rank', type: 'number', values: Int32Array.of(1, 2, 3, 4, 5)},
        ]);

        expect(selectRows(layer, ['all', ['==', ['get', 'class'], 'road'], ['>', ['get', 'rank'], 2]])).toEqual([2, 4]);
        expect(selectRows(layer, ['all', ['==', ['get', 'class'], 'forest'], ['>', ['get', 'rank'], 2]])).toEqual([]);
        expect(selectRows(layer, ['all'])).toEqual([0, 1, 2, 3, 4]);
    });

    test('selects in ascending order the rows a child of an any keeps, and with none those no child keeps', () => {
        const layer = createLayer(5, [
            {name: 'class', type: 'dictionary', codes: Uint32Array.of(0, 1, 1, 2, 1), dictionary: ['park', 'road', 'water']},
            {name: 'rank', type: 'number', values: Int32Array.of(1, 2, 3, 4, 5)},
        ]);

        expect(selectRows(layer, ['any', ['==', ['get', 'class'], 'water'], ['==', ['get', 'rank'], 1], ['==', ['get', 'rank'], 4]])).toEqual([0, 3]);
        expect(selectRows(layer, ['any'])).toEqual([]);
        expect(selectRows(layer, ['none', ['==', 'class', 'road'], ['==', 'rank', 1]])).toEqual([3]);
        expect(selectRows(layer, ['!', ['==', ['get', 'class'], 'road']])).toEqual([0, 3]);
    });

    test('selects the rows a boolean match or case keeps, a row without a value taking the fallback', () => {
        const layer = createLayer(5, [
            {name: 'class', type: 'dictionary', codes: Uint32Array.of(0, 1, 0, 2, 0), dictionary: ['park', 'road', 'water'], present: lastOfFiveMissing},
            {name: 'rank', type: 'number', values: Int32Array.of(1, 2, 3, 4, 5)},
        ]);

        expect(selectRows(layer, ['match', ['get', 'class'], ['park', 'water'], true, false])).toEqual([0, 2, 3]);
        expect(selectRows(layer, ['match', ['get', 'class'], 'park', false, true])).toEqual([1, 3, 4]);
        expect(selectRows(layer, ['case', ['==', ['get', 'class'], 'park'], false, ['==', ['get', 'rank'], 4], true, false])).toEqual([3]);
        expect(selectRows(layer, ['case', ['==', ['get', 'class'], 'park'], false, true])).toEqual([1, 3, 4]);
    });

    test('selects the rows the style specification keeps for a part that does not run on the columns', () => {
        const layer = createLayer(5, [
            {name: 'class', type: 'dictionary', codes: Uint32Array.of(0, 1, 1, 2, 1), dictionary: ['park', 'road', 'water']},
            {name: 'rank', type: 'number', values: Int32Array.of(1, 2, 3, 4, 5)},
        ]);

        expect(selectRows(layer, ['==', ['to-string', ['get', 'rank']], '3'])).toEqual([2]);
        expect(selectRows(layer, ['all', ['==', ['get', 'class'], 'road'], ['==', ['%', ['get', 'rank'], 2], 1]])).toEqual([2, 4]);
        expect(selectRows(layer, ['any', ['==', ['get', 'class'], 'park'], ['==', ['to-string', ['get', 'rank']], '4']])).toEqual([0, 3]);
    });

    test('selects the rows whose geometry passes a filter on the geometry, in the tile it is given', () => {
        const layer = encodeMltLayer({name: 'points', extent: 4096, features: [
            {geometry: {type: 'Point', coordinates: [2048, 2048]}},
            {geometry: {type: 'Point', coordinates: [100, 100]}},
        ]});
        const aroundNullIsland: GeoJSON.Polygon = {type: 'Polygon', coordinates: [[[-10, -10], [10, -10], [10, 10], [-10, 10], [-10, -10]]]};

        const selection = filterRows(layer, ['within', aroundNullIsland], undefined, new CanonicalTileID(0, 0, 0));

        expect(Array.from(selection.rows())).toEqual([0]);
    });

    test('reads null in a legacy filter as a value no property equals, a missing one included, and in an expression as the value of a missing property', () => {
        const layer = createLayer(5, [{name: 'name', type: 'string', values: ['a', 'b', 'a', 'c', ''], present: lastOfFiveMissing}]);

        expect(selectRows(layer, ['==', 'name', null])).toEqual([]);
        expect(selectRows(layer, ['!=', 'name', null])).toEqual([0, 1, 2, 3, 4]);
        expect(selectRows(layer, ['in', 'name', null, 'a'])).toEqual([0, 2]);
        expect(selectRows(layer, ['!in', 'name', null, 'a'])).toEqual([1, 3, 4]);
        expect(selectRows(layer, ['==', ['get', 'name'], null])).toEqual([4]);
    });

    test('reads global state values updated in place', () => {
        const layer = createLayer(3, [{name: 'rank', type: 'number', values: Int32Array.of(1, 2, 3)}]);
        const globalState = {target: 1};
        const filter: FilterSpecification = ['==', ['get', 'rank'], ['global-state', 'target']];

        expect(selectRows(layer, filter, globalState)).toEqual([0]);
        globalState.target = 2;
        expect(selectRows(layer, filter, globalState)).toEqual([1]);
    });

    test('compares feature ids as the unsigned 64-bit numbers vector tiles decode, and a row without an id as having none', () => {
        const layer = createSyntheticLineLayer();
        const unsigned = Number(BigInt.asUintN(64, BigInt(signedMltFeatureId)));

        expect(selectRows(layer, ['==', ['id'], unsigned])).toEqual([2]);
        expect(selectRows(layer, ['==', ['id'], signedMltFeatureId])).toEqual([]);
        expect(selectRows(layer, ['==', ['id'], null])).toEqual([]);
        expect(selectRows(layer, ['has', '$id'])).toEqual([0, 2, 3]);
    });

    test('selects the rows the style specification selects, for filters generated from the columns of tiles and of synthetic layers', () => {
        const layers: Array<[string, ColumnarLayer, CanonicalTileID]> = [
            ['OpenMapTiles transportation_name, FSST and dictionary strings', getColumnarLayer(loadMltTile('omt/14/8299/5635.mlt').layers.transportation_name), new CanonicalTileID(14, 8299, 5635)],
            ['gl-js road, 64-bit integers', getColumnarLayer(loadMltTile('gl-js/14-8802-5374.mlt').layers.road), new CanonicalTileID(14, 8802, 5374)],
            ['gl-js poi_label', getColumnarLayer(loadMltTile('gl-js/14-8802-5374.mlt').layers.poi_label), new CanonicalTileID(14, 8802, 5374)],
            ['booleans with missing values', createBooleanLayer(), new CanonicalTileID(0, 0, 0)],
            ['mixed geometry types and a dictionary column', createMixedGeometryLayer(), new CanonicalTileID(0, 0, 0)],
            ['synthetic lines', createSyntheticLineLayer(), new CanonicalTileID(0, 0, 0)],
            ['synthetic polygons', createSyntheticPolygonLayer(), new CanonicalTileID(0, 0, 0)],
            ['synthetic points', createSyntheticPointLayer(), new CanonicalTileID(0, 0, 0)],
        ];

        for (const [name, layer, canonical] of layers) {
            const filters = generateFilters(layer).filter(isValidStyleFilter);

            expect(filters.length, name).toBeGreaterThan(100);
            expect(filtersThatDiffer(layer, filters, canonical), name).toEqual([]);
        }
    }, 30000);
});
