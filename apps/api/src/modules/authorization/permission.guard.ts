import { CanActivate, ExecutionContext, Inject, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Errors } from '../../kernel/errors';
import { YamnaRequest } from '../../kernel/request-context';
import { AuthorizationService } from './authorization.service';
import { REQUIRED_ANY_PERMISSION_KEY, REQUIRED_PERMISSIONS_KEY } from './permission.decorator';

@Injectable()
export class PermissionGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(AuthorizationService) private readonly authz: AuthorizationService,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<YamnaRequest>();
    const auth = req.auth;
    if (!auth) {
      throw Errors.unauthorized();
    }

    const requiredAll =
      this.reflector.getAllAndOverride<string[]>(REQUIRED_PERMISSIONS_KEY, [
        context.getHandler(),
        context.getClass(),
      ]) ?? [];

    const requiredAny =
      this.reflector.getAllAndOverride<string[]>(REQUIRED_ANY_PERMISSION_KEY, [
        context.getHandler(),
        context.getClass(),
      ]) ?? [];

    if (requiredAll.length === 0 && requiredAny.length === 0) {
      return true;
    }

    this.authz.assertAccountCanPerform(auth, 'admin');

    for (const perm of requiredAll) {
      if (!this.authz.hasPermission(auth, perm)) {
        throw Errors.forbidden(
          'INSUFFICIENT_PERMISSION',
          `Missing required permission: ${perm}`,
          'ليست لديك الصلاحية المطلوبة لإتمام هذه العملية.',
        );
      }
    }

    if (requiredAny.length > 0 && !requiredAny.some((p) => this.authz.hasPermission(auth, p))) {
      throw Errors.forbidden(
        'INSUFFICIENT_PERMISSION',
        `Requires one of permissions: ${requiredAny.join(', ')}`,
        'ليست لديك الصلاحية المطلوبة لإتمام هذه العملية.',
      );
    }

    return true;
  }
}
