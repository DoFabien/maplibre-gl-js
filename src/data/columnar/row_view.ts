import {loadRowGeometry} from './row_geometry.ts';
import {columnValue, featureId, vectorTileFeatureType, type ColumnarLayer} from './columnar_layer.ts';

import type Point from '@mapbox/point-geometry';
import type {VectorTileFeatureLike} from '@maplibre/vt-pbf';

/** A row of a columnar layer read as a vector tile feature, moved from row to row rather than made anew for each. */
export class RowView implements VectorTileFeatureLike {
    readonly extent: number;
    readonly properties: Record<string, any>;
    private featureIndex = -1;
    private materializedGeometry?: Point[][];

    constructor(readonly layer: ColumnarLayer) {
        this.extent = layer.extent;
        this.properties = new Proxy({}, {
            get: (_target, property) => this.readProperty(property),
            has: (_target, property) => this.readProperty(property) !== undefined,
            ownKeys: () => this.layer.propertyNames.filter(name => this.readProperty(name) !== undefined),
            getOwnPropertyDescriptor: (_target, property) => {
                const value = this.readProperty(property);
                return value === undefined ? undefined : {value, enumerable: true, configurable: true};
            },
        });
    }

    /** Moves the view to a row. */
    at(featureIndex: number): this {
        if (this.featureIndex === featureIndex) return this;
        this.featureIndex = featureIndex;
        this.materializedGeometry = undefined;
        return this;
    }

    /** The row the view is set to. */
    get index(): number {
        return this.featureIndex;
    }

    get type(): VectorTileFeatureLike['type'] {
        return vectorTileFeatureType(this.layer, this.featureIndex);
    }

    get id(): VectorTileFeatureLike['id'] {
        return featureId(this.layer, this.featureIndex);
    }

    loadGeometry(): Point[][] {
        return loadRowGeometry(this.layer, this.featureIndex);
    }

    get geometry(): Point[][] {
        return this.materializedGeometry ||= this.loadGeometry();
    }

    private readProperty(property: string | symbol): unknown {
        if (typeof property !== 'string') return undefined;
        const column = this.layer.property(property);
        return column && columnValue(column, this.featureIndex);
    }
}
