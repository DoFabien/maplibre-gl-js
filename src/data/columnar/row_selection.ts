/**
 * The rows of a columnar layer that a filter keeps, in the order a bucket reads them. A selection of every row
 * holds no array until its rows are listed or reordered.
 */
export class RowSelection {
    private selected?: Uint32Array;

    /** The number of selected rows. */
    length: number;

    private constructor(rows: Uint32Array | undefined, length: number) {
        this.selected = rows;
        this.length = length;
    }

    /** Every row of a layer of `featureCount` features. */
    static all(featureCount: number): RowSelection {
        return new RowSelection(undefined, featureCount);
    }

    /** The first `length` rows of `rows`, which the selection keeps and may write to. */
    static of(rows: Uint32Array, length: number = rows.length): RowSelection {
        return new RowSelection(rows, length);
    }

    /** No row. */
    static none(): RowSelection {
        return new RowSelection(undefined, 0);
    }

    /** The row at a position of the selection. */
    get(position: number): number {
        return this.selected ? this.selected[position] : position;
    }

    /** Puts a row at a position of the selection. */
    set(position: number, row: number): void {
        this.rows()[position] = row;
    }

    /** Keeps the first `length` rows of the selection. */
    truncate(length: number): void {
        this.length = length;
    }

    /** The selected rows, in an array that writes to the selection. */
    rows(): Uint32Array {
        if (!this.selected) {
            this.selected = new Uint32Array(this.length);
            for (let i = 0; i < this.length; i++) this.selected[i] = i;
        }
        return this.selected.length === this.length ? this.selected : this.selected.subarray(0, this.length);
    }
}

/**
 * Reorders a selection as vector tile buckets order their features: a stable sort on the
 * evaluated sort key. Returns the sort keys in the new selection order.
 */
export function sortSelectionByKey(selection: RowSelection, evaluateSortKey: (featureIndex: number) => number): number[] {
    const count = selection.length;
    const featureIndices = new Uint32Array(count);
    const sortKeys = new Float64Array(count);
    const order = new Uint32Array(count);
    for (let position = 0; position < count; position++) {
        featureIndices[position] = selection.get(position);
        sortKeys[position] = evaluateSortKey(featureIndices[position]);
        order[position] = position;
    }
    order.sort((a, b) => sortKeys[a] - sortKeys[b] || a - b);

    const sortedKeys = new Array<number>(count);
    for (let position = 0; position < count; position++) {
        selection.set(position, featureIndices[order[position]]);
        sortedKeys[position] = sortKeys[order[position]];
    }
    return sortedKeys;
}
