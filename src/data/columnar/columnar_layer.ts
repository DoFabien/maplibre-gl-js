/**
 * The geometry types of the features of a {@link ColumnarLayer}, which are those of MLT: unlike those of vector
 * tiles, they tell single and multi-part geometries apart. See {@link ColumnarGeometry.types}.
 */
export const ColumnarGeometryType = {
    Point: 0,
    LineString: 1,
    Polygon: 2,
    MultiPoint: 3,
    MultiLineString: 4,
    MultiPolygon: 5,
} as const;

/** The arrays a numeric column comes as; 64-bit integers come as doubles, as vector tiles decode them. */
export type ColumnarNumberArray = Int8Array | Uint8Array | Int32Array | Uint32Array | Float32Array | Float64Array;

type ColumnBase = {
    readonly name: string;
    /** One bit per feature, least significant bit first, set when the feature has a value; left out when every feature has one. */
    readonly present?: Uint8Array;
};

/** One number per feature. */
export type NumberColumn = ColumnBase & {
    readonly type: 'number';
    readonly values: ColumnarNumberArray;
};

/** One `0` or `1` per feature. */
export type BooleanColumn = ColumnBase & {
    readonly type: 'boolean';
    readonly values: Uint8Array;
};

/** One string per feature. */
export type StringColumn = ColumnBase & {
    readonly type: 'string';
    readonly values: readonly string[];
};

/** One code per feature into the distinct strings of the column, so that features with the same code share a value. */
export type DictionaryColumn = ColumnBase & {
    readonly type: 'dictionary';
    readonly codes: Uint32Array;
    readonly dictionary: readonly string[];
};

/** A property of the features of a layer. The slot of a feature without a value holds anything. */
export type ColumnarColumn = NumberColumn | BooleanColumn | StringColumn | DictionaryColumn;

/** The ids of the features of a layer, as the numbers vector tiles decode them to. */
export type ColumnarIds = Pick<NumberColumn, 'values' | 'present'>;

/**
 * The geometry of the features of a layer, as ranges of consecutive vertices: the parts of feature `f` are
 * `featureParts[f]` to `featureParts[f + 1]`, and part `p` spans the vertices `partVertices[p]` to
 * `partVertices[p + 1]`. A part is a point, a line string or a polygon ring; a ring is not closed, its last
 * vertex is not a copy of its first.
 */
export type ColumnarGeometry = {
    /**
     * The geometry type of each feature: `0` for a point, `1` for a line string, `2` for a polygon, and `3`, `4`
     * and `5` for a multi point, a multi line string and a multi polygon.
     */
    readonly types: Uint8Array;
    /** The x and y of each vertex, in the extent of the layer. */
    readonly vertices: Int32Array;
    readonly featureParts: Uint32Array;
    readonly partVertices: Uint32Array;
};

/**
 * A layer of a tile as the columns it decodes to: what a decoder hands over, and all that rendering and queries
 * read of a tile. It holds data only, so any decoder that can fill these arrays can stand in for another.
 *
 * A decoder may decode a layer, its geometry or a property only when it is first read.
 */
export type ColumnarLayer = {
    readonly name: string;
    readonly extent: number;
    readonly featureCount: number;
    readonly geometry: ColumnarGeometry;
    /** Left out when the features have no id. */
    readonly ids?: ColumnarIds;
    /** The properties {@link ColumnarLayer.property} returns a column for. */
    readonly propertyNames: readonly string[];
    property(name: string): ColumnarColumn | undefined;
};

/** Whether the feature at `row` has a value in a column. */
export function isPresent(column: {readonly present?: Uint8Array}, row: number): boolean {
    const present = column.present;
    return present === undefined || (present[row >> 3] & (1 << (row & 7))) !== 0;
}

/** The value of the feature at `row` in a column, undefined when the feature has none. */
export function columnValue(column: ColumnarColumn, row: number): string | number | boolean | undefined {
    if (!isPresent(column, row)) return undefined;
    switch (column.type) {
        case 'dictionary': return column.dictionary[column.codes[row]];
        case 'boolean': return column.values[row] === 1;
        default: return column.values[row];
    }
}

/** The id of the feature at `row` as vector tiles expose it, undefined when the feature has none. */
export function featureId(layer: ColumnarLayer, row: number): number | undefined {
    const ids = layer.ids;
    return ids && isPresent(ids, row) ? ids.values[row] : undefined;
}

/** How far the type of a multi-part geometry is numbered above the type of its parts, see {@link ColumnarGeometryType}. */
const MULTI_PART_TYPE_OFFSET = 3;

/** The geometry type of the parts of a geometry: the type itself for a point, a line string or a polygon. */
export function partGeometryType(type: number): number {
    return type % MULTI_PART_TYPE_OFFSET;
}

/** The geometry type of several parts of a type: a multi point for points, and so on. */
export function multiPartGeometryType(type: number): number {
    return partGeometryType(type) + MULTI_PART_TYPE_OFFSET;
}

/** The type of the feature at `row` as vector tiles name it: 1 for points, 2 for lines and 3 for polygons. */
export function vectorTileFeatureType(layer: ColumnarLayer, row: number): 1 | 2 | 3 {
    return (partGeometryType(layer.geometry.types[row]) + 1) as 1 | 2 | 3;
}
