-- Replacements and swaps: what kind of return it is, and what goes out in its place.
ALTER TABLE "SaleReturn" ADD COLUMN "type" TEXT NOT NULL DEFAULT 'return';

CREATE TABLE "SaleReturnOutItem" (
    "id" TEXT NOT NULL,
    "returnId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "qty" INTEGER NOT NULL,
    "unitPrice" DECIMAL(10,2) NOT NULL,
    "stockSourceConsultantId" TEXT,
    CONSTRAINT "SaleReturnOutItem_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "SaleReturnOutItem_returnId_idx" ON "SaleReturnOutItem"("returnId");

ALTER TABLE "SaleReturnOutItem" ADD CONSTRAINT "SaleReturnOutItem_returnId_fkey" FOREIGN KEY ("returnId") REFERENCES "SaleReturn"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SaleReturnOutItem" ADD CONSTRAINT "SaleReturnOutItem_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
