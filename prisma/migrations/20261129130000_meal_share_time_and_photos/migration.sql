-- Shared meals keep when the meal was eaten and which photos it had (both optional).
ALTER TABLE "MealShare" ADD COLUMN "eatenAt" TIMESTAMPTZ;
ALTER TABLE "MealShare" ADD COLUMN "photoIds" TEXT[] DEFAULT ARRAY[]::TEXT[];
