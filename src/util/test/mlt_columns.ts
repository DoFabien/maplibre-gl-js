import fs from 'fs';
import path from 'path';
import {columnValue, featureId, type ColumnarLayer} from '../../data/columnar/columnar_layer.ts';
import {MLTVectorTile} from '../../source/vector_tile_mlt.ts';

/** Reads an MLT tile of the integration test assets. */
export function readMltTile(file: string): Uint8Array {
    return new Uint8Array(fs.readFileSync(path.join(__dirname, '../../../test/integration/assets/tiles/mlt', file)));
}

/** Reads an MLT tile of the integration test assets as the vector tile sources make of its bytes. */
export function loadMltTile(file: string): MLTVectorTile {
    return new MLTVectorTile(readMltTile(file).buffer as ArrayBuffer);
}

/**
 * Everything a columnar layer holds, read value by value into plain arrays, so that layers of different
 * decoders compare equal when they hold the same features however each stores its columns.
 */
export function readColumns(layer: ColumnarLayer): Record<string, unknown> {
    const rows = Array.from({length: layer.featureCount}, (_, row) => row);
    const {types, vertices, featureParts, partVertices} = layer.geometry;
    const properties: Record<string, unknown[]> = {};
    for (const name of [...layer.propertyNames].sort()) {
        const column = layer.property(name);
        properties[name] = rows.map(row => columnValue(column, row));
    }
    return {
        name: layer.name,
        extent: layer.extent,
        featureCount: layer.featureCount,
        types: Array.from(types),
        vertices: Array.from(vertices),
        featureParts: Array.from(featureParts),
        partVertices: Array.from(partVertices),
        ids: rows.map(row => featureId(layer, row)),
        properties,
    };
}
