import { Type } from "class-transformer"
import { IsDateString, IsEnum, IsIn, IsInt, IsNotEmpty, IsNumber, IsOptional, IsString, IsUUID, Max, MaxLength, Min } from "class-validator"
import { BillStatus, PaymentMethod } from "@prisma/client"

export class CreateBillDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  buyerPOId: string

  @IsString()
  @MaxLength(100)
  vatRegNo: string

  @IsString()
  @MaxLength(100)
  code: string

  @IsString()
  @MaxLength(100)
  vendorNo: string

  @IsOptional()
  @IsDateString()
  billDate?: string

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string

  @IsOptional()
  @IsUUID()
  requestId?: string
}

export class AddPaymentDto {
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(999999999999.99)
  amount: number

  @IsEnum(PaymentMethod)
  paymentMethod: PaymentMethod

  @IsOptional()
  @IsString()
  @MaxLength(100)
  reference?: string

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  notes?: string

  @IsOptional()
  @IsUUID()
  requestId?: string
}

export class CancelBillDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  reason: string
}

export class BillSearchDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1000000)
  page = 1

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit = 10

  @IsOptional()
  @IsString()
  @MaxLength(200)
  search?: string

  @IsOptional()
  @IsEnum(BillStatus)
  status?: BillStatus

  @IsOptional()
  @IsIn(["billNumber", "billDate", "totalAmount", "dueAmount"])
  sortBy: "billNumber" | "billDate" | "totalAmount" | "dueAmount" = "billDate"

  @IsOptional()
  @IsIn(["asc", "desc"])
  sortOrder: "asc" | "desc" = "desc"
}
