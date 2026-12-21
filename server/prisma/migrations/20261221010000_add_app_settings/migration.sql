-- App settings: one small key/value table the app itself owns (today only
-- "signInAccess": who may sign in with Google). See
-- server/src/services/auth/access.ts.

-- CreateTable
CREATE TABLE "AppSetting" (
    "key" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AppSetting_pkey" PRIMARY KEY ("key")
);
