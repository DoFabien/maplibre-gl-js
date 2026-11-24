import {CircleLayoutArray} from '../array_types.g.ts';
import {members as layoutAttributes} from './circle_attributes.ts';
import {SegmentVector} from '../segment.ts';
import {ProgramConfigurationSet} from '../program_configuration.ts';
import {TriangleIndexArray} from '../index_array_type.ts';
import {loadGeometry} from '../load_geometry.ts';
import {toEvaluationFeature} from '../evaluation_feature.ts';
import {isOutsideTile} from '../extent_bounds.ts';
import {addRowCircles} from './columnar/circle_rows.ts';
import {register} from '../../util/web_worker_transfer.ts';
import {EvaluationParameters} from '../../style/evaluation_parameters.ts';

import type {CircleGranularity} from '../../render/subdivision_granularity_settings.ts';
import type {CanonicalTileID} from '../../tile/tile_id.ts';
import type {
    Bucket,
    BucketParameters,
    BucketFeature,
    BucketDependencyParameters,
    IndexedFeature,
    PopulateParameters
} from '../bucket.ts';
import type {CircleStyleLayer} from '../../style/style_layer/circle_style_layer.ts';
import type {HeatmapStyleLayer} from '../../style/style_layer/heatmap_style_layer.ts';
import type {Context} from '../../webgl/context.ts';
import type {IndexBuffer} from '../../webgl/index_buffer.ts';
import type {VertexBuffer} from '../../webgl/vertex_buffer.ts';
import type Point from '@mapbox/point-geometry';
import type {FeatureStates} from '../../source/source_state.ts';
import type {ImagePosition} from '../../render/image_atlas.ts';
import type {VectorTileLayerLike} from '@maplibre/vt-pbf';
import type {ColumnarFeatureRows} from './columnar/feature_rows.ts';

const VERTEX_MIN_VALUE = -32768; // -(2^15)

// Extrude is in range 0..7, which will be mapped to -1..1 in the shader.
function addCircleVertex(layoutVertexArray, x, y, extrudeX, extrudeY) {
    // We pack circle position and extrude into range 0..65535, but vertices are stored as *signed* 16-bit integers, so we need to offset the number by 2^15.
    layoutVertexArray.emplaceBack(
        VERTEX_MIN_VALUE + (x * 8) + extrudeX,
        VERTEX_MIN_VALUE + (y * 8) + extrudeY);
}

/**
 * @internal
 * Circles are represented by two triangles.
 *
 * Each corner has a pos that is the center of the circle and an extrusion
 * vector that is where it points.
 */
export class CircleBucket<Layer extends CircleStyleLayer | HeatmapStyleLayer> implements Bucket {
    index: number;
    zoom: number;
    overscaling: number;
    layerIds: string[];
    layers: Layer[];
    stateDependentLayers: Layer[];
    stateDependentLayerIds: string[];

    layoutVertexArray: CircleLayoutArray;
    layoutVertexBuffer: VertexBuffer;

    indexArray: TriangleIndexArray;
    indexBuffer: IndexBuffer;

    hasDependencies: boolean;
    programConfigurations: ProgramConfigurationSet<Layer>;
    segments: SegmentVector;
    uploaded: boolean;

    constructor(options: BucketParameters<Layer>) {
        this.zoom = options.zoom;
        this.overscaling = options.overscaling;
        this.layers = options.layers;
        this.layerIds = this.layers.map(layer => layer.id);
        this.index = options.index;
        this.hasDependencies = false;

        this.layoutVertexArray = new CircleLayoutArray();
        this.indexArray = new TriangleIndexArray();
        this.segments = new SegmentVector();
        this.programConfigurations = new ProgramConfigurationSet(options.layers, options.zoom);
        this.stateDependentLayerIds = this.layers.filter((l) => l.isStateDependent()).map((l) => l.id);
    }

    populate(features: IndexedFeature[], options: PopulateParameters, canonical: CanonicalTileID): void {
        const styleLayer = this.layers[0];
        const bucketFeatures: BucketFeature[] = [];
        let circleSortKey = null;
        let sortFeaturesByKey = false;

        // Heatmap circles are usually large (and map-pitch-aligned), tessellate them to allow curvature along the globe.
        let subdivide = styleLayer.type === 'heatmap';

        // Heatmap layers are handled in this bucket and have no evaluated properties, so we check our access
        if (styleLayer.type === 'circle') {
            const circleStyle = (styleLayer as CircleStyleLayer);
            circleSortKey = circleStyle.layout.get('circle-sort-key');
            sortFeaturesByKey = !circleSortKey.isConstant();

            // Circles that are "printed" onto the map surface should be tessellated to follow the globe's curvature.
            subdivide ||= circleStyle.paint.get('circle-pitch-alignment') === 'map';
        }

        const granularity = subdivide ? options.subdivisionGranularity.circle : 1;

        const globalProperties = new EvaluationParameters(this.zoom);
        const needGeometry = this.layers[0]._featureFilter.needGeometry;
        for (const {feature, id, index, sourceLayerIndex} of features) {
            const evaluationFeature = toEvaluationFeature(feature, needGeometry);

            if (!this.layers[0]._featureFilter.filter(globalProperties, evaluationFeature, canonical)) continue;

            const sortKey = sortFeaturesByKey ?
                circleSortKey.evaluate(evaluationFeature, {}, canonical) :
                undefined;

            const bucketFeature: BucketFeature = {
                id,
                properties: feature.properties,
                type: feature.type,
                sourceLayerIndex,
                index,
                geometry: needGeometry ? evaluationFeature.geometry : loadGeometry(feature),
                patterns: {},
                sortKey
            };

            bucketFeatures.push(bucketFeature);

        }

        if (sortFeaturesByKey) {
            bucketFeatures.sort((a, b) => a.sortKey - b.sortKey);
        }

        for (const bucketFeature of bucketFeatures) {
            const {geometry, index, sourceLayerIndex} = bucketFeature;
            const feature = features[index].feature;

            this.addFeature(bucketFeature, geometry, index, canonical, granularity);
            options.featureIndex.insert(feature, geometry, index, sourceLayerIndex, this.index);
        }
    }

    /**
     * @internal
     * Populates the bucket with the rows of a columnar layer that its filter selects, in the order of their sort
     * key, as {@link CircleBucket.populate} populates it with vector tile features. Where every vertex of the
     * layer scales to the tile extent as it is, see {@link ColumnarFeatureRows.scale}, the circles of a row are
     * placed from the vertex columns, and the row is indexed without loading its geometry.
     */
    populateRows(rows: ColumnarFeatureRows, options: PopulateParameters, canonical: CanonicalTileID): void {
        const styleLayer = this.layers[0];
        const circleStyle = styleLayer.type === 'circle' ? styleLayer as CircleStyleLayer : undefined;
        const subdivide = styleLayer.type === 'heatmap' || circleStyle?.paint.get('circle-pitch-alignment') === 'map';
        const granularity = subdivide ? options.subdivisionGranularity.circle : 1;
        const extrudes = circleExtrudes(granularity);
        const selection = rows.select(styleLayer, this.zoom, canonical);
        const sortKeys = rows.sort(selection, circleStyle?.layout.get('circle-sort-key'), canonical);
        const scale = rows.scale;

        for (let i = 0; i < selection.length; i++) {
            const index = selection.get(i);
            if (scale === undefined) {
                const bucketFeature = rows.bucketFeature(index, sortKeys?.[i]);
                this.addFeature(bucketFeature, bucketFeature.geometry, index, canonical, granularity);
                options.featureIndex.insert(rows.row(index), bucketFeature.geometry, index, rows.sourceLayerIndex, this.index);
                continue;
            }

            addRowCircles(this, rows.layer.geometry, index, scale, extrudes, sortKeys?.[i]);
            this.programConfigurations.populatePaintArrays(this.layoutVertexArray.length, rows.paintFeature(index), index, {imagePositions: {}, canonical});
            options.featureIndex.insertRow(rows.layer.geometry, index, scale, rows.sourceLayerIndex, this.index);
        }
    }

    update(states: FeatureStates, vtLayer: VectorTileLayerLike, imagePositions: {[_: string]: ImagePosition}): void {
        if (!this.stateDependentLayers.length) return;
        this.programConfigurations.updatePaintArrays(states, vtLayer, this.stateDependentLayers, {
            imagePositions
        });
    }

    addFeatures(_parameters: BucketDependencyParameters): void {}

    isEmpty(): boolean {
        return this.layoutVertexArray.length === 0;
    }

    uploadPending(): boolean {
        return !this.uploaded || this.programConfigurations.needsUpload;
    }

    upload(context: Context): void {
        if (!this.uploaded) {
            this.layoutVertexBuffer = context.createVertexBuffer(this.layoutVertexArray, layoutAttributes);
            this.indexBuffer = context.createIndexBuffer(this.indexArray);
        }
        this.programConfigurations.upload(context);
        this.uploaded = true;
    }

    destroy(): void {
        if (!this.layoutVertexBuffer) return;
        this.layoutVertexBuffer.destroy();
        this.indexBuffer.destroy();
        this.programConfigurations.destroy();
        this.segments.destroy();
    }

    addFeature(feature: BucketFeature, geometry: Point[][], index: number, canonical: CanonicalTileID, granularity: CircleGranularity = 1): void {
        const extrudes = circleExtrudes(granularity);
        for (const ring of geometry) {
            for (const point of ring) {
                if (isOutsideTile(point)) continue;
                this.addCircle(point.x, point.y, extrudes, feature.sortKey);
            }
        }

        this.programConfigurations.populatePaintArrays(this.layoutVertexArray.length, feature, index, {imagePositions: {}, canonical});
    }

    /**
     * Adds the quad of one circle centered on a position, cut into the squares that `extrudes` give its sides,
     * see {@link circleExtrudes}, in the segment of its sort key.
     */
    addCircle(vx: number, vy: number, extrudes: readonly number[], sortKey?: number): void {
        const verticesPerAxis = extrudes.length;
        const segment = this.segments.prepareSegment(verticesPerAxis * verticesPerAxis, this.layoutVertexArray, this.indexArray, sortKey);
        const index = segment.vertexLength;

        for (let y = 0; y < verticesPerAxis; y++) {
            for (let x = 0; x < verticesPerAxis; x++) {
                addCircleVertex(this.layoutVertexArray, vx, vy, extrudes[x], extrudes[y]);
            }
        }

        for (let y = 0; y < verticesPerAxis - 1; y++) {
            for (let x = 0; x < verticesPerAxis - 1; x++) {
                const lowerIndex = index + y * verticesPerAxis + x;
                const upperIndex = index + (y + 1) * verticesPerAxis + x;
                this.indexArray.emplaceBack(lowerIndex, upperIndex + 1, lowerIndex + 1);
                this.indexArray.emplaceBack(lowerIndex, upperIndex, upperIndex + 1);
            }
        }

        segment.vertexLength += verticesPerAxis * verticesPerAxis;
        segment.primitiveLength += (verticesPerAxis - 1) * (verticesPerAxis - 1) * 2;
    }
}

/**
 * The positions along each side of the quad of a circle at which it is cut into squares. Since we store the
 * circle's center in each vertex, we only have 3 bits for actual vertex position in each axis: the valid range
 * of positions is 0..7, which gives 4 possible granularity settings that are symmetrical.
 */
export function circleExtrudes(granularity: CircleGranularity): readonly number[] {
    switch (granularity) {
        case 1: return [0, 7];
        case 3: return [0, 2, 5, 7];
        case 5: return [0, 1, 3, 4, 6, 7];
        case 7: return [0, 1, 2, 3, 4, 5, 6, 7];
        default:
            throw new Error(`Invalid circle bucket granularity: ${granularity}; valid values are 1, 3, 5, 7.`);
    }
}

register('CircleBucket', CircleBucket, {omit: ['layers']});
