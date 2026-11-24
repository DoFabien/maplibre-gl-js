import {encodeTileColumns, type MltColumnLayer, type MltPropertyColumn} from '@maplibre/mlt';
import {ColumnarGeometryType, type ColumnarColumn, type ColumnarGeometry, type ColumnarLayer} from '../../data/columnar/columnar_layer.ts';

/** The signed area of the ring of the vertices `start` to `end`, whose sign tells its winding. */
function signedArea(vertices: Int32Array, start: number, end: number): number {
    let sum = 0;
    for (let i = start, j = end - 1; i < end; j = i++) {
        sum += (vertices[j * 2] - vertices[i * 2]) * (vertices[i * 2 + 1] + vertices[j * 2 + 1]);
    }
    return sum;
}

/**
 * The rings of a multi polygon grouped into its polygons, each a list of parts: a ring that winds as the first
 * one with an area starts a polygon, any other is a hole of the polygon before it, as `classifyRings` groups them.
 * A ring without area is kept in the polygon it follows.
 */
function polygonsOf(geometry: ColumnarGeometry, row: number): number[][] {
    const {vertices, featureParts, partVertices} = geometry;
    const polygons: number[][] = [];
    let clockwise: boolean | undefined;
    for (let part = featureParts[row]; part < featureParts[row + 1]; part++) {
        const area = signedArea(vertices, partVertices[part], partVertices[part + 1]);
        if (area !== 0) clockwise ??= area < 0;
        const startsPolygon = polygons.length === 0 || (area !== 0 && area < 0 === clockwise);
        if (startsPolygon) polygons.push([part]);
        else polygons[polygons.length - 1].push(part);
    }
    return polygons;
}

/** The geometries of a feature, each a list of its parts: the polygons of a polygon type, or each part alone. */
function geometriesOf(geometry: ColumnarGeometry, row: number): number[][] {
    const {types, featureParts} = geometry;
    if (types[row] === ColumnarGeometryType.MultiPolygon) return polygonsOf(geometry, row);

    const first = featureParts[row];
    const parts = Array.from({length: featureParts[row + 1] - first}, (_, i) => first + i);
    return types[row] === ColumnarGeometryType.Polygon ? [parts] : parts.map(part => [part]);
}

/** Appends to cumulative offsets the end of an item of `count` items of the next level. */
function appendCount(offsets: number[], count: number): void {
    offsets.push(offsets[offsets.length - 1] + count);
}

/**
 * The geometry of a layer as the three offset levels of MLT, see `MltGeometryColumns`: a feature is a run of
 * geometries, a geometry of a layer with polygons a run of rings, and a ring, a line string or a point a run of
 * vertices. A level the types of the layer do not need is left out.
 */
function toOffsetLevels(geometry: ColumnarGeometry, featureCount: number): Pick<MltColumnLayer['geometry'], 'geometryOffsets' | 'partOffsets' | 'ringOffsets'> {
    const {types, partVertices} = geometry;
    const hasMulti = types.some(type => type >= ColumnarGeometryType.MultiPoint);
    const hasPolygon = types.some(type => type === ColumnarGeometryType.Polygon || type === ColumnarGeometryType.MultiPolygon);
    const hasLine = types.some(type => type === ColumnarGeometryType.LineString || type === ColumnarGeometryType.MultiLineString);
    const vertexCount = (part: number) => partVertices[part + 1] - partVertices[part];

    const geometryOffsets = [0];
    const partOffsets = [0];
    const ringOffsets = [0];
    for (let row = 0; row < featureCount; row++) {
        const geometries = geometriesOf(geometry, row);
        appendCount(geometryOffsets, geometries.length);
        for (const rings of geometries) {
            if (hasPolygon) appendCount(partOffsets, rings.length);
            else if (hasLine) appendCount(partOffsets, vertexCount(rings[0]));
            if (!hasPolygon) continue;

            for (const ring of rings) appendCount(ringOffsets, vertexCount(ring));
        }
    }
    return {
        geometryOffsets: hasMulti ? Uint32Array.from(geometryOffsets) : undefined,
        partOffsets: hasPolygon || hasLine ? Uint32Array.from(partOffsets) : undefined,
        ringOffsets: hasPolygon ? Uint32Array.from(ringOffsets) : undefined,
    };
}

/** A column of the contract as the property column `@maplibre/mlt` encodes: an integer that is not 32-bit signed as a double. */
function toPropertyColumn(column: ColumnarColumn): MltPropertyColumn {
    const {name, present} = column;
    switch (column.type) {
        case 'dictionary':
            return {name, type: 'string', codes: column.codes, dictionary: column.dictionary, present};
        case 'string':
            return {name, type: 'string', values: [...column.values], present};
        case 'boolean':
            return {name, type: 'bool', values: column.values, present};
        default:
            if (column.values instanceof Int32Array) return {name, type: 'i32', values: column.values, present};
            if (column.values instanceof Float32Array) return {name, type: 'f32', values: column.values, present};
            return {name, type: 'f64', values: Float64Array.from(column.values), present};
    }
}

/** A layer of the contract as the layer of columns `@maplibre/mlt` encodes, with every property it holds. */
function toMltColumnLayer(layer: ColumnarLayer): MltColumnLayer {
    const properties = layer.propertyNames
        .map(name => layer.property(name))
        .filter((column): column is ColumnarColumn => column !== undefined)
        .map(toPropertyColumn);
    const {types, vertices} = layer.geometry;
    return {
        name: layer.name,
        extent: layer.extent,
        featureCount: layer.featureCount,
        geometry: {types, dimension: 2, vertices, ...toOffsetLevels(layer.geometry, layer.featureCount)},
        ids: layer.ids && {values: Float64Array.from(layer.ids.values), present: layer.ids.present},
        properties,
    };
}

/** Encodes columnar layers as an MLT tile, which a decoder reads back as the same layers. */
export function encodeColumnarLayers(layers: readonly ColumnarLayer[]): ArrayBuffer {
    const bytes = encodeTileColumns(layers.map(toMltColumnLayer));
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}
