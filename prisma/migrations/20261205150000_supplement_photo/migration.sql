-- A photo of the packaging, shown instead of the pill picture.
ALTER TABLE "Supplement" ADD COLUMN "photoId" TEXT;

CREATE UNIQUE INDEX "Supplement_photoId_key" ON "Supplement"("photoId");

ALTER TABLE "Supplement" ADD CONSTRAINT "Supplement_photoId_fkey" FOREIGN KEY ("photoId") REFERENCES "UserAttachment"("id") ON DELETE SET NULL ON UPDATE CASCADE;
