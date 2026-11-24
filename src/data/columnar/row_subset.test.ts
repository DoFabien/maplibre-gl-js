import {describe, expect, test} from 'vitest';
import {columnRows, idRows} from './row_subset.ts';
import {columnValue, isPresent, type ColumnarColumn} from './columnar_layer.ts';

/** The presence bits of rows 0 to 7 with rows 1 and 4 missing. */
const present = Uint8Array.of(0b11101101);

/** The value of every row of a column, undefined for a row without one. */
function valuesOf(column: ColumnarColumn, length: number): unknown[] {
    return Array.from({length}, (_, row) => columnValue(column, row));
}

describe('columnRows', () => {
    test('keeps the values and the presence of the given rows of each kind of column, in their order', () => {
        const rows = Uint32Array.of(6, 1, 0, 4);
        const columns: ColumnarColumn[] = [
            {name: 'number', type: 'number', present, values: Float64Array.of(0, 1, 2, 3, 4, 5, 6.5, 7)},
            {name: 'boolean', type: 'boolean', present, values: Uint8Array.of(1, 0, 0, 0, 1, 0, 1, 0)},
            {name: 'string', type: 'string', present, values: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']},
            {name: 'dictionary', type: 'dictionary', present, codes: Uint32Array.of(0, 1, 0, 1, 0, 1, 1, 0), dictionary: ['x', 'y']},
        ];

        expect(columns.map(column => valuesOf(columnRows(column, rows), 4))).toEqual([
            [6.5, undefined, 0, undefined],
            [true, undefined, true, undefined],
            ['g', undefined, 'a', undefined],
            ['y', undefined, 'x', undefined],
        ]);
    });

    test('leaves out the presence bits of a column where every row has a value', () => {
        const column: ColumnarColumn = {name: 'number', type: 'number', values: Int32Array.of(5, 6, 7)};

        expect(columnRows(column, Uint32Array.of(2, 0)).present).toBeUndefined();
    });
});

describe('idRows', () => {
    test('keeps the ids and the presence of the given rows, in their order', () => {
        const ids = idRows({values: Float64Array.of(10, 11, 12, 13, 14, 15, 16, 17), present}, Uint32Array.of(4, 7));

        expect(Array.from(ids.values)).toEqual([14, 17]);
        expect([isPresent(ids, 0), isPresent(ids, 1)]).toEqual([false, true]);
    });
});
