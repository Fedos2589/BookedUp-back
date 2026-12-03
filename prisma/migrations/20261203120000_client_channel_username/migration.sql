-- The Telegram @username of the person who connected the chat, without the @ (Telegram allows 5 to 32; we accept 1 to 32).
-- Only a Telegram row can have one.
ALTER TABLE "client_channels" ADD COLUMN "username" TEXT;
ALTER TABLE "client_channels" ADD CONSTRAINT "client_channels_username"
  CHECK ("username" IS NULL OR ("kind" = 'TELEGRAM' AND char_length("username") BETWEEN 1 AND 32));
