import {afterEach, describe, expect, test} from 'vitest';
import fs from 'fs';
import path from 'path';
import {globSync} from 'glob';
import {PbfReader} from 'pbf';
import {VectorTile} from '@mapbox/vector-tile';
import {MLTVectorTile} from '../../../src/source/vector_tile_mlt.ts';
import {setMltDecoder} from '../../../src/source/mlt/mlt_decoder.ts';
import {createWasmMltDecoder} from '../../../src/util/test/wasm_mlt_decoder.ts';
import {decodeWithTypeScript} from '../../../src/source/mlt/ts_decoder.ts';
import {loadMltWasm} from '../../../src/util/test/mlt_wasm.ts';
import {encodeVectorTileAsMlt} from '../lib/mlt-twins.ts';

import type {VectorTileFeatureLike, VectorTileLike} from '@maplibre/vt-pbf';

/** The tiles of the integration test assets. */
const tilesDirectory = path.join(__dirname, '../assets/tiles');

/**
 * The vector tiles of the assets that tests read as MLT too, by their path. Those of the `mlt` folders are kept
 * beside MLT tiles of their own.
 */
const tileNames = globSync('**/*.{mvt,pbf}', {cwd: tilesDirectory, ignore: ['mlt/**', 'mlt-untessellated/**']})
    .map(file => file.replace(/\\/g, '/'))
    .sort();

function read(file: string): ArrayBuffer {
    const bytes = fs.readFileSync(file);
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}

/** All a feature holds, as text: its type, its id, its properties whatever their order, and its geometry. */
function featureText(feature: VectorTileFeatureLike): string {
    const properties = Object.entries(feature.properties).sort(([a], [b]) => a < b ? -1 : 1);
    const geometry = feature.loadGeometry().map(part => part.map(point => `${point.x},${point.y}`).join(' '));
    return JSON.stringify([feature.type, feature.id, properties, geometry]);
}

/** The layers of a tile by name, each as its extent followed by its features in order. */
function tileText(tile: VectorTileLike): Record<string, string[]> {
    const layers: Record<string, string[]> = {};
    for (const [name, layer] of Object.entries(tile.layers)) {
        layers[name] = [`extent ${layer.extent}`];
        for (let i = 0; i < layer.length; i++) layers[name].push(featureText(layer.feature(i)));
    }
    return layers;
}

/**
 * The vector tiles whose MLT twin, as the test server encodes it, does not hold the features of the vector tile,
 * each with the layers that differ.
 */
function twinsThatDiffer(): string[] {
    const differences: string[] = [];
    for (const name of tileNames) {
        const vectorTile = read(path.join(tilesDirectory, name));
        const expected = tileText(new VectorTile(new PbfReader(vectorTile)));
        const twin = encodeVectorTileAsMlt(vectorTile);
        const actual = tileText(new MLTVectorTile(twin.buffer.slice(twin.byteOffset, twin.byteOffset + twin.byteLength) as ArrayBuffer));
        const layers = [...new Set([...Object.keys(expected), ...Object.keys(actual)])]
            .filter(layer => JSON.stringify(actual[layer]) !== JSON.stringify(expected[layer]));
        if (layers.length > 0) differences.push(`${name}: ${layers.join(' ')}`);
    }
    return differences;
}

describe('MLT twins of the vector tiles of the test assets', () => {
    afterEach(() => {
        setMltDecoder(null);
    });

    test('hold the features of their vector tiles, read with the TypeScript decoder', () => {
        setMltDecoder(decodeWithTypeScript);

        expect(tileNames.length).toBeGreaterThan(30);
        expect(twinsThatDiffer()).toEqual([]);
    }, 300000);

    test('hold the features of their vector tiles, read with the WebAssembly decoder', async () => {
        setMltDecoder(createWasmMltDecoder(await loadMltWasm()));

        expect(twinsThatDiffer()).toEqual([]);
    }, 300000);
});
