/**
 * How the part of a toolpath the tool has not cut yet is drawn, and why it can be seen on any colour.
 *
 * The path lies on the model, and the model's faces are lit up in a colour of their own when a feature is selected or an operation's
 * faces are shown. A thin line in one faint colour blends into such a fill: at the start of a playback the whole path is still to
 * come, and on a selected face none of it could be seen. So the line is two tones: a light core on a dark edge. Whatever is under it,
 * either the core stands out from its own edge, or the edge stands out from what is under it. `pathStandsOut` is that claim as a
 * number, and the test holds the style to it for every colour the viewer puts under a path.
 */

/** The cuts still to come: the core's colour, its opacity, and the dark edge under it (opacity, and px wider on each side). */
export const TO_COME = { colour: '#e2e8f0', opacity: 0.85, edgeColour: '#0f172a', edgeOpacity: 0.75, edgePx: 1, px: 1.5 } as const;

/** While a path is shown, a selected face's fill steps back to this opacity: the face is still found, and the path on it is read. */
export const SELECTION_OPACITY_UNDER_PATH = 0.5;

/** The least a line may stand out, as a contrast ratio: what WCAG 2 asks of a graphic that carries meaning (1.4.11). */
export const LEAST_CONTRAST = 3;

type Rgb = [number, number, number];

const rgbOf = (hex: string): Rgb => {
  const n = Number.parseInt(hex.replace('#', ''), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};

/** One see-through layer drawn over what is under it. */
export const over = (top: string | Rgb, opacity: number, under: string | Rgb): Rgb => {
  const a = typeof top === 'string' ? rgbOf(top) : top, b = typeof under === 'string' ? rgbOf(under) : under;
  return [0, 1, 2].map((i) => (a[i] ?? 0) * opacity + (b[i] ?? 0) * (1 - opacity)) as Rgb;
};

/** Relative luminance of a colour (WCAG 2). */
export function luminance(colour: string | Rgb): number {
  const [r, g, b] = (typeof colour === 'string' ? rgbOf(colour) : colour).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Contrast ratio of two colours (WCAG 2), 1 to 21. */
export function contrast(a: string | Rgb, b: string | Rgb): number {
  const la = luminance(a), lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/**
 * How far a two-tone line stands out when drawn over `under`: the better of its core against its own edge and its edge against what
 * is under it. A line is found when either is plain to see.
 */
export function pathStandsOut(style: { colour: string; opacity: number; edgeColour: string; edgeOpacity: number }, under: string | Rgb): number {
  const edge = over(style.edgeColour, style.edgeOpacity, under);
  const core = over(style.colour, style.opacity, edge);
  return Math.max(contrast(core, edge), contrast(edge, under));
}
