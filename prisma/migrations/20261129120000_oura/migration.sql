-- Oura: the account link (sealed OAuth tokens) and the days synced from the ring.
CREATE TABLE "OuraConnection" (
    "userId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "state" TEXT,
    "stateExpiresAt" TIMESTAMP(3),
    "returnUrl" TEXT,
    "accessToken" TEXT,
    "refreshToken" TEXT,
    "accessExpiresAt" TIMESTAMP(3),
    "ouraUserId" TEXT,
    "syncStartedAt" TIMESTAMP(3),
    "lastSyncedAt" TIMESTAMP(3),
    "syncError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OuraConnection_pkey" PRIMARY KEY ("userId")
);

CREATE TABLE "OuraDay" (
    "userId" TEXT NOT NULL,
    "date" TEXT NOT NULL,
    "steps" INTEGER,
    "activeKcal" INTEGER,
    "totalKcal" INTEGER,
    "activityScore" INTEGER,
    "sleepScore" INTEGER,
    "sleepSeconds" INTEGER,
    "readinessScore" INTEGER,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OuraDay_pkey" PRIMARY KEY ("userId","date")
);

CREATE UNIQUE INDEX "OuraConnection_state_key" ON "OuraConnection"("state");
CREATE INDEX "OuraConnection_ouraUserId_idx" ON "OuraConnection"("ouraUserId");

ALTER TABLE "OuraConnection" ADD CONSTRAINT "OuraConnection_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "OuraDay" ADD CONSTRAINT "OuraDay_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
