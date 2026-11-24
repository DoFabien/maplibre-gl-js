import {isOutsideTile} from '../../extent_bounds.ts';
import {ColumnarGeometryType, type ColumnarGeometry} from '../../columnar/columnar_layer.ts';

import type {CircleBucket} from '../circle_bucket.ts';
import type {CircleStyleLayer} from '../../../style/style_layer/circle_style_layer.ts';
import type {HeatmapStyleLayer} from '../../../style/style_layer/heatmap_style_layer.ts';

/** The position of the vertex that {@link addVertexCircle} is reading, kept so that no vertex makes an object. */
const position = {x: 0, y: 0};

/** Adds to a bucket the circle of a vertex scaled to the tile extent, unless the vertex lies outside the tile. */
function addVertexCircle(bucket: CircleBucket<CircleStyleLayer | HeatmapStyleLayer>, vertices: Int32Array, vertex: number, scale: number, extrudes: readonly number[], sortKey: number | undefined): void {
    position.x = vertices[vertex * 2] * scale;
    position.y = vertices[vertex * 2 + 1] * scale;
    if (!isOutsideTile(position)) bucket.addCircle(position.x, position.y, extrudes, sortKey);
}

/**
 * Adds to a bucket a circle at each vertex of a row within the tile, read from the vertex columns and scaled to
 * the tile extent by `scale`. A ring of a polygon also draws one at the vertex that closes it, a copy of its
 * first, as the points of the closed rings of a vector tile feature do.
 */
export function addRowCircles(bucket: CircleBucket<CircleStyleLayer | HeatmapStyleLayer>, geometry: ColumnarGeometry, row: number, scale: number, extrudes: readonly number[], sortKey: number | undefined): void {
    const {types, vertices, featureParts, partVertices} = geometry;
    const closed = types[row] === ColumnarGeometryType.Polygon || types[row] === ColumnarGeometryType.MultiPolygon;
    for (let part = featureParts[row]; part < featureParts[row + 1]; part++) {
        const start = partVertices[part];
        const end = partVertices[part + 1];
        for (let vertex = start; vertex < end; vertex++) addVertexCircle(bucket, vertices, vertex, scale, extrudes, sortKey);
        if (closed && end > start) addVertexCircle(bucket, vertices, start, scale, extrudes, sortKey);
    }
}
