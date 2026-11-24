import {beforeAll, describe, expect, test} from 'vitest';
import {createWasmMltDecoder} from './wasm_mlt_decoder.ts';
import {decodeWithTypeScript} from '../../source/mlt/ts_decoder.ts';
import {loadMltWasm} from './mlt_wasm.ts';
import {readColumns, readMltTile} from './mlt_columns.ts';

import type {MltDecoder} from '../../source/mlt/mlt_decoder.ts';

describe('createWasmMltDecoder', () => {
    let decodeWithWasm: MltDecoder;

    beforeAll(async () => {
        decodeWithWasm = createWasmMltDecoder(await loadMltWasm());
    });

    test('reads the columns the TypeScript decoder reads', () => {
        for (const file of ['omt/14/8299/5635.mlt', 'gl-js/14-8802-5374.mlt', 'bing/4-12-6.mlt', '7-70-42.mlt', '14/8716/5685.mlt', '../mlt-untessellated/14/8716/5685.mlt']) {
            const tile = readMltTile(file);
            const expected = decodeWithTypeScript(tile).map(readColumns);

            expect(decodeWithWasm(tile).map(readColumns), file).toEqual(expected);
        }
    });

    test('decodes only the listed layers and keeps only the listed properties', () => {
        const [layer, ...others] = decodeWithWasm(readMltTile('omt/14/8299/5635.mlt'), {
            layerNames: ['transportation'],
            propertyNamesByLayer: new Map([['transportation', new Set(['class'])]]),
        });

        expect(others).toEqual([]);
        expect(layer.name).toBe('transportation');
        expect(layer.propertyNames).toEqual(['class']);
        expect(layer.property('brunnel')).toBeUndefined();
    });
});
