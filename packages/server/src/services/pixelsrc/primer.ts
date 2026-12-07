/**
 * Pixelsrc regions-format primer used by AI generation prompts.
 */
export const PIXELSRC_FORMAT_PRIMER = `# Pixelsrc Format Specification

Pixelsrc defines pixel art with named geometric regions. Output JSONL: one complete JSON object per line, with palettes before sprites that reference them.

## Palette Definition

A palette requires a name and a colors map. Use descriptive tokens; each region key must exist in its palette. Use "_" for transparent pixels.

{"type":"palette","name":"char_palette","colors":{"_":"transparent","outline":"#1a1a2e","skin":"#e6b89c","hair":"#4a3728","eyes":"#2d4a3e","clothing":"#3a5a8c"}}

## Sprite Definition

A sprite requires type "sprite", a unique name, size [width,height], a palette reference, and a regions object mapping color tokens to shapes.
Coordinates start at [0,0] in the top-left; x increases rightward and y downward. Keep shapes within the canvas. Unpainted pixels are transparent.

Supported basic shapes:
- rect: [x,y,width,height], a filled rectangle
- stroke: [x,y,width,height], a rectangle outline
- ellipse: [centerX,centerY,radiusX,radiusY]
- circle: [centerX,centerY,radius]
- polygon: [[x,y],...], at least three vertices
- points: [[x,y],...], individual pixels
- line: [[x,y],...], connected points

Use an explicit numeric z on overlapping regions; larger z paints on top. Do not rely on object key order. Reuse a token for multiple disconnected marks by using points or a union of shapes.

## Complete Portrait Example

{"type":"palette","name":"portrait_colors","colors":{"_":"transparent","outline":"#1a1a2e","skin":"#e6b89c","hair":"#4a3728","eyes":"#2d4a3e","clothing":"#3a5a8c"}}
{"type":"sprite","name":"portrait_hero","size":[12,16],"palette":"portrait_colors","regions":{"outline":{"rect":[2,1,8,11],"z":0},"skin":{"rect":[3,3,6,8],"z":1},"hair":{"rect":[2,1,8,3],"z":2},"eyes":{"points":[[4,6],[7,6]],"z":3},"clothing":{"rect":[1,12,10,4],"z":1}}}

## Complete Scene Example

{"type":"palette","name":"scene_colors","colors":{"sky":"#91b7d9","mountains":"#74849a","ground":"#324d3c","light":"#ffe3a1"}}
{"type":"sprite","name":"scene_valley","size":[64,48],"palette":"scene_colors","regions":{"sky":{"rect":[0,0,64,48],"z":0},"mountains":{"polygon":[[0,36],[24,12],[48,36]],"z":1},"ground":{"rect":[0,36,64,12],"z":2},"light":{"circle":[52,8,4],"z":1}}}

## Variants

For a color variation, reference the base sprite and override colors with palette:
{"type":"variant","name":"portrait_angry","base":"portrait_hero","palette":{"skin":"#ffb6a3"}}

## Output Requirements

1. Output ONLY valid JSONL, without comments, explanations, or markdown fences.
2. Define palettes before sprites; ensure every palette reference and region token exists.
3. Always include size and regions on each direct sprite.
4. Use descriptive names and a limited palette of 4-16 colors for small sprites.
5. Build scene depth with regions at explicit z levels in a single sprite.
`;

/**
 * Primer for generating character portraits in pixel art style.
 */
export const PORTRAIT_GENERATION_PRIMER = `${PIXELSRC_FORMAT_PRIMER}

## Portrait Specifications

Generate a character portrait following these guidelines:

- **Dimensions**: 12x16 pixels (portrait aspect ratio)
- **Subject**: Head and upper shoulders only
- **Style**: Front-facing or 3/4 view
- **Features**: Clear eyes, distinguishable hair/head features
- **Palette**: 6-10 colors including skin tones, hair, clothing accent

Portrait color conventions:
- "_" for transparent background
- "skin", "hair", "eyes", "clothing", "outline" for meaningful region tokens
`;

/**
 * Primer for generating scene backgrounds in pixel art style.
 */
export const SCENE_GENERATION_PRIMER = `${PIXELSRC_FORMAT_PRIMER}

## Scene Specifications

Generate a scene background following these guidelines:

- **Dimensions**: 128x96 pixels (landscape aspect ratio) or 64x48 for thumbnails
- **Layers**: Include foreground, midground, and background elements
- **Depth**: Use color value to create depth (darker = closer, lighter = farther)
- **Style**: Atmospheric with environmental details
- **Palette**: 12-24 colors for rich environments

Scene composition tips:
- Ground/floor at bottom 1/4
- Main subject in middle section
- Sky/ceiling in top 1/4
- Include at least one focal point
- Add atmospheric elements (particles, light rays, etc.)
`;

/**
 * Primer for generating color palettes.
 */
export const PALETTE_GENERATION_PRIMER = `${PIXELSRC_FORMAT_PRIMER}

## Palette Specifications

Generate a color palette following these guidelines:

- **Size**: 8-16 colors for versatility
- **Structure**: Include base colors plus highlights and shadows
- **Harmony**: Use complementary or analogous color schemes
- **Contrast**: Ensure sufficient contrast between adjacent colors

Standard palette structure:
- 1-2 background/transparent colors
- 2-3 skin tone variations (if character-focused)
- 2-3 primary accent colors
- 1-2 secondary accent colors
- 2-3 shadow/outline colors
- 1-2 highlight colors

Token naming conventions:
- "_" = transparent
- "outline", "shadow", "highlight" for value roles
- Descriptive color or material names such as "skin", "hair", "grass", "stone"
`;

/**
 * Get the primer for a specific generation type.
 */
export function getPrimer(type: 'portrait' | 'scene' | 'palette'): string {
  switch (type) {
    case 'portrait':
      return PORTRAIT_GENERATION_PRIMER;
    case 'scene':
      return SCENE_GENERATION_PRIMER;
    case 'palette':
      return PALETTE_GENERATION_PRIMER;
    default:
      return PIXELSRC_FORMAT_PRIMER;
  }
}
