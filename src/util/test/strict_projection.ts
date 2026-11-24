import type {ColumnarLayer} from '../../data/columnar/columnar_layer.ts';
import type {MltDecoder} from '../../source/mlt/mlt_decoder.ts';

/**
 * A decoder that decodes as `decode` does, and whose layers throw when a property that the tile has but that
 * the layer was not asked to keep is read. Such a read returns nothing, as if the feature had no value, so a
 * style that reads a property the projection left out draws the wrong thing in silence; here it fails the test.
 */
export function failOnPropertyNotKept(decode: MltDecoder): MltDecoder {
    return (tile, options = {}) => {
        const {layerNames, propertyNamesByLayer} = options;
        const layers = decode(tile, options);
        if (!propertyNamesByLayer) return layers;

        const namesInTile = new Map(decode(tile, {layerNames}).map(layer => [layer.name, new Set(layer.propertyNames)]));
        return layers.map(layer => {
            const kept = propertyNamesByLayer.get(layer.name);
            return kept ? failOnOtherProperties(layer, kept, namesInTile.get(layer.name)) : layer;
        });
    };
}

function failOnOtherProperties(layer: ColumnarLayer, kept: ReadonlySet<string>, inTile: ReadonlySet<string>): ColumnarLayer {
    function property(name: string) {
        if (!kept.has(name) && inTile.has(name)) {
            throw new Error(`Property "${name}" of layer "${layer.name}" is read, but the layer was not asked to keep it.`);
        }
        return layer.property(name);
    }
    return new Proxy(layer, {
        get: (target, key) => key === 'property' ? property : Reflect.get(target, key, target),
    });
}
