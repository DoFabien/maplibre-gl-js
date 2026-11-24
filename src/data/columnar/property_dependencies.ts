import {expression as styleExpression} from '@maplibre/maplibre-gl-style-spec';
import {GEOJSONVT_CLIP_END, GEOJSONVT_CLIP_START} from '@maplibre/geojson-vt';

import type {StyleLayer} from '../../style/style_layer.ts';

/**
 * Adds to `names` the properties that a style value reads of a feature: an expression, a legacy function, or a
 * string with `{token}`s. Returns false when the value reads properties it does not name, through
 * `["properties"]` or a `["get"]` or `["has"]` of a computed name.
 *
 * Every item of an array is read, its first one too: an expression names its operator there, which holds no
 * token, but the `stops` of a function hold their first stop there.
 */
function collectReadProperties(value: unknown, names: Set<string>): boolean {
    if (typeof value === 'string') {
        for (const match of value.matchAll(/{([^{}]+)}/g)) names.add(match[1]);
        return true;
    }
    if (Array.isArray(value)) {
        const operator = value[0];
        if (operator === 'literal') return true;
        if (operator === 'properties') return false;
        if (operator === 'get' || operator === 'has') {
            if (value.length !== 2 || typeof value[1] !== 'string') return false;
            names.add(value[1]);
            return true;
        }
        return value.every(item => collectReadProperties(item, names));
    }
    if (value && typeof value === 'object') {
        const property = (value as {property?: unknown}).property;
        if (typeof property === 'string') names.add(property);
        else if (property !== undefined) return false;
        return Object.values(value).every(item => collectReadProperties(item, names));
    }
    return true;
}

/**
 * Adds to `names` the properties a layer filter reads, written in the legacy syntax, where a string names a
 * property, or as an expression. Returns false when it reads properties it does not name.
 */
function collectFilterProperties(filter: unknown, names: Set<string>): boolean {
    if (styleExpression.isExpressionFilter(filter)) return collectReadProperties(filter, names);
    if (!Array.isArray(filter)) return true;
    const [operator, key] = filter;
    if (operator === 'all' || operator === 'any' || operator === 'none') {
        return filter.slice(1).every(child => collectFilterProperties(child, names));
    }
    if (typeof key === 'string' && key !== '$type' && key !== '$id') names.add(key);
    return true;
}

/**
 * The properties a layer reads in its filter, layout and paint, or null when it reads properties it does not
 * name. A line layer reads the clip columns of the line, which place its gradient, dashes and patterns along it.
 */
export function collectLayerPropertyDependencies(layer: StyleLayer): Set<string> | null {
    const names = new Set<string>();
    const {layout, paint} = layer.serialize();
    if (!collectFilterProperties(layer.filter, names) || !collectReadProperties(layout ?? {}, names) || !collectReadProperties(paint ?? {}, names)) return null;
    if (layer.type === 'line') {
        names.add(GEOJSONVT_CLIP_START);
        names.add(GEOJSONVT_CLIP_END);
    }
    return names;
}
