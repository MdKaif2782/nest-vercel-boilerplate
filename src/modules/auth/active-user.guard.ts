import { CanActivate, ExecutionContext, ForbiddenException, Injectable, SetMetadata, UnauthorizedException } from "@nestjs/common"
import { Reflector } from "@nestjs/core"
import { UserRole } from "@prisma/client"
import { DatabaseService } from "../database/database.service"

const ROLES = Symbol("required-roles")
export const RequireRoles = (...roles: UserRole[]) => SetMetadata(ROLES, roles)

@Injectable()
export class ActiveUserGuard implements CanActivate {
  constructor(
    private readonly database: DatabaseService,
    private readonly reflector: Reflector
  ) {}

  async canActivate(context: ExecutionContext) {
    const id = context.switchToHttp().getRequest().user?.id
    if (!id) throw new UnauthorizedException()

    const user = await this.database.user.findUnique({
      where: { id },
      select: { role: true }
    })
    if (!user) throw new UnauthorizedException()

    const roles = this.reflector.getAllAndOverride<UserRole[]>(ROLES, [context.getHandler(), context.getClass()])
    if (roles && !roles.includes(user.role)) throw new ForbiddenException()

    return true
  }
}
