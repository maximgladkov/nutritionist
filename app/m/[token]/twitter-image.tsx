import { mealImageAlt, mealImageSize, renderMealImage } from "./meal-og-image";

export const alt = mealImageAlt;
export const size = mealImageSize;
export const contentType = "image/png";

export default async function Image({ params }: { readonly params: Promise<{ readonly token: string }> }) {
  const { token } = await params;
  return renderMealImage(token);
}
