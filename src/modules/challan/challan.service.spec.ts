import { ConflictException } from "@nestjs/common"
import { DatabaseService } from "../database/database.service"
import { PdfService } from "../pdf/pdf.service"
import { ChallanService } from "./challan.service"

describe("ChallanService stock movements", () => {
  const items = [{ inventoryId: "product", quantity: 3 }]
  const update = jest.fn()
  const inventoryUpdate = jest.fn()
  const poUpdate = jest.fn()
  const findOrder = jest.fn()
  const transaction = {
    $queryRaw: jest.fn(),
    inventory: { updateMany: inventoryUpdate },
    buyerPurchaseOrder: { findUnique: findOrder, updateMany: poUpdate },
    challan: {
      findUnique: jest.fn().mockResolvedValue({ buyerPurchaseOrderId: "order" }),
      update
    }
  }
  const database = { $transaction: (callback: (tx: typeof transaction) => unknown) => callback(transaction) }
  const service = new ChallanService(database as unknown as DatabaseService, {} as PdfService)

  beforeEach(() => {
    jest.clearAllMocks()
    inventoryUpdate.mockResolvedValue({ count: 1 })
    poUpdate.mockResolvedValue({ count: 1 })
  })

  it("does not consume stock again when dispatching a legacy draft", async () => {
    findOrder.mockResolvedValue({ id: "order", challans: [{ id: "challan", status: "DRAFT", stockApplied: true, items }] })
    await service.updateChallanStatus("challan", { status: "DISPATCHED" }, "manager")
    expect(inventoryUpdate).not.toHaveBeenCalled()
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "DISPATCHED", stockApplied: true })
      })
    )
  })

  it("returns stock when a dispatch is rejected", async () => {
    findOrder.mockResolvedValue({ id: "order", challans: [{ id: "challan", status: "DISPATCHED", stockApplied: true, items }] })
    await service.updateChallanStatus("challan", { status: "REJECTED" }, "manager")
    expect(inventoryUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { quantity: { increment: 3 } }
      })
    )
    expect(poUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { dispatchedQuantity: { increment: -3 } }
      })
    )
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "REJECTED", stockApplied: false })
      })
    )
  })

  it("leaves an invalid delivery transition untouched", async () => {
    findOrder.mockResolvedValue({ id: "order", challans: [{ id: "challan", status: "DRAFT", stockApplied: false, items }] })
    await expect(service.updateChallanStatus("challan", { status: "DELIVERED" }, "manager")).rejects.toBeInstanceOf(ConflictException)
    expect(update).not.toHaveBeenCalled()
    expect(inventoryUpdate).not.toHaveBeenCalled()
  })
})
