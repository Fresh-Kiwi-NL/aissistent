import { useSyncExternalStore } from 'react';

/** How an organization wants the app to look. An empty colour is the one of the app itself. */
export type MascotKind = 'kiwi' | 'cat' | 'robot' | 'drop' | 'letter' | 'picture';
export type Look = { assistantName: string; color: string; second: string; mascot: MascotKind; /** Changes with the picture. */ picture: string };
/** What the sign-in screen knows about an organization too. */
export type Branding = { id: string; name: string; look: Look };
const PLAIN: Branding = { id: '', name: '', look: { assistantName: '', color: '', second: '', mascot: 'kiwi', picture: '' } };

// ---- Colours. OKLCH, because there the same lightness looks equally light in every colour.

type Lch = [light: number, chroma: number, hue: number];
const linear = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const curved = (v: number) => (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);
const parts = (hex: string) => [1, 3, 5].map((i) => linear(parseInt(hex.slice(i, i + 2), 16) / 255));
export function toLch(hex: string): Lch {
  const [r, g, b] = parts(hex);
  const [l, m, s] = [0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b, 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b, 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b].map(Math.cbrt);
  const [a, c] = [1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, Math.hypot(a, c), Math.atan2(c, a)];
}
/** The nearest colour that a screen can show: with less colour when it has to. */
export function toHex([light, chroma, hue]: Lch): string {
  for (let c = chroma; ; c = Math.max(0, c - 0.004)) {
    const [a, b] = [c * Math.cos(hue), c * Math.sin(hue)];
    const [l, m, s] = [light + 0.3963377774 * a + 0.2158037573 * b, light - 0.1055613458 * a - 0.0638541728 * b, light - 0.0894841775 * a - 1.291485548 * b].map((x) => x ** 3);
    const rgb = [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
    if (c === 0 || rgb.every((v) => v > -0.0005 && v < 1.0005)) return `#${rgb.map((v) => Math.round(curved(Math.min(1, Math.max(0, v))) * 255).toString(16).padStart(2, '0')).join('')}`;
  }
}
const luminance = (hex: string) => { const [r, g, b] = parts(hex); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
export const contrast = (a: string, b: string) => { const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
/** Black or white, whichever reads best on it. */
const inkOn = (hex: string) => (contrast('#ffffff', hex) >= contrast('#101512', hex) ? '#ffffff' : '#101512');
const OCHRE = 1.3;
/** The colour itself when it can be read on this ground, and otherwise a darker or lighter one of the same kind. */
function readable(hex: string, grounds: string[], step: number, enough = 4.6) {
  const [start, chroma, hue] = toLch(hex);
  let light = start, found = hex;
  // Yellow that only gets darker turns to olive. On the way down it goes to ochre, like the dark yellows in print.
  const turn = step < 0 && hue > OCHRE && hue < 2.1 ? hue - OCHRE : 0;
  while (grounds.some((g) => contrast(found, g) < enough) && (step < 0 ? light > 0 : light < 1)) { light += step; found = toHex([light, chroma, hue - turn * Math.min(1, (start - light) / 0.25)]); }
  return found;
}

/** The greys of the app, by day and by night. In another look they keep their lightness and take a little of its colour. */
const GROUNDS = {
  bg: ['#f6f6ef', '#0e1310'], surface: ['#fffffc', '#1e2923'], sunken: ['#e9ecdf', '#2b372f'], ink: ['#17211c', '#e5ebe6'], muted: ['#56645c', '#9aa89f'],
  line: ['#ccd2c1', '#37453d'], press: ['#bcc4b3', '#4a594f'], edge: ['#87938a', '#67766c'], 'sheet-bg': ['#f6f6ef', '#18211c'], 'sheet-surface': ['#fffffc', '#232f29'],
} as const;
/** Every colour of the app that follows from the ones an organization chose, by day and by night. */
export function palette(color: string, second = ''): Record<string, [day: string, night: string]> {
  const [, chroma, hue] = toLch(color);
  const [soft, softHue] = second ? toLch(second).slice(1) : [chroma, hue];
  const tint = Math.min(1, chroma / 0.06); // a grey stays grey
  const grounds = Object.fromEntries(Object.entries(GROUNDS).map(([name, pair]) => [name, pair.map((hex) => { const [l, c] = toLch(hex); return toHex([l, Math.min(c, 0.014) * tint, hue]); })])) as Record<keyof typeof GROUNDS, [string, string]>;
  const part = (light: number, most: number): string => toHex([light, Math.min(soft, most), softHue]);
  const day = readable(color, [grounds.bg[0], grounds.surface[0], grounds.sunken[0]], -0.01);
  // Black or dark grey turns around there: light, with dark letters.
  const turns = (hex: string) => { const [l, c] = toLch(hex); return l < 0.45 && c < 0.04; };
  const bright = (hex: string) => { const [, c, h] = toLch(hex); return toHex([0.9, c, h]); };
  const night = turns(color) ? bright(color) : readable(color, [grounds.bg[1], grounds.surface[1], grounds.sunken[1]], 0.01);
  // What is filled with the colour stays that colour by day. On a dark page a dark one would sink away, so there it gets lighter.
  const lit = (hex: string) => (turns(hex) ? bright(hex) : readable(hex, [grounds.bg[1], grounds.surface[1]], 0.01, 3));
  const fill: [string, string] = [color, lit(color)], ink: [string, string] = [inkOn(fill[0]), inkOn(fill[1])];
  // And a very light one gets an edge by day.
  const edge = contrast(color, grounds.bg[0]) < 1.6 ? day : color;
  return {
    ...grounds, accent: [day, night], 'on-accent': [inkOn(day), inkOn(night)], fill, 'on-fill': ink, 'fill-edge': [edge, fill[1]], 'go-edge': [edge === color ? 'transparent' : edge, 'transparent'],
    mine: [part(0.92, 0.055), part(0.35, 0.06)], kiwi: [part(0.89, 0.075), part(0.4, 0.07)], lime: second ? [second, lit(second)] : fill, go: fill, 'on-go': ink, sign: [day, night], ticks: [day, night],
  };
}

/** The colours of the app itself for the small examples, which show day and night beside each other. The same as in styles.css. */
const STANDARD: Record<string, readonly [string, string]> = { ...GROUNDS, accent: ['#1f5c45', '#93cf96'], fill: ['#1f5c45', '#93cf96'], 'on-fill': ['#ffffff', '#0d1a14'], 'fill-edge': ['#1f5c45', '#93cf96'], mine: ['#dcecc0', '#2c431f'] };
export const example = ({ color, second }: Pick<Look, 'color' | 'second'>, night: boolean) => Object.fromEntries(Object.entries(color ? palette(color, second) : STANDARD).map(([name, pair]) => [`--${name}`, pair[night ? 1 : 0]]));

// ---- What is shown now

const read = (): Branding => { try { return JSON.parse(localStorage.getItem('look') ?? 'null') ?? PLAIN; } catch { return PLAIN; } };
let current = read();
const listeners = new Set<() => void>();
export const useBranding = () => useSyncExternalStore((f) => { listeners.add(f); return () => listeners.delete(f); }, () => current);

const letterOf = (name: string) => [...name.trim()][0]?.toUpperCase() ?? 'A';
const tile = ({ name, look }: Branding) => {
  const color = look.color || '#1f5c45';
  return `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"><rect width="120" height="120" rx="30" fill="${color}"/><text x="60" y="84" text-anchor="middle" font-family="system-ui,sans-serif" font-weight="700" font-size="68" fill="${inkOn(color)}">${letterOf(look.assistantName || name).replace(/[<&]/g, '')}</text></svg>`)}`;
};
export { letterOf };
let origin = '';
/** A picture that was chosen but not saved yet is only in this browser. */
export const pictureOf = ({ id, look }: Branding) => look.picture.startsWith('blob:') ? look.picture : `${origin}/api/v1/organizations/${id}/picture?${look.picture}`;
export const setPictureServer = (server: string) => { origin = server; measure(); };

/** What the picture is like: much wider than high, as a logo with a name is, or white letters on nothing, which need a dark ground. */
type Shape = { wide: boolean; pale: boolean; /** Nothing to look through anywhere at the edge, like a photo or an icon with its own background. */ solid: boolean };
const UNKNOWN: Shape = { wide: false, pale: false, solid: false };
let shape = UNKNOWN;
const useShape = () => useSyncExternalStore((f) => { listeners.add(f); return () => listeners.delete(f); }, () => shape);
export const useWideLogo = () => { const { wide } = useShape(); return useBranding().look.mascot === 'picture' && wide; };
export const useSolid = () => useShape().solid;
/** What a picture stands on. White, because most logos are made for that. */
export const usePictureGround = () => { const { pale } = useShape(), { look } = useBranding(); return !pale ? '#ffffff' : look.color && contrast(look.color, '#ffffff') >= 3 ? look.color : '#1d2622'; };
/** Whether what can be seen of it is nearly white, with nothing around it, and whether it fills its corners. */
function lookInto(image: HTMLImageElement) {
  const size = 64, canvas = Object.assign(document.createElement('canvas'), { width: size, height: size }), paint = canvas.getContext('2d', { willReadFrequently: true })!;
  paint.drawImage(image, 0, 0, size, size);
  const { data } = paint.getImageData(0, 0, size, size);
  let seen = 0, light = 0;
  for (let i = 0; i < data.length; i += 4) if (data[i + 3] > 127) { seen++; light += (0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]) / 255; }
  const corner = (x: number, y: number) => data[(y * size + x) * 4 + 3] > 200;
  return { pale: seen > 0 && seen < size * size * 0.9 && light / seen > 0.85, solid: corner(1, 1) && corner(size - 2, 1) && corner(1, size - 2) && corner(size - 2, size - 2) };
}
let measured = '';
function measure() {
  const address = current.look.picture && pictureOf(current);
  if (!address || address === measured) return;
  measured = address;
  try { const kept = JSON.parse(localStorage.getItem('lookShape') ?? 'null'); if (kept?.address === address) { shape = kept.shape; return; } } catch { /* measured again */ }
  const image = new Image();
  image.crossOrigin = 'anonymous';
  image.onload = () => {
    if (address !== measured) return;
    let seen = { pale: false, solid: false };
    try { seen = lookInto(image); } catch { /* from another place, so it cannot be looked into */ }
    shape = { wide: image.naturalWidth > image.naturalHeight * 1.6, ...seen };
    if (!address.startsWith('blob:')) localStorage.setItem('lookShape', JSON.stringify({ address, shape }));
    listeners.forEach((f) => f());
  };
  image.src = address;
}

function paint() {
  measure();
  const { look } = current;
  let sheet = document.getElementById('look') as HTMLStyleElement | null;
  if (!sheet) document.head.append(sheet = Object.assign(document.createElement('style'), { id: 'look' }));
  const colors = look.color ? palette(look.color, look.second) : null;
  sheet.textContent = colors ? [0, 1].map((i) => { const rules = `:root:root { ${Object.entries(colors).map(([name, pair]) => `--${name}: ${pair[i]};`).join(' ')} }`; return i ? `@media (prefers-color-scheme: dark) { ${rules} }` : rules; }).join('\n') : '';
  document.documentElement.classList.toggle('own-look', !!colors);
  document.querySelectorAll<HTMLMetaElement>('meta[name=theme-color]').forEach((meta) => { meta.content = (colors?.bg ?? GROUNDS.bg)[meta.media.includes('dark') ? 1 : 0]; });
  const icon = document.querySelector<HTMLLinkElement>('link[rel=icon]');
  if (icon) icon.href = look.mascot === 'picture' ? pictureOf(current) : look.mascot === 'kiwi' && !look.color ? '/icon.svg' : tile(current);
}
/** Shows the app in this look. "keep" is false while someone is still trying things out. */
export function showLook(next: Branding, keep = true) {
  if (keep) localStorage.setItem('look', JSON.stringify(next));
  if (JSON.stringify(next) === JSON.stringify(current)) return;
  current = next;
  paint();
  listeners.forEach((f) => f());
}
/** Back to what was kept, after trying something out. */
export const showSavedLook = () => showLook(read(), false);
paint();
