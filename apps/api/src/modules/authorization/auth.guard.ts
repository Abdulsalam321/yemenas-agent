import { CanActivate, ExecutionContext, Inject, Injectable } from '@nestjs/common';
import { Errors } from '../../kernel/errors';
import { YamnaRequest } from '../../kernel/request-context';
import { SessionAuthenticatorService } from './session-authenticator.service';

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    @Inject(SessionAuthenticatorService) private readonly sessionAuth: SessionAuthenticatorService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<YamnaRequest>();
    const authHeader = req.header('authorization');
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      throw Errors.unauthorized('AUTH_MISSING_TOKEN', 'Missing Bearer access token.', 'رمز الوصول مفقود.');
    }

    const rawToken = authHeader.slice(7).trim();
    req.auth = await this.sessionAuth.authenticateAccessToken(rawToken);
    return true;
  }
}
