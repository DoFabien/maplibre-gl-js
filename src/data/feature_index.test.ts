import path from 'path';
import {readFileSync} from 'fs';
import {describe, expect, test} from 'vitest';
import {FeatureIndex, GEOJSON_TILE_LAYER_NAME} from './feature_index.ts';
import {type Feature, fromVectorTileJs, GeoJSONWrapper, type VectorTileFeatureLike} from '@maplibre/vt-pbf';
import {OverscaledTileID} from '../tile/tile_id.ts';
import {CircleStyleLayer} from '../style/style_layer/circle_style_layer.ts';
import Point from '@mapbox/point-geometry';
import {CRSWorldCoordinateHelper, identityCrs} from '../geo/projection/crs.ts';
import {createIdentityCrsCamera, createTestCamera} from '../util/test/util.ts';
import {encodeMltBuffer} from '../util/test/mlt_synthetic.ts';
import {getColumnarLayer, MLTVectorTile} from '../source/vector_tile_mlt.ts';
import {loadRowGeometry} from './columnar/row_geometry.ts';

import type {LayerSpecification} from '@maplibre/maplibre-gl-style-spec';
import type {EvaluationParameters} from '../style/evaluation_parameters.ts';

describe('FeatureIndex', () => {
    describe('getId', () => {
        const tileID = new OverscaledTileID(0, 0, 0, 0, 0);

        test('uses cluster_id when cluster is true and id is undefined', () => {
            const featureIndex = new FeatureIndex(tileID, 'someProperty');
            const feature: VectorTileFeatureLike = {
                id: 0,
                properties: {
                    cluster: true,
                    cluster_id: '123',
                    promoteId: 'someProperty',
                    someProperty: undefined
                },
                extent: 4096,
                type: 1,
                loadGeometry: () => [],
            };

            expect(featureIndex.getId(feature, 'sourceLayer')).toBe(123); // cluster_id converted to number
        });
    });

    describe('query', () => {
        const tileID = new OverscaledTileID(3, 0, 2, 1, 2);
        const {projectedCamera, context} = createTestCamera({width: 500, height: 500});

        test('filter with global-state', () => {
            const features = [
                {
                    type: 1,
                    geometry: [0, 0],
                    tags: {cluster: true}
                }  as any as Feature
            ];
            const geojsonWrapper = new GeoJSONWrapper(features);
            geojsonWrapper.name = GEOJSON_TILE_LAYER_NAME;
            const rawTileData = fromVectorTileJs({layers: {[GEOJSON_TILE_LAYER_NAME]: geojsonWrapper}});
            const globalState = {isCluster: true};
            const layer = new CircleStyleLayer({source: 'source', paint: {}} as LayerSpecification, globalState);
            layer.recalculate({} as EvaluationParameters, []);
            const featureIndex = new FeatureIndex(tileID);
            featureIndex.rawTileData = rawTileData as any as ArrayBuffer;
            featureIndex.bucketLayerIDs = [['layer']];
            featureIndex.insert(geojsonWrapper.feature(0), [[new Point(1, 1)]], 0, 0, 0);

            const result = featureIndex.query({
                queryPadding: 0,
                tileSize: 512,
                scale: 1,
                queryGeometry: [new Point(0, 0), new Point(10, 10)],
                cameraQueryGeometry: [new Point(0, 0), new Point(10, 10)],
                params: {
                    filter: ['==', ['get', 'cluster'], ['global-state', 'isCluster']],
                    globalState
                },
                projectedCamera,
                worldCoordinateHelper: context.worldCoordinateHelper
            } as any, {
                layer,
            }, [], undefined);
            expect(result.layer[0].feature.properties).toEqual(features[0].tags);
        });

        test('query mlt tile', () => {
            const layer = new CircleStyleLayer({source: 'source', paint: {}} as LayerSpecification, {});
            layer.recalculate({} as EvaluationParameters, []);
            const featureIndex = new FeatureIndex(tileID);
            featureIndex.rawTileData = readFileSync(path.join(__dirname, '../../test/integration/assets/tiles/mlt/5/17/10.mlt')).buffer.slice(0);
            featureIndex.encoding = 'mlt';
            featureIndex.bucketLayerIDs = [['layer']];
            featureIndex.insert({} as any, [[new Point(1, 1)]], 0, 0, 0);
            const result = featureIndex.query({
                queryPadding: 0,
                tileSize: 512,
                scale: 1,
                queryGeometry: [new Point(0, 0), new Point(0, 2000), new Point(2000, 2000), new Point(2000, 0), new Point(0 ,0)],
                cameraQueryGeometry: [new Point(0, 0), new Point(10, 10)],
                params: {},
                projectedCamera,
                worldCoordinateHelper: context.worldCoordinateHelper
            } as any, {
                layer,
            }, [], undefined);
            expect(result.layer[0].feature.properties.admin_level).toBeDefined();
            expect(result.layer[0].feature.geometry.type).toBe('LineString');
        });

        test('returns the rows of an MLT tile that insertRow indexed and the filter keeps, as the features of the tile', () => {
            const rawTileData = encodeMltBuffer([{name: 'pois', extent: 4096, features: [
                {id: 7, geometry: {type: 'Point', coordinates: [100, 200]}, properties: {name: 'bakery', rank: 1}},
                {id: 8, geometry: {type: 'Point', coordinates: [300, 400]}, properties: {name: 'museum', rank: 2}},
            ]}]);
            const columns = getColumnarLayer(new MLTVectorTile(rawTileData).layers.pois);
            const layer = new CircleStyleLayer({source: 'source', paint: {}} as LayerSpecification, {});
            layer.recalculate({} as EvaluationParameters, []);
            const featureIndex = new FeatureIndex(tileID);
            featureIndex.rawTileData = rawTileData;
            featureIndex.encoding = 'mlt';
            featureIndex.bucketLayerIDs = [['layer']];
            featureIndex.insertRow(columns.geometry, 0, 2, 0, 0);
            featureIndex.insertRow(columns.geometry, 1, 2, 0, 0);

            const result = featureIndex.query({
                queryPadding: 0,
                tileSize: 512,
                scale: 1,
                queryGeometry: [new Point(0, 0), new Point(0, 2000), new Point(2000, 2000), new Point(2000, 0), new Point(0, 0)],
                cameraQueryGeometry: [new Point(0, 0), new Point(10, 10)],
                params: {filter: ['==', ['get', 'rank'], 2]},
                projectedCamera,
                worldCoordinateHelper: context.worldCoordinateHelper,
                getElevation: undefined
            }, {
                layer,
            }, [], undefined);

            expect(result.layer.map(item => [item.featureIndex, item.feature.id, item.feature.properties])).toEqual([[1, 8, {name: 'museum', rank: 2}]]);
            expect(result.layer[0].feature.geometry.type).toBe('Point');
        });
    });

    test('insertRow indexes each part of a row in the cells insert indexes the rings of its geometry', () => {
        const tileID = new OverscaledTileID(0, 0, 0, 0, 0);
        const vectorTileLayer = new MLTVectorTile(encodeMltBuffer([{name: 'layer', extent: 4096, features: [
            {geometry: {type: 'MultiPolygon', coordinates: [[[[100, 100], [900, 100], [900, 700]]], [[[3000, 3000], [3500, 3000], [3500, 3900]]]]}},
            {geometry: {type: 'MultiPoint', coordinates: [[10, 20], [4090, 4000], [-50, 10]]}},
        ]}])).layers.layer;
        const columns = getColumnarLayer(vectorTileLayer);
        const fromRows = new FeatureIndex(tileID);
        const fromRings = new FeatureIndex(tileID);

        for (const row of [0, 1]) {
            fromRows.insertRow(columns.geometry, row, 2, 0, 0);
            fromRings.insert(vectorTileLayer.feature(row), loadRowGeometry(columns, row, 2), row, 0, 0);
        }

        for (const [x1, y1, x2, y2] of [[0, 0, 8192, 8192], [150, 150, 300, 300], [6100, 6100, 6200, 6200], [8000, 7900, 8191, 8191], [-200, 0, -1, 100]]) {
            expect(fromRows.grid.query(x1, y1, x2, y2)).toEqual(fromRings.grid.query(x1, y1, x2, y2));
        }
        expect(fromRows.featureIndexArray).toHaveLength(2);
    });
});

describe('FeatureIndex in a planar projection', () => {
    function createIndexWithFeature() {
        const features = [{type: 1, geometry: [0, 0], tags: {}} as any as Feature];
        const geojsonWrapper = new GeoJSONWrapper(features);
        geojsonWrapper.name = GEOJSON_TILE_LAYER_NAME;
        const layer = new CircleStyleLayer({source: 'source', paint: {}} as LayerSpecification, {});
        layer.recalculate({} as EvaluationParameters, []);
        const featureIndex = new FeatureIndex(new OverscaledTileID(3, 0, 2, 1, 2));
        featureIndex.rawTileData = fromVectorTileJs({layers: {[GEOJSON_TILE_LAYER_NAME]: geojsonWrapper}}) as any as ArrayBuffer;
        featureIndex.bucketLayerIDs = [['layer']];
        featureIndex.insert(geojsonWrapper.feature(0), [[new Point(1, 1)]], 0, 0, 0);
        return {featureIndex, layer};
    }

    test('query returns geometry through the transform projection', () => {
        const {featureIndex, layer} = createIndexWithFeature();
        const {projectedCamera, context} = createIdentityCrsCamera(500, 500);

        const result = featureIndex.query({
            queryPadding: 0,
            tileSize: 512,
            scale: 1,
            queryGeometry: [new Point(0, 0), new Point(10, 10)],
            cameraQueryGeometry: [new Point(0, 0), new Point(10, 10)],
            params: {},
            projectedCamera,
            worldCoordinateHelper: context.worldCoordinateHelper
        } as any, {layer}, [], undefined);
        expect((result.layer[0].feature.geometry as GeoJSON.MultiPoint).coordinates[0]).toEqual([-45, 0]);
    });

    test('lookupSymbolFeatures returns geometry through the helper in its filter params', () => {
        const {featureIndex, layer} = createIndexWithFeature();
        const worldCoordinateHelper = new CRSWorldCoordinateHelper(identityCrs);
        const result = featureIndex.lookupSymbolFeatures([0], {}, 0, 0, {filterSpec: undefined, globalState: {}, worldCoordinateHelper}, null, [], {layer});
        expect((result.layer[0].feature.geometry as GeoJSON.MultiPoint).coordinates[0]).toEqual([-45, 0]);
    });
});
