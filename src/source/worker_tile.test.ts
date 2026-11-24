import {afterEach, describe, test, expect, vi} from 'vitest';
import {WorkerTile} from '../source/worker_tile.ts';
import {type Feature, GeoJSONWrapper, type VectorTileLike} from '@maplibre/vt-pbf';
import {OverscaledTileID} from '../tile/tile_id.ts';
import {StyleLayerIndex} from '../style/style_layer_index.ts';
import {MessageType} from '../util/actor_messages.ts';
import {SubdivisionGranularitySetting} from '../render/subdivision_granularity_settings.ts';
import {createFakeActor} from '../util/test/util.ts';
import {Color, type LayerSpecification} from '@maplibre/maplibre-gl-style-spec';
import {setMltDecoder} from './mlt/mlt_decoder.ts';
import {createWasmMltDecoder} from '../util/test/wasm_mlt_decoder.ts';
import {loadMltWasm} from '../util/test/mlt_wasm.ts';
import {tileArrays} from '../util/test/bucket_arrays.ts';
import {createGlyphActor} from '../util/test/glyph_actor.ts';
import {loadMltTile} from '../util/test/mlt_columns.ts';
import {createSyntheticMltTile, createSyntheticVectorTile, syntheticPointLayer} from '../util/test/mlt_synthetic.ts';
import {loadVectorTile} from '../../test/unit/lib/tile.ts';

import type {IActor} from '../util/actor.ts';
import type {TileEncoding, WorkerTileParameters, WorkerTileWithData} from './worker_source.ts';
import type {EvaluationParameters} from '../style/evaluation_parameters.ts';
import type {PossiblyEvaluated} from '../style/properties.ts';
import type {CirclePaintProps, CirclePaintPropsPossiblyEvaluated} from '../style/style_layer/circle_style_layer_properties.g.ts';
import type {SymbolLayoutProps, SymbolLayoutPropsPossiblyEvaluated} from '../style/style_layer/symbol_style_layer_properties.g.ts';

function createWorkerTile(params?: {globalState?: Record<string, any>}): WorkerTile {
    return new WorkerTile({
        uid: '',
        zoom: 0,
        maxZoom: 20,
        tileSize: 512,
        source: 'source',
        tileID: new OverscaledTileID(1, 0, 1, 1, 1),
        overscaling: 1,
        globalState: params?.globalState
    } as any as WorkerTileParameters);
}

function createWrapper() {
    return new GeoJSONWrapper([{
        type: 1,
        geometry: [0, 0],
        tags: {}
    } as any as Feature]);
}

function createLineWrapper() {
    return new GeoJSONWrapper([{
        type: 2,
        geometry: [[0, 0], [1, 1]],
        tags: {}
    } as any as Feature]);
}

/** Parses a tile for the layers of a style as a worker does, at the zoom of the tile. */
function parseTile(data: VectorTileLike, encoding: TileEncoding, tileID: OverscaledTileID, layerIndex: StyleLayerIndex, actor: IActor = createGlyphActor()): Promise<WorkerTileWithData> {
    const workerTile = new WorkerTile({tileID, uid: encoding, source: 'source', zoom: tileID.overscaledZ, tileSize: 512, pixelRatio: 1, encoding} as WorkerTileParameters);
    return workerTile.parse(data, layerIndex, [], actor, SubdivisionGranularitySetting.noSubdivision);
}

/** Layers on an OpenMapTiles tile, whose string columns are dictionaries and FSST dictionaries. */
function createOpenMapTilesLayerIndex(): StyleLayerIndex {
    const layers: LayerSpecification[] = [
        {id: 'landcover', type: 'fill', source: 'source', 'source-layer': 'landcover', paint: {'fill-color': ['match', ['get', 'class'], 'wood', '#006600', '#99cc66']}},
        {id: 'water', type: 'fill', source: 'source', 'source-layer': 'water'},
        {id: 'roads', type: 'line', source: 'source', 'source-layer': 'transportation', filter: ['in', ['get', 'class'], ['literal', ['primary', 'secondary', 'minor']]],
            layout: {'line-sort-key': ['match', ['get', 'class'], 'primary', 3, 'secondary', 2, 1]},
            paint: {'line-width': ['match', ['get', 'class'], 'primary', 6, 2]}},
        {id: 'pois', type: 'circle', source: 'source', 'source-layer': 'poi', filter: ['<=', ['get', 'rank'], 5], paint: {'circle-radius': ['get', 'rank']}},
    ];
    return new StyleLayerIndex(layers);
}

describe('worker tile', () => {
    afterEach(() => {
        setMltDecoder(null);
    });

    test('WorkerTile.parse', async () => {
        const originalWarn = console.warn;
        console.warn = vi.fn();
        const layerIndex = new StyleLayerIndex([{
            id: 'test',
            source: 'source',
            type: 'circle'
        }]);

        const tile = createWorkerTile();
        const result = await tile.parse(createWrapper(), layerIndex, [], {} as any, SubdivisionGranularitySetting.noSubdivision);
        expect(result.buckets[0]).toBeTruthy();
        console.warn = originalWarn;
    });

    test('WorkerTile.parse layer with layout property', async () => {
        const layerIndex = new StyleLayerIndex([{
            id: 'test',
            source: 'source',
            type: 'line',
            layout: {
                'line-join': 'bevel'
            }
        }]);

        const tile = createWorkerTile();
        const result = await tile.parse(createLineWrapper(), layerIndex, [], {} as any, SubdivisionGranularitySetting.noSubdivision);
        expect(result.buckets[0]).toBeTruthy();
        expect(result.buckets[0].layers[0].layout._values['line-join'].value.value).toBe('bevel');
    });

    test('WorkerTile.parse layer with layout property using global-state', async () => {
        const layerIndex = new StyleLayerIndex([{
            id: 'test',
            source: 'source',
            type: 'line',
            layout: {
                'line-join': ['global-state', 'test']
            }
        }], {test: 'bevel'});

        const tile = createWorkerTile({
            globalState: {test: 'bevel'}
        });
        const result = await tile.parse(createLineWrapper(), layerIndex, [], {} as any, SubdivisionGranularitySetting.noSubdivision);
        expect(result.buckets[0]).toBeTruthy();
        expect(result.buckets[0].layers[0].layout._values['line-join'].value.value).toBe('bevel');
    });

    test('WorkerTile.parse layer with paint property using global-state', async () => {
        const layerIndex = new StyleLayerIndex([{
            id: 'test',
            source: 'source',
            type: 'fill-extrusion',
            paint: {
                'fill-extrusion-height': ['global-state', 'test']
            }
        }], {test: 1});

        const tile = createWorkerTile({
            globalState: {test: 1}
        });
        const result = await tile.parse(createLineWrapper(), layerIndex, [], {} as any, SubdivisionGranularitySetting.noSubdivision);
        expect(result.buckets[0]).toBeTruthy();
        expect(result.buckets[0].layers[0].paint._values['fill-extrusion-height'].value.value).toBe(1);
    });

    test('WorkerTile.parse skips hidden layers', async () => {
        const layerIndex = new StyleLayerIndex([{
            id: 'test-hidden',
            source: 'source',
            type: 'fill',
            layout: {visibility: 'none'}
        }]);

        const tile = createWorkerTile();
        const result = await tile.parse(createWrapper(), layerIndex, [], {} as any, SubdivisionGranularitySetting.noSubdivision);
        expect(result.buckets).toHaveLength(0);
    });

    test('WorkerTile.parse skips layers without a corresponding source layer', async () => {
        const layerIndex = new StyleLayerIndex([{
            id: 'test',
            source: 'source',
            'source-layer': 'nonesuch',
            type: 'fill'
        }]);

        const tile = createWorkerTile();
        const result = await tile.parse({layers: {}}, layerIndex, [], {} as any, SubdivisionGranularitySetting.noSubdivision);
        expect(result.buckets).toHaveLength(0);
    });

    test('WorkerTile.parse warns once when encountering a v1 vector tile layer', async () => {
        const layerIndex = new StyleLayerIndex([{
            id: 'test',
            source: 'source',
            'source-layer': 'test',
            type: 'fill'
        }]);

        const data = {
            layers: {
                test: {
                    version: 1
                }
            }
        } as any as VectorTileLike;

        const spy = vi.spyOn(console, 'warn').mockImplementation(() => {});

        const tile = createWorkerTile();
        await tile.parse(data, layerIndex, [], {} as any, SubdivisionGranularitySetting.noSubdivision);
        expect(spy.mock.calls[0][0]).toMatch(/does not use vector tile spec v2/);
    });

    test('WorkerTile.parse would request all types of dependencies', async () => {
        const tile = createWorkerTile();
        const layerIndex = new StyleLayerIndex([{
            id: '1',
            type: 'fill',
            source: 'source',
            'source-layer': 'test',
            paint: {
                'fill-pattern': 'hello'
            }
        }, {
            id: 'test',
            source: 'source',
            'source-layer': 'test',
            type: 'symbol',
            layout: {
                'icon-image': 'hello',
                'text-font': ['StandardFont-Bold'],
                'text-field': '{name}'
            }
        }, {
            id: 'line-layer',
            type: 'line',
            source: 'source',
            'source-layer': 'test',
            paint: {
                'line-dasharray': ['case', ['has', 'road_type'], ['literal', [2, 1]], ['literal', [1, 2]]]
            }
        }]);

        const data = {
            layers: {
                test: {
                    version: 2,
                    name: 'test',
                    extent: 8192,
                    length: 1,
                    feature: (featureIndex: number) => ({
                        extent: 8192,
                        type: 1,
                        id: featureIndex,
                        properties: {
                            name: 'test'
                        },
                        loadGeometry () {
                            return [[{x: 0, y: 0}]];
                        }
                    })
                }
            }
        } as any as VectorTileLike;

        const sendAsync = vi.fn().mockImplementation((message: {type: string; data: any}) => {
            if (message.type === MessageType.getImages) {
                return Promise.resolve({'hello': {width: 1, height: 1, data: new Uint8Array([0])}});
            } else if (message.type === MessageType.getGlyphs) {
                return Promise.resolve({'StandardFont-Bold': {default: {'e': {id: 101, bitmap: {width: 1, height: 1, data: new Uint8Array([0])}, metrics: {width: 1, height: 1, left: 0, top: 0, advance: 1}}}}});
            } else if (message.type === MessageType.getDashes) {
                return Promise.resolve({
                    '2,1,false': {y: 0, height: 16, width: 256},
                    '1,2,false': {y: 16, height: 16, width: 256}
                });
            }
        });

        const actorMock = {
            sendAsync
        };
        const result = await tile.parse(data, layerIndex, ['hello'], actorMock, SubdivisionGranularitySetting.noSubdivision);
        expect(result).toBeDefined();
        expect(result.buckets.some((bucket) => bucket.layerIds.includes('test'))).toBe(true);
        expect(sendAsync).toHaveBeenCalledTimes(4); // icons, patterns, glyphs, dashes
        expect(sendAsync).toHaveBeenCalledWith(expect.objectContaining({type: 'GI', data: expect.objectContaining({'icons': ['hello'], 'type': 'icons'})}), expect.any(Object));
        expect(sendAsync).toHaveBeenCalledWith(expect.objectContaining({type: 'GI', data: expect.objectContaining({'icons': ['hello'], 'type': 'patterns'})}), expect.any(Object));
        expect(sendAsync).toHaveBeenCalledWith(expect.objectContaining({type: 'GG', data: expect.objectContaining({'source': 'source', 'type': 'glyphs', 'stacks': {'StandardFont-Bold': {default: ['t', 'e', 's'], vertical: []}}})}), expect.any(Object));
        expect(sendAsync).toHaveBeenCalledWith(expect.objectContaining({type: 'GDA', data: expect.objectContaining({'dashes': expect.any(Object)})}), expect.any(Object));
    });

    test('WorkerTile.parse would cancel and only event once on repeated reparsing', async () => {
        const tile = createWorkerTile();
        const layerIndex = new StyleLayerIndex([{
            id: '1',
            type: 'fill',
            source: 'source',
            'source-layer': 'test',
            paint: {
                'fill-pattern': 'hello'
            }
        }, {
            id: 'test',
            source: 'source',
            'source-layer': 'test',
            type: 'symbol',
            layout: {
                'icon-image': 'hello',
                'text-font': ['StandardFont-Bold'],
                'text-field': '{name}'
            }
        }]);

        const data = {
            layers: {
                test: {
                    version: 2,
                    name: 'test',
                    extent: 8192,
                    length: 1,
                    feature: (featureIndex: number) => ({
                        extent: 8192,
                        type: 1,
                        id: featureIndex,
                        properties: {
                            name: 'test'
                        },
                        loadGeometry () {
                            return [[{x: 0, y: 0}]];
                        }
                    })
                }
            }
        } as any as VectorTileLike;

        let cancelCount = 0;
        const actorMock = createFakeActor(undefined, () => { cancelCount += 1; });
        const sendAsync = actorMock.sendAsync;
        const onSettled = vi.fn();
        tile.parse(data, layerIndex, ['hello'], actorMock, SubdivisionGranularitySetting.noSubdivision).then(onSettled, onSettled);
        tile.parse(data, layerIndex, ['hello'], actorMock, SubdivisionGranularitySetting.noSubdivision).then(onSettled, onSettled);
        const result = await tile.parse(data, layerIndex, ['hello'], actorMock, SubdivisionGranularitySetting.noSubdivision);
        expect(onSettled).not.toHaveBeenCalled();
        expect(result).toBeDefined();
        expect(cancelCount).toBe(6);
        expect(sendAsync).toHaveBeenCalledTimes(9);
        expect(sendAsync).toHaveBeenCalledWith(expect.objectContaining({data: expect.objectContaining({'icons': ['hello'], 'type': 'icons'})}), expect.any(Object));
        expect(sendAsync).toHaveBeenCalledWith(expect.objectContaining({data: expect.objectContaining({'icons': ['hello'], 'type': 'patterns'})}), expect.any(Object));
        expect(sendAsync).toHaveBeenCalledWith(expect.objectContaining({data: expect.objectContaining({'source': 'source', 'type': 'glyphs', 'stacks': {'StandardFont-Bold': {default: ['t', 'e', 's'], vertical: []}}})}), expect.any(Object));
    });

    test('WorkerTile.parse passes global-state to layout properties', async () => {
        const globalState = {} as any;
        const layerIndex = new StyleLayerIndex([
            {
                id: 'layer-id',
                type: 'symbol',
                source: 'source',
                layout: {
                    'text-size': ['global-state', 'size']
                }
            }
        ], globalState);

        const tile = createWorkerTile({globalState});
        globalState.size = 12;
        await tile.parse(createLineWrapper(), layerIndex, [], {} as any, SubdivisionGranularitySetting.noSubdivision);
        const layer = layerIndex._layers['layer-id'];
        layer.recalculate({} as EvaluationParameters, []);
        const layout = layer.layout as PossiblyEvaluated<SymbolLayoutProps, SymbolLayoutPropsPossiblyEvaluated>;
        expect(layout.get('text-size').evaluate({} as any, {})).toBe(12);
    });

    test('WorkerTile.parse passes global-state to paint properties', async () => {
        const layerIndex = new StyleLayerIndex([
            {
                id: 'circle',
                type: 'circle',
                source: 'source',
                paint: {
                    'circle-color': ['global-state', 'color'],
                    'circle-radius': ['global-state', 'radius']
                }
            }
        ], {radius: 15, color: '#FF0000'});

        const tile = createWorkerTile({});
        await tile.parse(createLineWrapper(), layerIndex, [], {} as any, SubdivisionGranularitySetting.noSubdivision);
        const layer = layerIndex._layers['circle'];
        layer.recalculate({zoom: 0} as EvaluationParameters, []);
        const paint = layer.paint as PossiblyEvaluated<CirclePaintProps, CirclePaintPropsPossiblyEvaluated>;
        expect(paint.get('circle-color').evaluate({} as any, {})).toEqual(new Color(1, 0, 0, 1));
        expect(paint.get('circle-radius').evaluate({} as any, {})).toBe(15);
    });

    test('WorkerTile.parse builds the buckets and indexes the features of an MLT tile as of its vector tile, for filters on the columns and filters evaluated row by row', async () => {
        const layerIndex = new StyleLayerIndex([
            {id: 'landuse', type: 'fill', source: 'source', 'source-layer': 'landuse', filter: ['in', 'class', 'park', 'grass', 'wood'],
                paint: {'fill-color': ['match', ['get', 'class'], 'park', '#00ff00', '#006600']}},
            {id: 'water', type: 'fill', source: 'source', 'source-layer': 'water'},
            {id: 'building', type: 'fill-extrusion', source: 'source', 'source-layer': 'building', paint: {'fill-extrusion-height': 10}},
            {id: 'building-outline', type: 'line', source: 'source', 'source-layer': 'building'},
            {id: 'roads', type: 'line', source: 'source', 'source-layer': 'road', filter: ['!=', ['get', 'class'], 'path'],
                layout: {'line-join': 'round'},
                paint: {
                    'line-color': {property: 'class', type: 'categorical', stops: [['street', 'blue'], ['main', 'purple']]},
                    'line-width': ['match', ['get', 'class'], ['main', 'street'], 4, 1],
                }},
            {id: 'tunnels', type: 'line', source: 'source', 'source-layer': 'tunnel', filter: ['>', ['length', ['to-string', ['get', 'class']]], 4]},
            {id: 'pois', type: 'circle', source: 'source', 'source-layer': 'poi_label', filter: ['has', 'maki'],
                paint: {'circle-radius': ['case', ['==', ['get', 'maki'], 'restaurant'], 4, 2]}},
        ]);
        const tileID = new OverscaledTileID(14, 0, 14, 8802, 5374);
        const vectorTile = loadVectorTile('../../integration/assets/tiles/14-8802-5374.mvt');
        const mltTile = loadMltTile('gl-js/14-8802-5374.mlt');

        const expected = await parseTile(vectorTile, 'mvt', tileID, layerIndex);
        const result = await parseTile(mltTile, 'mlt', tileID, layerIndex);

        expect(expected.buckets.length).toBeGreaterThanOrEqual(4);
        expect(tileArrays(result, mltTile)).toEqual(tileArrays(expected, vectorTile));
    }, 30000);

    test('WorkerTile.parse builds the buckets and indexes the features of an MLT tile whose strings are dictionaries as of its vector tile', async () => {
        const layerIndex = createOpenMapTilesLayerIndex();
        const tileID = new OverscaledTileID(14, 0, 14, 8299, 5635);
        const vectorTile = loadVectorTile('../../integration/assets/tiles/omt/14/8299/5635.mvt');
        const mltTile = loadMltTile('omt/14/8299/5635.mlt');

        const expected = await parseTile(vectorTile, 'mvt', tileID, layerIndex);
        const result = await parseTile(mltTile, 'mlt', tileID, layerIndex);

        expect(expected.buckets.length).toBeGreaterThanOrEqual(4);
        expect(tileArrays(result, mltTile)).toEqual(tileArrays(expected, vectorTile));
    }, 30000);

    test('WorkerTile.parse builds the buckets of an MLT tile read with the WebAssembly decoder as of its vector tile', async () => {
        const layerIndex = createOpenMapTilesLayerIndex();
        const tileID = new OverscaledTileID(14, 0, 14, 8299, 5635);
        const vectorTile = loadVectorTile('../../integration/assets/tiles/omt/14/8299/5635.mvt');
        const mltTile = loadMltTile('omt/14/8299/5635.mlt');
        setMltDecoder(createWasmMltDecoder(await loadMltWasm()));

        const expected = await parseTile(vectorTile, 'mvt', tileID, layerIndex);
        const result = await parseTile(mltTile, 'mlt', tileID, layerIndex);

        expect(tileArrays(result, mltTile)).toEqual(tileArrays(expected, vectorTile));
    }, 30000);

    test('WorkerTile.parse builds the symbol bucket of an MLT tile as of its vector tile, and asks for the same glyphs and images', async () => {
        const layerIndex = new StyleLayerIndex([{
            id: 'labels', type: 'symbol', source: 'source', 'source-layer': syntheticPointLayer,
            filter: ['!=', ['get', 'category'], 'hidden'],
            layout: {
                'text-field': ['format', ['get', 'label'], {'font-scale': 1.2}, ' ', {}, ['get', 'category'], {}],
                'text-size': 12,
                'text-allow-overlap': true,
                'icon-image': ['get', 'icon'],
                'icon-allow-overlap': true,
                'symbol-sort-key': ['get', 'sort'],
            },
            paint: {'text-color': ['case', ['==', ['get', 'category'], 'poi'], '#ff0000', '#0000ff']},
        }]);
        const tileID = new OverscaledTileID(1, 0, 1, 1, 1);
        const vectorTile = createSyntheticVectorTile();
        const mltTile = createSyntheticMltTile();
        const vectorTileActor = createGlyphActor();
        const mltActor = createGlyphActor();
        const vectorTileRequests = vi.spyOn(vectorTileActor, 'sendAsync');
        const mltRequests = vi.spyOn(mltActor, 'sendAsync');

        const expected = await parseTile(vectorTile, 'mvt', tileID, layerIndex, vectorTileActor);
        const result = await parseTile(mltTile, 'mlt', tileID, layerIndex, mltActor);

        expect(expected.collisionBoxArray.length).toBeGreaterThan(0);
        expect(tileArrays(result, mltTile)).toEqual(tileArrays(expected, vectorTile));
        expect(mltRequests.mock.calls.map(([message]) => message.type)).toEqual([MessageType.getGlyphs, MessageType.getImages]);
        expect(mltRequests.mock.calls.map(([message]) => message.data)).toEqual(vectorTileRequests.mock.calls.map(([message]) => message.data));
    });

    test('WorkerTile.parse reads the id of an MLT feature as of its vector tile under promoteId: its own in filters and layouts, the promoted one in paints', async () => {
        const layerIndex = new StyleLayerIndex([
            {id: 'labels', type: 'symbol', source: 'source', 'source-layer': syntheticPointLayer,
                filter: ['==', ['id'], 31],
                layout: {'text-field': ['to-string', ['id']], 'text-allow-overlap': true}},
            {id: 'points', type: 'circle', source: 'source', 'source-layer': syntheticPointLayer,
                filter: ['!=', ['id'], 34],
                paint: {'circle-radius': ['id']}},
        ]);
        const tileID = new OverscaledTileID(1, 0, 1, 1, 1);
        const vectorTile = createSyntheticVectorTile();
        const mltTile = createSyntheticMltTile();
        const params = {tileID, source: 'source', zoom: 1, tileSize: 512, pixelRatio: 1, promoteId: 'sort'};

        const expected = await new WorkerTile({...params, uid: 'mvt', encoding: 'mvt'} as WorkerTileParameters)
            .parse(vectorTile, layerIndex, [], createGlyphActor(), SubdivisionGranularitySetting.noSubdivision);
        const result = await new WorkerTile({...params, uid: 'mlt', encoding: 'mlt'} as WorkerTileParameters)
            .parse(mltTile, layerIndex, [], createGlyphActor(), SubdivisionGranularitySetting.noSubdivision);

        expect(expected.collisionBoxArray.length).toBeGreaterThan(0);
        expect(tileArrays(result, mltTile)).toEqual(tileArrays(expected, vectorTile));
    });

    test('WorkerTile.parse names in the feature index of an MLT tile the layers it parsed, and leaves those of a vector tile to its raw data', async () => {
        const layerIndex = new StyleLayerIndex([{id: 'points', type: 'circle', source: 'source', 'source-layer': syntheticPointLayer}]);
        const tileID = new OverscaledTileID(1, 0, 1, 1, 1);
        const mltTile = createSyntheticMltTile();

        const fromMlt = await parseTile(mltTile, 'mlt', tileID, layerIndex);
        const fromVectorTile = await parseTile(createSyntheticVectorTile(), 'mvt', tileID, layerIndex);

        expect(fromMlt.featureIndex.sourceLayerNames).toEqual(Object.keys(mltTile.layers).sort());
        expect(fromVectorTile.featureIndex.sourceLayerNames).toBeUndefined();
    });

    test('WorkerTile.parse populates the buckets of an MLT tile from its columns, without reading its features', async () => {
        const layerIndex = new StyleLayerIndex([{id: 'points', type: 'circle', source: 'source', 'source-layer': syntheticPointLayer}]);
        const mltTile = createSyntheticMltTile();
        const feature = vi.spyOn(mltTile.layers[syntheticPointLayer], 'feature');

        const result = await parseTile(mltTile, 'mlt', new OverscaledTileID(1, 0, 1, 1, 1), layerIndex);

        expect(result.buckets).toHaveLength(1);
        expect(feature).not.toHaveBeenCalled();
    });
});
