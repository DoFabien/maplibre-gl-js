import {beforeEach} from 'vitest';
import {setMltDecoder} from '../../../src/source/mlt/mlt_decoder.ts';
import {decodeWithTypeScript} from '../../../src/source/mlt/ts_decoder.ts';
import {createWasmMltDecoder} from '../../../src/util/test/wasm_mlt_decoder.ts';
import {loadMltWasm} from '../../../src/util/test/mlt_wasm.ts';
import {failOnPropertyNotKept} from '../../../src/util/test/strict_projection.ts';

/**
 * Every test reads MLT tiles with a decoder that fails when a property the projection left out is read, see
 * {@link failOnPropertyNotKept}: the built-in decoder, or with `MLT_DECODER=wasm` the WebAssembly one, so that the
 * whole suite checks either.
 */
const decoder = failOnPropertyNotKept(process.env.MLT_DECODER === 'wasm' ? createWasmMltDecoder(await loadMltWasm()) : decodeWithTypeScript);

beforeEach(() => {
    setMltDecoder(decoder);
});
