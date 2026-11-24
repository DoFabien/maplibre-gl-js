import {toGeometry} from '../../source/mlt/ts_decoder.ts';

import type {decodeTileColumns, MltColumnLayer, MltNamedColumn} from '@maplibre/mlt-wasm';
import type {ColumnarColumn, ColumnarGeometry, ColumnarIds, ColumnarLayer} from '../../data/columnar/columnar_layer.ts';
import type {MltDecoder} from '../../source/mlt/mlt_decoder.ts';

function toColumn({name, type, values, present}: MltNamedColumn): ColumnarColumn {
    if (type === 'string') return {type: 'string', name, values, present};
    if (type === 'bool') return {type: 'boolean', name, values, present};
    return {type: 'number', name, values, present};
}

/** A layer of a tile read with the WebAssembly decoder, which decodes every array of the layer up front. */
class WasmLayer implements ColumnarLayer {
    readonly name: string;
    readonly extent: number;
    readonly featureCount: number;
    readonly ids?: ColumnarIds;
    readonly propertyNames: readonly string[];
    private readonly layer: MltColumnLayer;
    private flattened?: ColumnarGeometry;
    private readonly columns = new Map<string, ColumnarColumn>();

    constructor(layer: MltColumnLayer, keptProperties: ReadonlySet<string> | undefined) {
        this.layer = layer;
        this.name = layer.name;
        this.extent = layer.extent;
        this.featureCount = layer.featureCount;
        this.ids = layer.ids;
        const kept = layer.properties.filter(column => !keptProperties || keptProperties.has(column.name));
        for (const column of kept) this.columns.set(column.name, toColumn(column));
        this.propertyNames = [...this.columns.keys()];
    }

    /** The geometry of the layer, which the contract holds in two dimensions only. */
    get geometry(): ColumnarGeometry {
        if (this.layer.geometry.dimension !== 2) throw new Error(`Layer "${this.name}" has vertices in ${this.layer.geometry.dimension} dimensions.`);
        return this.flattened ??= toGeometry(this.layer);
    }

    property(name: string): ColumnarColumn | undefined {
        return this.columns.get(name);
    }
}

/**
 * Makes a decoder of MLT tiles of `decodeTileColumns` of `@maplibre/mlt-wasm`, which the tests set with
 * `setMltDecoder` to check that the code reading columns gets the same result from a second decoder.
 */
export function createWasmMltDecoder(decode: typeof decodeTileColumns): MltDecoder {
    return (tile, options = {}) => decode(tile, {layers: options.layerNames}).layers
        .map(layer => new WasmLayer(layer, options.propertyNamesByLayer?.get(layer.name)));
}
