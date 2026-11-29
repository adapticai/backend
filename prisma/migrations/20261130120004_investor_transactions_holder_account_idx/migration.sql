-- Built CONCURRENTLY, alone in its file so Prisma runs it outside a transaction
-- block: writes to `investor_transactions` continue while it builds (D-W4-10).
CREATE INDEX CONCURRENTLY "investor_transactions_holderAccountId_idx" ON "investor_transactions"("holderAccountId");
