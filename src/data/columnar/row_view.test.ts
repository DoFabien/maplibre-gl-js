import {describe, expect, test} from 'vitest';
import {createSyntheticPointLayer, signedMltFeatureId} from '../../util/test/mlt_synthetic.ts';
import {RowView} from './row_view.ts';

describe('RowView', () => {
    test('reuses one property view across feature indices', () => {
        const feature = new RowView(createSyntheticPointLayer());
        const properties = feature.at(0).properties;
        expect(properties.category).toBe('poi');
        expect(properties.radius).toBe(5);
        expect(Object.keys(properties).sort()).toEqual(['category', 'icon', 'label', 'radius', 'sort']);
        expect(feature.at(0)).toBe(feature);
        expect(feature.properties).toBe(properties);

        expect(feature.at(1).properties).toBe(properties);
        expect(properties.category).toBe('label');
        expect(properties.radius).toBe(8);
    });

    test('reads the type and the id of the row as a vector tile feature has them, with no id rather than its index for a row without one', () => {
        const feature = new RowView(createSyntheticPointLayer());

        expect(feature.at(1).type).toBe(1);
        expect(feature.id).toBeUndefined();
        expect(feature.at(2).id).toBe(Number(BigInt.asUintN(64, BigInt(signedMltFeatureId))));
    });
});
