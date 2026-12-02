-- Additive only: the previous release keeps working against this schema.

-- AlterTable
ALTER TABLE "SongLyrics" ADD COLUMN "lrclibMatch" JSONB;

-- CreateTable
CREATE TABLE "LyricsTranslation" (
    "id" TEXT NOT NULL,
    "songLyricsId" TEXT NOT NULL,
    "lang" TEXT NOT NULL,
    "sourceLang" TEXT,
    "version" INTEGER NOT NULL,
    "provider" TEXT NOT NULL,
    "lines" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LyricsTranslation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "LyricsTranslation_songLyricsId_lang_key" ON "LyricsTranslation"("songLyricsId", "lang");

-- AddForeignKey
ALTER TABLE "LyricsTranslation" ADD CONSTRAINT "LyricsTranslation_songLyricsId_fkey" FOREIGN KEY ("songLyricsId") REFERENCES "SongLyrics"("id") ON DELETE CASCADE ON UPDATE CASCADE;
