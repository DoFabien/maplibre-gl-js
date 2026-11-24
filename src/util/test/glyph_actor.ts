import {readdirSync, readFileSync} from 'fs';
import path from 'path';
import {parseGlyphPbf} from '../../style/parse_glyph_pbf.ts';
import {LineAtlas} from '../../render/line_atlas.ts';
import {MessageType, type ActorMessage, type GetDashesParameters, type GetDashesResponse, type GetGlyphsParameters, type RequestResponseMessageMap} from '../actor_messages.ts';
import {isCluster} from '../graphemes.ts';

import type {GlyphMap, StyleGlyph} from '../../style/style_glyph.ts';
import type {IActor} from '../actor.ts';

const glyphsDirectory = path.join(__dirname, '../../../test/integration/assets/glyphs');
const fallbackFontStack = 'Open Sans Semibold,Arial Unicode MS Bold';

/** The glyphs of a font stack of the integration test assets by codepoint, those of another stack for one the assets do not have. */
function loadGlyphs(stack: string): Record<number, StyleGlyph> {
    const available = readdirSync(glyphsDirectory).includes(stack);
    const directory = path.join(glyphsDirectory, available ? stack : fallbackFontStack);
    const glyphs: Record<number, StyleGlyph> = {};
    for (const file of readdirSync(directory).filter(name => name.endsWith('.pbf'))) {
        for (const glyph of parseGlyphPbf(readFileSync(path.join(directory, file)))) glyphs[glyph.id] = glyph;
    }
    return glyphs;
}

/**
 * The glyph of each grapheme cluster a worker tile asks for, by font stack. A cluster of several codepoints has
 * none, since a glyph file serves codepoints. The glyphs of a stack are loaded once into `glyphsByStack`.
 */
function answerGlyphs({stacks}: GetGlyphsParameters, glyphsByStack: Record<string, Record<number, StyleGlyph>>): GlyphMap {
    const response: GlyphMap = {};
    for (const stack in stacks) {
        const glyphs = glyphsByStack[stack] ||= loadGlyphs(stack);
        response[stack] = {default: {}};
        for (const id of stacks[stack].default) response[stack].default[id] = isCluster(id) ? null : glyphs[id.codePointAt(0)];
    }
    return response;
}

/** The position in a line atlas of each dash a worker tile asks for. */
function answerDashes({dashes}: GetDashesParameters, lineAtlas: LineAtlas): GetDashesResponse {
    const response: GetDashesResponse = {};
    for (const key in dashes) response[key] = lineAtlas.getDash(dashes[key].dasharray, dashes[key].round);
    return response;
}

/**
 * An actor that stands in for the main thread of a worker tile: it answers the glyphs from those of the
 * integration test assets, a font stack they do not have from another one, and the dashes from a line atlas.
 * Any other request is answered with nothing, so images are missing.
 */
export function createGlyphActor(): IActor {
    const glyphsByStack: Record<string, Record<number, StyleGlyph>> = {};
    const lineAtlas = new LineAtlas(256, 512);

    function answer(message: ActorMessage<MessageType>): GlyphMap | GetDashesResponse | Record<string, never> {
        if (message.type === MessageType.getGlyphs) return answerGlyphs(message.data as GetGlyphsParameters, glyphsByStack);
        if (message.type === MessageType.getDashes) return answerDashes(message.data as GetDashesParameters, lineAtlas);
        return {};
    }

    return {
        sendAsync<T extends MessageType>(message: ActorMessage<T>): Promise<RequestResponseMessageMap[T][1]> {
            return Promise.resolve(answer(message) as RequestResponseMessageMap[T][1]);
        }
    };
}
