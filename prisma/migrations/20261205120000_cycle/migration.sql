-- Cycle tracking: usual lengths, period starts and daily logs, private to the person.
CREATE TYPE "CycleFlow" AS ENUM ('none', 'spotting', 'light', 'medium', 'heavy');

CREATE TYPE "CycleEnergy" AS ENUM ('low', 'normal', 'high');

CREATE TYPE "CyclePeriodSource" AS ENUM ('app', 'health');

CREATE TABLE "CycleSettings" (
    "userId" TEXT NOT NULL,
    "cycleLength" INTEGER NOT NULL,
    "periodLength" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CycleSettings_pkey" PRIMARY KEY ("userId")
);

CREATE TABLE "CyclePeriod" (
    "userId" TEXT NOT NULL,
    "start" TEXT NOT NULL,
    "source" "CyclePeriodSource" NOT NULL DEFAULT 'app',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CyclePeriod_pkey" PRIMARY KEY ("userId","start")
);

CREATE TABLE "CycleDay" (
    "userId" TEXT NOT NULL,
    "date" TEXT NOT NULL,
    "flow" "CycleFlow",
    "symptoms" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "moods" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "energy" "CycleEnergy",
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CycleDay_pkey" PRIMARY KEY ("userId","date")
);

ALTER TABLE "CycleSettings" ADD CONSTRAINT "CycleSettings_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "CyclePeriod" ADD CONSTRAINT "CyclePeriod_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "CycleDay" ADD CONSTRAINT "CycleDay_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
