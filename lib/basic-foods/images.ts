import { publicAppOrigin } from "../app-url.ts";
import { BASIC_FOOD_IMAGE_IDS } from "./image-ids.ts";

// Basic foods with a picture: public/basic-foods/<family id>.webp, 256 px, transparent
// background (the app draws the tile behind it, so it fits any theme), the food centred at
// about 86% of the square. Every form of a food shares its picture. Made for Btr.me, so no
// licence applies.
export const BASIC_FOOD_IMAGES: ReadonlySet<string> = new Set(BASIC_FOOD_IMAGE_IDS);

export function basicFoodImageUrl(familyId: string): string | null {
  const origin = publicAppOrigin();
  return origin && BASIC_FOOD_IMAGES.has(familyId) ? `${origin}/basic-foods/${familyId}.webp` : null;
}
