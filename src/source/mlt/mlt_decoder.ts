import {decodeWithTypeScript} from './ts_decoder.ts';

import type {ColumnarLayer} from '../../data/columnar/columnar_layer.ts';

/** What a decoder may leave out of a tile: the layers and the properties that are not read. */
export type MltDecodeOptions = {
    /** The layers to decode, all of them when omitted. */
    layerNames?: readonly string[];
    /**
     * The properties to keep of each layer it lists, so that a decoder need not decode the others. A layer it
     * does not list keeps all its properties.
     */
    propertyNamesByLayer?: ReadonlyMap<string, ReadonlySet<string>>;
};

/**
 * Decodes the layers of an MLT tile into columns. This function and {@link ColumnarLayer} are all that
 * MapLibre GL JS knows of a decoder.
 */
export type MltDecoder = (tile: Uint8Array, options?: MltDecodeOptions) => ColumnarLayer[];

let mltDecoder: MltDecoder = decodeWithTypeScript;

/**
 * Sets the decoder of MLT tiles of the current thread, or restores the built-in one with `null`. The tests set
 * another decoder to check that the code reading columns gets the same result from it.
 */
export function setMltDecoder(decoder: MltDecoder | null): void {
    mltDecoder = decoder ?? decodeWithTypeScript;
}

/** Decodes the layers of an MLT tile with the decoder of the current thread. */
export function decodeMlt(tile: Uint8Array, options?: MltDecodeOptions): ColumnarLayer[] {
    return mltDecoder(tile, options);
}
