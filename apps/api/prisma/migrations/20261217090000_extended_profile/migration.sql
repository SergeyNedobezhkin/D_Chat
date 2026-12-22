ALTER TABLE "User"
  ADD COLUMN "jobTitle" VARCHAR(80),
  ADD COLUMN "bio" VARCHAR(280),
  ADD COLUMN "presenceState" VARCHAR(16) NOT NULL DEFAULT 'available'
    CHECK ("presenceState" IN ('available', 'focus', 'away', 'dnd')),
  ADD COLUMN "statusEmoji" VARCHAR(16),
  ADD COLUMN "statusText" VARCHAR(80),
  ADD COLUMN "statusExpiresAt" TIMESTAMP(3),
  ADD COLUMN "accentColor" VARCHAR(16) NOT NULL DEFAULT 'sapphire'
    CHECK ("accentColor" IN ('sapphire', 'emerald', 'amethyst', 'coral', 'champagne')),
  ADD COLUMN "profileBadge" VARCHAR(16) NOT NULL DEFAULT 'none'
    CHECK ("profileBadge" IN ('none', 'expert', 'leader', 'creator', 'trusted'));
