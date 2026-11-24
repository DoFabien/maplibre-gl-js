import {PbfReader} from 'pbf';
import {VectorTile} from '@mapbox/vector-tile';
import {fromVectorTileJs, type VectorTileLike} from '@maplibre/vt-pbf';
import {type ExpiryData, getArrayBuffer} from '../util/ajax.ts';
import {WorkerTile} from './worker_tile.ts';
import {WorkerTileState} from './worker_tile_state.ts';
import {BoundedLRUCache} from '../tile/tile_cache.ts';
import {ensureError} from '../util/util.ts';
import {RequestPerformance} from '../util/request_performance.ts';
import {VectorTileOverzoomed, sliceColumnarLayer, sliceVectorTileLayer} from './vector_tile_overzoomed.ts';
import {encodeColumnarLayers} from './mlt/encode_columns.ts';
import {MLTVectorTile, getColumnarLayer} from './vector_tile_mlt.ts';
import {collectLayerPropertyDependencies} from '../data/columnar/property_dependencies.ts';

import type {MltDecodeOptions} from './mlt/mlt_decoder.ts';
import type {StyleLayer} from '../style/style_layer.ts';
import type {
    WorkerSource,
    WorkerTileParameters,
    TileParameters,
    WorkerTileResult
} from '../source/worker_source.ts';
import type {IActor} from '../util/actor.ts';
import type {StyleLayerIndex} from '../style/style_layer_index.ts';

export type LoadVectorTileResult = {
    vectorTile: VectorTileLike;
    rawData: ArrayBuffer;
};

/**
 * The {@link WorkerSource} implementation that supports {@link VectorTileSource}. This class is
 * used by vector tile sources to perform tile processing operations in a separate worker thread.
 */
export class VectorTileWorkerSource implements WorkerSource {
    actor: IActor;
    layerIndex: StyleLayerIndex;
    availableImages: string[];
    tileState: WorkerTileState;
    overzoomedTileResultCache: BoundedLRUCache<string, LoadVectorTileResult>;

    constructor(actor: IActor, layerIndex: StyleLayerIndex, availableImages: string[]) {
        this.actor = actor;
        this.layerIndex = layerIndex;
        this.availableImages = availableImages;
        this.tileState = new WorkerTileState();
        this.overzoomedTileResultCache = new BoundedLRUCache<string, LoadVectorTileResult>(1000);
    }

    /**
     * Loads a vector tile. An MLT tile is decoded with only the layers and properties the style reads, except the
     * tile an overzoomed tile is sliced from: the sliced tile is encoded as the raw data that answers queries,
     * which read every property.
     */
    loadVectorTile(params: WorkerTileParameters, rawData: ArrayBuffer): LoadVectorTileResult {
        try {
            const vectorTile = params.encoding !== 'mlt'
                ? new VectorTile(new PbfReader(rawData))
                : MLTVectorTile.decoded(rawData, params.overzoomParameters ? undefined : createMltDecodeOptions(params, this.layerIndex));

            return {vectorTile, rawData};
        } catch (ex) {
            const bytes = new Uint8Array(rawData);
            const isGzipped = bytes[0] === 0x1f && bytes[1] === 0x8b;
            let errorMessage = `Unable to parse the tile at ${params.request.url}, `;
            if (isGzipped) {
                errorMessage += 'please make sure the data is not gzipped and that you have configured the relevant header in the server';
            } else {
                errorMessage += `got error: ${ensureError(ex).message}`;
            }
            throw new Error(errorMessage);
        }
    }

    /**
     * Implements {@link WorkerSource.loadTile}.
     * An unchanged ETag skips parsing only when this worker holds a decoded copy of that version,
     * which is what a later `reloadTile` reparses; otherwise the response is parsed and stored like a new tile.
     */
    async loadTile(params: WorkerTileParameters): Promise<WorkerTileResult | null> {
        const {uid, overzoomParameters} = params;

        if (overzoomParameters) {
            params.request = overzoomParameters.overzoomRequest;
        }

        const timing = this._startRequestTiming(params);
        const workerTile = new WorkerTile(params);

        this.tileState.startLoading(uid, workerTile);
        const abortController = new AbortController();
        workerTile.abort = abortController;
        try {
            // Download the tile data from the network.
            const tileResponse = await getArrayBuffer(params.request, abortController);

            const loadedTile = this.tileState.getLoaded(uid);
            // Tile data hasn't changed (etag support) - return an unmodified result
            if (params.etag && params.etag === tileResponse.etag && loadedTile?.etag === tileResponse.etag) {
                this.tileState.finishLoading(uid);
                return this._getEtagUnmodifiedResult(tileResponse, timing);
            }

            const tileResult = this.loadVectorTile(params, tileResponse.data);
            this.tileState.finishLoading(uid);
            if (!tileResult) return null;

            let {vectorTile, rawData} = tileResult;
            if (overzoomParameters) {
                ({vectorTile, rawData} = this._getOverzoomTile(params, vectorTile));
            }

            const cacheControl = this._getExpiryData(tileResponse);
            const resourceTiming = this._finishRequestTiming(timing);

            workerTile.vectorTile = vectorTile;
            workerTile.etag = tileResponse.etag;
            this.tileState.markLoaded(uid, workerTile);
            const parsingState = {rawData, cacheControl, resourceTiming};
            this.tileState.setParsing(uid, parsingState);

            return await this._parseWorkerTile(workerTile, params);
        } catch (err) {
            this.tileState.finishLoading(uid);
            this.tileState.markLoaded(uid, workerTile);
            throw err;
        }
    }

    _getEtagUnmodifiedResult(response: ExpiryData, timing: RequestPerformance): WorkerTileResult {
        const cacheControl = this._getExpiryData(response);
        const resourceTiming = this._finishRequestTiming(timing);
        return {etagUnmodified: true as const, ...cacheControl, ...resourceTiming};
    }

    /**
     * Parses the vector tile the worker tile holds. An MLT tile that is not decoded is decoded for this parse, with
     * only the layers and the properties the style reads, and kept undecoded once parsed: a reload decodes it again
     * for the style it is reloaded for, so its decoded columns would only take memory.
     */
    async _parseWorkerTile(workerTile: WorkerTile, params: WorkerTileParameters): Promise<WorkerTileResult> {
        const parseState = this.tileState.getParsing(workerTile.uid);
        const mltTile = workerTile.vectorTile instanceof MLTVectorTile ? workerTile.vectorTile : undefined;
        const data = mltTile?.decodedFor(() => createMltDecodeOptions(params, this.layerIndex)) ?? workerTile.vectorTile;

        let result: WorkerTileResult;
        try {
            result = await workerTile.parse(data, this.layerIndex, this.availableImages, this.actor, params.subdivisionGranularity);
        } finally {
            if (mltTile) workerTile.vectorTile = workerTile.data = mltTile.undecoded();
        }

        // We need to pass rawTileData back to the main thread so that it can be stored in the Tile and FeatureIndex.
        // After the main thread has successfully received and stored rawTileData,
        // we no longer need to store it in the worker or transfer additional copies of it.
        if (parseState) {
            const {rawData, cacheControl, resourceTiming} = parseState;
            // _getOverzoomTile re-encodes an overzoomed MLT tile as MLT, and any other as MVT
            const encoding = params.overzoomParameters && params.encoding !== 'mlt' ? 'mvt' : params.encoding;
            // Return a copy of rawData to the main thread to avoid clearing the worker's buffer
            result = {rawTileData: rawData.slice(0), encoding, ...result, ...cacheControl, ...resourceTiming};
            this.tileState.removeParsing(workerTile.uid);
        } else if (workerTile.etag) {
            // Reload: return the stored etag since the main thread overwrites the tile's etag with every
            // result (#3309). cacheControl/expires are deliberately not re-sent: the main thread anchors
            // max-age to the time it receives them, and the tile's expiration already survives a reload.
            result = {...result, etag: workerTile.etag};
        }

        return result;
    }

    _getExpiryData({expires, cacheControl, etag}: ExpiryData): ExpiryData {
        const data: ExpiryData = {};
        if (expires) data.expires = expires;
        if (cacheControl) data.cacheControl = cacheControl;
        if (etag) data.etag = etag;
        return data;
    }

    _startRequestTiming(params: WorkerTileParameters): RequestPerformance | undefined {
        if (!params.request?.collectResourceTiming) return;
        return new RequestPerformance(params.request.url);
    }

    _finishRequestTiming(timing: RequestPerformance): {resourceTiming?: PerformanceResourceTiming[]} {
        const timingData = timing?.finish();
        if (!timingData) return {};

        // it's necessary to eval the result of getEntriesByName() here via parse/stringify
        // late evaluation in the main thread causes TypeError: illegal invocation
        return {resourceTiming: JSON.parse(JSON.stringify(timingData))};
    }

    /**
     * If we are seeking a tile deeper than the source's max available canonical tile, get the overzoomed tile.
     * An MLT tile is sliced on its columns, parsed on the sliced columns and encoded as MLT for the main thread;
     * any other tile is sliced feature by feature and encoded as MVT. The cache keeps the encoded bytes, which a
     * later load decodes again.
     * @param params - the worker tile parameters
     * @param maxZoomVectorTile - the original vector tile at the source's max available canonical zoom
     * @returns the overzoomed tile and its raw data
     */
    private _getOverzoomTile(params: WorkerTileParameters, maxZoomVectorTile: VectorTileLike): LoadVectorTileResult {
        const {tileID, overzoomParameters} = params;
        const {maxZoomTileID} = overzoomParameters;

        const cacheKey = `${maxZoomTileID.key}_${tileID.key}_${params.request?.url}`;
        const cachedOverzoomTile = this.overzoomedTileResultCache.get(cacheKey);

        if (cachedOverzoomTile) {
            return cachedOverzoomTile;
        }

        if (maxZoomVectorTile instanceof MLTVectorTile) {
            const layers = Object.values(maxZoomVectorTile.layers)
                .map(sourceLayer => sliceColumnarLayer(getColumnarLayer(sourceLayer), maxZoomTileID, tileID.canonical))
                .filter(layer => layer.featureCount > 0);
            const rawData = encodeColumnarLayers(layers);
            this.overzoomedTileResultCache.set(cacheKey, {vectorTile: new MLTVectorTile(rawData), rawData});
            return {vectorTile: MLTVectorTile.withColumns(rawData, layers), rawData};
        }

        const overzoomedVectorTile = new VectorTileOverzoomed();

        for (const sourceLayer of Object.values(maxZoomVectorTile.layers)) {
            const slicedTileLayer = sliceVectorTileLayer(sourceLayer, maxZoomTileID, tileID.canonical);
            if (slicedTileLayer.length > 0) {
                overzoomedVectorTile.addLayer(slicedTileLayer);
            }
        }
        const overzoomedVectorTileResult = {
            vectorTile: overzoomedVectorTile,
            rawData: fromVectorTileJs(overzoomedVectorTile).buffer as ArrayBuffer
        };
        this.overzoomedTileResultCache.set(cacheKey, overzoomedVectorTileResult);

        return overzoomedVectorTileResult;
    }

    /**
     * Implements {@link WorkerSource.reloadTile}.
     */
    async reloadTile(params: WorkerTileParameters): Promise<WorkerTileResult> {
        const uid = params.uid;
        const workerTile = this.tileState.getLoaded(uid);
        if (!workerTile) throw new Error('Should not be trying to reload a tile that was never loaded or has been removed');

        // If there was no vector tile data on the initial load, don't try to reparse the tile.
        if (!workerTile.vectorTile) {
            return;
        }

        workerTile.showCollisionBoxes = params.showCollisionBoxes;
        workerTile.tileID = workerTile.tileID.unwrapTo(params.tileID.wrap);
        return await this._parseWorkerTile(workerTile, params);
    }

    /**
     * Implements {@link WorkerSource.abortTile}.
     */
    async abortTile(params: TileParameters): Promise<void> {
        this.tileState.abort(params.uid);
    }

    /**
     * Implements {@link WorkerSource.removeTile}.
     */
    async removeTile(params: TileParameters): Promise<void> {
        this.tileState.removeLoaded(params.uid);
    }
}

/** The properties that give a cluster its id in a source that promotes a property to the id, in every layer of the source. */
const CLUSTER_ID_PROPERTIES = ['cluster', 'cluster_id'];

/**
 * The properties that the style layers of a source layer read in their filters, layouts and paints, or null when
 * one of them reads properties it does not name, see {@link collectLayerPropertyDependencies}.
 */
function readProperties(families: StyleLayer[][]): Set<string> | null {
    const properties = new Set<string>();
    for (const layer of families.flat()) {
        const layerProperties = collectLayerPropertyDependencies(layer);
        if (layerProperties === null) return null;
        for (const name of layerProperties) properties.add(name);
    }
    return properties;
}

/**
 * What a decoder has to decode of an MLT tile for the style layers of the source to draw it: the source layers
 * they read, and for each the properties they read, with those the id of a feature is read from under
 * `promoteId`. A source layer of which a style layer reads properties it does not name keeps all its properties.
 */
export function createMltDecodeOptions(params: WorkerTileParameters, layerIndex: StyleLayerIndex): MltDecodeOptions {
    const sourceLayerFamilies = layerIndex.familiesBySource[params.source] ?? {};
    const layerNames = Object.keys(sourceLayerFamilies);
    const propertyNamesByLayer = new Map<string, Set<string>>();

    for (const sourceLayerId of layerNames) {
        const properties = readProperties(sourceLayerFamilies[sourceLayerId]);
        if (properties === null) continue;

        const promoteId = typeof params.promoteId === 'string' ? params.promoteId : params.promoteId?.[sourceLayerId];
        if (typeof promoteId === 'string') properties.add(promoteId);
        if (params.promoteId) {
            for (const name of CLUSTER_ID_PROPERTIES) properties.add(name);
        }
        propertyNamesByLayer.set(sourceLayerId, properties);
    }

    return {layerNames, propertyNamesByLayer};
}
