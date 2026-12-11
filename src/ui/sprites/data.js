// @ts-check
/**
 * Pixel-art sprite maps (spec §3.6). `.` = transparent. Each sprite carries
 * its own palette; colors are sprite data, not UI tokens.
 */

export const HERO = Object.freeze({
  name: 'hero',
  palette: { p: '#9b4dff', s: '#ffd9b0', w: '#ffffff', g: '#2ee86f', y: '#ffd34d', b: '#4a3a8a' },
  rows: [
    '....pppp....',
    '...pppppp...',
    '..pppppppp..',
    '..psswwssp..',
    '..pssssssp..',
    '...ssssss...',
    '..gggyygggg.',
    '.sgggggggggs',
    '.sggyyyyggs.',
    '..gggggggg..',
    '..gg....gg..',
    '..bb....bb..',
    '.bbb....bbb.',
  ],
})

export const NULL_POINTER_PHANTOM = Object.freeze({
  name: 'Null Pointer Phantom',
  label: 'Null Pointer Phantom  0x0000',
  palette: { k: '#3b1b6e', w: '#cdb8ff', e: '#39ff88' },
  rows: [
    '...kkkkkk...',
    '..kwwwwwwk..',
    '.kwwwwwwwwk.',
    '.kwweewweewk',
    '.kwweewweewk',
    '.kwwwwwwwwk.',
    '.kwwkkkkwwk.',
    '.kwwwwwwwwk.',
    '.kwwwwwwwwk.',
    '.kwkwwwwkwk.',
    '..k.kwwk.k..',
  ],
})

/** @typedef {{ name: string, label?: string, palette: Record<string,string>, rows: readonly string[] }} Sprite */
