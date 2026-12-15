import { Body, Controller, Get, Param, Post, Put, Query, StreamableFile, UseGuards, UsePipes, ValidationPipe } from "@nestjs/common"
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger"
import { ActiveUserGuard, RequireRoles } from "../auth/active-user.guard"
import { GetCurrentUser } from "../auth/auth.decorator"
import { AccessTokenGuard } from "../auth/auth.guard"
import { ChallanService } from "./challan.service"
import { CreateChallanDto, DispatchBPODto, GetChallansQueryDto, UpdateChallanDto, UpdateChallanStatusDto } from "./dto"

@ApiTags("Challans")
@ApiBearerAuth()
@Controller("challans")
@UseGuards(AccessTokenGuard, ActiveUserGuard)
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
export class ChallanController {
  constructor(private readonly challanService: ChallanService) {}

  @Get("pending-bpos")
  getPendingBPOs() {
    return this.challanService.getPendingBPOs()
  }

  @Get("dispatch-summary")
  getDispatchSummary() {
    return this.challanService.getDispatchSummary()
  }

  @Post("dispatch-bpo")
  @RequireRoles("ADMIN", "MANAGER")
  markAsDispatched(@Body() dto: DispatchBPODto, @GetCurrentUser("id") userId: string) {
    return this.challanService.markAsDispatched(dto, userId)
  }

  @Get("bpo/:bpoId/details")
  getBuyerOrderDetails(@Param("bpoId") bpoId: string) {
    return this.challanService.getBuyerOrderDetails(bpoId)
  }

  @Get("bpo/:bpoId/challans")
  getChallansByBPO(@Param("bpoId") bpoId: string) {
    return this.challanService.getChallansByBPOId(bpoId)
  }

  @Get()
  getAllChallans(@Query() dto: GetChallansQueryDto) {
    return this.challanService.getAllChallans(dto)
  }

  @Post()
  @RequireRoles("ADMIN", "MANAGER")
  createChallan(@Body() dto: CreateChallanDto, @GetCurrentUser("id") userId: string) {
    return this.challanService.createChallan(dto, userId)
  }

  @Get(":id")
  getChallanById(@Param("id") id: string) {
    return this.challanService.getChallanById(id)
  }

  @Get(":id/pdf")
  async getPdf(@Param("id") id: string) {
    const pdf = await this.challanService.generatePdf(id)
    return new StreamableFile(pdf, {
      type: "application/pdf",
      disposition: 'attachment; filename="challan.pdf"'
    })
  }

  @Put(":id")
  @RequireRoles("ADMIN", "MANAGER")
  updateDraft(@Param("id") id: string, @Body() dto: UpdateChallanDto, @GetCurrentUser("id") userId: string) {
    return this.challanService.updateDraft(id, dto, userId)
  }

  @Put(":id/status")
  @RequireRoles("ADMIN", "MANAGER")
  updateChallanStatus(@Param("id") id: string, @Body() dto: UpdateChallanStatusDto, @GetCurrentUser("id") userId: string) {
    return this.challanService.updateChallanStatus(id, dto, userId)
  }
}
