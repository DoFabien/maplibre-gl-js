import {RowView} from './row_view.ts';
import {toEvaluationFeature} from '../evaluation_feature.ts';
import {ColumnarGeometryType, isPresent, partGeometryType, type ColumnarColumn, type ColumnarLayer, type DictionaryColumn} from './columnar_layer.ts';
import {RowSelection} from './row_selection.ts';
import {
    normalizeFilter,
    type LeafOperator,
    type MembershipOperator,
    type NormalizedCompoundFilter,
    type NormalizedFilter,
    type NormalizedGeometryTypeLeaf,
    type NormalizedLeafFilter,
    type OrderingOperator,
} from './normalized_filter.ts';

import type {FeatureFilter, FilterSpecification, GlobalProperties} from '@maplibre/maplibre-gl-style-spec';
import type {CanonicalTileID} from '../../tile/tile_id.ts';

/** Geometry types as vector tile filters name them, without multi-part names; any other name matches no feature. */
const GEOMETRY_TYPES_BY_NAME: Record<string, number> = {
    Point: ColumnarGeometryType.Point,
    LineString: ColumnarGeometryType.LineString,
    Polygon: ColumnarGeometryType.Polygon,
};

/** Evaluates the style filters of a layer on one row at a time, with the geometry only when they need it. */
class StyleRows {
    private readonly row: RowView;

    constructor(layer: ColumnarLayer, private readonly canonical: CanonicalTileID | undefined, private readonly globals: GlobalProperties) {
        this.row = new RowView(layer);
    }

    matches(filter: FeatureFilter, featureIndex: number): boolean {
        this.row.at(featureIndex);
        const feature = filter.needGeometry ? toEvaluationFeature(this.row, true) : this.row;
        return filter.filter(this.globals, feature, this.canonical);
    }
}

/** The globals of a filter evaluated without any, as the filter of a query is. */
const DEFAULT_GLOBALS = {} as GlobalProperties;

/**
 * Selects the rows of a columnar layer that pass a style filter; runtime globals must use the effective zoom,
 * not the canonical tile zoom.
 *
 * Comparisons, membership and existence tests of a property or the geometry type against literal values and
 * their boolean combinations run on the columns. Any other expression is evaluated row by row by the style
 * specification's own filter, through a columnar view of the row, so the result is the vector tile result.
 */
export function filterRows(layer: ColumnarLayer, expression: FilterSpecification | void, globalState?: Record<string, unknown>, canonical?: CanonicalTileID, globals: GlobalProperties = DEFAULT_GLOBALS): RowSelection {
    if (expression === undefined || expression === null) {
        return RowSelection.all(layer.featureCount);
    }
    return executeFilter(layer, normalizeFilter(expression as FilterSpecification, globalState), undefined, new StyleRows(layer, canonical, globals));
}

/**
 * Keeps the rows that `matches`, of the selection in place or of all `featureCount` rows when there is none.
 * Rows are kept in the order they are read in, so a selection stays in ascending order.
 */
function keepRows(featureCount: number, selection: RowSelection | undefined, matches: (row: number) => boolean): RowSelection {
    const rows = selection?.rows();
    const rowCount = rows ? rows.length : featureCount;
    const kept = rows ?? new Uint32Array(rowCount);
    let count = 0;
    for (let i = 0; i < rowCount; i++) {
        const row = rows ? rows[i] : i;
        if (matches(row)) kept[count++] = row;
    }
    if (!selection) return RowSelection.of(kept, count);
    selection.truncate(count);
    return selection;
}

/** No row: the selection emptied in place, or an empty one when there is none. */
function selectNone(selection?: RowSelection): RowSelection {
    if (!selection) return RowSelection.none();
    selection.truncate(0);
    return selection;
}

/** Every row: the selection as it is, or all `featureCount` rows when there is none. */
function selectAll(featureCount: number, selection?: RowSelection): RowSelection {
    return selection ?? RowSelection.all(featureCount);
}

/** Selects the rows that pass a normalized filter, or narrows `selection` to them. */
function executeFilter(layer: ColumnarLayer, normalized: NormalizedFilter, selection: RowSelection | undefined, rows: StyleRows): RowSelection {
    switch (normalized.operator) {
        case 'all':
            return executeAll(layer, normalized.children, selection, rows);
        case 'any':
        case 'none':
            return executeAnyOrNone(layer, normalized, selection, rows);
        case 'style': {
            const styleFilter = normalized.filter;
            return keepRows(layer.featureCount, selection, row => rows.matches(styleFilter, row));
        }
        case 'constant':
            return normalized.value ? selectAll(layer.featureCount, selection) : selectNone(selection);
        default:
            return executeLeaf(layer, normalized, selection);
    }
}

/** The children of a compound filter, those evaluated row by row last so that they visit the fewest rows. */
function styleLast(children: NormalizedFilter[]): NormalizedFilter[] {
    return [...children.filter(child => child.operator !== 'style'), ...children.filter(child => child.operator === 'style')];
}

/** Narrows the selection with each child of an `all` in turn, so that each child only tests the rows the others kept. */
function executeAll(layer: ColumnarLayer, children: NormalizedFilter[], selection: RowSelection | undefined, rows: StyleRows): RowSelection {
    for (const child of styleLast(children)) {
        selection = executeFilter(layer, child, selection, rows);
        if (selection.length === 0) return selection;
    }
    return selection ?? selectAll(layer.featureCount);
}

/**
 * Selects the rows of `selection`, or of every row, that pass a child of an `any`, or for `none` that pass no
 * child. Each child only tests the rows that no child before it kept, so a row is tested until one keeps it.
 */
function executeAnyOrNone(layer: ColumnarLayer, compound: NormalizedCompoundFilter, selection: RowSelection | undefined, rows: StyleRows): RowSelection {
    const candidates = (selection ?? RowSelection.all(layer.featureCount)).rows();
    let unmatched = candidates;
    for (const child of styleLast(compound.children)) {
        if (unmatched.length === 0) break;
        const matched = executeFilter(layer, child, RowSelection.of(unmatched.slice()), rows);
        unmatched = withoutSubsequence(unmatched, matched);
    }
    const kept = compound.operator === 'none' ? unmatched : withoutSubsequence(candidates, RowSelection.of(unmatched));
    return RowSelection.of(kept);
}

/**
 * The rows of `rows` that are not in `subsequence`. Every filter keeps the rows it is given in the order it reads
 * them, so what a filter keeps of `rows` is a subsequence of them, and one pass over both finds the others.
 */
function withoutSubsequence(rows: Uint32Array, subsequence: RowSelection): Uint32Array {
    const kept = new Uint32Array(rows.length - subsequence.length);
    let next = 0;
    let count = 0;
    for (const row of rows) {
        if (next < subsequence.length && subsequence.get(next) === row) next++;
        else kept[count++] = row;
    }
    return kept;
}

function testsGeometryType(leaf: NormalizedLeafFilter): leaf is NormalizedGeometryTypeLeaf {
    return leaf.target.kind === 'geometry-type';
}

/** Selects the rows that pass a leaf, or narrows `selection` to them. */
function executeLeaf(layer: ColumnarLayer, leaf: NormalizedLeafFilter, selection?: RowSelection): RowSelection {
    if (testsGeometryType(leaf)) return executeGeometryTypeFilter(layer, leaf.operator, leaf.values as string[], selection);
    return executePropertyFilter(layer, leaf.operator, leaf.target.name, leaf.values, selection);
}

/**
 * Selects the rows whose geometry type is, or for `!=` and `!in` is not, one of the named types, or narrows
 * `selection` to them. A multi-part geometry has the type of its parts.
 */
function executeGeometryTypeFilter(layer: ColumnarLayer, operator: MembershipOperator, geometryTypeNames: string[], selection?: RowSelection): RowSelection {
    const negated = operator === '!=' || operator === '!in';
    const matchesType = new Uint8Array(3);
    for (const name of geometryTypeNames) {
        const type = GEOMETRY_TYPES_BY_NAME[name];
        if (type !== undefined) matchesType[type] = 1;
    }
    const types = layer.geometry.types;
    return keepRows(layer.featureCount, selection, row => (matchesType[partGeometryType(types[row])] === 1) !== negated);
}

/** Selects the rows that pass a leaf of a property, or narrows `selection` to them; a missing column only passes negated leaves. */
function executePropertyFilter(layer: ColumnarLayer, operator: LeafOperator, columnName: string, values: unknown[], selection?: RowSelection): RowSelection {
    const column = layer.property(columnName);
    if (column) return executeColumnOperation(layer.featureCount, column, operator, values, selection);
    return operator === '!=' || operator === '!in' || operator === '!has' ? selectAll(layer.featureCount, selection) : selectNone(selection);
}

/** The type of the values of a column as `typeof` names it. */
function valueKind(column: ColumnarColumn): 'string' | 'number' | 'boolean' {
    return column.type === 'dictionary' ? 'string' : column.type;
}

/** Reads the value of a row that has one, as a filter compares it. */
function valueReader(column: Exclude<ColumnarColumn, DictionaryColumn>): (row: number) => string | number | boolean {
    const values = column.values;
    return column.type === 'boolean' ? row => values[row] === 1 : row => values[row];
}

/**
 * Keeps the rows of a dictionary column whose entry is, or with `negated` is not, one of `values`; rows without
 * a value are kept only when negated. The entries are compared once, then every row only reads its code.
 */
function selectDictionaryRows(featureCount: number, column: DictionaryColumn, selection: RowSelection | undefined, values: unknown[], negated: boolean): RowSelection {
    const {codes, dictionary} = column;
    const valueSet = new Set(values);
    const entryMatches = new Uint8Array(dictionary.length);
    let matchingEntries = 0;
    for (let entry = 0; entry < dictionary.length; entry++) {
        if (!valueSet.has(dictionary[entry])) continue;
        entryMatches[entry] = 1;
        matchingEntries++;
    }
    if (matchingEntries === 0) {
        return negated ? selectAll(featureCount, selection) : selectNone(selection);
    }
    return keepRows(featureCount, selection, row => isPresent(column, row) ? (entryMatches[codes[row]] === 1) !== negated : negated);
}

/** The test that the value of a row compares to `value` as an ordering operator says. */
function orderingTest(operator: OrderingOperator, value: string | number | boolean): (rowValue: string | number | boolean) => boolean {
    switch (operator) {
        case '<': return rowValue => rowValue < value;
        case '<=': return rowValue => rowValue <= value;
        case '>': return rowValue => rowValue > value;
        case '>=': return rowValue => rowValue >= value;
    }
}

/** Keeps the rows whose present value compares to `value` as `operator` says. */
function selectOrderedRows(featureCount: number, column: ColumnarColumn, selection: RowSelection | undefined, operator: OrderingOperator, value: string | number | boolean): RowSelection {
    const read = column.type === 'dictionary' ? (row: number) => column.dictionary[column.codes[row]] : valueReader(column);
    const passes = orderingTest(operator, value);
    return keepRows(featureCount, selection, row => isPresent(column, row) && passes(read(row)));
}

/**
 * Selects the rows of a column, or narrows a selection in place, with a comparison, membership or existence
 * test. Values are compared strictly, as vector tiles compare them, so a value of another type than the
 * column's equals none of its rows, and an ordering comparison with one rejects every row.
 */
function executeColumnOperation(featureCount: number, column: ColumnarColumn, operator: LeafOperator, filterValues: unknown[], selection?: RowSelection): RowSelection {
    const kind = valueKind(column);
    switch (operator) {
        case 'has':
            return keepRows(featureCount, selection, row => isPresent(column, row));
        case '!has':
            return keepRows(featureCount, selection, row => !isPresent(column, row));
        case '<':
        case '<=':
        case '>':
        case '>=':
            if (typeof filterValues[0] !== kind) return selectNone(selection);
            return selectOrderedRows(featureCount, column, selection, operator, filterValues[0] as string | number | boolean);
    }

    const negated = operator === '!=' || operator === '!in';
    const values = filterValues.filter(value => typeof value === kind);
    if (values.length === 0) {
        return negated ? selectAll(featureCount, selection) : selectNone(selection);
    }
    if (column.type === 'dictionary') {
        return selectDictionaryRows(featureCount, column, selection, values, negated);
    }
    const valueSet = new Set(values);
    const read = valueReader(column);
    return keepRows(featureCount, selection, row => isPresent(column, row) ? valueSet.has(read(row)) !== negated : negated);
}
