-- Built CONCURRENTLY, alone in its file so Prisma runs it outside a transaction
-- block: writes to `holdings` continue while it builds (D-W4-10).
CREATE INDEX CONCURRENTLY "holdings_holderAccountId_idx" ON "holdings"("holderAccountId");
