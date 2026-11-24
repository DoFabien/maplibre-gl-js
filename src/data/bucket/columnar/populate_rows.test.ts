import {describe, expect, test} from 'vitest';
import Point from '@mapbox/point-geometry';
import {CanonicalTileID} from '../../../tile/tile_id.ts';
import {createPopulateOptions} from '../../../../test/unit/lib/tile.ts';
import {
    createSyntheticLineLayer,
    createSyntheticPointLayer,
    createSyntheticPolygonLayer,
    createSyntheticVectorTileLineFeatures,
    createSyntheticVectorTilePointFeatures,
    createSyntheticVectorTilePolygonFeatures,
    encodeMltLayer,
    populateBucketRows,
    syntheticLineFeatures,
    syntheticLineLayer,
    syntheticPointLayer,
    syntheticPolygonFeatures,
    syntheticPolygonLayer,
    type SyntheticPointFeature,
} from '../../../util/test/mlt_synthetic.ts';
import {bucketArrays} from '../../../util/test/bucket_arrays.ts';
import {LineStyleLayer} from '../../../style/style_layer/line_style_layer.ts';
import {FillStyleLayer} from '../../../style/style_layer/fill_style_layer.ts';
import {CircleStyleLayer} from '../../../style/style_layer/circle_style_layer.ts';
import {FillExtrusionStyleLayer} from '../../../style/style_layer/fill_extrusion_style_layer.ts';
import {HeatmapStyleLayer} from '../../../style/style_layer/heatmap_style_layer.ts';
import {LineBucket} from '../line_bucket.ts';
import {FillBucket} from '../fill_bucket.ts';
import {CircleBucket} from '../circle_bucket.ts';
import {FillExtrusionBucket} from '../fill_extrusion_bucket.ts';
import {HeatmapBucket} from '../heatmap_bucket.ts';

import type {CircleLayerSpecification, FillExtrusionLayerSpecification, FillLayerSpecification, LineLayerSpecification} from '@maplibre/maplibre-gl-style-spec';
import type {BucketParameters, IndexedFeature} from '../../bucket.ts';
import type {ZoomHistory} from '../../../style/zoom_history.ts';
import type {EvaluationParameters} from '../../../style/evaluation_parameters.ts';

const canonical = new CanonicalTileID(0, 0, 0);

/** Evaluates the properties of a style layer at zoom 0, as a worker tile does before it populates the buckets of the layer. */
function recalculate<T extends {recalculate: (parameters: EvaluationParameters, availableImages: string[]) => void}>(layer: T): T {
    layer.recalculate({zoom: 0, zoomHistory: {} as ZoomHistory} as EvaluationParameters, []);
    return layer;
}

/** A line layer on the synthetic lines. */
function createLineLayer(specification: Pick<LineLayerSpecification, 'filter' | 'layout' | 'paint'>): LineStyleLayer {
    return recalculate(new LineStyleLayer({id: 'synthetic-line', source: 'source', 'source-layer': syntheticLineLayer, type: 'line', ...specification}, {}));
}

/** A fill layer on the synthetic polygons. */
function createFillLayer(specification: Pick<FillLayerSpecification, 'filter' | 'layout' | 'paint'>): FillStyleLayer {
    return recalculate(new FillStyleLayer({id: 'synthetic-fill', source: 'source', 'source-layer': syntheticPolygonLayer, type: 'fill', ...specification}, {}));
}

/** A circle layer on the synthetic points. */
function createCircleLayer(specification: Pick<CircleLayerSpecification, 'filter' | 'layout' | 'paint'>): CircleStyleLayer {
    return recalculate(new CircleStyleLayer({id: 'synthetic-circle', source: 'source', 'source-layer': syntheticPointLayer, type: 'circle', ...specification}, {}));
}

/** A fill extrusion layer on the synthetic polygons. */
function createFillExtrusionLayer(specification: Pick<FillExtrusionLayerSpecification, 'filter' | 'layout' | 'paint'>): FillExtrusionStyleLayer {
    return recalculate(new FillExtrusionStyleLayer({id: 'synthetic-fill-extrusion', source: 'source', 'source-layer': syntheticPolygonLayer, type: 'fill-extrusion', ...specification}, {}));
}

describe('LineBucket.populateRows', () => {
    test('holds every row in the order of the layer, as populate holds the features of a vector tile, for a layer with no filter and no sort key', () => {
        const layer = createLineLayer({paint: {'line-width': 2}});
        const parameters = {layers: [layer], zoom: 0, overscaling: 1, index: 0, sourceLayerIndex: 0} as BucketParameters<LineStyleLayer>;
        const fromFeatures = new LineBucket(parameters);
        const fromRows = new LineBucket(parameters);

        fromFeatures.populate(createSyntheticVectorTileLineFeatures(), createPopulateOptions([]), canonical);
        populateBucketRows(fromRows, createSyntheticLineLayer(), createPopulateOptions([]), canonical);

        expect(fromRows.layoutVertexArray.length).toBeGreaterThan(0);
        expect(bucketArrays(fromRows)).toEqual(bucketArrays(fromFeatures));
    });

    test('holds the rows its filter keeps in the order of their sort key, with their line clips and their data-driven paint', () => {
        const layer = createLineLayer({
            filter: ['==', ['get', 'kind'], 'primary'],
            layout: {'line-sort-key': ['get', 'sort']},
            paint: {
                'line-width': ['get', 'width'],
                'line-color': ['case', ['==', ['get', 'kind'], 'primary'], '#ff0000', '#0000ff'],
                'line-opacity': ['/', ['get', 'opacity'], 10],
                'line-gradient': ['interpolate', ['linear'], ['line-progress'], 0, '#000000', 1, '#ffffff'],
            },
        });
        const parameters = {layers: [layer], zoom: 0, overscaling: 1, index: 0, sourceLayerIndex: 0} as BucketParameters<LineStyleLayer>;
        const fromFeatures = new LineBucket(parameters);
        const fromRows = new LineBucket(parameters);

        fromFeatures.populate(createSyntheticVectorTileLineFeatures(), createPopulateOptions([]), canonical);
        populateBucketRows(fromRows, createSyntheticLineLayer(), createPopulateOptions([]), canonical);

        expect(fromRows.layoutVertexArray.length).toBeGreaterThan(0);
        expect(bucketArrays(fromRows)).toEqual(bucketArrays(fromFeatures));
        expect(fromRows.lineClipsArray).toEqual(fromFeatures.lineClipsArray);
        expect(fromRows.maxLineLength).toBe(fromFeatures.maxLineLength);
    });

    test('holds the vertices loadGeometry rounds to the tile extent, for a layer whose extent does not divide it', () => {
        const layer = createLineLayer({paint: {'line-width': 2}});
        const parameters = {layers: [layer], zoom: 0, overscaling: 1, index: 0, sourceLayerIndex: 0} as BucketParameters<LineStyleLayer>;
        const fromFeatures = new LineBucket(parameters);
        const fromRows = new LineBucket(parameters);

        fromFeatures.populate(createSyntheticVectorTileLineFeatures(syntheticLineFeatures(), 3000), createPopulateOptions([]), canonical);
        populateBucketRows(fromRows, createSyntheticLineLayer(syntheticLineFeatures(), 3000), createPopulateOptions([]), canonical);

        expect(fromRows.layoutVertexArray.length).toBeGreaterThan(0);
        expect(bucketArrays(fromRows)).toEqual(bucketArrays(fromFeatures));
    });

    test('holds no vertex and asks for the patterns of the rows its filter keeps, for a data-driven line-pattern', () => {
        const layer = createLineLayer({
            filter: ['in', ['get', 'kind'], ['literal', ['primary', 'secondary']]],
            paint: {'line-pattern': ['get', 'pattern']},
        });
        const parameters = {layers: [layer], zoom: 0, overscaling: 1, index: 0, sourceLayerIndex: 0} as BucketParameters<LineStyleLayer>;
        const fromFeatures = new LineBucket(parameters);
        const fromRows = new LineBucket(parameters);
        const fromFeaturesOptions = createPopulateOptions(['stripe', 'dot']);
        const fromRowsOptions = createPopulateOptions(['stripe', 'dot']);

        fromFeatures.populate(createSyntheticVectorTileLineFeatures(), fromFeaturesOptions, canonical);
        populateBucketRows(fromRows, createSyntheticLineLayer(), fromRowsOptions, canonical);

        expect(fromRows.layoutVertexArray).toHaveLength(0);
        expect(Object.keys(fromRowsOptions.patternDependencies)).toEqual(['stripe', 'dot']);
        expect(fromRowsOptions.patternDependencies).toEqual(fromFeaturesOptions.patternDependencies);
    });

    test('holds no vertex and asks for the dashes of the rows its filter keeps, for a data-driven line-dasharray', () => {
        const layer = createLineLayer({
            filter: ['in', ['get', 'kind'], ['literal', ['primary', 'secondary']]],
            paint: {'line-dasharray': ['case', ['==', ['get', 'dash'], 1], ['literal', [2, 1]], ['literal', [1, 2]]]},
        });
        const parameters = {layers: [layer], zoom: 0, overscaling: 1, index: 0, sourceLayerIndex: 0} as BucketParameters<LineStyleLayer>;
        const fromFeatures = new LineBucket(parameters);
        const fromRows = new LineBucket(parameters);
        const fromFeaturesOptions = createPopulateOptions([]);
        const fromRowsOptions = createPopulateOptions([]);

        fromFeatures.populate(createSyntheticVectorTileLineFeatures(), fromFeaturesOptions, canonical);
        populateBucketRows(fromRows, createSyntheticLineLayer(), fromRowsOptions, canonical);

        expect(fromRows.layoutVertexArray).toHaveLength(0);
        expect(Object.keys(fromRowsOptions.dashDependencies)).toHaveLength(2);
        expect(fromRowsOptions.dashDependencies).toEqual(fromFeaturesOptions.dashDependencies);
    });
});

describe('FillBucket.populateRows', () => {
    test('holds the polygons its filter keeps in the order of their sort key, holes included, with their data-driven paint', () => {
        const layer = createFillLayer({
            filter: ['!=', ['get', 'kind'], 'outside'],
            layout: {'fill-sort-key': ['get', 'sort']},
            paint: {
                'fill-color': ['case', ['==', ['get', 'kind'], 'park'], '#00ff00', '#ff0000'],
                'fill-opacity': ['/', ['get', 'opacity'], 10],
            },
        });
        const parameters = {layers: [layer], zoom: 0, overscaling: 1, index: 0, sourceLayerIndex: 0} as BucketParameters<FillStyleLayer>;
        const fromFeatures = new FillBucket(parameters);
        const fromRows = new FillBucket(parameters);

        fromFeatures.populate(createSyntheticVectorTilePolygonFeatures(), createPopulateOptions([]), canonical);
        populateBucketRows(fromRows, createSyntheticPolygonLayer(), createPopulateOptions([]), canonical);

        expect(fromRows.layoutVertexArray.length).toBeGreaterThan(0);
        expect(fromRows.indexArray.length).toBeGreaterThan(0);
        expect(fromRows.indexArray2.length).toBeGreaterThan(0);
        expect(bucketArrays(fromRows)).toEqual(bucketArrays(fromFeatures));
    });

    test('holds no vertex and asks for the patterns of the rows its filter keeps, for a data-driven fill-pattern', () => {
        const layer = createFillLayer({
            filter: ['!=', ['get', 'kind'], 'outside'],
            paint: {'fill-pattern': ['get', 'pattern']},
        });
        const parameters = {layers: [layer], zoom: 0, overscaling: 1, index: 0, sourceLayerIndex: 0} as BucketParameters<FillStyleLayer>;
        const fromFeatures = new FillBucket(parameters);
        const fromRows = new FillBucket(parameters);
        const fromFeaturesOptions = createPopulateOptions(['grid', 'cross']);
        const fromRowsOptions = createPopulateOptions(['grid', 'cross']);

        fromFeatures.populate(createSyntheticVectorTilePolygonFeatures(), fromFeaturesOptions, canonical);
        populateBucketRows(fromRows, createSyntheticPolygonLayer(), fromRowsOptions, canonical);

        expect(fromRows.layoutVertexArray).toHaveLength(0);
        expect(Object.keys(fromRowsOptions.patternDependencies)).toEqual(['grid', 'cross']);
        expect(fromRowsOptions.patternDependencies).toEqual(fromFeaturesOptions.patternDependencies);
    });
});

describe('CircleBucket.populateRows', () => {
    test('holds a circle for each point its filter keeps, in the order of their sort key, with their data-driven paint', () => {
        const layer = createCircleLayer({
            filter: ['!=', ['get', 'category'], 'hidden'],
            layout: {'circle-sort-key': ['get', 'sort']},
            paint: {
                'circle-radius': ['get', 'radius'],
                'circle-color': ['case', ['==', ['get', 'category'], 'poi'], '#ff0000', '#0000ff'],
                'circle-opacity': ['/', ['get', 'radius'], 12],
            },
        });
        const parameters = {layers: [layer], zoom: 0, overscaling: 1, index: 0, sourceLayerIndex: 0} as BucketParameters<CircleStyleLayer>;
        const fromFeatures = new CircleBucket(parameters);
        const fromRows = new CircleBucket(parameters);

        fromFeatures.populate(createSyntheticVectorTilePointFeatures(), createPopulateOptions([]), canonical);
        populateBucketRows(fromRows, createSyntheticPointLayer(), createPopulateOptions([]), canonical);

        expect(fromRows.layoutVertexArray).toHaveLength(3 * 4);
        expect(bucketArrays(fromRows)).toEqual(bucketArrays(fromFeatures));
    });

    test('holds a circle at each vertex of a polygon within the tile, the vertex that closes each ring included', () => {
        const layer = createCircleLayer({paint: {'circle-radius': 4}});
        const parameters = {layers: [layer], zoom: 0, overscaling: 1, index: 0, sourceLayerIndex: 0} as BucketParameters<CircleStyleLayer>;
        const fromFeatures = new CircleBucket(parameters);
        const fromRows = new CircleBucket(parameters);

        fromFeatures.populate(createSyntheticVectorTilePolygonFeatures(), createPopulateOptions([]), canonical);
        populateBucketRows(fromRows, createSyntheticPolygonLayer(), createPopulateOptions([]), canonical);

        expect(fromRows.layoutVertexArray.length).toBeGreaterThan(0);
        expect(bucketArrays(fromRows)).toEqual(bucketArrays(fromFeatures));
    });

    test('holds the circles of the points loadGeometry rounds to the tile extent, and indexes their rows, for a layer whose extent does not divide it', () => {
        const points: SyntheticPointFeature[] = [
            {id: 1, point: [1000, 500], properties: {category: 'poi', radius: 5, sort: 1, label: 'Alpha', icon: 'marker'}},
            {id: 2, point: [2999, 2999], properties: {category: 'poi', radius: 8, sort: 0, label: 'Beta', icon: 'marker'}},
        ];
        const layer = createCircleLayer({layout: {'circle-sort-key': ['get', 'sort']}, paint: {'circle-radius': ['get', 'radius']}});
        const parameters = {layers: [layer], zoom: 0, overscaling: 1, index: 0, sourceLayerIndex: 0} as BucketParameters<CircleStyleLayer>;
        const fromFeatures = new CircleBucket(parameters);
        const fromRows = new CircleBucket(parameters);
        const fromRowsOptions = createPopulateOptions([]);

        fromFeatures.populate(createSyntheticVectorTilePointFeatures(points, 3000), createPopulateOptions([]), canonical);
        populateBucketRows(fromRows, createSyntheticPointLayer(points, 3000), fromRowsOptions, canonical);

        expect(fromRows.layoutVertexArray).toHaveLength(2 * 4);
        expect(bucketArrays(fromRows)).toEqual(bucketArrays(fromFeatures));
        expect(fromRowsOptions.featureIndex.featureIndexArray).toHaveLength(2);
    });

    test('holds the subdivided circles of a heatmap, one for each point of a multi point within the tile, with their data-driven paint', () => {
        const layer = recalculate(new HeatmapStyleLayer({id: 'heatmap', type: 'heatmap', source: 'source', 'source-layer': 'points', paint: {
            'heatmap-radius': ['get', 'radius'],
            'heatmap-weight': ['case', ['>', ['get', 'weight'], 1], ['/', ['get', 'weight'], 4], 0.5],
        }}, {}));
        const multiPoints: Array<{id: number; radius: number; weight: number; points: Array<[number, number]>}> = [
            {id: 1, radius: 5, weight: 1, points: [[1024, 1024], [2048, 2048], [-100, 100]]},
            {id: 2, radius: 9, weight: 3, points: [[3072, 3072]]},
        ];
        const columns = encodeMltLayer({name: 'points', features: multiPoints.map(({id, radius, weight, points}) => ({
            id, geometry: {type: 'MultiPoint', coordinates: points}, properties: {radius, weight},
        }))});
        const features: IndexedFeature[] = multiPoints.map(({id, radius, weight, points}, index) => ({id, index, sourceLayerIndex: 0, feature: {
            id, type: 1, extent: 4096, properties: {radius, weight},
            loadGeometry: () => [points.map(([x, y]) => new Point(x, y))],
        }}));
        const parameters = {layers: [layer], zoom: 0, overscaling: 1, index: 0, sourceLayerIndex: 0} as BucketParameters<HeatmapStyleLayer>;
        const fromFeatures = new HeatmapBucket(parameters);
        const fromRows = new HeatmapBucket(parameters);
        const fromFeaturesOptions = createPopulateOptions([]);
        const fromRowsOptions = createPopulateOptions([]);
        fromFeaturesOptions.subdivisionGranularity = fromRowsOptions.subdivisionGranularity = {...fromRowsOptions.subdivisionGranularity, circle: 3};

        fromFeatures.populate(features, fromFeaturesOptions, canonical);
        populateBucketRows(fromRows, columns, fromRowsOptions, canonical);

        expect(fromRows.layoutVertexArray).toHaveLength(3 * 16);
        expect(bucketArrays(fromRows)).toEqual(bucketArrays(fromFeatures));
    });
});

describe('FillExtrusionBucket.populateRows', () => {
    test('holds the polygons its filter keeps, with their data-driven height and base', () => {
        const layer = createFillExtrusionLayer({
            filter: ['>=', ['get', 'height'], 6],
            paint: {'fill-extrusion-height': ['get', 'height'], 'fill-extrusion-base': ['get', 'base']},
        });
        const parameters = {layers: [layer], zoom: 0, overscaling: 1, index: 0, sourceLayerIndex: 0} as BucketParameters<FillExtrusionStyleLayer>;
        const fromFeatures = new FillExtrusionBucket(parameters);
        const fromRows = new FillExtrusionBucket(parameters);

        fromFeatures.populate(createSyntheticVectorTilePolygonFeatures(), createPopulateOptions([]), canonical);
        populateBucketRows(fromRows, createSyntheticPolygonLayer(), createPopulateOptions([]), canonical);

        expect(fromRows.layoutVertexArray.length).toBeGreaterThan(0);
        expect(fromRows.indexArray.length).toBeGreaterThan(0);
        expect(bucketArrays(fromRows)).toEqual(bucketArrays(fromFeatures));
    });

    test('holds polygons with rounded corners, which add vertices to the four of each side face', () => {
        const layer = createFillExtrusionLayer({
            layout: {'fill-extrusion-rounded-corner-distance': 2000000},
            paint: {'fill-extrusion-height': 10},
        });
        const parameters = {layers: [layer], zoom: 0, overscaling: 1, index: 0, sourceLayerIndex: 0} as BucketParameters<FillExtrusionStyleLayer>;
        const fromFeatures = new FillExtrusionBucket(parameters);
        const fromRows = new FillExtrusionBucket(parameters);
        const squares = syntheticPolygonFeatures().filter(feature => feature.rings.length === 1);

        fromFeatures.populate(createSyntheticVectorTilePolygonFeatures(squares), createPopulateOptions([]), canonical);
        populateBucketRows(fromRows, createSyntheticPolygonLayer(squares), createPopulateOptions([]), canonical);

        expect(fromRows.layoutVertexArray.length).toBeGreaterThan(squares.length * 4 * 4 * 2);
        expect(bucketArrays(fromRows)).toEqual(bucketArrays(fromFeatures));
    });

    test('holds no vertex and asks for the patterns of the rows its filter keeps, for a data-driven fill-extrusion-pattern', () => {
        const layer = createFillExtrusionLayer({
            filter: ['>=', ['get', 'height'], 6],
            paint: {'fill-extrusion-pattern': ['get', 'pattern'], 'fill-extrusion-height': ['get', 'height']},
        });
        const parameters = {layers: [layer], zoom: 0, overscaling: 1, index: 0, sourceLayerIndex: 0} as BucketParameters<FillExtrusionStyleLayer>;
        const fromFeatures = new FillExtrusionBucket(parameters);
        const fromRows = new FillExtrusionBucket(parameters);
        const fromFeaturesOptions = createPopulateOptions(['grid', 'cross']);
        const fromRowsOptions = createPopulateOptions(['grid', 'cross']);

        fromFeatures.populate(createSyntheticVectorTilePolygonFeatures(), fromFeaturesOptions, canonical);
        populateBucketRows(fromRows, createSyntheticPolygonLayer(), fromRowsOptions, canonical);

        expect(fromRows.layoutVertexArray).toHaveLength(0);
        expect(Object.keys(fromRowsOptions.patternDependencies)).toEqual(['grid', 'cross']);
        expect(fromRowsOptions.patternDependencies).toEqual(fromFeaturesOptions.patternDependencies);
    });
});
