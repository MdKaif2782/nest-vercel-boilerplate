import { Test, TestingModule } from "@nestjs/testing"
import { ActiveUserGuard } from "../auth/active-user.guard"
import { BillController } from "./bill.controller"
import { BillService } from "./bill.service"

describe("BillController", () => {
  let controller: BillController

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [BillController],
      providers: [{ provide: BillService, useValue: {} }]
    })
      .overrideGuard(ActiveUserGuard)
      .useValue({ canActivate: () => true })
      .compile()

    controller = module.get<BillController>(BillController)
  })

  it("should be defined", () => {
    expect(controller).toBeDefined()
  })
})
