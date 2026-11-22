import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Inject, Param, Patch, Post, Req, UseGuards } from '@nestjs/common';
import { Errors } from '../../kernel/errors';
import { YamnaRequest } from '../../kernel/request-context';
import { AuthGuard } from '../authorization/auth.guard';
import { RequirePermission } from '../authorization/permission.decorator';
import { PermissionGuard } from '../authorization/permission.guard';
import {
  changePasswordSchema,
  confirmEmailVerifySchema,
  confirmPhoneOtpSchema,
  disable2faSchema,
  enable2faSchema,
  forgotPasswordSchema,
  loginSchema,
  logoutSchema,
  passwordConfirmSchema,
  refreshSchema,
  registerSchema,
  requestEmailVerifySchema,
  requestPhoneOtpSchema,
  resetPasswordSchema,
  updateLanguageSchema,
} from './identity.schemas';
import { IdentityService } from './identity.service';

@Controller()
export class IdentityController {
  constructor(@Inject(IdentityService) private readonly identity: IdentityService) {}

  @Post('auth/register')
  async register(@Req() req: YamnaRequest, @Body() body: unknown) {
    const parsed = registerSchema.parse(body);
    return this.identity.register(parsed, req.ctx);
  }

  @Post('auth/verify/phone/request')
  @HttpCode(HttpStatus.OK)
  async requestPhoneOtp(@Req() req: YamnaRequest, @Body() body: unknown) {
    const parsed = requestPhoneOtpSchema.parse(body);
    return this.identity.requestPhoneOtp(parsed.phoneE164, req.ctx);
  }

  @Post('auth/verify/phone/confirm')
  @HttpCode(HttpStatus.OK)
  async confirmPhoneOtp(@Req() req: YamnaRequest, @Body() body: unknown) {
    const parsed = confirmPhoneOtpSchema.parse(body);
    return this.identity.confirmPhoneOtp(parsed.phoneE164, parsed.code, req.ctx);
  }

  @Post('auth/verify/email/request')
  @HttpCode(HttpStatus.OK)
  async requestEmailVerify(@Req() req: YamnaRequest, @Body() body: unknown) {
    const parsed = requestEmailVerifySchema.parse(body);
    return this.identity.requestEmailVerification(parsed.email, req.ctx);
  }

  @Post('auth/verify/email/confirm')
  @HttpCode(HttpStatus.OK)
  async confirmEmailVerify(@Req() req: YamnaRequest, @Body() body: unknown) {
    const parsed = confirmEmailVerifySchema.parse(body);
    return this.identity.confirmEmailVerification(parsed.email, parsed.token, req.ctx);
  }

  @Post('auth/login')
  @HttpCode(HttpStatus.OK)
  async login(@Req() req: YamnaRequest, @Body() body: unknown) {
    const parsed = loginSchema.parse(body);
    return this.identity.login(parsed, req.ctx);
  }

  @Post('auth/refresh')
  @HttpCode(HttpStatus.OK)
  async refresh(@Req() req: YamnaRequest, @Body() body: unknown) {
    const parsed = refreshSchema.parse(body);
    return this.identity.refresh(parsed.refreshToken, req.ctx);
  }

  @Post('auth/logout')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthGuard)
  async logout(@Req() req: YamnaRequest, @Body() body: unknown) {
    const parsed = logoutSchema.parse(body ?? {});
    return this.identity.logout(req.auth!, parsed.allSessions, req.ctx);
  }

  @Get('auth/sessions')
  @UseGuards(AuthGuard)
  async listSessions(@Req() req: YamnaRequest) {
    return this.identity.listSessions(req.auth!);
  }

  @Delete('auth/sessions/:sessionId')
  @UseGuards(AuthGuard)
  async revokeSession(@Req() req: YamnaRequest, @Param('sessionId') sessionId: string) {
    if (!/^\d+$/.test(sessionId)) {
      throw Errors.validation([{ path: 'sessionId', message: 'Invalid session ID' }]);
    }
    return this.identity.revokeSession(req.auth!, sessionId);
  }

  @Get('auth/me')
  @UseGuards(AuthGuard)
  async me(@Req() req: YamnaRequest) {
    return this.identity.getMe(req.auth!);
  }

  @Patch('users/me/language')
  @UseGuards(AuthGuard)
  async updateLanguage(@Req() req: YamnaRequest, @Body() body: unknown) {
    const parsed = updateLanguageSchema.parse(body);
    return this.identity.updatePreferredLanguage(req.auth!, parsed.preferredLanguage);
  }

  @Post('auth/password/forgot')
  @HttpCode(HttpStatus.OK)
  async forgotPassword(@Req() req: YamnaRequest, @Body() body: unknown) {
    const parsed = forgotPasswordSchema.parse(body);
    return this.identity.forgotPassword(parsed.channel, parsed.target, req.ctx);
  }

  @Post('auth/password/reset')
  @HttpCode(HttpStatus.OK)
  async resetPassword(@Req() req: YamnaRequest, @Body() body: unknown) {
    const parsed = resetPasswordSchema.parse(body);
    return this.identity.resetPassword(parsed.channel, parsed.target, parsed.token, parsed.newPassword, req.ctx);
  }

  @Post('auth/password/change')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthGuard)
  async changePassword(@Req() req: YamnaRequest, @Body() body: unknown) {
    const parsed = changePasswordSchema.parse(body);
    return this.identity.changePassword(req.auth!, parsed.currentPassword, parsed.newPassword, req.ctx);
  }

  @Post('auth/2fa/setup')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthGuard)
  async setupTwoFactor(@Req() req: YamnaRequest) {
    return this.identity.setupTwoFactor(req.auth!);
  }

  @Post('auth/2fa/enable')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthGuard)
  async enableTwoFactor(@Req() req: YamnaRequest, @Body() body: unknown) {
    const parsed = enable2faSchema.parse(body);
    return this.identity.enableTwoFactor(req.auth!, parsed.totpCode, req.ctx);
  }

  @Post('auth/2fa/disable')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthGuard)
  async disableTwoFactor(@Req() req: YamnaRequest, @Body() body: unknown) {
    const parsed = disable2faSchema.parse(body);
    return this.identity.disableTwoFactor(
      req.auth!,
      parsed.currentPassword,
      parsed.totpCode,
      parsed.recoveryCode,
      req.ctx,
    );
  }

  @Post('users/me/deactivate')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthGuard)
  async deactivate(@Req() req: YamnaRequest, @Body() body: unknown) {
    const parsed = passwordConfirmSchema.parse(body);
    return this.identity.deactivateAccount(req.auth!, parsed.currentPassword, req.ctx);
  }

  @Post('users/me/delete-request')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthGuard)
  async requestDeletion(@Req() req: YamnaRequest, @Body() body: unknown) {
    const parsed = passwordConfirmSchema.parse(body);
    return this.identity.requestPermanentDeletion(req.auth!, parsed.currentPassword, req.ctx);
  }

  @Post('users/me/delete-cancel')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthGuard)
  async cancelDeletion(@Req() req: YamnaRequest) {
    return this.identity.cancelPermanentDeletion(req.auth!, req.ctx);
  }

  @Post('admin/users/:userId/execute-anonymization')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthGuard, PermissionGuard)
  @RequirePermission('users:manage')
  async executeAnonymization(@Req() req: YamnaRequest, @Param('userId') userId: string) {
    if (!/^\d+$/.test(userId)) {
      throw Errors.validation([{ path: 'userId', message: 'Invalid user ID' }]);
    }
    return this.identity.executeAccountAnonymization(req.auth!, userId, req.ctx);
  }
}
