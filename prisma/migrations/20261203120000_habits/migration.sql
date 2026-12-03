-- Habits: what the person tracks, and one answer per habit per day.
CREATE TYPE "HabitDirection" AS ENUM ('build', 'quit');

CREATE TYPE "HabitFrequency" AS ENUM ('daily', 'days', 'weekly');

CREATE TABLE "Habit" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "preset" TEXT,
    "name" TEXT,
    "emoji" TEXT,
    "description" TEXT,
    "direction" "HabitDirection" NOT NULL,
    "frequency" "HabitFrequency" NOT NULL,
    "days" INTEGER[] DEFAULT ARRAY[]::INTEGER[],
    "perWeek" INTEGER,
    "startedOn" TEXT NOT NULL,
    "scheduleFrom" TEXT NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,
    "stoppedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Habit_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "HabitCheckin" (
    "habitId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "date" TEXT NOT NULL,
    "kept" BOOLEAN NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HabitCheckin_pkey" PRIMARY KEY ("habitId","date")
);

CREATE INDEX "Habit_userId_stoppedAt_idx" ON "Habit"("userId", "stoppedAt");

CREATE INDEX "HabitCheckin_userId_date_idx" ON "HabitCheckin"("userId", "date");

ALTER TABLE "Habit" ADD CONSTRAINT "Habit_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "HabitCheckin" ADD CONSTRAINT "HabitCheckin_habitId_fkey" FOREIGN KEY ("habitId") REFERENCES "Habit"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "HabitCheckin" ADD CONSTRAINT "HabitCheckin_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
