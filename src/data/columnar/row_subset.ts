import {isPresent, type ColumnarColumn, type ColumnarIds, type ColumnarNumberArray} from './columnar_layer.ts';

/** The presence bits of some rows of a column, in the order of `rows`; undefined for a column where every row has a value. */
function presentRows(column: {readonly present?: Uint8Array}, rows: Uint32Array): Uint8Array | undefined {
    if (!column.present) return undefined;
    const subset = new Uint8Array((rows.length + 7) >> 3);
    for (let i = 0; i < rows.length; i++) {
        if (isPresent(column, rows[i])) subset[i >> 3] |= 1 << (i & 7);
    }
    return subset;
}

/** The values of some rows of a typed array, in the order of `rows`, in an array of the same type. */
function typedRows<T extends ColumnarNumberArray>(values: T, rows: Uint32Array): T {
    const subset = new (values.constructor as new (length: number) => T)(rows.length);
    for (let i = 0; i < rows.length; i++) subset[i] = values[rows[i]];
    return subset;
}

/** A column holding the values of some rows of another, in the order of `rows`. A dictionary column keeps its dictionary. */
export function columnRows(column: ColumnarColumn, rows: Uint32Array): ColumnarColumn {
    const present = presentRows(column, rows);
    switch (column.type) {
        case 'dictionary':
            return {name: column.name, type: 'dictionary', present, codes: typedRows(column.codes, rows), dictionary: column.dictionary};
        case 'string':
            return {name: column.name, type: 'string', present, values: Array.from(rows, row => column.values[row])};
        case 'boolean':
            return {name: column.name, type: 'boolean', present, values: typedRows(column.values, rows)};
        default:
            return {name: column.name, type: 'number', present, values: typedRows(column.values, rows)};
    }
}

/** The ids of some rows of a layer, in the order of `rows`. */
export function idRows(ids: ColumnarIds, rows: Uint32Array): ColumnarIds {
    return {values: typedRows(ids.values, rows), present: presentRows(ids, rows)};
}
