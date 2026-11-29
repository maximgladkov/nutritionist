// The three champagne-gold bands from the corner of the Btr.me logo (design system "Stripes"),
// drawn in a 592 × 376 box anchored bottom-right.
export const STRIPES_VIEWBOX = { height: 376, width: 592 } as const;

export const STRIPES = [
  {
    d: "M0,376 L477,55 C472.111111,62.1111111 340.444444,169.111111 82,376 L0,376 Z",
    gradient: { x1: "6%", x2: "95%", y1: "20.16%", y2: "79.84%" },
    opacity: 0.56,
  },
  {
    d: "M135,376 L592,0 L592,28 L226,376 Z",
    gradient: { x1: "6%", x2: "95%", y1: "3.61%", y2: "96.39%" },
    opacity: 0.83,
  },
  {
    d: "M277,376 L592,76 L592,376 Z",
    gradient: { x1: "6%", x2: "95%", y1: "0%", y2: "100%" },
    opacity: 1,
  },
] as const;

export const STRIPE_STOPS = [
  { color: "#f0e3d0", offset: "0%" },
  { color: "#e0c8a7", offset: "25%" },
  { color: "#c6a16c", offset: "56%" },
  { color: "#a9814b", offset: "100%" },
] as const;

// The same art as a standalone SVG document, for places that take an image (the OG renderer).
export function stripesSvg(options: { readonly flipY?: boolean } = {}): string {
  const { height, width } = STRIPES_VIEWBOX;
  const defs = STRIPES.map(
    (stripe, index) =>
      `<linearGradient id="s${index}" x1="${stripe.gradient.x1}" y1="${stripe.gradient.y1}" x2="${stripe.gradient.x2}" y2="${stripe.gradient.y2}">${STRIPE_STOPS.map(
        (stop) => `<stop offset="${stop.offset}" stop-color="${stop.color}"/>`,
      ).join("")}</linearGradient>`,
  ).join("");
  const paths = STRIPES.map(
    (stripe, index) => `<path d="${stripe.d}" fill="url(#s${index})" opacity="${stripe.opacity}"/>`,
  ).join("");
  const body = options.flipY ? `<g transform="translate(0 ${height}) scale(1 -1)">${paths}</g>` : paths;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}"><defs>${defs}</defs>${body}</svg>`;
}
