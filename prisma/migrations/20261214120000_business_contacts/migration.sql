-- What a client may call or write to: a phone (E.164, as clients.phone) and a Telegram username without @.
ALTER TABLE "businesses" ADD COLUMN "phone" TEXT, ADD COLUMN "telegram" TEXT;
ALTER TABLE "businesses" ADD CONSTRAINT "businesses_phone" CHECK ("phone" ~ '^\+[1-9][0-9]{6,14}$');
ALTER TABLE "businesses" ADD CONSTRAINT "businesses_telegram" CHECK ("telegram" ~ '^[A-Za-z][A-Za-z0-9_]{3,30}[A-Za-z0-9]$');
