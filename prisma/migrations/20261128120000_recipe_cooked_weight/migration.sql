-- What a whole recipe weighs once cooked, so a logged amount of the dish scales its nutrition.
ALTER TABLE "Recipe" ADD COLUMN "cookedWeightGrams" DOUBLE PRECISION;
