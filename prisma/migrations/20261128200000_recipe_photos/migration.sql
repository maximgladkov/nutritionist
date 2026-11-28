-- Photos on a saved recipe, in the order the person put them.
CREATE TABLE "RecipePhoto" (
  "id" TEXT NOT NULL,
  "recipeId" TEXT NOT NULL,
  "attachmentId" TEXT NOT NULL,
  "position" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "RecipePhoto_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "RecipePhoto_recipeId_attachmentId_key" ON "RecipePhoto"("recipeId", "attachmentId");

ALTER TABLE "RecipePhoto" ADD CONSTRAINT "RecipePhoto_recipeId_fkey" FOREIGN KEY ("recipeId") REFERENCES "Recipe"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "RecipePhoto" ADD CONSTRAINT "RecipePhoto_attachmentId_fkey" FOREIGN KEY ("attachmentId") REFERENCES "UserAttachment"("id") ON DELETE CASCADE ON UPDATE CASCADE;
