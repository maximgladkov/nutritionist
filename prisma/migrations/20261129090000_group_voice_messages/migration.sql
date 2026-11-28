-- Voice comments in groups: the recording, its length and loudness bars; the words stay in "body".
ALTER TABLE "GroupMessage" ADD COLUMN "voiceAttachmentId" TEXT;
ALTER TABLE "GroupMessage" ADD COLUMN "voiceDurationMs" INTEGER;
ALTER TABLE "GroupMessage" ADD COLUMN "voiceLevels" DOUBLE PRECISION[];

CREATE INDEX "GroupMessage_voiceAttachmentId_idx" ON "GroupMessage"("voiceAttachmentId");

ALTER TABLE "GroupMessage" ADD CONSTRAINT "GroupMessage_voiceAttachmentId_fkey" FOREIGN KEY ("voiceAttachmentId") REFERENCES "UserAttachment"("id") ON DELETE SET NULL ON UPDATE CASCADE;
