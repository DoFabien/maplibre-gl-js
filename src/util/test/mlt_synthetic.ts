import Point from '@mapbox/point-geometry';
import {encodeTile, type EncodeOptions, type Layer} from '@maplibre/mlt';
import {getColumnarLayer, MLTVectorTile} from '../../source/vector_tile_mlt.ts';
import {ColumnarFeatureRows} from '../../data/bucket/columnar/feature_rows.ts';

import type {ColumnarLayer} from '../../data/columnar/columnar_layer.ts';
import type {Bucket, IndexedFeature, PopulateParameters} from '../../data/bucket.ts';
import type {CanonicalTileID} from '../../tile/tile_id.ts';
import type {VectorTileLayerLike, VectorTileLike} from '@maplibre/vt-pbf';

export const syntheticLineLayer = 'synthetic_lines';
export const syntheticPolygonLayer = 'synthetic_polygons';
export const syntheticPointLayer = 'synthetic_points';

/** A negative feature id: MLT stores ids unsigned, so an MLT tile reads it as the unsigned 64-bit number of the same bits. */
export const signedMltFeatureId = -1814668313;

export type SyntheticLineFeature = {
    id?: number | null;
    parts: Array<Array<[number, number]>>;
    properties: {
        kind: string;
        rank: number;
        sort: number;
        width: number;
        opacity: number;
        dash: number;
        pattern: string;
        geojsonvt_clip_start: number;
        geojsonvt_clip_end: number;
    };
};

export type SyntheticPolygonFeature = {
    id?: number | null;
    rings: Array<Array<[number, number]>>;
    properties: {
        kind: string;
        height: number;
        base: number;
        sort: number;
        opacity: number;
        pattern: string;
    };
};

export type SyntheticPointFeature = {
    id?: number | null;
    point: [number, number];
    properties: {
        category: string;
        radius: number;
        sort: number;
        label: string;
        icon: string;
    };
};

/** Four lines of two parts each, in an order their `sort` property changes; the second has no id and the third a negative one. */
export function syntheticLineFeatures(): SyntheticLineFeature[] {
    return [
        {
            id: 11,
            parts: [
                [[256, 512], [1280, 512], [2304, 512]],
                [[2560, 512], [3328, 512]]
            ],
            properties: {kind: 'primary', rank: 1, sort: 2, width: 6, opacity: 9, dash: 1, pattern: 'stripe', geojsonvt_clip_start: 0.1, geojsonvt_clip_end: 0.8}
        },
        {
            id: null,
            parts: [
                [[256, 1024], [1280, 1024], [2304, 1024]],
                [[2560, 1024], [3328, 1024]]
            ],
            properties: {kind: 'secondary', rank: 2, sort: 0, width: 3, opacity: 6, dash: 0, pattern: 'dot', geojsonvt_clip_start: 0.0, geojsonvt_clip_end: 1.0}
        },
        {
            id: signedMltFeatureId,
            parts: [
                [[256, 1536], [1280, 1536], [2304, 1536]],
                [[2560, 1536], [3328, 1536]]
            ],
            properties: {kind: 'primary', rank: 3, sort: 1, width: 8, opacity: 4, dash: 1, pattern: 'stripe', geojsonvt_clip_start: 0.25, geojsonvt_clip_end: 0.75}
        },
        {
            id: 14,
            parts: [
                [[256, 2048], [1280, 2048], [2304, 2048]],
                [[2560, 2048], [3328, 2048]]
            ],
            properties: {kind: 'service', rank: 4, sort: 3, width: 2, opacity: 2, dash: 0, pattern: 'dot', geojsonvt_clip_start: 0.15, geojsonvt_clip_end: 0.9}
        }
    ];
}

/** Four polygons with closed rings: the second has a hole and no id, the third a negative id, and the last reaches outside the tile. */
export function syntheticPolygonFeatures(): SyntheticPolygonFeature[] {
    return [
        {
            id: 21,
            rings: [[[256, 256], [1152, 256], [1152, 1152], [256, 1152], [256, 256]]],
            properties: {kind: 'land', height: 6, base: 0, sort: 2, opacity: 8, pattern: 'grid'}
        },
        {
            id: null,
            rings: [
                [[1408, 256], [2304, 256], [2304, 1152], [1408, 1152], [1408, 256]],
                [[1664, 512], [2048, 512], [2048, 896], [1664, 896], [1664, 512]]
            ],
            properties: {kind: 'park', height: 10, base: 2, sort: 0, opacity: 5, pattern: 'grid'}
        },
        {
            id: signedMltFeatureId,
            rings: [[[2560, 256], [3456, 256], [3456, 1152], [2560, 1152], [2560, 256]]],
            properties: {kind: 'land', height: 14, base: 3, sort: 1, opacity: 3, pattern: 'cross'}
        },
        {
            id: 24,
            rings: [[[-256, 2560], [4352, 2560], [4352, 4608], [-256, 4608], [-256, 2560]]],
            properties: {kind: 'outside', height: 4, base: 0, sort: 3, opacity: 2, pattern: 'cross'}
        }
    ];
}

/** Four points in an order their `sort` property changes; the second has no id and the third a negative one. */
export function syntheticPointFeatures(): SyntheticPointFeature[] {
    return [
        {id: 31, point: [512, 3072], properties: {category: 'poi', radius: 5, sort: 2, label: 'Alpha', icon: 'marker'}},
        {id: null, point: [1408, 3072], properties: {category: 'label', radius: 8, sort: 0, label: 'Beta', icon: 'marker'}},
        {id: signedMltFeatureId, point: [2304, 3072], properties: {category: 'poi', radius: 11, sort: 1, label: 'Gamma', icon: 'star'}},
        {id: 34, point: [3200, 3072], properties: {category: 'hidden', radius: 4, sort: 3, label: 'Delta', icon: 'star'}},
    ];
}

/** An MLT feature id: MLT stores unsigned ids, as which a negative vector tile id reads. */
function mltId(id: number | null | undefined): bigint | undefined {
    return id === null || id === undefined ? undefined : BigInt.asUintN(64, BigInt(id));
}

/** A ring of a polygon as MLT encodes it, without the closing vertex. */
function openRing(ring: Array<[number, number]>): Array<[number, number]> {
    const last = ring[ring.length - 1];
    return ring.length > 1 && ring[0][0] === last[0] && ring[0][1] === last[1] ? ring.slice(0, -1) : ring;
}

/** Encodes layers into the bytes of an MLT tile, as a source receives them. */
export function encodeMltBuffer(layers: Layer[], options?: EncodeOptions): ArrayBuffer {
    const bytes = encodeTile(layers, options);
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

/** Encodes layers into an MLT tile and reads it as sources do. */
export function encodeMltTile(layers: Layer[], options?: EncodeOptions): MLTVectorTile {
    return new MLTVectorTile(encodeMltBuffer(layers, options));
}

/** Encodes one layer into an MLT tile and returns the columns it decodes to. */
export function encodeMltLayer(layer: Layer, options?: EncodeOptions): ColumnarLayer {
    return getColumnarLayer(encodeMltTile([layer], options).layers[layer.name]);
}

function syntheticLineLayerOf(features: SyntheticLineFeature[], extent: number): Layer {
    return {
        name: syntheticLineLayer,
        extent,
        features: features.map(feature => ({
            id: mltId(feature.id),
            geometry: {type: 'MultiLineString', coordinates: feature.parts},
            properties: feature.properties,
        })),
    };
}

function syntheticPolygonLayerOf(features: SyntheticPolygonFeature[], extent: number): Layer {
    return {
        name: syntheticPolygonLayer,
        extent,
        features: features.map(feature => ({
            id: mltId(feature.id),
            geometry: {type: 'Polygon', coordinates: feature.rings.map(openRing)},
            properties: feature.properties,
        })),
    };
}

function syntheticPointLayerOf(features: SyntheticPointFeature[], extent: number): Layer {
    return {
        name: syntheticPointLayer,
        extent,
        features: features.map(feature => ({
            id: mltId(feature.id),
            geometry: {type: 'Point', coordinates: feature.point},
            properties: feature.properties,
        })),
    };
}

/** The columns of an MLT layer that holds the given lines. */
export function createSyntheticLineLayer(features: SyntheticLineFeature[] = syntheticLineFeatures(), extent = 4096): ColumnarLayer {
    return encodeMltLayer(syntheticLineLayerOf(features, extent));
}

/** The columns of an MLT layer that holds the given polygons. */
export function createSyntheticPolygonLayer(features: SyntheticPolygonFeature[] = syntheticPolygonFeatures(), extent = 4096): ColumnarLayer {
    return encodeMltLayer(syntheticPolygonLayerOf(features, extent));
}

/** The columns of an MLT layer that holds the given points. */
export function createSyntheticPointLayer(features: SyntheticPointFeature[] = syntheticPointFeatures(), extent = 4096): ColumnarLayer {
    return encodeMltLayer(syntheticPointLayerOf(features, extent));
}

/** An MLT tile with the synthetic lines, polygons and points, each in its layer. */
export function createSyntheticMltTile(): MLTVectorTile {
    return encodeMltTile([
        syntheticLineLayerOf(syntheticLineFeatures(), 4096),
        syntheticPolygonLayerOf(syntheticPolygonFeatures(), 4096),
        syntheticPointLayerOf(syntheticPointFeatures(), 4096),
    ]);
}

function createSyntheticVectorTileLayer(name: string, features: IndexedFeature[]): VectorTileLayerLike {
    return {
        version: 2,
        name,
        extent: 4096,
        length: features.length,
        feature: (index: number) => features[index].feature,
    };
}

/** A vector tile with the features {@link createSyntheticMltTile} holds, in the same layers. */
export function createSyntheticVectorTile(): VectorTileLike {
    return {
        layers: {
            [syntheticLineLayer]: createSyntheticVectorTileLayer(syntheticLineLayer, createSyntheticVectorTileLineFeatures()),
            [syntheticPolygonLayer]: createSyntheticVectorTileLayer(syntheticPolygonLayer, createSyntheticVectorTilePolygonFeatures()),
            [syntheticPointLayer]: createSyntheticVectorTileLayer(syntheticPointLayer, createSyntheticVectorTilePointFeatures()),
        }
    };
}

/** The given lines as the vector tile features a worker tile hands to the buckets of their layer. */
export function createSyntheticVectorTileLineFeatures(features: SyntheticLineFeature[] = syntheticLineFeatures(), extent = 4096): IndexedFeature[] {
    return features.map((feature, index) => ({
        feature: {
            id: feature.id ?? undefined,
            type: 2 as const,
            properties: feature.properties,
            extent,
            loadGeometry: () => feature.parts.map(part => part.map(([x, y]) => new Point(x, y)))
        },
        id: feature.id ?? undefined,
        index,
        sourceLayerIndex: 0
    }));
}

/** The given polygons as the vector tile features a worker tile hands to the buckets of their layer. */
export function createSyntheticVectorTilePolygonFeatures(features: SyntheticPolygonFeature[] = syntheticPolygonFeatures(), extent = 4096): IndexedFeature[] {
    return features.map((feature, index) => ({
        feature: {
            id: feature.id ?? undefined,
            type: 3 as const,
            properties: feature.properties,
            extent,
            loadGeometry: () => feature.rings.map(ring => ring.map(([x, y]) => new Point(x, y)))
        },
        id: feature.id ?? undefined,
        index,
        sourceLayerIndex: 0
    }));
}

/** The given points as the vector tile features a worker tile hands to the buckets of their layer. */
export function createSyntheticVectorTilePointFeatures(features: SyntheticPointFeature[] = syntheticPointFeatures(), extent = 4096): IndexedFeature[] {
    return features.map((feature, index) => ({
        feature: {
            id: feature.id ?? undefined,
            type: 1 as const,
            properties: feature.properties,
            extent,
            loadGeometry: () => [[new Point(feature.point[0], feature.point[1])]]
        },
        id: feature.id ?? undefined,
        index,
        sourceLayerIndex: 0
    }));
}

/** Populates a bucket with the rows of a layer, as a worker tile does for each bucket of a columnar source layer. */
export function populateBucketRows(bucket: Bucket, layer: ColumnarLayer, options: PopulateParameters, canonical: CanonicalTileID): void {
    bucket.populateRows(new ColumnarFeatureRows(layer, 0, options), options, canonical);
}
