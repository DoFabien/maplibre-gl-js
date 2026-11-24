import fs from 'fs';
import path, {dirname} from 'path';
import {fileURLToPath} from 'url';
import {createExpression, type FilterSpecification} from '@maplibre/maplibre-gl-style-spec';
import {GEOJSON_TILE_LAYER_NAME, GeoJSONWrapper} from '@maplibre/vt-pbf';
import {encodeTile, type FeatureInput} from '@maplibre/mlt';
import {createGeoJSONIndex, type LoadGeoJSONParameters} from '../../../src/source/geojson_worker_source.ts';
import {EXTENT} from '../../../src/data/extent.ts';
import {mltGeometry, stringEncodings} from './mlt-twins.ts';

import type http from 'http';
import type {GeoJSONVT} from '@maplibre/geojson-vt';

/** The folder of the test assets, which the test servers serve. */
const ASSETS_DIRECTORY = path.join(dirname(fileURLToPath(import.meta.url)), '../assets');

/** The path the test server serves the MLT tiles of the GeoJSON sources of the twins under. */
const TILES_PATH = '/geojson-mlt/';

/** The request of a tile of a GeoJSON source: the key of the source, then the z, x and y of the tile. */
const TILE_REQUEST = new RegExp(`^${TILES_PATH}([^/]+)/(\\d+)/(\\d+)/(\\d+)\\.mlt$`);

/** The tile size of a GeoJSON source, which its MLT twin keeps so that both are cut into the same tiles. */
const GEOJSON_TILE_SIZE = 512;

/** The maxzoom of a GeoJSON source that sets none. */
const GEOJSON_DEFAULT_MAXZOOM = 18;

/** The projections that cut a GeoJSON source into tiles of lng/lat, as the test server cuts them. */
const LNG_LAT_PROJECTIONS = new Set(['mercator', 'globe', 'vertical-perspective']);

/** Operations that name a feature of a source, which a vector source finds by its source layer too. */
const FEATURE_OPERATIONS = new Set(['setFeatureState', 'removeFeatureState']);

/** The name the tests that read their GeoJSON sources as MLT tiles are named after, ahead of the name of their test. */
export const GEOJSON_MLT_TWIN_NAME = 'mlt-geojson-twin' as const;

/** The GeoJSON sources the twins of the tests that are running read, by the key their tile URLs name them with. */
const registeredSources = new Map<string, {source: any; index?: GeoJSONVT}>();

/** The styles of a test: its own, and those its `setStyle` operations give in full. */
function styles(style: any): any[] {
    const operations: any[] = style.metadata?.test?.operations ?? [];
    return [style, ...operations.filter(operation => operation[0] === 'setStyle' && typeof operation[1] === 'object').map(operation => operation[1])];
}

/** The GeoJSON sources of a test, those of its styles, of its `addSource` operations and those its layers define inline. */
function geoJsonSources(style: any): any[] {
    const operations: any[] = style.metadata?.test?.operations ?? [];
    const sources: any[] = styles(style).flatMap(each => Object.values(each.sources ?? {}));
    sources.push(...operations.filter(operation => operation[0] === 'addSource').map(operation => operation[2]));
    sources.push(...operations.filter(operation => operation[0] === 'addLayer').map(operation => operation[1].source));
    return sources.filter(source => source?.type === 'geojson');
}

/** The GeoJSON data of a source: written in the style, or read from the file of the test assets its URL names. */
function readData(source: any): any {
    if (typeof source.data !== 'string') return source.data;
    const relative = source.data.replace(/^local:\/\//, '').replace(/^http:\/\/localhost:\d+\//, '');
    return JSON.parse(fs.readFileSync(path.join(ASSETS_DIRECTORY, relative), 'utf8'));
}

/** The features of GeoJSON data, whatever object it is. */
function features(data: any): any[] {
    if (data?.type === 'FeatureCollection') return data.features ?? [];
    if (data?.type === 'Feature') return [data];
    return [];
}

/** Whether the id the worker reads from a GeoJSON feature is one an MLT tile holds: an unsigned integer. */
function isMltId(id: unknown): id is number {
    return typeof id === 'number' && Number.isSafeInteger(id) && id >= 0;
}

/**
 * Why a GeoJSON source has no MLT tiles that draw as it draws, or undefined when it has. A column of an MLT tile
 * holds values of one type, and MLT has no column for maps or lists; a line gradient reads the line metrics of a
 * GeoJSON source, which a vector source has not. A `null` value is written as a missing one and an id MLT cannot
 * hold is left out, as a vector tile leaves them out.
 */
function unrepresentable(source: any): string | undefined {
    if (source.cluster) return 'clustered';
    if (source.lineMetrics) return 'line metrics, which only a GeoJSON source has';
    if (typeof source.data === 'string' && !source.data.startsWith('local://')) return 'data not in the test assets';

    const types: Record<string, string> = {};
    for (const feature of features(readData(source))) {
        for (const [name, value] of Object.entries(feature.properties ?? {})) {
            if (value === null) continue;
            if (typeof value === 'object') return `nested value of "${name}"`;
            types[name] ??= typeof value;
            if (types[name] !== typeof value) return `values of "${name}" of several types`;
        }
    }
    return undefined;
}

/**
 * Why a test has no MLT twin that reads its GeoJSON sources as MLT tiles, or undefined when it has one. It has one
 * when it draws from GeoJSON sources whose features MLT tiles hold as they are, see {@link unrepresentable}, in a
 * projection whose tiles are cut in lng/lat, and names no style by its file, which the twin could not see the
 * sources of.
 */
export function geoJsonMltTwinSkipReason(style: any): string | undefined {
    const operations: any[] = style.metadata?.test?.operations ?? [];
    if (operations.some(operation => operation[0] === 'setStyle' && typeof operation[1] === 'string')) return 'style named by its file';

    const projections = [...styles(style).map(each => each.projection?.type), ...operations.filter(operation => operation[0] === 'setProjection').map(operation => operation[1]?.type)];
    if (projections.some(type => typeof type === 'string' && !LNG_LAT_PROJECTIONS.has(type))) return 'projection that cuts tiles in its own coordinates';

    const sources = geoJsonSources(style);
    if (sources.length === 0) return 'no GeoJSON source';
    for (const source of sources) {
        const reason = unrepresentable(source);
        if (reason) return reason;
    }
    return undefined;
}

/** The vector source that reads the MLT tiles the test server cuts from a GeoJSON source, which it registers. */
function mltSource(source: any, key: string, port: number): any {
    registeredSources.set(key, {source});
    const twin: any = {
        type: 'vector',
        encoding: 'mlt',
        tiles: [`http://localhost:${port}${TILES_PATH}${encodeURIComponent(key)}/{z}/{x}/{y}.mlt`],
        tileSize: GEOJSON_TILE_SIZE,
        maxzoom: source.maxzoom ?? GEOJSON_DEFAULT_MAXZOOM,
    };
    if (source.promoteId !== undefined) twin.promoteId = source.promoteId;
    if (source.attribution !== undefined) twin.attribution = source.attribution;
    return twin;
}

/**
 * A feature a query returns from a GeoJSON MLT twin, as the query returns it from the GeoJSON source: without the
 * source layer that the vector source reads its MLT tiles from.
 */
export function asGeoJsonFeature(feature: any): any {
    if (feature.sourceLayer === GEOJSON_TILE_LAYER_NAME) delete feature.sourceLayer;
    if (feature.layer?.['source-layer'] === GEOJSON_TILE_LAYER_NAME) delete feature.layer['source-layer'];
    return feature;
}

/** Makes a layer of one of the GeoJSON sources read the layer of its MLT tiles, and an inline GeoJSON source read its MLT tiles. */
function readMltLayer(layer: any, geoJsonSourceIds: Set<string>, inlineKey: () => string, port: number): void {
    if (layer.source?.type === 'geojson') {
        layer.source = mltSource(layer.source, inlineKey(), port);
    } else if (!geoJsonSourceIds.has(layer.source)) {
        return;
    }
    layer['source-layer'] = GEOJSON_TILE_LAYER_NAME;
}

/**
 * Makes the GeoJSON sources of a test read MLT tiles that the test server cuts from their data as the worker cuts
 * GeoJSON tiles, see {@link serveGeoJsonMltTiles}. Their layers then read the one layer of those tiles, and the
 * operations that name a feature of one of them name that layer too. Past its maxzoom, the map draws each source
 * from its maxzoom tile scaled up, as it draws a GeoJSON source. Runs once `localizeURLs` has run.
 */
export function readGeoJsonMltTwin(style: any, testId: string, port: number): void {
    style.metadata ??= {};
    style.metadata.test ??= {};
    style.metadata.test.overscaleWithoutSlicing = true;
    const operations: any[] = style.metadata.test.operations ?? [];
    let count = 0;
    const nextKey = () => `${testId}#${count++}`;

    const geoJsonSourceIds = new Set<string>();
    for (const each of styles(style)) {
        for (const [id, source] of Object.entries<any>(each.sources ?? {})) {
            if (source.type !== 'geojson') continue;
            each.sources[id] = mltSource(source, nextKey(), port);
            geoJsonSourceIds.add(id);
        }
    }
    for (const operation of operations) {
        if (operation[0] !== 'addSource' || operation[2]?.type !== 'geojson') continue;
        operation[2] = mltSource(operation[2], nextKey(), port);
        geoJsonSourceIds.add(operation[1]);
    }

    for (const layer of styles(style).flatMap(each => each.layers ?? [])) readMltLayer(layer, geoJsonSourceIds, nextKey, port);
    for (const operation of operations) {
        if (operation[0] === 'addLayer') readMltLayer(operation[1], geoJsonSourceIds, nextKey, port);
        if (FEATURE_OPERATIONS.has(operation[0]) && geoJsonSourceIds.has(operation[1].source)) operation[1].sourceLayer = GEOJSON_TILE_LAYER_NAME;
    }
}

/** The features of a GeoJSON source that its filter keeps, as the worker keeps them before it cuts tiles. */
function filteredData(source: any): any {
    const data = readData(source);
    if (data?.type !== 'FeatureCollection' || (typeof source.filter !== 'boolean' && !source.filter?.length)) return data;

    const filter = createExpression(source.filter as FilterSpecification, {type: 'boolean', 'property-type': 'data-driven', overridable: false, transition: false} as any);
    if (filter.result === 'error') throw new Error(filter.value.map(error => error.message).join(', '));
    return {...data, features: data.features.filter(feature => filter.value.evaluate({zoom: 0}, feature))};
}

/** A length in pixels of a GeoJSON source as the tile units its worker cuts tiles in. */
function pixelsToTileUnits(pixels: number): number {
    return pixels * EXTENT / GEOJSON_TILE_SIZE;
}

/** The geojson-vt index of a GeoJSON source, built with the options the source hands its worker. */
function createIndex(source: any): GeoJSONVT {
    const params = {
        source: 'geojson-mlt-twin',
        geojsonVtOptions: {
            buffer: pixelsToTileUnits(source.buffer ?? 128),
            tolerance: pixelsToTileUnits(source.tolerance ?? 0.375),
            extent: EXTENT,
            maxZoom: source.maxzoom ?? GEOJSON_DEFAULT_MAXZOOM,
            lineMetrics: source.lineMetrics ?? false,
            generateId: source.generateId ?? false,
            promoteId: typeof source.promoteId === 'string' ? source.promoteId : undefined,
            cluster: false,
        },
    } as LoadGeoJSONParameters;
    return createGeoJSONIndex(filteredData(source), params, false);
}

/**
 * A tile of a GeoJSON source encoded as MLT: the features the worker reads from the GeoJSON tile, in its one layer.
 * The ids are left out under `promoteId`, which the vector source reads from the properties instead.
 */
function encodeGeoJsonTile(source: any, index: GeoJSONVT, z: number, x: number, y: number): Uint8Array | undefined {
    const tile = index.getTile(z, x, y);
    if (!tile || tile.features.length === 0) return undefined;

    const layer = new GeoJSONWrapper(tile.features, {version: 2, extent: EXTENT});
    const mltFeatures: FeatureInput[] = [];
    for (let i = 0; i < layer.length; i++) {
        const feature = layer.feature(i);
        const geometry = mltGeometry(feature.type as 1 | 2 | 3, feature.loadGeometry());
        if (!geometry) continue;
        const id = source.promoteId === undefined && isMltId(feature.id) ? feature.id : undefined;
        mltFeatures.push({id, geometry, properties: feature.properties});
    }
    if (mltFeatures.length === 0) return undefined;
    return encodeTile([{name: GEOJSON_TILE_LAYER_NAME, extent: EXTENT, features: mltFeatures}], {stringEncodings: stringEncodings(mltFeatures)});
}

/**
 * Serves the MLT tiles of the GeoJSON sources {@link readGeoJsonMltTwin} registered, cut from their data on request,
 * and hands any other request to `next`. A tile without features answers with no content, which loads it empty.
 */
export function serveGeoJsonMltTiles(request: http.IncomingMessage, response: http.ServerResponse, next: () => void): void {
    const match = TILE_REQUEST.exec(request.url ?? '');
    const registered = match && registeredSources.get(decodeURIComponent(match[1]));
    if (!registered) {
        next();
        return;
    }

    registered.index ??= createIndex(registered.source);
    const tile = encodeGeoJsonTile(registered.source, registered.index, +match[2], +match[3], +match[4]);
    if (!tile) {
        response.writeHead(204);
        response.end();
        return;
    }
    response.writeHead(200, {'Content-Type': 'application/vnd.maplibre-vector-tile'});
    response.end(Buffer.from(tile));
}
