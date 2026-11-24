import {decodeMlt, type MltDecodeOptions} from './mlt/mlt_decoder.ts';
import {loadRowGeometry} from '../data/columnar/row_geometry.ts';
import {rowProperties, propertyColumns} from '../data/columnar/row_properties.ts';
import {featureId, vectorTileFeatureType, type ColumnarColumn, type ColumnarLayer} from '../data/columnar/columnar_layer.ts';

import type {VectorTileFeatureLike, VectorTileLayerLike, VectorTileLike} from '@maplibre/vt-pbf';
import type Point from '@mapbox/point-geometry';

/** A row of a columnar layer as a vector tile feature, for the public APIs that hand out feature objects. */
class MLTVectorTileFeature implements VectorTileFeatureLike {
    type: VectorTileFeatureLike['type'];
    extent: VectorTileFeatureLike['extent'];
    id: VectorTileFeatureLike['id'];
    private materializedProperties?: Record<string, any>;

    constructor(
        readonly layer: MLTVectorTileLayer,
        readonly featureIndex: number,
    ) {
        const columns = layer.columns;
        this.type = vectorTileFeatureType(columns, featureIndex);
        this.extent = columns.extent;
        this.id = featureId(columns, featureIndex);
    }

    get properties(): Record<string, any> {
        return this.materializedProperties ||= rowProperties(this.layer.getPropertyColumns(), this.featureIndex);
    }

    loadGeometry(): Point[][] {
        return loadRowGeometry(this.layer.columns, this.featureIndex);
    }
}

/** A columnar layer as a vector tile layer. Worker rendering reads {@link MLTVectorTileLayer.columns} directly. */
class MLTVectorTileLayer implements VectorTileLayerLike {
    readonly name: string;
    readonly version = 2;
    private propertyColumns?: readonly ColumnarColumn[];

    constructor(readonly columns: ColumnarLayer) {
        this.name = columns.name;
    }

    get extent(): number {
        return this.columns.extent;
    }

    get length(): number {
        return this.columns.featureCount;
    }

    feature(i: number): VectorTileFeatureLike {
        if (i < 0 || i >= this.length) throw new Error('feature index out of bounds');
        return new MLTVectorTileFeature(this, i);
    }

    getPropertyColumns(): readonly ColumnarColumn[] {
        return this.propertyColumns ||= propertyColumns(this.columns);
    }
}

/** The columns of a layer of an MLT tile, undefined for a layer of any other tile. */
export function getColumnarLayer(layer: VectorTileLayerLike): ColumnarLayer | undefined {
    return layer instanceof MLTVectorTileLayer ? layer.columns : undefined;
}

/**
 * An MLT tile as a vector tile, decoded by the decoder of the current thread when its layers are first read. Until
 * then it holds only its bytes.
 */
export class MLTVectorTile implements VectorTileLike {
    private decodedLayers?: Record<string, VectorTileLayerLike>;

    constructor(private readonly buffer: ArrayBuffer, private readonly options?: MltDecodeOptions) {}

    get layers(): Record<string, VectorTileLayerLike> {
        return this.decodedLayers ??= this.decodeLayers();
    }

    private decodeLayers(): Record<string, VectorTileLayerLike> {
        const layers: Record<string, VectorTileLayerLike> = {};
        for (const layer of decodeMlt(new Uint8Array(this.buffer), this.options)) {
            layers[layer.name] = new MLTVectorTileLayer(layer);
        }
        return layers;
    }

    /**
     * An MLT tile decoded at once rather than when its layers are first read, so that bytes the decoder cannot
     * read fail where the tile is loaded.
     */
    static decoded(buffer: ArrayBuffer, options?: MltDecodeOptions): MLTVectorTile {
        const tile = new MLTVectorTile(buffer, options);
        tile.decodedLayers = tile.decodeLayers();
        return tile;
    }

    /**
     * The tile to parse for a style: this tile when its layers are at hand as columns already, see
     * {@link MLTVectorTile.withColumns}, and otherwise the same tile decoded with only what `options` lists. A
     * decoded tile holds the layers and the properties it was decoded for and no other, so a tile is decoded again
     * for each style it is parsed for.
     */
    decodedFor(options: () => MltDecodeOptions): MLTVectorTile {
        return this.decodedLayers ? this : new MLTVectorTile(this.buffer, options());
    }

    /**
     * An MLT tile whose layers are at hand as columns already, as those of a tile sliced on its columns, together
     * with the bytes they are encoded to. The tile reads the given columns and decodes nothing; the bytes are what
     * {@link undecoded} keeps.
     */
    static withColumns(buffer: ArrayBuffer, layers: readonly ColumnarLayer[]): MLTVectorTile {
        const tile = new MLTVectorTile(buffer);
        tile.decodedLayers = {};
        for (const layer of layers) tile.decodedLayers[layer.name] = new MLTVectorTileLayer(layer);
        return tile;
    }

    /** The same tile with nothing decoded, which holds only its bytes until its layers are read. */
    undecoded(): MLTVectorTile {
        return new MLTVectorTile(this.buffer, this.options);
    }
}
