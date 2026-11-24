import Point from '@mapbox/point-geometry';
import {clipGeometry} from '../symbol/clip_line.ts';
import {EXTENT} from '../data/extent.ts';
import {scaleCoordinate} from '../data/load_geometry.ts';
import {loadRowGeometry, vertexBounds} from '../data/columnar/row_geometry.ts';
import {columnRows, idRows} from '../data/columnar/row_subset.ts';
import {ColumnarGeometryType, multiPartGeometryType, partGeometryType, vectorTileFeatureType, type ColumnarColumn, type ColumnarGeometry, type ColumnarLayer} from '../data/columnar/columnar_layer.ts';

import type {CanonicalTileID} from '../tile/tile_id.ts';
import type {VectorTileFeatureLike, VectorTileLayerLike, VectorTileLike} from '@maplibre/vt-pbf';

class VectorTileFeatureOverzoomed implements VectorTileFeatureLike {
    pointsArray: Point[][];
    type: VectorTileFeatureLike['type'];
    properties: VectorTileFeatureLike['properties'];
    id: VectorTileFeatureLike['id'];
    extent: VectorTileFeatureLike['extent'];

    constructor(
        type: VectorTileFeatureLike['type'],
        geometry: Point[][],
        properties: VectorTileFeatureLike['properties'],
        id: VectorTileFeatureLike['id'],
        extent: VectorTileFeatureLike['extent']
    ) {
        this.type = type;
        this.properties = properties ? properties : {};
        this.extent = extent;
        this.pointsArray = geometry;
        this.id = id;
    }

    loadGeometry(): Point[][] {
        // Clone the geometry and ensure all points are Point instances
        return this.pointsArray.map(ring =>
            ring.map(point => new Point(point.x, point.y))
        );
    }
}

class VectorTileLayerOverzoomed implements VectorTileLayerLike {
    private _myFeatures: VectorTileFeatureOverzoomed[];
    name: string;
    extent: number;
    version: number = 2;
    length: number;

    constructor(features: VectorTileFeatureOverzoomed[], layerName: string, extent: number) {
        this._myFeatures = features;
        this.name = layerName;
        this.length = features.length;
        this.extent = extent;
    }

    feature(i: number): VectorTileFeatureLike {
        return this._myFeatures[i];
    }
}

export class VectorTileOverzoomed implements VectorTileLike {
    layers: Record<string, VectorTileLayerLike> = {};

    addLayer(layer: VectorTileLayerOverzoomed): void {
        this.layers[layer.name] = layer;
    }
}

/**
 * How the geometry of a tile at the source's max zoom is carried into a deeper target tile: scaled by `scale`,
 * moved by the offset of the target tile within it, in the extent of the source tile, so that all tiles share
 * the same coordinate system, then clipped to the target tile plus a buffer of at least 128 units, which is 16
 * pixels on a 512 pixel tile with the default extent of 4096. The buffer grows with the extent, so that tiles
 * with a larger extent keep this size on screen, otherwise the edges created by the clipping show up in line
 * layers. `min` and `max` bound the clipped region on both axes.
 */
type OverzoomTransform = {
    scale: number;
    offsetX: number;
    offsetY: number;
    min: number;
    max: number;
};

/** The {@link OverzoomTransform} that carries a layer of an extent from the max zoom tile into the target tile. */
function overzoomTransform(extent: number, maxZoomTileID: CanonicalTileID, targetTileID: CanonicalTileID): OverzoomTransform {
    const scale = Math.pow(2, targetTileID.z - maxZoomTileID.z);
    const buffer = Math.max(128, Math.round(128 * extent / 4096));
    return {
        scale,
        offsetX: (targetTileID.x - maxZoomTileID.x * scale) * extent,
        offsetY: (targetTileID.y - maxZoomTileID.y * scale) * extent,
        min: -buffer,
        max: extent + buffer,
    };
}

/** Carries a geometry into the target tile in place and clips it there, see {@link OverzoomTransform}. */
function transformAndClip(geometry: Point[][], type: VectorTileFeatureLike['type'], transform: OverzoomTransform): Point[][] {
    const {scale, offsetX, offsetY, min, max} = transform;
    for (const ring of geometry) {
        for (const point of ring) {
            point.x = point.x * scale - offsetX;
            point.y = point.y * scale - offsetY;
        }
    }
    return clipGeometry(geometry, type, min, min, max, max);
}

/**
 * Slices a source tile layer into an overzoomed tile layer for a target tile ID, see {@link OverzoomTransform}.
 * @param sourceLayer - the source tile layer to slice
 * @param maxZoomTileID - the maximum zoom tile ID
 * @param targetTileID - the target tile ID
 * @returns - the overzoomed tile layer
 */
export function sliceVectorTileLayer(sourceLayer: VectorTileLayerLike, maxZoomTileID: CanonicalTileID, targetTileID: CanonicalTileID): VectorTileLayerOverzoomed {
    const {extent} = sourceLayer;
    const transform = overzoomTransform(extent, maxZoomTileID, targetTileID);

    const featureWrappers: VectorTileFeatureOverzoomed[] = [];
    for (let index = 0; index < sourceLayer.length; index++) {
        const feature: VectorTileFeatureLike = sourceLayer.feature(index);
        const geometry = transformAndClip(feature.loadGeometry(), feature.type, transform);
        if (geometry.length === 0) continue;

        featureWrappers.push(new VectorTileFeatureOverzoomed(
            feature.type,
            geometry,
            feature.properties,
            feature.id,
            extent
        ));
    }
    return new VectorTileLayerOverzoomed(featureWrappers, sourceLayer.name, extent);
}

/** The bounds of the row that {@link mayReachTarget} is reading. */
const ROW_BOUNDS = new Float64Array(4);

/**
 * Whether some vertex of a row may lie within the clipped region of the target tile, judged on the bounds of its
 * vertices: a row whose bounds lie wholly outside is one {@link transformAndClip} leaves nothing of.
 */
function mayReachTarget(geometry: ColumnarGeometry, row: number, transform: OverzoomTransform): boolean {
    const {vertices, featureParts, partVertices} = geometry;
    const {scale, offsetX, offsetY, min, max} = transform;
    const bounds = vertexBounds(vertices, partVertices[featureParts[row]], partVertices[featureParts[row + 1]], ROW_BOUNDS);
    const minX = bounds[0] * scale - offsetX;
    const minY = bounds[1] * scale - offsetY;
    const maxX = bounds[2] * scale - offsetX;
    const maxY = bounds[3] * scale - offsetY;
    return maxX >= min && minX <= max && maxY >= min && minY <= max;
}

/**
 * The geometry of the rows a columnar slice keeps, built row by row: each clipped geometry in the common extent,
 * rounded and clamped as {@link loadGeometry} scales the geometry of a vector tile feature, the rings of polygons
 * without the vertex that closes them.
 */
class SlicedGeometry {
    private readonly types: number[] = [];
    private readonly vertices: number[] = [];
    private readonly featureParts: number[] = [0];
    private readonly partVertices: number[] = [0];

    constructor(private readonly scale: number) {}

    /**
     * Adds the clipped geometry of a row of the given type. A point or a line string clipped into several parts
     * becomes a multi point or a multi line string; a polygon keeps its type, since clipping cuts no ring in two.
     */
    add(type: number, geometry: Point[][]): void {
        const polygonal = type === ColumnarGeometryType.Polygon || type === ColumnarGeometryType.MultiPolygon;
        const severalParts = polygonal ? type : multiPartGeometryType(type);
        this.types.push(polygonal || geometry.length > 1 ? severalParts : partGeometryType(type));
        for (const part of geometry) {
            const closed = polygonal && part.length > 1 && part[0].equals(part[part.length - 1]);
            const end = closed ? part.length - 1 : part.length;
            for (let i = 0; i < end; i++) {
                this.vertices.push(scaleCoordinate(part[i].x, this.scale), scaleCoordinate(part[i].y, this.scale));
            }
            this.partVertices.push(this.vertices.length / 2);
        }
        this.featureParts.push(this.partVertices.length - 1);
    }

    /** The geometry of the rows added so far, as the columns of a layer. */
    build(): ColumnarGeometry {
        return {
            types: Uint8Array.from(this.types),
            vertices: Int32Array.from(this.vertices),
            featureParts: Uint32Array.from(this.featureParts),
            partVertices: Uint32Array.from(this.partVertices),
        };
    }
}

/**
 * Slices a columnar layer for an overzoomed target tile as {@link sliceVectorTileLayer} slices a vector tile
 * layer: the same rows, in the same order, clipped to the same geometry. Rows whose bounds lie wholly outside the
 * target tile are left out on the columns alone, without loading anything of them. The property columns of the
 * sliced layer hold the values of the rows it keeps and are made when they are first read. Its extent is the
 * common extent, which its vertices are scaled to as buckets would load them.
 */
export function sliceColumnarLayer(layer: ColumnarLayer, maxZoomTileID: CanonicalTileID, targetTileID: CanonicalTileID): ColumnarLayer {
    const transform = overzoomTransform(layer.extent, maxZoomTileID, targetTileID);
    const geometry = new SlicedGeometry(EXTENT / layer.extent);
    const rows: number[] = [];

    for (let row = 0; row < layer.featureCount; row++) {
        if (!mayReachTarget(layer.geometry, row, transform)) continue;
        const clipped = transformAndClip(loadRowGeometry(layer, row), vectorTileFeatureType(layer, row), transform);
        if (clipped.length === 0) continue;

        rows.push(row);
        geometry.add(layer.geometry.types[row], clipped);
    }

    const keptRows = Uint32Array.from(rows);
    const columns = new Map<string, ColumnarColumn | undefined>();
    return {
        name: layer.name,
        extent: EXTENT,
        featureCount: keptRows.length,
        geometry: geometry.build(),
        ids: layer.ids && idRows(layer.ids, keptRows),
        propertyNames: layer.propertyNames,
        property(name: string): ColumnarColumn | undefined {
            if (!columns.has(name)) {
                const column = layer.property(name);
                columns.set(name, column && columnRows(column, keptRows));
            }
            return columns.get(name);
        },
    };
}
