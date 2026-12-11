-- What it cost to bring returned goods back; part of the default recovery from the consultant.
ALTER TABLE "SaleReturn" ADD COLUMN "returnFare" DECIMAL(10,2) NOT NULL DEFAULT 0;
