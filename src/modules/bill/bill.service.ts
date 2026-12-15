import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common"
import { BillStatus, Prisma } from "@prisma/client"
import { DatabaseService } from "../database/database.service"
import { currencyAmount, documentRequestHash } from "../database/document-utils"
import { PdfService } from "../pdf/pdf.service"
import { AddPaymentDto, BillSearchDto, CancelBillDto, CreateBillDto } from "./dto"

const activeBills = { status: { not: BillStatus.CANCELLED } }
const recentPayments = { orderBy: { paymentDate: "desc" as const } }
const billDetails = {
  items: {
    include: {
      inventory: {
        select: { id: true, productCode: true, productName: true, description: true }
      }
    }
  },
  buyerPO: {
    include: {
      quotation: { include: { items: { include: { inventory: true } } } }
    }
  },
  user: { select: { id: true, name: true, email: true } },
  payments: recentPayments
} satisfies Prisma.BillInclude

@Injectable()
export class BillService {
  constructor(
    private readonly prisma: DatabaseService,
    private readonly pdfService: PdfService
  ) {}

  async create(dto: CreateBillDto, createdBy: string) {
    const { buyerPOId, billDate, vatRegNo, code, vendorNo, notes, requestId } = dto
    const requestHash =
      requestId &&
      documentRequestHash({
        billDate,
        vatRegNo,
        code,
        vendorNo,
        notes
      })

    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "buyer_purchase_orders" WHERE id = ${buyerPOId} FOR UPDATE`
      if (requestId) {
        const existing = await tx.bill.findUnique({
          where: { buyerPOId_requestId: { buyerPOId, requestId } },
          include: billDetails
        })
        if (existing) {
          if (existing.requestHash !== requestHash) {
            throw new ConflictException("Request ID already used for a different bill")
          }
          return existing
        }
      }

      const po = await tx.buyerPurchaseOrder.findUnique({
        where: { id: buyerPOId },
        include: {
          quotation: { include: { items: { include: { inventory: true } } } }
        }
      })
      if (!po) throw new NotFoundException("Buyer purchase order not found")
      const { quotation } = po
      if (quotation.status !== "ACCEPTED") {
        throw new BadRequestException("Only accepted purchase orders can be billed")
      }

      const existing = await tx.bill.findFirst({
        where: { buyerPOId, ...activeBills },
        select: { id: true }
      })
      if (existing) throw new ConflictException("This purchase order already has an active bill")

      const billItems = quotation.items.map((item) => ({
        productDescription: item.inventory.productName,
        packagingDescription: item.inventory.description,
        productCode: item.inventory.productCode,
        quantity: item.quantity,
        unitPrice: item.unitPrice,
        totalPrice: currencyAmount(item.totalPrice).toNumber(),
        inventoryId: item.inventoryId
      }))
      const totalAmount = currencyAmount(quotation.totalAmount).toNumber()
      if (totalAmount <= 0 || billItems.length === 0) {
        throw new BadRequestException("The accepted purchase order has no positive billable amount")
      }

      const [{ number }] = await tx.$queryRaw<{ number: bigint }[]>`SELECT nextval('bill_document_number_seq') AS number`
      return tx.bill.create({
        data: {
          billNumber: `BL-${String(number).padStart(4, "0")}`,
          billDate: billDate ? new Date(billDate) : undefined,
          vatRegNo,
          code,
          vendorNo,
          notes,
          totalAmount,
          taxAmount: currencyAmount(quotation.taxAmount).toNumber(),
          dueAmount: totalAmount,
          buyerPOId,
          createdBy,
          issuanceKey: buyerPOId,
          requestId,
          requestHash,
          companyName: quotation.companyName,
          companyAddress: quotation.companyAddress,
          companyContact: quotation.companyContact,
          contactPersonName: quotation.contactPersonName,
          paymentTerms: quotation.paymentTerms,
          poNumber: po.poNumber,
          poDate: po.poDate,
          items: { create: billItems }
        },
        include: billDetails
      })
    })
  }

  async generatePdf(id: string): Promise<Buffer> {
    return this.pdfService.generateBillPdf(id)
  }

  async findAll(dto: BillSearchDto) {
    const { page = 1, limit = 10, search, status, sortBy = "billDate", sortOrder = "desc" } = dto
    const contains = { contains: search, mode: "insensitive" as const }
    const where: Prisma.BillWhereInput = {
      status,
      OR: search ? [{ billNumber: contains }, { companyName: contains }, { vatRegNo: contains }, { buyerPO: { poNumber: contains } }, { buyerPO: { quotation: { companyName: contains } } }] : undefined
    }

    const [data, total] = await this.prisma.$transaction(
      [
        this.prisma.bill.findMany({
          where,
          skip: (page - 1) * limit,
          take: limit,
          orderBy: [{ [sortBy]: sortOrder }, { id: sortOrder }],
          include: {
            buyerPO: {
              include: {
                quotation: {
                  select: { quotationNumber: true, companyName: true, companyContact: true }
                }
              }
            },
            user: { select: { name: true, email: true } },
            payments: recentPayments,
            _count: { select: { payments: true } }
          }
        }),
        this.prisma.bill.count({ where })
      ],
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead }
    )

    return { data, meta: { page, limit, total, totalPages: Math.ceil(total / limit) } }
  }

  async findOne(id: string) {
    const bill = await this.prisma.bill.findUnique({ where: { id }, include: billDetails })
    if (!bill) throw new NotFoundException("Bill not found")
    return bill
  }

  async addPayment(id: string, dto: AddPaymentDto, userId: string) {
    const { amount, paymentMethod, reference, notes, requestId } = dto
    if (!Number.isFinite(amount) || amount <= 0 || !currencyAmount(amount).eq(amount)) {
      throw new BadRequestException("Enter a positive payment with at most two decimal places")
    }

    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "bills" WHERE id = ${id} FOR UPDATE`
      const bill = await tx.bill.findUnique({ where: { id }, include: { payments: recentPayments } })
      if (!bill) throw new NotFoundException("Bill not found")

      const previous = requestId && bill.payments.find((payment) => payment.requestId === requestId)
      if (previous) {
        if (previous.amount !== amount || previous.paymentMethod !== paymentMethod || previous.reference !== (reference ?? null) || previous.notes !== (notes ?? null)) {
          throw new ConflictException("Request ID already used for a different payment")
        }
        return bill
      }
      if (bill.status === "CANCELLED") {
        throw new BadRequestException("A cancelled bill cannot receive payments")
      }

      const previousPaid = bill.payments.reduce((sum, payment) => sum.plus(payment.amount), new Prisma.Decimal(0))
      const due = currencyAmount(new Prisma.Decimal(bill.totalAmount).minus(previousPaid))
      if (due.lte(0) || due.lt(amount)) {
        throw new BadRequestException(`Payment amount cannot exceed the outstanding amount of ${due.toFixed(2)}`)
      }
      const balance = due.minus(amount)

      await tx.payment.create({
        data: { amount, paymentMethod, reference, notes, requestId, billId: id, recordedBy: userId }
      })
      return tx.bill.update({
        where: { id },
        data: { dueAmount: balance.toNumber(), status: balance.eq(0) ? "PAID" : "PARTIALLY_PAID" },
        include: { payments: recentPayments }
      })
    })
  }

  async cancel(id: string, dto: CancelBillDto, userId: string) {
    const reason = dto.reason.trim()
    if (!reason) throw new BadRequestException("A cancellation reason is required")

    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "bills" WHERE id = ${id} FOR UPDATE`
      const bill = await tx.bill.findUnique({ where: { id }, include: billDetails })
      if (!bill) throw new NotFoundException("Bill not found")
      if (bill.status === "CANCELLED") return bill
      if (bill.payments.length || bill.status === "PAID" || bill.status === "PARTIALLY_PAID") {
        throw new BadRequestException("A bill with payments cannot be cancelled")
      }

      return tx.bill.update({
        where: { id },
        data: {
          status: "CANCELLED",
          dueAmount: 0,
          issuanceKey: null,
          cancelledAt: new Date(),
          cancelledBy: userId,
          cancellationReason: reason
        },
        include: billDetails
      })
    })
  }

  async getStats() {
    const groups = await this.prisma.$queryRaw<
      {
        status: BillStatus
        count: bigint
        total: Prisma.Decimal
        due: Prisma.Decimal
      }[]
    >`
      SELECT status::text, COUNT(*) AS count,
        SUM(ROUND("totalAmount"::numeric, 2)) AS total,
        SUM(ROUND("dueAmount"::numeric, 2)) AS due
      FROM "bills"
      WHERE status != 'CANCELLED'
      GROUP BY status
    `
    const total = groups.reduce((sum, group) => sum.plus(group.total), new Prisma.Decimal(0))
    const due = groups.reduce((sum, group) => sum.plus(group.due), new Prisma.Decimal(0))
    const count = (status: BillStatus) => Number(groups.find((group) => group.status === status)?.count ?? 0n)

    return {
      totalBills: groups.reduce((sum, group) => sum + Number(group.count), 0),
      totalAmount: total.toNumber(),
      totalDue: due.toNumber(),
      pendingBills: count("PENDING"),
      paidBills: count("PAID"),
      partiallyPaidBills: count("PARTIALLY_PAID"),
      overdueBills: count("OVERDUE"),
      collectionRate: total.eq(0) ? 0 : total.minus(due).div(total).mul(100).toNumber()
    }
  }

  getBillsByBuyerPO(buyerPOId: string) {
    return this.prisma.bill.findMany({
      where: { buyerPOId },
      include: billDetails,
      orderBy: [{ billDate: "desc" }, { id: "desc" }]
    })
  }

  getRecentBills(limit = 10) {
    if (limit < 1 || limit > 100) throw new BadRequestException("Limit must be between 1 and 100")
    return this.prisma.bill.findMany({
      take: limit,
      orderBy: [{ billDate: "desc" }, { id: "desc" }],
      include: {
        buyerPO: { include: { quotation: { select: { companyName: true } } } },
        payments: { ...recentPayments, take: 1 }
      }
    })
  }

  async getAvailableBuyerPOs() {
    const pos = await this.prisma.buyerPurchaseOrder.findMany({
      where: {
        quotation: { status: "ACCEPTED", totalAmount: { gt: 0 } },
        bills: { none: activeBills }
      },
      include: {
        quotation: {
          select: {
            totalAmount: true,
            taxAmount: true,
            companyName: true,
            companyContact: true,
            items: { include: { inventory: true } }
          }
        },
        bills: { where: activeBills, select: { totalAmount: true } }
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }]
    })
    return pos.map((po) => ({
      ...po,
      remainingAmount: currencyAmount(po.quotation.totalAmount).toNumber(),
      canCreateBill: true
    }))
  }
}
