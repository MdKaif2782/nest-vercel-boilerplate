import { INestApplication, ValidationPipe } from "@nestjs/common"
import { JwtService } from "@nestjs/jwt"
import { Test } from "@nestjs/testing"
import { randomUUID } from "node:crypto"
import request from "supertest"
import { AppModule } from "../src/modules/app/app.module"
import { DatabaseService } from "../src/modules/database/database.service"

const optIn = process.env.RUN_DOCUMENT_DATABASE_TESTS === "true"
const describeDatabase = optIn ? describe : describe.skip

describeDatabase("Corporate documents against PostgreSQL", () => {
  const fixture = randomUUID()
  const adminId = `${fixture}-admin`
  const staffId = `${fixture}-staff`
  const supplierOrderId = `${fixture}-supplier`
  const inventoryId = `${fixture}-inventory`
  const quotationId = `${fixture}-quote`
  const buyerOrderId = `${fixture}-buyer`
  const billPayload = {
    buyerPOId: buyerOrderId,
    vatRegNo: "E2E VAT",
    code: "E2E",
    vendorNo: "E2E Vendor"
  }

  let app: INestApplication
  let db: DatabaseService
  let adminToken: string
  let staffToken: string

  beforeAll(async () => {
    if (!process.env.DATABASE_URL || !process.env.ACCESS_KEY) {
      throw new Error("Set DATABASE_URL to an isolated test database and supply ACCESS_KEY.")
    }
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile()
    app = module.createNestApplication()
    app.setGlobalPrefix("api")
    app.useGlobalPipes(new ValidationPipe())
    await app.init()
    db = app.get(DatabaseService)
    const jwt = new JwtService({ secret: process.env.ACCESS_KEY })
    adminToken = jwt.sign({ id: adminId })
    staffToken = jwt.sign({ id: staffId })

    await db.$transaction(async (tx) => {
      await tx.user.createMany({
        data: [
          { id: adminId, name: "Fixture administrator", email: `${adminId}@example.test`, password: "test", role: "ADMIN" },
          { id: staffId, name: "Fixture staff", email: `${staffId}@example.test`, password: "test", role: "STAFF" }
        ]
      })
      await tx.purchaseOrder.create({
        data: {
          id: supplierOrderId,
          poNumber: supplierOrderId,
          vendorName: "Fixture supplier",
          vendorCountry: "BD",
          vendorAddress: "Supplier Address",
          vendorContact: "Supplier",
          paymentType: "FULL",
          status: "RECEIVED",
          totalAmount: 5,
          taxAmount: 0,
          dueAmount: 0,
          createdBy: adminId
        }
      })
      await tx.inventory.create({
        data: {
          id: inventoryId,
          productCode: inventoryId,
          productName: "Fixture item",
          quantity: 5,
          purchasePrice: 1,
          expectedSalePrice: 12.34,
          purchaseOrderId: supplierOrderId
        }
      })
      await tx.quotation.create({
        data: {
          id: quotationId,
          quotationNumber: quotationId,
          companyName: "Fixture buyer",
          companyAddress: "Buyer Address",
          status: "ACCEPTED",
          totalAmount: 61.7,
          taxAmount: 0,
          items: {
            create: { inventoryId, quantity: 5, mrp: 12.34, unitPrice: 12.34, packagePrice: 12.34, totalPrice: 61.7 }
          }
        }
      })
      await tx.buyerPurchaseOrder.create({
        data: { id: buyerOrderId, quotationId, poDate: new Date(), poNumber: buyerOrderId }
      })
    })
  })

  afterAll(async () => {
    try {
      await db?.$transaction([db.payment.deleteMany({ where: { bill: { buyerPOId: buyerOrderId } } }), db.billItem.deleteMany({ where: { bill: { buyerPOId: buyerOrderId } } }), db.bill.deleteMany({ where: { buyerPOId: buyerOrderId } }), db.challanItem.deleteMany({ where: { challan: { buyerPurchaseOrderId: buyerOrderId } } }), db.challan.deleteMany({ where: { buyerPurchaseOrderId: buyerOrderId } }), db.buyerPurchaseOrder.deleteMany({ where: { id: buyerOrderId } }), db.quotationItem.deleteMany({ where: { quotationId } }), db.quotation.deleteMany({ where: { id: quotationId } }), db.inventory.deleteMany({ where: { id: inventoryId } }), db.purchaseOrder.deleteMany({ where: { id: supplierOrderId } }), db.user.deleteMany({ where: { id: { in: [adminId, staffId] } } })])
    } finally {
      await app?.close()
    }
  })

  const api = () => request(app.getHttpServer())
  const stock = async () => (await db.inventory.findUniqueOrThrow({ where: { id: inventoryId } })).quantity

  it("guards document endpoints, related data, registration and production seed routes", async () => {
    for (const path of ["/bills", "/challans", `/orders/${buyerOrderId}`, `/quotations/${quotationId}`, "/reports/billing/summary"]) {
      await api().get(`/api${path}`).expect(401)
    }
    await api().post("/api/auth/local/register").send({}).expect(401)
    await api().post("/api/seed/reset-and-seed").expect(404)
    await api().get("/api/bills").auth(staffToken, { type: "bearer" }).expect(200)
    await api().post("/api/bills").auth(staffToken, { type: "bearer" }).send(billPayload).expect(403)
  })

  it("issues, cancels and reissues against one buyer order and records a retried payment once", async () => {
    const create = (payload: object) => api().post("/api/bills").auth(adminToken, { type: "bearer" }).send(payload)
    const issue = { ...billPayload, requestId: randomUUID(), totalAmount: 0.01 }
    const [first, replay] = await Promise.all([create(issue).expect(201), create(issue).expect(201)])
    expect(replay.body.id).toBe(first.body.id)
    expect(first.body.totalAmount).toBe(61.7)
    await create({ ...issue, code: "different" }).expect(409)
    await api().post(`/api/bills/${first.body.id}/cancel`).auth(adminToken, { type: "bearer" }).send({ reason: "Fixture cancellation" }).expect(200)
    const summary = await api().get(`/api/orders/${buyerOrderId}/summary`).auth(adminToken, { type: "bearer" }).expect(200)
    expect(summary.body.totalBilledAmount).toBe(0)
    const replacement = await create({ ...billPayload, requestId: randomUUID() }).expect(201)
    expect(replacement.body.billNumber).not.toBe(first.body.billNumber)
    await db.quotation.update({ where: { id: quotationId }, data: { companyName: "Renamed buyer" } })
    const historical = await api().get(`/api/bills/${replacement.body.id}`).auth(adminToken, { type: "bearer" }).expect(200)
    expect(historical.body.companyName).toBe("Fixture buyer")
    const filtered = await api()
      .get("/api/bills")
      .query({ search: replacement.body.billNumber, page: 1, limit: 1 })
      .auth(adminToken, { type: "bearer" })
      .expect(200)
    expect(filtered.body.data.map(({ id }: { id: string }) => id)).toEqual([replacement.body.id])

    const pay = (payload: object) => api().post(`/api/bills/${replacement.body.id}/payments`).auth(adminToken, { type: "bearer" }).send(payload)
    const payment = { amount: 12.34, paymentMethod: "CASH", requestId: randomUUID() }
    const payments = await Promise.all([pay(payment).expect(200), pay(payment).expect(200)])
    for (const result of payments) {
      expect(result.body.dueAmount).toBe(49.36)
      expect(result.body.payments).toHaveLength(1)
    }
    await pay({ amount: 49.37, paymentMethod: "CASH" }).expect(400)
    await api().post(`/api/bills/${replacement.body.id}/cancel`).auth(adminToken, { type: "bearer" }).send({ reason: "Paid already" }).expect(400)
    await api()
      .get(`/api/bills/${replacement.body.id}/pdf`)
      .auth(adminToken, { type: "bearer" })
      .expect("Content-Type", /application\/pdf/)
      .expect(200)
    expect(await stock()).toBe(5)
  })

  it("enforces cumulative deliveries, updates stock once and rolls back an oversized retail sale", async () => {
    const create = (quantity: number) =>
      api()
        .post("/api/challans")
        .auth(adminToken, { type: "bearer" })
        .send({
          buyerPurchaseOrderId: buyerOrderId,
          items: [{ inventoryId, quantity }],
          requestId: randomUUID()
        })
    const change = (id: string, status: string) => api().put(`/api/challans/${id}/status`).auth(adminToken, { type: "bearer" }).send({ status })
    const first = await create(2).expect(201)
    expect(await stock()).toBe(5)
    await change(first.body.id, "DELIVERED").expect(409)
    await change(first.body.id, "DISPATCHED").expect(200)
    await change(first.body.id, "DISPATCHED").expect(200)
    expect(await stock()).toBe(3)
    await create(4).expect(400)
    await change(first.body.id, "DELIVERED").expect(200)
    await api()
      .get(`/api/challans/${first.body.id}/pdf`)
      .auth(adminToken, { type: "bearer" })
      .expect("Content-Type", /application\/pdf/)
      .expect(200)

    const competing = await Promise.all([create(3), create(3)])
    expect(competing.map(({ status }) => status).sort()).toEqual([201, 400])
    const second = competing.find(({ status }) => status === 201)!
    await change(second.body.id, "DISPATCHED").expect(200)
    expect(await stock()).toBe(0)
    await change(second.body.id, "RETURNED").expect(200)
    await change(second.body.id, "RETURNED").expect(200)
    expect(await stock()).toBe(3)
    await api()
      .post("/api/retail-sales")
      .auth(adminToken, { type: "bearer" })
      .send({
        paymentMethod: "CASH",
        items: [
          { inventoryId, quantity: 2, unitPrice: 12 },
          { inventoryId, quantity: 2, unitPrice: 12 }
        ]
      })
      .expect(400)
    expect(await stock()).toBe(3)
  })
})
