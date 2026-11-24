import {filterRows} from '../../columnar/row_filter.ts';
import {loadRowGeometry} from '../../columnar/row_geometry.ts';
import {rowProperties, propertyColumns} from '../../columnar/row_properties.ts';
import {RowView} from '../../columnar/row_view.ts';
import {sortSelectionByKey} from '../../columnar/row_selection.ts';
import {featureId, vectorTileFeatureType, type ColumnarColumn, type ColumnarLayer} from '../../columnar/columnar_layer.ts';
import {loadGeometry, MAX_LOADED_COORDINATE, MIN_LOADED_COORDINATE} from '../../load_geometry.ts';
import {EXTENT} from '../../extent.ts';
import {EvaluationParameters} from '../../../style/evaluation_parameters.ts';

import type Point from '@mapbox/point-geometry';
import type {VectorTileFeatureLike} from '@maplibre/vt-pbf';
import type {BucketFeature, PopulateParameters} from '../../bucket.ts';
import type {PossiblyEvaluatedPropertyValue} from '../../../style/properties.ts';
import type {StyleLayer} from '../../../style/style_layer.ts';
import type {CanonicalTileID} from '../../../tile/tile_id.ts';
import type {RowSelection} from '../../columnar/row_selection.ts';

/**
 * The integer factor by which {@link loadGeometry} scales every vertex of a layer without rounding or clamping
 * any of them, or undefined when it may round or clamp some vertex.
 */
function getExactScale(layer: ColumnarLayer): number | undefined {
    const scale = EXTENT / layer.extent;
    if (!Number.isInteger(scale)) return undefined;
    for (const coordinate of layer.geometry.vertices) {
        if (coordinate * scale < MIN_LOADED_COORDINATE || coordinate * scale > MAX_LOADED_COORDINATE) return undefined;
    }
    return scale;
}

/**
 * A row read as a vector tile feature: its id, type and properties, and its geometry, loaded on each read so
 * that the points die young unless a bucket keeps them. `geometry` is scaled to the tile extent, as buckets and
 * expressions read it, and `loadGeometry` is in the extent of the layer, as a vector tile feature loads it.
 *
 * The id is the one the tile gives the row, which filters and layout properties read, as they read that of a
 * vector tile feature; see {@link ColumnarFeatureRows.paintFeature} for the one paint properties read.
 */
class FeatureRow implements VectorTileFeatureLike, Pick<BucketFeature, 'geometry'> {
    constructor(
        readonly id: BucketFeature['id'],
        readonly type: BucketFeature['type'],
        readonly properties: BucketFeature['properties'],
        private readonly rows: ColumnarFeatureRows,
        readonly index: number,
    ) {}

    get extent(): number {
        return this.rows.layer.extent;
    }

    get geometry(): Point[][] {
        return this.rows.loadGeometry(this.index);
    }

    loadGeometry(): Point[][] {
        return loadRowGeometry(this.rows.layer, this.index);
    }
}

/**
 * The rows of a source layer for the buckets of a parse, as the list of features is for the buckets of a vector
 * tile: each bucket selects the rows its filter keeps and adds them. A row is read once for all the buckets,
 * which only read it.
 */
export class ColumnarFeatureRows {
    private readonly rows: FeatureRow[];
    /** The id the feature index gives each read row: under `promoteId` the value of the promoted property. */
    private readonly ids: Array<BucketFeature['id']>;
    private readonly view: RowView;
    private readonly featureIndex: PopulateParameters['featureIndex'];
    private columns?: readonly ColumnarColumn[];
    /** {@link getExactScale} of the layer once it is asked for, `null` when the layer has none. */
    private exactScale?: number | null;

    constructor(readonly layer: ColumnarLayer, readonly sourceLayerIndex: number, options: PopulateParameters) {
        this.rows = new Array(layer.featureCount);
        this.ids = new Array(layer.featureCount);
        this.view = new RowView(layer);
        this.featureIndex = options.featureIndex;
    }

    /**
     * Selects the rows that the filter of a style layer keeps, and reads them. The layers of a bucket share one
     * filter, so a bucket passes its first layer. The zoom is that of the bucket, which is the zoom its filter is
     * evaluated at.
     */
    select(styleLayer: StyleLayer, zoom: number, canonical: CanonicalTileID): RowSelection {
        const selection = filterRows(this.layer, styleLayer.filter, styleLayer.getGlobalState(), canonical, new EvaluationParameters(zoom));
        this.readRows(selection);
        return selection;
    }

    /**
     * Orders a selection by a data-driven sort key, as vector tile buckets order their features, and returns the
     * keys in that order. A sort key that is the same for every feature leaves the selection as it is.
     */
    sort(selection: RowSelection, sortKey: PossiblyEvaluatedPropertyValue<number> | undefined, canonical: CanonicalTileID, availableImages?: string[]): number[] | undefined {
        if (!sortKey || sortKey.isConstant()) return undefined;
        return sortSelectionByKey(selection, index => this.evaluate(sortKey, index, canonical, availableImages));
    }

    /** Reads the selected rows that are not read yet. */
    private readRows(selection: RowSelection): void {
        for (let i = 0; i < selection.length; i++) {
            const index = selection.get(i);
            if (this.rows[index]) continue;

            this.columns ??= propertyColumns(this.layer);
            const row = new FeatureRow(featureId(this.layer, index), vectorTileFeatureType(this.layer, index), rowProperties(this.columns, index), this, index);
            this.rows[index] = row;
            this.ids[index] = this.featureIndex.getId(row, this.layer.name);
        }
    }

    /** The geometry of a row scaled to the tile extent, as {@link loadGeometry} loads that of a vector tile feature. */
    loadGeometry(index: number): Point[][] {
        const scale = this.scale;
        return scale ? loadRowGeometry(this.layer, index, scale) : loadGeometry(this.view.at(index));
    }

    /**
     * The integer factor that carries every vertex of the layer to the tile extent without rounding or clamping
     * any, undefined when there is none.
     */
    get scale(): number | undefined {
        if (this.exactScale === undefined) this.exactScale = getExactScale(this.layer) ?? null;
        return this.exactScale ?? undefined;
    }

    /** Evaluates a data-driven layout value for a read row. */
    evaluate<T>(property: PossiblyEvaluatedPropertyValue<T>, index: number, canonical: CanonicalTileID, availableImages?: string[]): T {
        return property.evaluate(this.rows[index], {}, canonical, availableImages);
    }

    /** A row that {@link readRows} read, as a feature that expressions evaluate. */
    row(index: number): FeatureRow {
        return this.rows[index];
    }

    /** The id the feature index gives a read row, which a bucket gives the feature it adds for the row. */
    id(index: number): BucketFeature['id'] {
        return this.ids[index];
    }

    /**
     * A read row as paint properties evaluate it, with the id a bucket feature has, see {@link id}: the row itself
     * unless `promoteId` gives it another id.
     */
    paintFeature(index: number): FeatureRow {
        const row = this.rows[index];
        const id = this.ids[index];
        return id === row.id ? row : new FeatureRow(id, row.type, row.properties, this, index);
    }

    /** The bucket feature of a read row, as a vector tile bucket builds one for each feature it draws, with its sort key. */
    bucketFeature(index: number, sortKey?: number): BucketFeature {
        const {type, properties} = this.rows[index];
        return {id: this.ids[index], properties, type, sourceLayerIndex: this.sourceLayerIndex, index, geometry: this.loadGeometry(index), patterns: {}, dashes: {}, sortKey};
    }
}
