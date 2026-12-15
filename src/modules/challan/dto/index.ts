import { Type } from "class-transformer"
import { ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsDateString, IsIn, IsInt, IsNotEmpty, IsOptional, IsString, IsUUID, Max, MaxLength, Min, ValidateNested } from "class-validator"
import { ChallanStatus } from "@prisma/client"

export class ChallanItemDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  inventoryId: string

  @IsInt()
  @Min(1)
  @Max(2147483647)
  quantity: number
}

class ChallanDetailsDto {
  @IsOptional()
  @IsDateString()
  dispatchDate?: string

  @IsOptional()
  @IsDateString()
  deliveryDate?: string

  @IsOptional()
  @IsString()
  @MaxLength(500)
  deliveryAddress?: string

  @IsOptional()
  @IsString()
  @MaxLength(500)
  transportDetails?: string

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string
}

export class CreateChallanDto extends ChallanDetailsDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  buyerPurchaseOrderId: string

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(250)
  @ArrayUnique((item: ChallanItemDto) => item?.inventoryId)
  @ValidateNested({ each: true })
  @Type(() => ChallanItemDto)
  items: ChallanItemDto[]

  @IsOptional()
  @IsIn(["DRAFT", "DISPATCHED"])
  status?: "DRAFT" | "DISPATCHED"

  @IsOptional()
  @IsUUID()
  requestId?: string
}

export class UpdateChallanDto extends ChallanDetailsDto {
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(250)
  @ArrayUnique((item: ChallanItemDto) => item?.inventoryId)
  @ValidateNested({ each: true })
  @Type(() => ChallanItemDto)
  items?: ChallanItemDto[]
}

export class UpdateChallanStatusDto {
  @IsIn(["DISPATCHED", "DELIVERED", "RETURNED", "REJECTED", "CANCELLED"])
  status: Exclude<ChallanStatus, "DRAFT">

  @IsOptional()
  @IsString()
  @MaxLength(250)
  recipientName?: string
}

export class DispatchBPODto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  buyerPurchaseOrderId: string

  @IsOptional()
  @IsIn(["DISPATCHED"])
  status?: "DISPATCHED"

  @IsOptional()
  @IsUUID()
  requestId?: string
}

export class GetChallansQueryDto {
  @IsOptional()
  @IsIn([...Object.values(ChallanStatus), "ALL"])
  status?: ChallanStatus | "ALL"

  @IsOptional()
  @IsString()
  @MaxLength(200)
  search?: string

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1000000)
  page?: number

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number

  @IsOptional()
  @IsIn(["createdAt", "dispatchDate", "deliveryDate", "challanNumber"])
  sortBy?: "createdAt" | "dispatchDate" | "deliveryDate" | "challanNumber"

  @IsOptional()
  @IsIn(["asc", "desc"])
  sortOrder?: "asc" | "desc"
}
