-- AlterTable
ALTER TABLE "File" ADD COLUMN     "ownerId" TEXT;

-- CreateIndex
CREATE INDEX "File_ownerId_createdAt_idx" ON "File"("ownerId", "createdAt");
