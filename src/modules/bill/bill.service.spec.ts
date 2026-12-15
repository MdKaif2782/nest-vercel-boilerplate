import { BadRequestException, ConflictException } from "@nestjs/common"
import { DatabaseService } from "../database/database.service"
import { PdfService } from "../pdf/pdf.service"
import { BillService } from "./bill.service"

describe("BillService payments", () => {
  const findUnique = jest.fn()
  const update = jest.fn()
  const create = jest.fn()
  const transaction = {
    $queryRaw: jest.fn(),
    bill: { findUnique, update },
    payment: { create }
  }
  const database = { $transaction: (callback: (tx: typeof transaction) => unknown) => callback(transaction) }
  const service = new BillService(database as unknown as DatabaseService, {} as PdfService)

  beforeEach(() => jest.clearAllMocks())

  it("settles a minor-unit balance without floating point residue", async () => {
    findUnique.mockResolvedValue({
      totalAmount: 0.3,
      status: "PARTIALLY_PAID",
      payments: [{ amount: 0.1 }]
    })
    await service.addPayment("bill", { amount: 0.2, paymentMethod: "CASH" }, "manager")
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ amount: 0.2, recordedBy: "manager" })
      })
    )
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ data: { dueAmount: 0, status: "PAID" } }))
  })

  it("preserves a posted payment on a retry and rejects a changed retry payload", async () => {
    const payment = { amount: 0.3, paymentMethod: "CASH", reference: null, notes: "receipt", requestId: "retry" } as const
    const bill = { totalAmount: 0.3, status: "PAID", payments: [payment] }
    findUnique.mockResolvedValue(bill)
    await expect(service.addPayment("bill", payment, "manager")).resolves.toBe(bill)
    await expect(service.addPayment("bill", { ...payment, notes: "different" }, "manager")).rejects.toBeInstanceOf(ConflictException)
    expect(create).not.toHaveBeenCalled()
  })

  it("rejects amounts above the balance or with fractional minor units", async () => {
    findUnique.mockResolvedValue({ totalAmount: 0.3, status: "PENDING", payments: [] })
    await expect(service.addPayment("bill", { amount: 0.31, paymentMethod: "CASH" }, "manager")).rejects.toBeInstanceOf(BadRequestException)
    await expect(service.addPayment("bill", { amount: 0.001, paymentMethod: "CASH" }, "manager")).rejects.toBeInstanceOf(BadRequestException)
    expect(create).not.toHaveBeenCalled()
  })
})
