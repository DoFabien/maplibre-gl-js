import Point from '@mapbox/point-geometry';
import {ColumnarGeometryType, type ColumnarLayer} from './columnar_layer.ts';

/**
 * Loads the geometry of a feature as vector tile features load theirs, in tile extent units: each part a ring
 * of points, the rings of polygons closed.
 */
export function loadRowGeometry(layer: ColumnarLayer, featureIndex: number, scaleFactor = 1): Point[][] {
    const {types, vertices, featureParts, partVertices} = layer.geometry;
    const type = types[featureIndex];
    const close = type === ColumnarGeometryType.Polygon || type === ColumnarGeometryType.MultiPolygon;
    const geometry: Point[][] = [];

    for (let partIndex = featureParts[featureIndex]; partIndex < featureParts[featureIndex + 1]; partIndex++) {
        const start = partVertices[partIndex];
        const end = partVertices[partIndex + 1];
        const part = new Array<Point>(close && end > start ? end - start + 1 : end - start);
        for (let vertexIndex = start; vertexIndex < end; vertexIndex++) {
            part[vertexIndex - start] = new Point(vertices[vertexIndex * 2] * scaleFactor, vertices[vertexIndex * 2 + 1] * scaleFactor);
        }
        if (close && end > start) {
            part[part.length - 1] = new Point(part[0].x, part[0].y);
        }
        geometry.push(part);
    }
    return geometry;
}

/**
 * Writes to `bounds` the bounds of the vertices `start` to `end` of a layer, as the least x, the least y, the
 * greatest x and the greatest y, and returns it. Reading bounds into an array the caller keeps makes no object
 * for each row.
 */
export function vertexBounds(vertices: Int32Array, start: number, end: number, bounds: Float64Array): Float64Array {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (let vertex = start; vertex < end; vertex++) {
        const x = vertices[vertex * 2];
        const y = vertices[vertex * 2 + 1];
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
    }
    bounds[0] = minX;
    bounds[1] = minY;
    bounds[2] = maxX;
    bounds[3] = maxY;
    return bounds;
}
