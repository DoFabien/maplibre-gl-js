import {expression as styleExpression, featureFilter, type FeatureFilter, type FilterSpecification} from '@maplibre/maplibre-gl-style-spec';

/** The operators that compare a value with another by their order. */
export type OrderingOperator = '<' | '<=' | '>' | '>=';

/** The operators that test whether a value is, or is not, one of some values. */
export type MembershipOperator = '==' | '!=' | 'in' | '!in';

/** The operators of a leaf: comparisons, membership tests, and the tests that a property exists. */
export type LeafOperator = OrderingOperator | MembershipOperator | 'has' | '!has';

const ORDERING_OPERATORS = new Set<string>(['>=', '<=', '>', '<']);
const COMPARISON_OPERATORS = new Set<string>(['==', '!=', ...ORDERING_OPERATORS]);

/** What a leaf tests of a feature: one of its properties, or the type of its geometry. */
type FilterTarget =
    | { kind: 'property'; name: string }
    | { kind: 'geometry-type' };

/** A normalized leaf filter that compares a property against one or more values, or tests that it exists. */
export type NormalizedPropertyLeaf = {
    operator: LeafOperator;
    target: { kind: 'property'; name: string };
    values: unknown[];
};

/** A normalized leaf filter that tests the type of the geometry for being, or not being, one of some types. */
export type NormalizedGeometryTypeLeaf = {
    operator: MembershipOperator;
    target: { kind: 'geometry-type' };
    values: unknown[];
};

/** A normalized leaf filter that compares a single target against one or more values. */
export type NormalizedLeafFilter = NormalizedPropertyLeaf | NormalizedGeometryTypeLeaf;

/** A normalized compound filter that combines child filters with a logical operator. */
export type NormalizedCompoundFilter = {
    operator: 'all' | 'any' | 'none';
    children: NormalizedFilter[];
};

/** A filter part that every row passes, or that no row passes. */
export type NormalizedConstantFilter = {
    operator: 'constant';
    value: boolean;
};

/** A filter part evaluated row by row by the style specification. */
export type NormalizedStyleFilter = {
    operator: 'style';
    filter: FeatureFilter;
};

/** A filter as the columns run it: a tree whose `operator` tells each part from the others. */
export type NormalizedFilter = NormalizedLeafFilter | NormalizedCompoundFilter | NormalizedConstantFilter | NormalizedStyleFilter;

/** The global state of the style, which `["global-state", name]` reads. */
type GlobalState = Record<string, unknown> | undefined;

/** Whether a value is one a filter writes as it is: `null`, a string, a number or a boolean. */
function isLiteralValue(value: unknown): boolean {
    return value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';
}

/** Whether every part of a filter was normalized. */
function allDefined<T>(items: Array<T | undefined>): items is T[] {
    return items.every(item => item !== undefined);
}

function constant(value: boolean): NormalizedConstantFilter {
    return {operator: 'constant', value};
}

function isMembershipOperator(operator: LeafOperator): operator is MembershipOperator {
    return operator === '==' || operator === '!=' || operator === 'in' || operator === '!in';
}

/**
 * A leaf that runs on the columns, or undefined for one that the style specification evaluates: a
 * comparison with null, which a missing value may equal, and any test of geometry types but membership.
 */
function leaf(operator: LeafOperator, target: FilterTarget | undefined, values: unknown[]): NormalizedLeafFilter | undefined {
    if (!target || values.includes(null)) return undefined;
    if (target.kind === 'property') return {operator, target, values};
    return isMembershipOperator(operator) ? {operator, target, values} : undefined;
}

/**
 * Normalizes a filter written in the legacy syntax, where a string names the target: `"$type"`, `"$id"` or a
 * property. A missing property reads as undefined, so it equals no value, `null` included, while every legacy
 * comparison still succeeds or fails without error. Filters of the id are left to the style specification.
 */
function normalizeLegacy(filter: unknown): NormalizedFilter | undefined {
    if (!Array.isArray(filter)) return undefined;
    const [op, key] = filter;
    if (filter.length <= 1) return constant(op !== 'any');

    if (op === 'all' || op === 'any' || op === 'none') {
        const children = filter.slice(1).map(normalizeLegacy);
        return allDefined(children) ? {operator: op, children} : undefined;
    }
    if (typeof key !== 'string') return undefined;
    if (op === 'has' || op === '!has') {
        return key === '$type' ? constant(op === 'has') : leaf(op, legacyTarget(key), []);
    }

    const isComparison = COMPARISON_OPERATORS.has(op);
    if (!isComparison && op !== 'in' && op !== '!in') return undefined;
    if (isComparison && filter.length !== 3) return undefined;
    const values = filter.slice(2);
    if (!values.every(isLiteralValue)) return undefined;

    const target = legacyTarget(key);
    if (target?.kind !== 'property' || ORDERING_OPERATORS.has(op) || !values.includes(null)) {
        return leaf(op, target, values);
    }
    if (op === '==' || op === '!=') return constant(op === '!=');
    return leaf(op, target, values.filter(value => value !== null));
}

/** The target a legacy filter names: the geometry type for `"$type"`, none for `"$id"`, and otherwise a property. */
function legacyTarget(key: string): FilterTarget | undefined {
    if (key === '$type') return {kind: 'geometry-type'};
    return key === '$id' ? undefined : {kind: 'property', name: key};
}

/** The target of an expression leaf: `["get", string]` or `["geometry-type"]`. */
function expressionTarget(arg: unknown): FilterTarget | undefined {
    if (!Array.isArray(arg)) return undefined;
    if (arg[0] === 'get') return arg.length === 2 && typeof arg[1] === 'string' ? {kind: 'property', name: arg[1]} : undefined;
    return arg.length === 1 && arg[0] === 'geometry-type' ? {kind: 'geometry-type'} : undefined;
}

/** What {@link resolveValue} returns for a value that only the style specification can evaluate. */
const UNRESOLVED = Symbol('mlt-filter-unresolved-value');

/** A primitive literal, or a `["global-state", string]` lookup of a primitive value, which the normalized filter keeps. */
function resolveValue(value: unknown, globalState: GlobalState): unknown {
    if (isLiteralValue(value)) return value;
    if (!Array.isArray(value) || value[0] !== 'global-state' || value.length !== 2 || typeof value[1] !== 'string') return UNRESOLVED;
    if (!globalState || !Object.hasOwn(globalState, value[1])) return UNRESOLVED;
    const resolved = globalState[value[1]];
    return isLiteralValue(resolved) ? resolved : UNRESOLVED;
}

/** The property named by a `has` key: a string or `["literal", string]`. */
function existenceKey(key: unknown): string | undefined {
    if (typeof key === 'string') return key;
    return Array.isArray(key) && key[0] === 'literal' && key.length === 2 && typeof key[1] === 'string' ? key[1] : undefined;
}

/**
 * Normalizes the part of an expression filter that runs on the columns: comparisons, membership and existence
 * tests of a property or the geometry type against literal or global-state values, boolean `match` and `case`
 * and their combinations. Returns undefined for anything else, which the style specification evaluates row by
 * row.
 *
 * An ordering comparison fails in the style specification when the value is missing or of another type, or is a
 * boolean, which rejects the whole row. The columns read that failure as `false`, which is only the same result
 * where `false` rejects the row too: `errorSafe` parts, the root and `all` children.
 */
function normalizeExpression(expr: unknown, globalState: GlobalState, errorSafe: boolean): NormalizedFilter | undefined {
    if (typeof expr === 'boolean') return constant(expr);
    if (!Array.isArray(expr)) return undefined;
    const op = expr[0];

    if (COMPARISON_OPERATORS.has(op)) {
        const value = resolveValue(expr[2], globalState);
        if (expr.length !== 3 || value === UNRESOLVED) return undefined;
        if (!errorSafe && ORDERING_OPERATORS.has(op)) return undefined;
        if (ORDERING_OPERATORS.has(op) && typeof value === 'boolean') return constant(false);
        return leaf(op, expressionTarget(expr[1]), [value]);
    }

    switch (op) {
        case 'all':
        case 'any': {
            const children = expr.slice(1).map(child => normalizeExpression(child, globalState, errorSafe && op === 'all'));
            return allDefined(children) ? {operator: op, children} : undefined;
        }
        case '!': {
            if (expr.length !== 2) return undefined;
            const child = normalizeExpression(expr[1], globalState, false);
            return child && {operator: 'none', children: [child]};
        }
        case 'in': {
            const haystack = expr[2];
            if (expr.length !== 3 || !Array.isArray(haystack) || haystack[0] !== 'literal' || haystack.length !== 2) return undefined;
            return Array.isArray(haystack[1]) && haystack[1].every(isLiteralValue) ? leaf('in', expressionTarget(expr[1]), haystack[1]) : undefined;
        }
        case 'has': {
            const key = existenceKey(expr[1]);
            return expr.length === 2 && key !== undefined ? leaf('has', {kind: 'property', name: key}, []) : undefined;
        }
        case 'match':
            return normalizeMatch(expr);
        case 'case':
            return normalizeCase(expr, globalState);
        case 'literal':
            return expr.length === 2 && typeof expr[1] === 'boolean' ? constant(expr[1]) : undefined;
        case 'global-state': {
            const value = resolveValue(expr, globalState);
            return typeof value === 'boolean' ? constant(value) : undefined;
        }
        default:
            return undefined;
    }
}

/**
 * Normalizes a boolean `["match", target, label1, output1, ..., fallback]` into an `in` leaf, or an `!in` leaf
 * of the labels that map to `false` when the fallback is `true`. Labels are unique primitives.
 */
function normalizeMatch(expr: unknown[]): NormalizedLeafFilter | undefined {
    const target = expressionTarget(expr[1]);
    const fallback = expr[expr.length - 1];
    if (!target || expr.length < 4 || expr.length % 2 !== 1 || typeof fallback !== 'boolean') return undefined;

    const labels = new Set<unknown>();
    const values: unknown[] = [];
    for (let i = 2; i < expr.length - 1; i += 2) {
        const output = expr[i + 1];
        const branchLabels = Array.isArray(expr[i]) ? expr[i] as unknown[] : [expr[i]];
        if (typeof output !== 'boolean' || branchLabels.length === 0) return undefined;
        for (const label of branchLabels) {
            if (!isLiteralValue(label) || labels.has(label)) return undefined;
            labels.add(label);
            if (output !== fallback) values.push(label);
        }
    }
    return leaf(fallback ? '!in' : 'in', target, values);
}

/** Normalizes a boolean `case` into an `any` of clauses, each true when its condition holds and no earlier one does. */
function normalizeCase(expr: unknown[], globalState: GlobalState): NormalizedFilter | undefined {
    const fallback = expr[expr.length - 1];
    if (expr.length < 4 || expr.length % 2 !== 0 || typeof fallback !== 'boolean') return undefined;

    const previousConditions: NormalizedFilter[] = [];
    const trueClauses: NormalizedFilter[] = [];
    for (let i = 1; i < expr.length - 1; i += 2) {
        const condition = normalizeExpression(expr[i], globalState, false);
        const output = expr[i + 1];
        if (!condition || typeof output !== 'boolean') return undefined;
        if (output) {
            const clauseChildren = [...previousConditions.map(negate), condition];
            trueClauses.push(clauseChildren.length === 1 ? condition : {operator: 'all', children: clauseChildren});
        }
        previousConditions.push(condition);
    }
    if (fallback) {
        trueClauses.push(previousConditions.length === 0 ? constant(true) : {operator: 'all', children: previousConditions.map(negate)});
    }

    if (trueClauses.length === 0) return constant(false);
    return trueClauses.length === 1 ? trueClauses[0] : {operator: 'any', children: trueClauses};
}

/** The filter that the rows a filter rejects pass. */
function negate(filter: NormalizedFilter): NormalizedCompoundFilter {
    return {operator: 'none', children: [filter]};
}

/** A filter part that the style specification evaluates row by row. */
function styleFilter(filter: unknown, globalState: GlobalState): NormalizedStyleFilter {
    return {operator: 'style', filter: featureFilter(filter as FilterSpecification, 'MLT filter', globalState)};
}

/**
 * Normalizes the children of an expression `all`, flattening nested `all`, each on the columns when possible.
 * Returns undefined when a style-evaluated child would not read as an expression on its own, such as
 * `["==", "kind", "primary"]`, whose meaning depends on the filter around it.
 */
function normalizeAllChildren(expr: unknown[], globalState: GlobalState, children: NormalizedFilter[]): NormalizedFilter[] | undefined {
    for (const child of expr.slice(1)) {
        if (Array.isArray(child) && child[0] === 'all') {
            if (!normalizeAllChildren(child, globalState, children)) return undefined;
            continue;
        }
        const normalized = normalizeExpression(child, globalState, true) ??
            (styleExpression.isExpressionFilter(child) ? styleFilter(child, globalState) : undefined);
        if (!normalized) return undefined;
        children.push(normalized);
    }
    return children;
}

/**
 * Normalizes a whole filter. The style specification reads a filter either in the legacy syntax or as an
 * expression, and so does this. Parts the columns cannot run are evaluated by the style specification, which
 * rejects a row when its evaluation fails. The same failure in a part evaluated on its own only makes that
 * part false, which is equivalent at the root and for the children of a top-level expression `all`: those
 * children are normalized separately, and anywhere else a style-evaluated part keeps its whole subtree.
 */
function normalizeFilterUncached(filter: FilterSpecification, globalState: GlobalState): NormalizedFilter {
    if (!styleExpression.isExpressionFilter(filter)) {
        return normalizeLegacy(filter) ?? styleFilter(filter, globalState);
    }
    const columnar = normalizeExpression(filter, globalState, true);
    if (columnar) return columnar;
    const children = Array.isArray(filter) && filter[0] === 'all' ? normalizeAllChildren(filter, globalState, []) : undefined;
    return children ? {operator: 'all', children} : styleFilter(filter, globalState);
}

/** The normalized filter of each filter object, with the global state values it was normalized for. */
const normalizedFilterCache = new WeakMap<object, {globalState: string; normalized: NormalizedFilter}>();

/**
 * Normalized filters are reused across tiles while the filter object and the global state values stay the same.
 * The global state object is updated in place, so its values are compared rather than its identity.
 */
export function normalizeFilter(filter: FilterSpecification, globalState: Record<string, unknown> | undefined): NormalizedFilter {
    if (typeof filter !== 'object' || filter === null) {
        return normalizeFilterUncached(filter, globalState);
    }
    const globalStateKey = JSON.stringify(globalState ?? null);
    const cached = normalizedFilterCache.get(filter);
    if (cached?.globalState === globalStateKey) {
        return cached.normalized;
    }
    const normalized = normalizeFilterUncached(filter, globalState);
    normalizedFilterCache.set(filter, {globalState: globalStateKey, normalized});
    return normalized;
}
