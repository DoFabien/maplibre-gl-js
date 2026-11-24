import {afterEach, describe, expect, test} from 'vitest';
import fs from 'fs';
import path from 'path';
import {derefLayers, type StyleSpecification} from '@maplibre/maplibre-gl-style-spec';
import {WorkerTile} from '../../../src/source/worker_tile.ts';
import {MLTVectorTile} from '../../../src/source/vector_tile_mlt.ts';
import {createMltDecodeOptions} from '../../../src/source/vector_tile_worker_source.ts';
import {setMltDecoder} from '../../../src/source/mlt/mlt_decoder.ts';
import {createWasmMltDecoder} from '../../../src/util/test/wasm_mlt_decoder.ts';
import {decodeWithTypeScript} from '../../../src/source/mlt/ts_decoder.ts';
import {OverscaledTileID} from '../../../src/tile/tile_id.ts';
import {StyleLayerIndex} from '../../../src/style/style_layer_index.ts';
import {SubdivisionGranularitySetting} from '../../../src/render/subdivision_granularity_settings.ts';
import {loadMltWasm} from '../../../src/util/test/mlt_wasm.ts';
import {bucketArrays} from '../../../src/util/test/bucket_arrays.ts';
import {createGlyphActor} from '../../../src/util/test/glyph_actor.ts';
import {readMltTile} from '../../../src/util/test/mlt_columns.ts';

import type {Bucket} from '../../../src/data/bucket.ts';
import type {WorkerTileParameters} from '../../../src/source/worker_source.ts';

const style: StyleSpecification = JSON.parse(fs.readFileSync(path.join(__dirname, '../assets/styles/osm-bright-omt.json'), 'utf8'));
const layerIndex = new StyleLayerIndex(derefLayers(style.layers));
const actor = createGlyphActor();

/**
 * The OpenMapTiles tiles of the integration test assets that come both ways: in `mlt` with the triangles of
 * their polygons, and in `mlt-untessellated` with the same features and no triangles.
 */
const tileNames = ['14/8716/5685', '5/22/12'];

/** The buckets a worker builds of a tile under OSM Bright, by the ids of their layers. */
async function parse(directory: 'mlt' | 'mlt-untessellated', name: string): Promise<Record<string, Bucket>> {
    const [z, x, y] = name.split('/').map(Number);
    const tileID = new OverscaledTileID(z, 0, z, x, y);
    const params = {tileID, uid: name, source: 'openmaptiles', zoom: z, tileSize: 512, pixelRatio: 1, encoding: 'mlt'} as WorkerTileParameters;
    const data = new MLTVectorTile(readMltTile(`../${directory}/${name}.mlt`).buffer as ArrayBuffer, createMltDecodeOptions(params, layerIndex));
    const result = await new WorkerTile(params).parse(data, layerIndex, [], actor, SubdivisionGranularitySetting.noSubdivision);
    return Object.fromEntries(result.buckets.map(bucket => [bucket.layerIds.join(','), bucket]));
}

describe('WorkerTile with tiles that store the triangles of their polygons', () => {
    afterEach(() => {
        setMltDecoder(null);
    });

    test('builds the buckets of the same tile without triangles, cutting its polygons with earcut', async () => {
        setMltDecoder(decodeWithTypeScript);

        for (const name of tileNames) {
            const tessellated = Object.entries(await parse('mlt', name)).map(([layerIds, bucket]) => [layerIds, bucketArrays(bucket)]);
            const untessellated = Object.entries(await parse('mlt-untessellated', name)).map(([layerIds, bucket]) => [layerIds, bucketArrays(bucket)]);
            expect(tessellated, name).toEqual(untessellated);
        }
    }, 120000);

    test('builds the same buckets with the WebAssembly decoder as with the TypeScript decoder', async () => {
        for (const name of tileNames) {
            setMltDecoder(decodeWithTypeScript);
            const expected = Object.entries(await parse('mlt', name)).map(([layerIds, bucket]) => [layerIds, bucketArrays(bucket)]);

            setMltDecoder(createWasmMltDecoder(await loadMltWasm()));
            const built = Object.entries(await parse('mlt', name)).map(([layerIds, bucket]) => [layerIds, bucketArrays(bucket)]);

            expect(built, name).toEqual(expected);
        }
    }, 120000);
});
