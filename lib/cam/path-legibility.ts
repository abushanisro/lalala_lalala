export const TO_COME = {
  colour: '#e2e8f0',
  opacity: 0.85,
  edgeColour: '#0f172a',
  edgeOpacity: 0.75,
  edgePx: 1,
  px: 1.5,
} as const;

export const SELECTION_OPACITY_UNDER_PATH = 0.5;

export const LEAST_CONTRAST = 3;

type Rgb = [number, number, number];

const rgbOf = (hex: string): Rgb => {
  const n = Number.parseInt(hex.replace('#', ''), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};

export const over = (top: string | Rgb, opacity: number, under: string | Rgb): Rgb => {
  const a = typeof top === 'string' ? rgbOf(top) : top,
    b = typeof under === 'string' ? rgbOf(under) : under;
  return [0, 1, 2].map((i) => (a[i] ?? 0) * opacity + (b[i] ?? 0) * (1 - opacity)) as Rgb;
};

export function luminance(colour: string | Rgb): number {
  const [r, g, b] = (typeof colour === 'string' ? rgbOf(colour) : colour).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a: string | Rgb, b: string | Rgb): number {
  const la = luminance(a),
    lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

export function pathStandsOut(
  style: { colour: string; opacity: number; edgeColour: string; edgeOpacity: number },
  under: string | Rgb,
): number {
  const edge = over(style.edgeColour, style.edgeOpacity, under);
  const core = over(style.colour, style.opacity, edge);
  return Math.max(contrast(core, edge), contrast(edge, under));
}
