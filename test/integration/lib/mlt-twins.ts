import fs from 'fs';
import path, {dirname} from 'path';
import {fileURLToPath} from 'url';
import {globSync} from 'glob';
import {PbfReader} from 'pbf';
import {VectorTile} from '@mapbox/vector-tile';
import {classifyRings} from '@maplibre/maplibre-gl-style-spec';
import {encodeTile, type FeatureGeometry, type FeatureInput, type Layer, type StringEncoding} from '@maplibre/mlt';
import {deepEqual} from './json-diff.ts';

import type Point from '@mapbox/point-geometry';
import type http from 'http';

/** The folder of the test assets, which the test servers serve. */
const ASSETS_DIRECTORY = path.join(dirname(fileURLToPath(import.meta.url)), '../assets');

/** A vector tile of the test assets in a tile URL: the address of the test server, then the path of the tile under the assets. */
const VECTOR_TILE_URL = /^(local:\/\/|https?:\/\/[^/]+\/)(tiles\/.+\.(?:mvt|pbf))$/;

/** The path the test server serves the MLT twins under, each at the path of its vector tile followed by `.mlt`. */
const TWINS_PATH = 'mlt-twin/';

/** The request of an MLT twin, which names the path of its vector tile under the assets. */
const TWIN_REQUEST = new RegExp(`^/${TWINS_PATH}(tiles/.+\\.(?:mvt|pbf))\\.mlt$`);

/** The name the tests that read their vector tiles as MLT tiles are named after, ahead of the name of their test. */
export const MLT_TWIN_NAME = 'mlt-twin' as const;

/**
 * Whether the render and query tests run as their MLT twins too, which `RUN_MLT_TWINS=1` asks for. The tests written
 * for the twins, see {@link isWrittenForMltTwins}, run only then.
 */
export const RUNS_MLT_TWINS: boolean = !!process.env.RUN_MLT_TWINS;

/**
 * Whether a render or query test, named by its path, is one of those written for their MLT twins: the tests of the
 * `mlt` folder of the render tests, named `tests/mlt/…`, and of the `mlt-parity` folder of the query tests. They read
 * vector tiles only, so that without their twins they test nothing of MLT.
 */
export function isWrittenForMltTwins(name: string): boolean {
    return /^(?:tests[\\/]mlt|mlt-parity)[\\/]/.test(name);
}

/** The MLT twins the test server has encoded, by the path of their vector tile under the assets. */
const encodedTwins = new Map<string, Uint8Array>();

/**
 * The vector sources a test draws from: those of its style and those its operations add, alone or with a style.
 * Once `localizeURLs` has run, these include the sources of the styles an operation names by their file.
 */
function vectorSources(style: any): any[] {
    const operations: any[] = style.metadata?.test?.operations ?? [];
    const styles = [style, ...operations.filter(operation => operation[0] === 'setStyle' && typeof operation[1] === 'object').map(operation => operation[1])];
    const sources: any[] = styles.flatMap(each => Object.values(each.sources ?? {}));
    sources.push(...operations.filter(operation => operation[0] === 'addSource').map(operation => operation[2]));
    return sources.filter(source => source?.type === 'vector');
}

/**
 * The URL of the MLT twin of a vector tile of the test assets: the same tile, which the test server encodes as MLT
 * when it is requested, see {@link serveMltTwinTiles}. Undefined for a URL that is not one of a vector tile.
 */
function mltTwinURL(url: string): string | undefined {
    const match = VECTOR_TILE_URL.exec(url);
    return match ? `${match[1]}${TWINS_PATH}${match[2]}.mlt` : undefined;
}

/** Whether a vector source reads vector tiles of the test assets only, of which at least one exists. */
function readsVectorTilesOfTheAssets(source: any): boolean {
    if (source.encoding === 'mlt' || !source.tiles?.length) return false;
    return source.tiles.every((url: string) => {
        const tiles = VECTOR_TILE_URL.exec(url)?.[2].replace(/\{[^}]+\}/g, '*');
        return !!tiles && globSync(tiles, {cwd: ASSETS_DIRECTORY}).length > 0;
    });
}

/**
 * Whether a test can run again as its MLT twin: the same test, which {@link readMltTwins} makes read its tiles
 * encoded as MLT. It can when it draws from vector tiles of the test assets only, so that what such a test
 * expects of vector tiles also tells what MLT tiles must give.
 */
export function hasMltTwins(style: any): boolean {
    const sources = vectorSources(style);
    return sources.length > 0 && sources.every(readsVectorTilesOfTheAssets);
}

/** Makes the vector sources of a test read the MLT twins of their tiles. */
export function readMltTwins(style: any): void {
    for (const source of vectorSources(style)) {
        const tiles: string[] | undefined = source.tiles?.map(mltTwinURL);
        if (source.encoding === 'mlt' || !tiles?.length || tiles.includes(undefined)) continue;

        source.tiles = tiles;
        source.encoding = 'mlt';
    }
}

/**
 * How far a vertex of a feature that the twin of a test gives may lie from the vertex the test expects, in pixels
 * at the maxzoom of the vector sources, where the test shows a source past that zoom. A tile shown past it is cut
 * from the maxzoom tile and encoded again to answer queries. Encoded as a vector tile, each vertex is written as a
 * step from the one before, cut down to a whole number, so that every vertex a cut left between two units moves
 * the vertices after it a little further; encoded as MLT, each vertex is rounded on its own.
 */
const TWIN_VERTEX_TOLERANCE = 1;

/** The greatest zoom a test shows its map at: that of its style, or one an operation moves the camera to. */
function greatestZoom(style: any): number {
    const operations: any[] = style.metadata?.test?.operations ?? [];
    const zooms = operations
        .map(([name, argument]) => name === 'setZoom' ? argument : argument?.zoom)
        .filter(zoom => typeof zoom === 'number');
    return Math.max(style.zoom ?? 0, ...zooms);
}

/** The size in pixels of the world at a zoom, which {@link worldPixels} places positions in. */
function worldSize(zoom: number): number {
    return 512 * Math.pow(2, zoom);
}

/** A longitude and a latitude as pixels of the world at a zoom, in the Web Mercator projection. */
function worldPixels([lng, lat]: [number, number], zoom: number): [number, number] {
    const size = worldSize(zoom);
    const y = Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360));
    return [(lng + 180) / 360 * size, (1 - y / Math.PI) / 2 * size];
}

/**
 * Whether two coordinate arrays of GeoJSON geometries have the same shape, each position of one within
 * {@link TWIN_VERTEX_TOLERANCE} of its counterpart in the other at a zoom.
 */
function coordinatesMatch(actual: any, expected: any, zoom: number): boolean {
    if (!Array.isArray(actual) || !Array.isArray(expected) || actual.length !== expected.length) return false;
    if (typeof actual[0] !== 'number') return actual.every((each, i) => coordinatesMatch(each, expected[i], zoom));

    const [x, y] = worldPixels(actual as [number, number], zoom);
    const [expectedX, expectedY] = worldPixels(expected as [number, number], zoom);
    return Math.abs(x - expectedX) <= TWIN_VERTEX_TOLERANCE && Math.abs(y - expectedY) <= TWIN_VERTEX_TOLERANCE;
}

/** A queried feature without the coordinates of its geometry, which {@link coordinatesMatch} compares. */
function withoutCoordinates(feature: any): any {
    return {...feature, geometry: {type: feature.geometry?.type}};
}

/**
 * Whether the features the MLT twin of a query test gives are those the test expects of its vector tiles: the
 * same features in the same order. A test that shows a source past its maxzoom is alike in all but the vertices,
 * which may lie {@link TWIN_VERTEX_TOLERANCE} away; any other test is compared exactly.
 */
export function twinGivesExpected(actual: any[], expected: any[], style: any): boolean {
    const maxzoom = Math.min(...vectorSources(style).map(source => source.maxzoom ?? Infinity));
    if (greatestZoom(style) <= maxzoom || actual.length !== expected.length) return deepEqual(actual, expected);

    return deepEqual(actual.map(withoutCoordinates), expected.map(withoutCoordinates)) &&
        actual.every((feature, i) => coordinatesMatch(feature.geometry?.coordinates, expected[i].geometry?.coordinates, maxzoom));
}

/**
 * The query tests that expect other features of their vector tiles than their MLT twins give. The vertices that the
 * vector tile encoder moves in a tile shown past the maxzoom, see {@link TWIN_VERTEX_TOLERANCE}, carry the outline
 * of a feature out of the queried box, which the outline as it is drawn reaches: the twin returns that feature too.
 */
const QUERY_TESTS_WITHOUT_MLT_TWINS: ReadonlySet<string> = new Set([
    'line-width-features-in/tilt-inside',
]);

/** Whether a query test, named by its folders, can run again as its MLT twin, see {@link hasMltTwins}. */
export function queryTestHasMltTwins(name: string, style: any): boolean {
    return !QUERY_TESTS_WITHOUT_MLT_TWINS.has(name) && hasMltTwins(style);
}

/** The positions of a part of a geometry, as MLT writes them: a ring without the vertex that closes it. */
function positions(points: Point[], ring = false): Array<[number, number]> {
    const closed = ring && points.length > 1 && points[0].equals(points[points.length - 1]);
    return (closed ? points.slice(0, -1) : points).map(point => [point.x, point.y]);
}

/**
 * The geometry of a feature of a vector tile as MLT writes it. The rings of a polygon are grouped into polygons as
 * buckets group them; a feature whose rings make no polygon has no geometry.
 */
export function mltGeometry(type: 1 | 2 | 3, geometry: Point[][]): FeatureGeometry | undefined {
    if (type === 1) {
        const points = geometry.flat().map(point => [point.x, point.y] as [number, number]);
        return points.length === 1 ? {type: 'Point', coordinates: points[0]} : {type: 'MultiPoint', coordinates: points};
    }
    if (type === 2) {
        const lines = geometry.map(line => positions(line));
        return lines.length === 1 ? {type: 'LineString', coordinates: lines[0]} : {type: 'MultiLineString', coordinates: lines};
    }
    const polygons = classifyRings(geometry, 0).map(polygon => polygon.map(ring => positions(ring, true)));
    if (polygons.length === 0) return undefined;
    return polygons.length === 1 ? {type: 'Polygon', coordinates: polygons[0]} : {type: 'MultiPolygon', coordinates: polygons};
}

/**
 * How each string column of a layer is written: as a dictionary, each distinct value once, when some value repeats,
 * as encoders of real tiles write it, and plainly otherwise. Both run through the code that reads strings.
 */
export function stringEncodings(features: FeatureInput[]): Record<string, StringEncoding> {
    const values: Record<string, unknown[]> = {};
    for (const feature of features) {
        for (const [name, value] of Object.entries(feature.properties ?? {})) {
            if (typeof value === 'string') (values[name] ??= []).push(value);
        }
    }
    return Object.fromEntries(Object.entries(values).map(([name, strings]) => [name, new Set(strings).size < strings.length ? 'dictionary' : 'plain']));
}

/**
 * A vector tile encoded as MLT with the TypeScript encoder: the features of each of its layers, in their order,
 * with their ids, their properties and their geometry. A layer without features is left out. The encoder refuses
 * a layer where a property holds values of several types, which a column of an MLT tile cannot hold.
 */
export function encodeVectorTileAsMlt(vectorTile: ArrayBuffer | Uint8Array): Uint8Array {
    const layers: Layer[] = [];
    const encodings: Record<string, StringEncoding> = {};
    for (const [name, layer] of Object.entries(new VectorTile(new PbfReader(vectorTile)).layers)) {
        const features: FeatureInput[] = [];
        for (let i = 0; i < layer.length; i++) {
            const feature = layer.feature(i);
            const geometry = mltGeometry(feature.type as 1 | 2 | 3, feature.loadGeometry());
            if (geometry) features.push({id: feature.id, geometry, properties: feature.properties});
        }
        if (features.length === 0) continue;

        layers.push({name, extent: layer.extent, features});
        for (const [property, encoding] of Object.entries(stringEncodings(features))) encodings[property] = encoding;
    }
    return encodeTile(layers, {stringEncodings: encodings});
}

/**
 * Serves the MLT twins of the vector tiles of the test assets, each encoded from its vector tile when it is first
 * requested, and hands any other request to `next`. So does the request of the twin of a tile the assets do not
 * hold, which the server then answers as it answers the request of that tile.
 */
export function serveMltTwinTiles(request: http.IncomingMessage, response: http.ServerResponse, next: () => void): void {
    const tile = TWIN_REQUEST.exec(request.url ?? '')?.[1];
    const file = tile && path.join(ASSETS_DIRECTORY, decodeURIComponent(tile));
    if (!file || !fs.existsSync(file)) {
        next();
        return;
    }

    if (!encodedTwins.has(tile)) encodedTwins.set(tile, encodeVectorTileAsMlt(fs.readFileSync(file)));
    response.writeHead(200, {'Content-Type': 'application/vnd.maplibre-vector-tile'});
    response.end(Buffer.from(encodedTwins.get(tile)));
}
