import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common"
import { ChallanStatus, Prisma } from "@prisma/client"
import { DatabaseService } from "../database/database.service"
import { currencyAmount, documentRequestHash } from "../database/document-utils"
import { PdfService } from "../pdf/pdf.service"
import { ChallanItemDto, CreateChallanDto, DispatchBPODto, GetChallansQueryDto, UpdateChallanDto, UpdateChallanStatusDto } from "./dto"

const poDetails = {
  quotation: { include: { items: { include: { inventory: true } } } },
  challans: { include: { items: true }, orderBy: { createdAt: "desc" as const } }
} satisfies Prisma.BuyerPurchaseOrderInclude
type BuyerOrder = Prisma.BuyerPurchaseOrderGetPayload<{ include: typeof poDetails }>

const challanDetails = {
  items: { include: { inventory: true } },
  buyerPurchaseOrder: {
    include: {
      quotation: { include: { items: true } },
      bills: {
        where: { status: { not: "CANCELLED" } },
        select: { id: true, billNumber: true, billDate: true },
        orderBy: { billDate: "desc" }
      }
    }
  }
} satisfies Prisma.ChallanInclude

const transitions: Record<ChallanStatus, ChallanStatus[]> = {
  DRAFT: ["DISPATCHED", "CANCELLED"],
  DISPATCHED: ["DELIVERED", "RETURNED", "REJECTED"],
  DELIVERED: ["RETURNED"],
  RETURNED: [],
  REJECTED: [],
  CANCELLED: []
}

function quantities(lines: ChallanItemDto[]) {
  const result = new Map<string, number>()
  for (const line of lines) {
    result.set(line.inventoryId, (result.get(line.inventoryId) ?? 0) + line.quantity)
  }
  return result
}

function itemAvailability(po: BuyerOrder, excludeChallanId?: string) {
  const ordered = quantities(po.quotation.items)
  const allocated = quantities(po.challans.filter((challan) => challan.id !== excludeChallanId && (challan.stockApplied || challan.status === "DRAFT")).flatMap((challan) => challan.items))
  const dispatched = quantities(po.challans.filter((challan) => challan.stockApplied).flatMap((challan) => challan.items))
  const products = new Map(po.quotation.items.map((item) => [item.inventoryId, item.inventory]))

  return Array.from(ordered, ([inventoryId, orderedQuantity]) => ({
    inventoryId,
    product: products.get(inventoryId)!,
    orderedQuantity,
    dispatchedQuantity: dispatched.get(inventoryId) ?? 0,
    remainingQuantity: orderedQuantity - (allocated.get(inventoryId) ?? 0)
  }))
}

function itemSnapshots(po: BuyerOrder, items: ChallanItemDto[], excludeChallanId?: string) {
  if (!items.length || items.length !== new Set(items.map((item) => item.inventoryId)).size) {
    throw new BadRequestException("Choose at least one item and enter each product once")
  }
  const availability = new Map(itemAvailability(po, excludeChallanId).map((item) => [item.inventoryId, item]))

  return items.map(({ inventoryId, quantity }) => {
    const item = availability.get(inventoryId)
    if (!item) throw new BadRequestException("Item does not belong to this purchase order")
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > item.remainingQuantity) {
      throw new BadRequestException(`Enter a quantity between 1 and ${Math.max(0, item.remainingQuantity)} for ${item.product.productName}`)
    }
    return {
      inventoryId,
      quantity,
      productCode: item.product.productCode,
      productName: item.product.productName,
      productDescription: item.product.description,
      orderedQuantity: item.orderedQuantity
    }
  })
}

function dateDetails(dto: UpdateChallanDto) {
  return {
    dispatchDate: dto.dispatchDate ? new Date(dto.dispatchDate) : undefined,
    deliveryDate: dto.deliveryDate ? new Date(dto.deliveryDate) : undefined
  }
}

function validateDateOrder(dispatch?: Date | null, delivery?: Date | null) {
  if (dispatch && delivery && delivery.toISOString().slice(0, 10) < dispatch.toISOString().slice(0, 10)) {
    throw new BadRequestException("Delivery date cannot be before dispatch date")
  }
}

@Injectable()
export class ChallanService {
  constructor(
    private readonly prisma: DatabaseService,
    private readonly pdfService: PdfService
  ) {}

  private async lockOrder(tx: Prisma.TransactionClient, id: string) {
    await tx.$queryRaw`SELECT id FROM "buyer_purchase_orders" WHERE id = ${id} FOR UPDATE`
    const po = await tx.buyerPurchaseOrder.findUnique({ where: { id }, include: poDetails })
    if (!po) throw new NotFoundException("Buyer purchase order not found")
    return po
  }

  private async lockChallan(tx: Prisma.TransactionClient, id: string) {
    const reference = await tx.challan.findUnique({
      where: { id },
      select: { buyerPurchaseOrderId: true }
    })
    if (!reference) throw new NotFoundException("Challan not found")

    const po = await this.lockOrder(tx, reference.buyerPurchaseOrderId)
    const challan = po.challans.find((item) => item.id === id)
    if (!challan) throw new NotFoundException("Challan not found")
    return { po, challan }
  }

  private async moveStock(tx: Prisma.TransactionClient, poId: string, items: ChallanItemDto[], apply: boolean) {
    const grouped = [...quantities(items)].sort(([first], [second]) => first.localeCompare(second))
    for (const [id, quantity] of grouped) {
      const change = await tx.inventory.updateMany({
        where: { id, quantity: apply ? { gte: quantity } : undefined },
        data: { quantity: { increment: apply ? -quantity : quantity } }
      })
      if (change.count !== 1) {
        throw new ConflictException("Stock changed or there is insufficient stock for this dispatch")
      }
    }

    const total = items.reduce((sum, item) => sum + item.quantity, 0)
    const updated = await tx.buyerPurchaseOrder.updateMany({
      where: { id: poId, dispatchedQuantity: apply ? undefined : { gte: total } },
      data: { dispatchedQuantity: { increment: apply ? total : -total } }
    })
    if (updated.count !== 1) throw new ConflictException("Purchase order dispatch history is inconsistent")
  }

  private async findReplay(tx: Prisma.TransactionClient, poId: string, requestId?: string, requestHash?: string) {
    if (!requestId) return null
    const existing = await tx.challan.findUnique({
      where: { buyerPurchaseOrderId_requestId: { buyerPurchaseOrderId: poId, requestId } },
      include: challanDetails
    })
    if (existing && existing.requestHash !== requestHash) {
      throw new ConflictException("Request ID already used for a different challan")
    }
    return existing
  }

  private async createLocked(tx: Prisma.TransactionClient, po: BuyerOrder, dto: CreateChallanDto, userId: string, requestHash?: string) {
    if (po.quotation.status !== "ACCEPTED") {
      throw new BadRequestException("Only accepted purchase orders can be dispatched")
    }

    const items = itemSnapshots(po, dto.items)
    const shipNow = dto.status === "DISPATCHED"
    const now = new Date()
    const dates = dateDetails(dto)
    const dispatchDate = dates.dispatchDate ?? (shipNow ? now : undefined)
    validateDateOrder(dispatchDate, dates.deliveryDate)
    if (shipNow) await this.moveStock(tx, po.id, items, true)

    const [{ number }] = await tx.$queryRaw<{ number: bigint }[]>`SELECT nextval('challan_document_number_seq') AS number`
    const date = now.toISOString().slice(0, 10).replace(/-/g, "")
    return tx.challan.create({
      data: {
        challanNumber: `CH${date}${String(number).padStart(3, "0")}`,
        buyerPurchaseOrderId: po.id,
        status: dto.status ?? "DRAFT",
        dispatchDate,
        deliveryDate: dates.deliveryDate,
        stockApplied: shipNow,
        requestId: dto.requestId,
        requestHash,
        createdBy: userId,
        statusChangedBy: userId,
        companyName: po.quotation.companyName,
        companyContact: po.quotation.companyContact,
        contactPersonName: po.quotation.contactPersonName,
        deliveryAddress: dto.deliveryAddress?.trim() || po.quotation.companyAddress,
        transportDetails: dto.transportDetails,
        notes: dto.notes,
        items: { create: items }
      },
      include: challanDetails
    })
  }

  createChallan(dto: CreateChallanDto, userId: string) {
    const requestHash =
      dto.requestId &&
      documentRequestHash({
        operation: "create",
        items: dto.items.map(({ inventoryId, quantity }) => ({ inventoryId, quantity })).sort((a, b) => a.inventoryId.localeCompare(b.inventoryId)),
        status: dto.status ?? "DRAFT",
        dispatchDate: dto.dispatchDate,
        deliveryDate: dto.deliveryDate,
        deliveryAddress: dto.deliveryAddress,
        transportDetails: dto.transportDetails,
        notes: dto.notes
      })
    return this.prisma.$transaction(async (tx) => {
      const po = await this.lockOrder(tx, dto.buyerPurchaseOrderId)
      const replay = await this.findReplay(tx, po.id, dto.requestId, requestHash)
      return replay ?? this.createLocked(tx, po, dto, userId, requestHash)
    })
  }

  markAsDispatched(dto: DispatchBPODto, userId: string) {
    const requestHash = dto.requestId && documentRequestHash({ operation: "dispatch-bpo" })
    return this.prisma.$transaction(async (tx) => {
      const po = await this.lockOrder(tx, dto.buyerPurchaseOrderId)
      const replay = await this.findReplay(tx, po.id, dto.requestId, requestHash)
      if (replay) return replay
      const items = itemAvailability(po)
        .filter(({ remainingQuantity }) => remainingQuantity > 0)
        .map(({ inventoryId, remainingQuantity }) => ({ inventoryId, quantity: remainingQuantity }))
      if (!items.length) throw new BadRequestException("No unallocated items remain to dispatch")
      return this.createLocked(tx, po, { ...dto, items, status: "DISPATCHED" }, userId, requestHash)
    })
  }

  updateDraft(id: string, dto: UpdateChallanDto, userId: string) {
    return this.prisma.$transaction(async (tx) => {
      const { po, challan } = await this.lockChallan(tx, id)
      if (challan.status !== "DRAFT") throw new ConflictException("Only draft challans can be edited")
      if (challan.stockApplied && dto.items) {
        throw new ConflictException("This historical draft already moved stock. Cancel and issue a replacement to change its items")
      }
      const dates = dateDetails(dto)
      validateDateOrder(dates.dispatchDate ?? challan.dispatchDate, dates.deliveryDate ?? challan.deliveryDate)
      const items = dto.items ? itemSnapshots(po, dto.items, id) : undefined

      return tx.challan.update({
        where: { id },
        data: {
          ...dates,
          deliveryAddress: dto.deliveryAddress,
          transportDetails: dto.transportDetails,
          notes: dto.notes,
          statusChangedBy: userId,
          items: items ? { deleteMany: {}, create: items } : undefined
        },
        include: challanDetails
      })
    })
  }

  updateChallanStatus(id: string, dto: UpdateChallanStatusDto, userId: string) {
    return this.prisma.$transaction(async (tx) => {
      const { po, challan } = await this.lockChallan(tx, id)
      if (challan.status === dto.status) {
        return tx.challan.findUniqueOrThrow({ where: { id }, include: challanDetails })
      }
      if (!transitions[challan.status].includes(dto.status)) {
        throw new ConflictException(`Cannot transition from ${challan.status} to ${dto.status}`)
      }

      let { stockApplied, dispatchDate, deliveryDate, recipientName } = challan
      if (dto.status === "DISPATCHED") {
        dispatchDate ??= new Date()
        validateDateOrder(dispatchDate, deliveryDate)
        if (!stockApplied) {
          itemSnapshots(po, challan.items, id)
          await this.moveStock(tx, po.id, challan.items, true)
          stockApplied = true
        }
      } else if (dto.status === "DELIVERED") {
        deliveryDate = new Date()
        validateDateOrder(dispatchDate, deliveryDate)
        recipientName = dto.recipientName?.trim() || null
      } else if (stockApplied) {
        await this.moveStock(tx, po.id, challan.items, false)
        stockApplied = false
      }

      return tx.challan.update({
        where: { id },
        data: { status: dto.status, stockApplied, dispatchDate, deliveryDate, recipientName, statusChangedBy: userId },
        include: challanDetails
      })
    })
  }

  generatePdf(id: string) {
    return this.pdfService.generateChallanPdf(id)
  }

  async getPendingBPOs() {
    const orders = await this.prisma.buyerPurchaseOrder.findMany({
      include: poDetails,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }]
    })
    return orders.map((po) => this.pendingOrder(po))
  }

  async getBuyerOrderDetails(id: string) {
    const po = await this.prisma.buyerPurchaseOrder.findUnique({
      where: { id },
      include: poDetails
    })
    if (!po) throw new NotFoundException("Buyer purchase order not found")
    return this.pendingOrder(po)
  }

  private pendingOrder(po: BuyerOrder) {
    const availability = itemAvailability(po)
    return {
      id: po.id,
      poNumber: po.poNumber,
      companyName: po.quotation.companyName,
      totalQuantity: availability.reduce((sum, item) => sum + item.orderedQuantity, 0),
      dispatchedQuantity: po.dispatchedQuantity,
      remainingQuantity: availability.reduce((sum, item) => sum + Math.max(0, item.remainingQuantity), 0),
      hasChallan: po.challans.length > 0,
      challanStatus: po.challans[0]?.status,
      items: availability.map(({ product, ...item }) => ({
        ...item,
        remainingQuantity: Math.max(0, item.remainingQuantity),
        productName: product.productName,
        productCode: product.productCode,
        availableQuantity: product.quantity,
        unitPrice: po.quotation.items.find((line) => line.inventoryId === item.inventoryId)?.unitPrice
      }))
    }
  }

  async getDispatchSummary() {
    const orders = await this.prisma.buyerPurchaseOrder.findMany({ include: poDetails })
    let orderedTotal = new Prisma.Decimal(0)
    let dispatchedTotal = new Prisma.Decimal(0)
    const bpoDetails = orders.map((po) => {
      const availability = itemAvailability(po)
      const totalQuantity = availability.reduce((sum, item) => sum + item.orderedQuantity, 0)
      const dispatchedQuantity = po.dispatchedQuantity
      const dispatchedByProduct = new Map(availability.map((item) => [item.inventoryId, item]))
      const dispatchedValue = po.quotation.items.reduce((sum, line) => {
        const product = dispatchedByProduct.get(line.inventoryId)
        if (!product?.orderedQuantity) return sum
        return sum.plus(new Prisma.Decimal(line.totalPrice).mul(product.dispatchedQuantity).div(product.orderedQuantity))
      }, new Prisma.Decimal(0))
      orderedTotal = orderedTotal.plus(po.quotation.totalAmount)
      dispatchedTotal = dispatchedTotal.plus(dispatchedValue)
      return {
        id: po.id,
        poNumber: po.poNumber,
        companyName: po.quotation.companyName,
        totalQuantity,
        dispatchedQuantity,
        remainingQuantity: Math.max(0, totalQuantity - dispatchedQuantity),
        orderedValue: po.quotation.totalAmount,
        dispatchedValue: currencyAmount(dispatchedValue).toNumber(),
        hasChallan: po.challans.length > 0,
        challanStatus: po.challans[0]?.status,
        createdAt: po.createdAt
      }
    })
    return {
      totalBPOs: orders.length,
      fullyDispatched: bpoDetails.filter((po) => po.totalQuantity > 0 && po.remainingQuantity === 0).length,
      partiallyDispatched: bpoDetails.filter((po) => po.dispatchedQuantity > 0 && po.remainingQuantity > 0).length,
      notDispatched: bpoDetails.filter((po) => po.dispatchedQuantity === 0).length,
      totalItemsOrdered: bpoDetails.reduce((sum, po) => sum + po.totalQuantity, 0),
      totalItemsDispatched: bpoDetails.reduce((sum, po) => sum + po.dispatchedQuantity, 0),
      totalValueOrdered: currencyAmount(orderedTotal).toNumber(),
      totalValueDispatched: currencyAmount(dispatchedTotal).toNumber(),
      bpoDetails
    }
  }

  async getAllChallans(dto: GetChallansQueryDto) {
    const { status, search, sortBy = "createdAt", sortOrder = "desc" } = dto
    const contains = { contains: search, mode: "insensitive" as const }
    const where: Prisma.ChallanWhereInput = {
      status: status === "ALL" ? undefined : status,
      OR: search ? [{ challanNumber: contains }, { companyName: contains }, { buyerPurchaseOrder: { poNumber: contains } }, { buyerPurchaseOrder: { quotation: { companyName: contains } } }] : undefined
    }
    const options = {
      where,
      include: challanDetails,
      orderBy: [{ [sortBy]: sortOrder }, { id: sortOrder }]
    }
    if (dto.page === undefined && dto.limit === undefined) {
      return this.prisma.challan.findMany(options)
    }

    const { page = 1, limit = 10 } = dto
    const [data, total] = await this.prisma.$transaction([this.prisma.challan.findMany({ ...options, skip: (page - 1) * limit, take: limit }), this.prisma.challan.count({ where })], { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead })
    return { data, meta: { page, limit, total, totalPages: Math.ceil(total / limit) } }
  }

  async getChallanById(id: string) {
    const challan = await this.prisma.challan.findUnique({ where: { id }, include: challanDetails })
    if (!challan) throw new NotFoundException("Challan not found")
    return challan
  }

  async getChallansByBPOId(id: string) {
    const po = await this.prisma.buyerPurchaseOrder.findUnique({
      where: { id },
      select: {
        challans: {
          include: challanDetails,
          orderBy: [{ createdAt: "desc" }, { id: "desc" }]
        }
      }
    })
    if (!po) throw new NotFoundException("Buyer purchase order not found")
    return po.challans
  }
}
