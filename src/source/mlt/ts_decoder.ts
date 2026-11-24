import {decodeTileColumns, type MltColumnLayer, type MltGeometryColumns, type MltPropertyColumn} from '@maplibre/mlt';

import type {ColumnarColumn, ColumnarGeometry, ColumnarIds, ColumnarLayer} from '../../data/columnar/columnar_layer.ts';
import type {MltDecodeOptions} from './mlt_decoder.ts';

/**
 * A layer as {@link toGeometry} reads it: its name, its feature count and the offset levels of its geometry, which
 * the layers of `@maplibre/mlt` and of `@maplibre/mlt-wasm` both have.
 */
type OffsetLevelsLayer = {
    readonly name: string;
    readonly featureCount: number;
    readonly geometry: Pick<MltGeometryColumns, 'types' | 'vertices' | 'geometryOffsets' | 'partOffsets' | 'ringOffsets'>;
};

/** The offsets of a level whose every item holds one item of the next level. */
function oneEach(count: number): Uint32Array {
    const offsets = new Uint32Array(count + 1);
    for (let i = 0; i <= count; i++) offsets[i] = i;
    return offsets;
}

/**
 * Flattens the offset levels of a layer into the parts of each feature. A geometry is a run of vertices, or in
 * a layer with rings a run of rings, each a run of vertices; a level left out holds one item per item. A layer
 * whose parts do not span its vertices, as one that stores triangles and no outlines, is rejected.
 */
export function toGeometry(layer: OffsetLevelsLayer): ColumnarGeometry {
    const {types, vertices, geometryOffsets, partOffsets, ringOffsets} = layer.geometry;
    const featureCount = layer.featureCount;
    const featureGeometries = geometryOffsets ?? oneEach(featureCount);
    const geometryParts = partOffsets ?? oneEach(featureGeometries[featureCount]);
    const partVertices = ringOffsets ?? geometryParts;
    if (partVertices[partVertices.length - 1] * 2 !== vertices.length) {
        throw new Error(`Layer "${layer.name}" has no outlines.`);
    }
    if (!ringOffsets) return {types, vertices, featureParts: featureGeometries, partVertices};

    const featureParts = new Uint32Array(featureCount + 1);
    for (let feature = 0; feature <= featureCount; feature++) featureParts[feature] = geometryParts[featureGeometries[feature]];
    return {types, vertices, featureParts, partVertices};
}

/** A property column of `@maplibre/mlt` as a column of the contract. */
function toColumn(column: MltPropertyColumn): ColumnarColumn {
    const {name, present} = column;
    if ('codes' in column) return {type: 'dictionary', name, codes: column.codes, dictionary: column.dictionary, present};
    if (column.type === 'string') return {type: 'string', name, values: column.values, present};
    if (column.type === 'bool') return {type: 'boolean', name, values: column.values, present};
    return {type: 'number', name, values: column.values, present};
}

/** A layer of a tile read with the TypeScript decoder, which decodes the layer when one of its columns is first read. */
class TypeScriptLayer implements ColumnarLayer {
    private decodedGeometry?: ColumnarGeometry;
    private decodedColumns?: Map<string, ColumnarColumn>;
    private names?: readonly string[];

    constructor(private readonly layer: MltColumnLayer) {}

    get name(): string {
        return this.layer.name;
    }

    get extent(): number {
        return this.layer.extent;
    }

    get featureCount(): number {
        return this.layer.featureCount;
    }

    get geometry(): ColumnarGeometry {
        return this.decodedGeometry ??= toGeometry(this.layer);
    }

    get ids(): ColumnarIds | undefined {
        return this.layer.ids;
    }

    get propertyNames(): readonly string[] {
        return this.names ??= [...this.columns.keys()];
    }

    property(name: string): ColumnarColumn | undefined {
        return this.columns.get(name);
    }

    private get columns(): Map<string, ColumnarColumn> {
        return this.decodedColumns ??= new Map(this.layer.properties.map(column => [column.name, toColumn(column)]));
    }
}

/** The properties to keep of each layer, as the arrays `decodeTileColumns` takes. */
function propertyArrays(propertyNamesByLayer: MltDecodeOptions['propertyNamesByLayer']): Map<string, string[]> | undefined {
    if (!propertyNamesByLayer) return undefined;
    return new Map([...propertyNamesByLayer].map(([layer, names]) => [layer, [...names]]));
}

/** Decodes the layers of an MLT tile with `@maplibre/mlt`, the decoder MapLibre GL JS ships with. */
export function decodeWithTypeScript(tile: Uint8Array, options: MltDecodeOptions = {}): ColumnarLayer[] {
    const {layerNames, propertyNamesByLayer} = options;
    return decodeTileColumns(tile, {layers: layerNames, properties: propertyArrays(propertyNamesByLayer), stringCodes: true}).layers
        .map(layer => new TypeScriptLayer(layer));
}
