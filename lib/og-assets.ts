import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { stripesSvg } from "@/lib/brand-stripes";

// Fonts and brand art for link preview images (next/og). Satori needs TTF/OTF and data: URLs, so
// they're bundled under assets/og and read once per server instance.

export const OG_IMAGE_SIZE = { height: 630, width: 1200 };

export const OG_COLORS = {
  champagne: "linear-gradient(135deg, #f0e3d0 0%, #e0c8a7 25%, #c6a16c 56%, #a9814b 100%)",
  gold: "#c6a16c",
  ink: "#0d0d0d",
  muted: "#5e5850",
  paper: "#faf8f5",
} as const;

const asset = (name: string) => readFile(join(process.cwd(), "assets/og", name));
const dataUrl = (type: string, data: Buffer) => `data:${type};base64,${data.toString("base64")}`;

type OgAssets = {
  readonly fonts: {
    data: Buffer;
    name: string;
    style: "normal";
    weight: 500 | 700 | 800;
  }[];
  // The wordmark for light and dark backgrounds.
  readonly logo: string;
  readonly logoLight: string;
};

let cached: Promise<OgAssets> | null = null;

export function ogAssets(): Promise<OgAssets> {
  cached ??= (async (): Promise<OgAssets> => {
    const [inter, manropeMedium, manropeBold, manropeExtraBold, logo, logoLight] = await Promise.all([
      asset("Inter_800ExtraBold.ttf"),
      asset("Manrope_500Medium.ttf"),
      asset("Manrope_700Bold.ttf"),
      asset("Manrope_800ExtraBold.ttf"),
      asset("logo-horizontal.png"),
      asset("logo-horizontal-light.png"),
    ]);
    return {
      fonts: [
        { data: inter, name: "Inter", style: "normal", weight: 800 },
        { data: manropeMedium, name: "Manrope", style: "normal", weight: 500 },
        { data: manropeBold, name: "Manrope", style: "normal", weight: 700 },
        { data: manropeExtraBold, name: "Manrope", style: "normal", weight: 800 },
      ],
      logo: dataUrl("image/png", logo),
      logoLight: dataUrl("image/png", logoLight),
    };
  })().catch((error: unknown) => {
    cached = null;
    throw error;
  });
  return cached as Promise<OgAssets>;
}

export const ogStripes = dataUrl("image/svg+xml", Buffer.from(stripesSvg()));
