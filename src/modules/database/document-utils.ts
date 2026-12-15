import { createHash } from "node:crypto"
import { Prisma } from "@prisma/client"

export function documentRequestHash(payload: object) {
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex")
}

export function currencyAmount(value: Prisma.Decimal.Value) {
  return new Prisma.Decimal(value).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP)
}
