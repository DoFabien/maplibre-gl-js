import {describe, beforeAll, afterAll, test, expect} from 'vitest';
import {globSync} from 'glob';
import st from 'st';
import http from 'node:http';
import path from 'node:path/posix';
import fs from 'node:fs';
import {ensureError} from '../../../src/util/util.ts';
import {deepEqual} from '../lib/json-diff.ts';
import {localizeURLs} from '../lib/localize-urls.ts';
import {isWrittenForMltTwins, queryTestHasMltTwins, readMltTwins, serveMltTwinTiles, twinGivesExpected, MLT_TWIN_NAME, RUNS_MLT_TWINS} from '../lib/mlt-twins.ts';
import {asGeoJsonFeature, geoJsonMltTwinSkipReason, readGeoJsonMltTwin, serveGeoJsonMltTiles, GEOJSON_MLT_TWIN_NAME} from '../lib/geojson-mlt-twins.ts';
import {launchPuppeteer, startCoverage, stopCoverageAndReport} from '../lib/puppeteer_config.ts';

import type {AddressInfo} from 'node:net';
import type {Server} from 'node:http';
import type {Page, Browser, WebWorker} from 'puppeteer';
import type * as MapLibreGL from '../../../dist/maplibre-gl';

let maplibregl: typeof MapLibreGL;

async function performQueryOnFixture(fixture)  {

    async function handleOperation(map: MapLibreGL.Map, operation) {
        const opName = operation[0];

        switch (opName) {
            case 'wait':
                while (!map.loaded()) {
                    await map.once('render');
                }
                break;
            case 'idle':
                while(map.isMoving()) {
                    await map.once('render');
                }
                break;
            default:
                map[opName](...operation.slice(1));
                break;
        }
    }

    async function applyOperations(map, operations) {
        // No operations specified, end immediately and invoke done.
        if (!operations || operations.length === 0) {
            return;
        }

        for (const operation of operations) {
            await handleOperation(map, operation);
        }
    }

    const style = fixture.style;
    const options = style.metadata.test;
    const skipLayerDelete = style.metadata.skipLayerDelete;

    document.getElementById('map').style.width = `${options.width}px`;
    document.getElementById('map').style.height = `${options.height}px`;

    const map =  new maplibregl.Map({
        container: 'map',
        style,
        interactive: false,
        attributionControl: false,
        pixelRatio: options.pixelRatio,
        canvasContextAttributes: {preserveDrawingBuffer: true, powerPreference: 'default'},
        fadeDuration: options.fadeDuration || 0,
        localIdeographFontFamily: options.localIdeographFontFamily || false,
        crossSourceCollisions: typeof options.crossSourceCollisions === 'undefined' ? true : options.crossSourceCollisions,
        ...(options.overscaleWithoutSlicing ? {zoomLevelsToOverscale: undefined} : {})
    });

    map.repaint = true;
    await map.once('load');
    console.log('load', map);
    // Run the operations on the map
    await applyOperations(map, options.operations);
    console.log('operation', map.queryRenderedFeatures);

    // Perform query operation and compare results from expected values
    const results = options.queryGeometry ?
        map.queryRenderedFeatures(options.queryGeometry, options.queryOptions || {}) :
        [];
    console.log('results', results);

    const actual = results.map((feature) => {
        const featureJson = JSON.parse(JSON.stringify(feature.toJSON()));
        if (!skipLayerDelete) delete featureJson.layer;
        return featureJson;
    });

    map.remove();

    return actual;
}

describe('query tests', () => {
    let browser: Browser;
    let server: Server;
    let page: Page;
    let workers: WebWorker[] = [];

    beforeAll(async () => {
        const assetsMount = st({path: 'test/integration/assets', cors: true, passthrough: true});
        const distMount = st({path: 'dist', url: '/dist', cors: true, passthrough: true});
        server = http.createServer((req, res) => {
            serveMltTwinTiles(req, res, () => serveGeoJsonMltTiles(req, res, () => distMount(req, res, () => {
                assetsMount(req, res, () => {
                    res.writeHead(404);
                    res.end('');
                });
            })));
        });
        browser = await launchPuppeteer();
        await new Promise<void>((resolve) => server.listen(resolve));
        const port = (server.address() as AddressInfo).port;
        page = await browser.newPage();
        workers = await startCoverage(page);
        await page.setViewport({width: 512, height: 512, deviceScaleFactor: 2});
        await page.goto(`http://localhost:${port}/test-page.html`, {waitUntil: 'load'});
        await page.waitForFunction(() => (window as any).maplibregl, {timeout: 10000});
    }, 60000);

    afterAll(async () => {
        await stopCoverageAndReport(page, workers, 'query');
        await browser.close();
        await new Promise(resolve => server.close(resolve));
    }, 60000);

    const allTestsRoot = path.join('test', 'integration', 'query', 'tests');
    let globPattern = path.join(allTestsRoot, '**/style.json');
    globPattern = globPattern.replace(/\\/g, '/');
    const testStyles = globSync(globPattern);

    /**
     * Runs the query of a test and tells whether its result is what the test expects. Given a twin, the test reads
     * its data as MLT tiles: its vector tiles encoded as MLT, or its GeoJSON sources cut into MLT
     * tiles. It is then compared with what the test expects of its own data, and never updates it.
     */
    async function queryGivesExpected(testCaseRoot: string, twin?: typeof MLT_TWIN_NAME | typeof GEOJSON_MLT_TWIN_NAME): Promise<boolean> {
        const port = (server.address() as AddressInfo).port;
        const fixture = await dirToJson(testCaseRoot, port, twin);
        const results: any[] = await page.evaluate(performQueryOnFixture, fixture);
        const actual = twin === GEOJSON_MLT_TWIN_NAME ? results.map(asGeoJsonFeature) : results;

        const isEqual = twin === MLT_TWIN_NAME ? twinGivesExpected(actual, fixture.expected, fixture.style) : deepEqual(actual, fixture.expected);
        // update expected.json if UPDATE=true is passed and the test fails
        if (process.env.UPDATE && !isEqual && !twin) {
            const expectedPath = path.join(testCaseRoot, 'expected.json');
            console.log('updating', expectedPath);
            fs.writeFileSync(expectedPath, JSON.stringify(actual, null, 2));
        }
        return isEqual;
    }

    for (const styleJson of testStyles) {
        const testCaseRoot = path.dirname(styleJson.replace(/\\/g, '/')); // glob is returning paths that dirname can't handle...
        const caseName = path.relative(allTestsRoot, testCaseRoot);
        if (!RUNS_MLT_TWINS && isWrittenForMltTwins(caseName)) continue;
        test(caseName, {retry: 3, timeout: 20000}, async () => {
            await expect(queryGivesExpected(testCaseRoot)).resolves.toBeTruthy();
        });

        if (!RUNS_MLT_TWINS) continue;
        const style = JSON.parse(fs.readFileSync(styleJson, 'utf8'));
        const twins: Array<typeof MLT_TWIN_NAME | typeof GEOJSON_MLT_TWIN_NAME> = queryTestHasMltTwins(caseName, style) ? [MLT_TWIN_NAME] : [];
        if (!geoJsonMltTwinSkipReason(style)) twins.push(GEOJSON_MLT_TWIN_NAME);
        for (const twin of twins) {
            test(`${twin}/${caseName}`, {retry: 3, timeout: 20000}, async () => {
                await expect(queryGivesExpected(testCaseRoot, twin)).resolves.toBeTruthy();
            });
        }
    }
});

/**
 * Analyzes the contents of the specified directory, and converts it to a JSON-serializable
 * object, suitable for sending to the browser
 * @param basePath - The root directory
 * @param twin - What the style reads as MLT tiles, when the test runs as an MLT twin: its vector tiles or its
 * GeoJSON sources
 */
async function dirToJson(dir: string, port: number, twin?: typeof MLT_TWIN_NAME | typeof GEOJSON_MLT_TWIN_NAME) {
    const files = await fs.promises.readdir(dir);

    // Extract the filedata into a flat dictionary
    const result = {} as {
        style?: any;
        expected?: any;
        actual?: any;
        [s:string]:unknown;
    };

    for (const file of files) {
        const fullname = path.join(dir, file);
        const pp = path.parse(file);
        try {
            if (pp.ext === '.json') {
                let json = JSON.parse(await fs.promises.readFile(fullname, {encoding: 'utf8'}));

                // Special case for style json which needs some preprocessing
                if (file === 'style.json') {
                    json = processStyle(dir, json, port, twin);
                }

                result[pp.name] = json;
            } else {
                console.warn(`Ignoring file with unexpected extension. ${pp.ext}`);
            }
        } catch (e) {
            console.warn(`Error parsing file: ${file} ${ensureError(e).message}`);
            throw e;
        }
    }
    return result;
}

function processStyle(testName:string, style: unknown, port:number, twin?: typeof MLT_TWIN_NAME | typeof GEOJSON_MLT_TWIN_NAME) {
    const clone = JSON.parse(JSON.stringify(style));
    localizeURLs(clone, port, 'test/integration');
    if (twin === GEOJSON_MLT_TWIN_NAME) readGeoJsonMltTwin(clone, `${GEOJSON_MLT_TWIN_NAME}/${testName}`, port);
    else if (twin) readMltTwins(clone);

    clone.metadata ||= {};

    clone.metadata.test = {
        testName,
        width: 512,
        height: 512,
        pixelRatio: 1,
        recycleMap: false,
        allowed: 0.00015,
        ...clone.metadata.test
    };

    return clone;
}
