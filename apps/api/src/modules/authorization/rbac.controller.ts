import { Body, Controller, Delete, Get, Inject, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { Errors } from '../../kernel/errors';
import { YamnaRequest } from '../../kernel/request-context';
import { AuthGuard } from './auth.guard';
import { AuthorizationService } from './authorization.service';
import { RequireAnyPermission, RequirePermission } from './permission.decorator';
import { PermissionGuard } from './permission.guard';

const assignRoleSchema = z
  .object({
    roleCode: z.enum(['SUPER_ADMIN', 'ADMIN', 'MODERATOR']),
    reason: z.string().trim().min(3).max(300).optional(),
  })
  .strict();

const roleCodeParamSchema = z.enum(['SUPER_ADMIN', 'ADMIN', 'MODERATOR']);

@Controller('admin')
@UseGuards(AuthGuard, PermissionGuard)
export class RbacController {
  constructor(@Inject(AuthorizationService) private readonly authz: AuthorizationService) {}

  @Get('roles')
  @RequireAnyPermission('roles:assign:moderator', 'roles:assign:admin')
  async listRoles() {
    return this.authz.listRolesWithPermissions();
  }

  @Get('users')
  @RequirePermission('users:manage')
  async listUsers(@Query('q') q?: string, @Query('limit') limitRaw?: string) {
    const limit = limitRaw ? Number(limitRaw) : 25;
    return this.authz.listUsers(q, Number.isFinite(limit) ? limit : 25);
  }

  @Post('users/:userId/roles')
  @RequireAnyPermission('roles:assign:moderator', 'roles:assign:admin')
  async assignRole(@Req() req: YamnaRequest, @Param('userId') userId: string, @Body() body: unknown) {
    if (!/^\d+$/.test(userId)) {
      throw Errors.validation([{ path: 'userId', message: 'Invalid user ID' }]);
    }
    const parsed = assignRoleSchema.parse(body);
    return this.authz.assignRole(req.auth!, userId, parsed.roleCode, parsed.reason, req.ctx);
  }

  @Delete('users/:userId/roles/:roleCode')
  @RequireAnyPermission('roles:assign:moderator', 'roles:assign:admin')
  async revokeRole(
    @Req() req: YamnaRequest,
    @Param('userId') userId: string,
    @Param('roleCode') roleCodeRaw: string,
    @Query('reason') reason?: string,
  ) {
    if (!/^\d+$/.test(userId)) {
      throw Errors.validation([{ path: 'userId', message: 'Invalid user ID' }]);
    }
    const roleCode = roleCodeParamSchema.parse(roleCodeRaw);
    return this.authz.revokeRole(req.auth!, userId, roleCode, reason, req.ctx);
  }
}
