import {describe, expect, test} from 'vitest';
import {createStyleLayer} from '../../style/create_style_layer.ts';
import {collectLayerPropertyDependencies} from './property_dependencies.ts';

import type {LayerSpecification} from '@maplibre/maplibre-gl-style-spec';

describe('collectLayerPropertyDependencies', () => {
    test('reads the tokens of every stop of a zoom function, the first one included', () => {
        const layer = createStyleLayer({
            id: 'labels', type: 'symbol', source: 'source', 'source-layer': 'place',
            layout: {
                'text-field': {stops: [[0, '{name}'], [10, '{name_en}']]},
                'icon-image': {stops: [[0, '{maki}-11']]},
            },
        } as LayerSpecification, {});

        expect([...collectLayerPropertyDependencies(layer)].sort()).toEqual(['maki', 'name', 'name_en']);
    });

    test('reads the clip columns of a line layer, which place its dashes along the line', () => {
        const layer = createStyleLayer({
            id: 'paths', type: 'line', source: 'source', 'source-layer': 'road',
            paint: {'line-dasharray': [2, 1]},
        }, {});

        expect([...collectLayerPropertyDependencies(layer)].sort()).toEqual(['geojsonvt_clip_end', 'geojsonvt_clip_start']);
    });
});
