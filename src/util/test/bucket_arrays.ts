import {createHash} from 'crypto';
import {StructArray} from '../struct_array.ts';
import {SegmentVector} from '../../data/segment.ts';
import {ProgramConfigurationSet} from '../../data/program_configuration.ts';

import type {Bucket} from '../../data/bucket.ts';
import type {TypedStyleLayer} from '../../style/style_layer/typed_style_layer.ts';
import type {WorkerTileWithData} from '../../source/worker_source.ts';
import type {VectorTileLike} from '@maplibre/vt-pbf';

/** A digest of the elements of a struct array, which compares large arrays faster than their bytes. */
function digest(array: StructArray): string {
    return createHash('sha1').update(new Uint8Array(array.arrayBuffer, 0, array.length * array.bytesPerElement)).digest('hex');
}

/** Adds the paint array of each data-driven property of each layer to `arrays`, under names that start with `prefix`. */
function collectPaintArrays(configurations: ProgramConfigurationSet<TypedStyleLayer>, prefix: string, arrays: Record<string, unknown>): void {
    for (const [layerId, configuration] of Object.entries(configurations.programConfigurations)) {
        for (const [property, binder] of Object.entries(configuration.binders)) {
            if ('paintVertexArray' in binder && binder.paintVertexArray) arrays[`${prefix}${layerId}.${property}`] = digest(binder.paintVertexArray as StructArray);
        }
    }
}

/**
 * Adds the arrays, the segments and the paint arrays `holder` has to `arrays`, under names that start with
 * `prefix`. The collision boxes are left out: a symbol bucket holds those of all the buckets of its tile.
 */
function collect(holder: object, prefix: string, arrays: Record<string, unknown>): void {
    for (const [key, value] of Object.entries(holder)) {
        if (value instanceof StructArray && key !== 'collisionBoxArray') arrays[prefix + key] = digest(value);
        if (value instanceof SegmentVector) arrays[prefix + key] = value.get().map(({vertexOffset, primitiveOffset, vertexLength, primitiveLength, sortKey}) => ({vertexOffset, primitiveOffset, vertexLength, primitiveLength, sortKey}));
        if (value instanceof ProgramConfigurationSet) collectPaintArrays(value, prefix, arrays);
    }
}

/**
 * The vertex, index and paint arrays and the segments a bucket hands to the main thread, those of the text, the
 * icons and the collision boxes of a symbol bucket included.
 */
export function bucketArrays(bucket: Bucket): Record<string, unknown> {
    const arrays: Record<string, unknown> = {};
    collect(bucket, '', arrays);
    for (const part of ['text', 'icon', 'textCollisionBox', 'iconCollisionBox']) {
        const buffers: unknown = (bucket as unknown as Record<string, unknown>)[part];
        if (buffers && typeof buffers === 'object') collect(buffers, `${part}.`, arrays);
    }
    return arrays;
}

/**
 * What a parsed tile hands to the main thread: its buckets by the ids of their layers, each as its arrays, then
 * the features it indexes and its collision boxes. Source layers are read by name, from the layers of `data` that
 * the worker numbered: a tile numbers the layers it decodes, and an MLT tile decodes only those the style reads.
 */
export function tileArrays(result: WorkerTileWithData, data: VectorTileLike): Record<string, unknown> {
    const sourceLayerNames = Object.keys(data.layers).sort();
    const arrays: Record<string, unknown> = Object.fromEntries(result.buckets.map(bucket => [bucket.layerIds.join(','), bucketArrays(bucket)]));

    const indexed: string[] = [];
    const {featureIndexArray} = result.featureIndex;
    for (let i = 0; i < featureIndexArray.length; i++) {
        const {featureIndex, sourceLayerIndex, bucketIndex} = featureIndexArray.get(i);
        indexed.push(`${featureIndex} ${sourceLayerNames[sourceLayerIndex]} ${bucketIndex}`);
    }
    arrays['(indexed features)'] = indexed;

    const boxes: string[] = [];
    const {collisionBoxArray} = result;
    for (let i = 0; i < collisionBoxArray.length; i++) {
        const box = collisionBoxArray.get(i);
        boxes.push([box.anchorPointX, box.anchorPointY, box.x1, box.y1, box.x2, box.y2, box.featureIndex, sourceLayerNames[box.sourceLayerIndex], box.bucketIndex].join(' '));
    }
    arrays['(collision boxes)'] = boxes;
    return arrays;
}
