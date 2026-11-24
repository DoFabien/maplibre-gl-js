import {describe, expect, test} from 'vitest';
import {RowSelection} from './row_selection.ts';
import {sortSelectionByKey} from './row_selection.ts';

describe('sortSelectionByKey', () => {
    test('sorts stably by key and returns the keys in selection order', () => {
        const selection = RowSelection.all(5);
        const keys = [3, 0, 1, 1, 2];

        expect(sortSelectionByKey(selection, featureIndex => keys[featureIndex])).toEqual([0, 1, 1, 2, 3]);
        expect(Array.from(selection.rows().subarray(0, selection.length))).toEqual([1, 2, 3, 4, 0]);
    });
});
