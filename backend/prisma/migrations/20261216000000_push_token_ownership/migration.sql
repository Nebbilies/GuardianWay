ALTER TABLE "push_endpoint" ADD COLUMN "token_fingerprint" TEXT;
-- Legacy encrypted tokens are fingerprinted when next registered; no plaintext token is stored.
CREATE UNIQUE INDEX "ux_active_push_token" ON "push_endpoint" (provider, token_fingerprint)
WHERE effective_to IS NULL AND token_fingerprint IS NOT NULL;
