import { Body, Controller, DefaultValuePipe, Get, HttpCode, HttpStatus, Param, ParseIntPipe, Post, Query, StreamableFile, UseGuards, UsePipes, ValidationPipe } from "@nestjs/common"
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger"
import { ActiveUserGuard, RequireRoles } from "../auth/active-user.guard"
import { GetCurrentUser } from "../auth/auth.decorator"
import { AccessTokenGuard } from "../auth/auth.guard"
import { BillService } from "./bill.service"
import { AddPaymentDto, BillSearchDto, CancelBillDto, CreateBillDto } from "./dto"

@ApiTags("Bills")
@ApiBearerAuth()
@Controller("bills")
@UseGuards(AccessTokenGuard, ActiveUserGuard)
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
export class BillController {
  constructor(private readonly billService: BillService) {}

  @Post()
  @RequireRoles("ADMIN", "MANAGER")
  create(@GetCurrentUser("id") userId: string, @Body() dto: CreateBillDto) {
    return this.billService.create(dto, userId)
  }

  @Get()
  findAll(@Query() dto: BillSearchDto) {
    return this.billService.findAll(dto)
  }

  @Get("stats")
  getStats() {
    return this.billService.getStats()
  }

  @Get("recent")
  getRecentBills(@Query("limit", new DefaultValuePipe(10), ParseIntPipe) limit: number) {
    return this.billService.getRecentBills(limit)
  }

  @Get("available-pos")
  getAvailableBuyerPOs() {
    return this.billService.getAvailableBuyerPOs()
  }

  @Get("by-buyer-po/:buyerPOId")
  getBillsByBuyerPO(@Param("buyerPOId") buyerPOId: string) {
    return this.billService.getBillsByBuyerPO(buyerPOId)
  }

  @Get(":id")
  findOne(@Param("id") id: string) {
    return this.billService.findOne(id)
  }

  @Get(":id/pdf")
  async getPdf(@Param("id") id: string) {
    const pdf = await this.billService.generatePdf(id)
    return new StreamableFile(pdf, {
      type: "application/pdf",
      disposition: 'attachment; filename="bill.pdf"'
    })
  }

  @Post(":id/payments")
  @HttpCode(HttpStatus.OK)
  @RequireRoles("ADMIN", "MANAGER")
  addPayment(@Param("id") id: string, @GetCurrentUser("id") userId: string, @Body() dto: AddPaymentDto) {
    return this.billService.addPayment(id, dto, userId)
  }

  @Post(":id/cancel")
  @HttpCode(HttpStatus.OK)
  @RequireRoles("ADMIN", "MANAGER")
  cancel(@Param("id") id: string, @GetCurrentUser("id") userId: string, @Body() dto: CancelBillDto) {
    return this.billService.cancel(id, dto, userId)
  }
}
