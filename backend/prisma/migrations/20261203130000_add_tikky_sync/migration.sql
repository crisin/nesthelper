-- CreateTable
CREATE TABLE "TikkyList" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "head" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSyncAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TikkyList_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TikkyRecord" (
    "listId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "rev" BIGINT NOT NULL,
    "seq" INTEGER NOT NULL,
    "blob" TEXT NOT NULL,

    CONSTRAINT "TikkyRecord_pkey" PRIMARY KEY ("listId","key")
);

-- CreateIndex
CREATE INDEX "TikkyList_ownerId_idx" ON "TikkyList"("ownerId");

-- CreateIndex
CREATE INDEX "TikkyList_lastSyncAt_idx" ON "TikkyList"("lastSyncAt");

-- CreateIndex
CREATE INDEX "TikkyRecord_listId_seq_idx" ON "TikkyRecord"("listId", "seq");

-- AddForeignKey
ALTER TABLE "TikkyList" ADD CONSTRAINT "TikkyList_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TikkyRecord" ADD CONSTRAINT "TikkyRecord_listId_fkey" FOREIGN KEY ("listId") REFERENCES "TikkyList"("id") ON DELETE CASCADE ON UPDATE CASCADE;
