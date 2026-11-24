import {readFileSync} from 'fs';
import {createRequire} from 'module';

import type {decodeTileColumns} from '@maplibre/mlt-wasm';

/** The glue wasm-bindgen generates beside the module, which the module imports its JavaScript functions from. */
type Bindings = {
    __wbg_set_wasm(exports: WebAssembly.Exports): void;
    decodeTileColumns(data: Uint8Array, names?: readonly string[]): ReturnType<typeof decodeTileColumns>['layers'];
};

/**
 * Loads `decodeTileColumns` of `@maplibre/mlt-wasm` as an application would, by instantiating the module itself:
 * the entry point of the package imports the `.wasm` file as a module, which only a bundler resolves.
 */
export function loadMltWasm(): Promise<typeof decodeTileColumns> {
    return loaded ??= instantiate();
}

/** The decoder once instantiated: the glue holds views of the memory of one instance, so there is only one. */
let loaded: Promise<typeof decodeTileColumns> | undefined;

async function instantiate(): Promise<typeof decodeTileColumns> {
    const require = createRequire(import.meta.url);
    const glue = require.resolve('@maplibre/mlt-wasm/pkg/mlt_wasm_bg.js');
    const bindings: Bindings = await import(/* @vite-ignore */ glue);
    const module = new WebAssembly.Module(readFileSync(glue.replace(/\.js$/, '.wasm')));
    const {exports} = new WebAssembly.Instance(module, {'./mlt_wasm_bg.js': bindings});
    bindings.__wbg_set_wasm(exports);
    (exports.__wbindgen_start as () => void)();
    return (data, options = {}) => ({layers: bindings.decodeTileColumns(data, options.layers)});
}
