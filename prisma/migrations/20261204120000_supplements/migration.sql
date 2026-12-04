-- Supplements: what the person takes, and each dose taken or skipped.
-- CreateEnum
CREATE TYPE "SupplementForm" AS ENUM ('capsule', 'tablet', 'softgel', 'powder', 'gummy', 'liquid');

-- CreateEnum
CREATE TYPE "SupplementFrequency" AS ENUM ('daily', 'days', 'as_needed');

-- CreateEnum
CREATE TYPE "SupplementIntakeStatus" AS ENUM ('taken', 'skipped');

-- CreateTable
CREATE TABLE "Supplement" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "preset" TEXT,
    "name" TEXT,
    "brand" TEXT,
    "form" "SupplementForm" NOT NULL,
    "colour" TEXT NOT NULL,
    "strength" DOUBLE PRECISION,
    "strengthUnit" TEXT,
    "frequency" "SupplementFrequency" NOT NULL,
    "days" INTEGER[] DEFAULT ARRAY[]::INTEGER[],
    "doses" JSONB NOT NULL DEFAULT '[]',
    "withFood" BOOLEAN NOT NULL DEFAULT false,
    "remind" BOOLEAN NOT NULL DEFAULT true,
    "stock" DOUBLE PRECISION,
    "bottle" DOUBLE PRECISION,
    "refillAt" DOUBLE PRECISION,
    "unitGrams" DOUBLE PRECISION,
    "nutrition" JSONB,
    "facts" JSONB,
    "source" TEXT,
    "barcode" TEXT,
    "startedOn" TEXT NOT NULL,
    "scheduleFrom" TEXT NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,
    "stoppedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Supplement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SupplementIntake" (
    "supplementId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "date" TEXT NOT NULL,
    "doseId" TEXT NOT NULL,
    "status" "SupplementIntakeStatus" NOT NULL,
    "amount" DOUBLE PRECISION NOT NULL,
    "at" TIMESTAMP(3),
    "mealItemId" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SupplementIntake_pkey" PRIMARY KEY ("supplementId","date","doseId")
);

-- CreateIndex
CREATE INDEX "Supplement_userId_stoppedAt_idx" ON "Supplement"("userId", "stoppedAt");

-- CreateIndex
CREATE INDEX "SupplementIntake_userId_date_idx" ON "SupplementIntake"("userId", "date");

-- AddForeignKey
ALTER TABLE "Supplement" ADD CONSTRAINT "Supplement_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupplementIntake" ADD CONSTRAINT "SupplementIntake_supplementId_fkey" FOREIGN KEY ("supplementId") REFERENCES "Supplement"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupplementIntake" ADD CONSTRAINT "SupplementIntake_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
