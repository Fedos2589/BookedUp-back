-- AlterTable
ALTER TABLE "users" ADD COLUMN     "terms_accepted_at" TIMESTAMPTZ(3),
ADD COLUMN     "terms_version" TEXT;

-- An acceptance is a version and a time, or neither.
ALTER TABLE "users" ADD CONSTRAINT "users_terms_acceptance_complete"
  CHECK (("terms_version" IS NULL) = ("terms_accepted_at" IS NULL));
