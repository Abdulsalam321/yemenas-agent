import { Inject, Injectable } from '@nestjs/common';
import { DatabaseService, DbExecutor } from '../../kernel/database.service';
import { Errors } from '../../kernel/errors';
import { AuthContext, RequestContext } from '../../kernel/request-context';
import { AuditService } from '../audit/audit.service';

export interface RoleWithPermissions {
  id: string;
  code: string;
  nameAr: string;
  nameEn: string;
  description: string | null;
  permissions: { code: string; nameAr: string; nameEn: string }[];
}

export interface AdminUserSummary {
  id: string;
  fullName: string;
  username: string;
  email: string | null;
  accountStatus: string;
  emailVerifiedAt: string | null;
  phoneVerifiedAt: string | null;
  roles: string[];
  createdAt: string;
}

@Injectable()
export class AuthorizationService {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) { }

  async getUserRolesAndPermissions(
    userId: string,
    tx?: DbExecutor,
  ): Promise<{ roles: string[]; permissions: string[] }> {
    const exec = tx ?? this.db;
    const roleRows = await exec.query<{ code: string }>(
      `SELECT r.code
       FROM user_roles ur
       JOIN roles r ON r.id = ur.role_id
       WHERE ur.user_id = $1
       ORDER BY r.id ASC`,
      [userId],
    );

    if (roleRows.rows.length === 0) {
      return { roles: [], permissions: [] };
    }

    const permRows = await exec.query<{ code: string }>(
      `SELECT DISTINCT p.code
       FROM user_roles ur
       JOIN role_permissions rp ON rp.role_id = ur.role_id
       JOIN permissions p ON p.id = rp.permission_id
       WHERE ur.user_id = $1
       ORDER BY p.code ASC`,
      [userId],
    );

    return {
      roles: roleRows.rows.map((r) => r.code),
      permissions: permRows.rows.map((p) => p.code),
    };
  }

  /**
   * Central Policy Engine — Gate 1 (Account State) + Gate 3 (Platform RBAC).
   * Fail-closed (Default Deny). Gate 2 (Blocks) and Gate 5 (ReBAC Visibility) live in RebacService;
   * Gate 4 (Group/Page Resource Roles) arrives in R4.
   *
   * Action types:
   *  - read:   viewing content
   *  - safety: protective actions always allowed to restricted users (block, unblock, unfollow,
   *            unfriend, reject/cancel requests, tightening privacy)
   *  - write:  initiating social/content actions (denied while restricted)
   *  - admin:  privileged platform actions (denied while restricted)
   */
  assertAccountCanPerform(auth: AuthContext, actionType: 'read' | 'safety' | 'write' | 'admin'): void {
    if (auth.accountStatus === 'suspended') {
      throw Errors.forbidden('ACCOUNT_SUSPENDED', 'Account is suspended.', 'الحساب موقوف حاليًا.');
    }
    if (auth.accountStatus === 'deleted_anonymized') {
      throw Errors.forbidden('ACCOUNT_DELETED', 'Account has been deleted.', 'تم حذف الحساب نهائيًا.');
    }
    if (auth.accountStatus === 'pending_verification') {
      throw Errors.forbidden(
        'ACCOUNT_NOT_VERIFIED',
        'Please verify your account before performing this action.',
        'يرجى تفعيل الحساب قبل تنفيذ هذه العملية.',
      );
    }
    if (auth.accountStatus === 'deactivated') {
      throw Errors.forbidden('ACCOUNT_DEACTIVATED', 'Account is deactivated.', 'الحساب معطل مؤقتًا.');
    }
    if (auth.accountStatus === 'restricted' && (actionType === 'write' || actionType === 'admin')) {
      throw Errors.forbidden(
        'ACCOUNT_RESTRICTED',
        'Account is temporarily restricted from write actions.',
        'الحساب مقيد مؤقتًا عن تنفيذ عمليات الكتابة.',
      );
    }
  }

  hasPermission(auth: AuthContext, permission: string): boolean {
    return auth.permissions.includes(permission);
  }

  highestRole(roles: string[]): string | null {
    if (roles.includes('SUPER_ADMIN')) return 'SUPER_ADMIN';
    if (roles.includes('ADMIN')) return 'ADMIN';
    if (roles.includes('MODERATOR')) return 'MODERATOR';
    return null;
  }

  async listRolesWithPermissions(): Promise<RoleWithPermissions[]> {
    const rolesRes = await this.db.query<{
      id: string | number;
      code: string;
      name_ar: string;
      name_en: string;
      description: string | null;
    }>(`SELECT id, code, name_ar, name_en, description FROM roles ORDER BY id ASC`);

    const permsRes = await this.db.query<{
      role_id: string | number;
      code: string;
      name_ar: string;
      name_en: string;
    }>(
      `SELECT rp.role_id, p.code, p.name_ar, p.name_en
       FROM role_permissions rp
       JOIN permissions p ON p.id = rp.permission_id
       ORDER BY p.code ASC`,
    );

    const byRole = new Map<string, { code: string; nameAr: string; nameEn: string }[]>();
    for (const p of permsRes.rows) {
      const rid = String(p.role_id);
      if (!byRole.has(rid)) byRole.set(rid, []);
      byRole.get(rid)!.push({ code: p.code, nameAr: p.name_ar, nameEn: p.name_en });
    }

    return rolesRes.rows.map((r) => ({
      id: String(r.id),
      code: r.code,
      nameAr: r.name_ar,
      nameEn: r.name_en,
      description: r.description,
      permissions: byRole.get(String(r.id)) ?? [],
    }));
  }

  async listUsers(queryText?: string, limit = 25): Promise<AdminUserSummary[]> {
    const safeLimit = Math.min(Math.max(limit, 1), 50);
    const params: unknown[] = [];
    let whereSql = '';

    if (queryText && queryText.trim().length > 0) {
      params.push(`%${queryText.trim().toLowerCase()}%`);
      whereSql = `WHERE LOWER(u.username) LIKE $1 OR LOWER(u.full_name) LIKE $1 OR LOWER(COALESCE(u.email, '')) LIKE $1`;
    }

    params.push(safeLimit);
    const usersRes = await this.db.query<{
      id: string | number;
      full_name: string;
      username: string;
      email: string | null;
      account_status: string;
      email_verified_at: string | Date | null;
      phone_verified_at: string | Date | null;
      created_at: string | Date;
    }>(
      `SELECT u.id, u.full_name, u.username, u.email, u.account_status,
              u.email_verified_at, u.phone_verified_at, u.created_at
       FROM users u
       ${whereSql}
       ORDER BY u.id DESC
       LIMIT $${params.length}`,
      params,
    );

    const results: AdminUserSummary[] = [];
    for (const u of usersRes.rows) {
      const { roles } = await this.getUserRolesAndPermissions(String(u.id));
      results.push({
        id: String(u.id),
        fullName: u.full_name,
        username: u.username,
        email: u.email,
        accountStatus: u.account_status,
        emailVerifiedAt: u.email_verified_at ? new Date(u.email_verified_at).toISOString() : null,
        phoneVerifiedAt: u.phone_verified_at ? new Date(u.phone_verified_at).toISOString() : null,
        roles,
        createdAt: new Date(u.created_at).toISOString(),
      });
    }
    return results;
  }

  async assignRole(
    actor: AuthContext,
    targetUserId: string,
    roleCode: 'SUPER_ADMIN' | 'ADMIN' | 'MODERATOR',
    reason: string | undefined,
    ctx: RequestContext,
  ): Promise<{ userId: string; roles: string[] }> {
    this.assertAccountCanPerform(actor, 'admin');

    // Enforce strict privilege boundary: ADMIN can assign MODERATOR only; SUPER_ADMIN can assign ADMIN / SUPER_ADMIN
    if (roleCode === 'MODERATOR') {
      if (!this.hasPermission(actor, 'roles:assign:moderator') && !this.hasPermission(actor, 'roles:assign:admin')) {
        throw Errors.forbidden(
          'ROLE_ASSIGN_FORBIDDEN',
          'Insufficient permissions to assign MODERATOR role.',
          'ليست لديك صلاحية تعيين دور مشرف.',
        );
      }
    } else if (!this.hasPermission(actor, 'roles:assign:admin')) {
      throw Errors.forbidden(
        'ROLE_ASSIGN_ADMIN_FORBIDDEN',
        'Only SUPER_ADMIN can assign ADMIN or SUPER_ADMIN roles.',
        'يحق لمدير النظام الأعلى فقط تعيين أدوار المدير أو مدير النظام الأعلى.',
      );
    }

    return this.db.transaction(async (tx) => {
      const targetRes = await tx.query<{ id: string | number; account_status: string }>(
        `SELECT id, account_status FROM users WHERE id = $1`,
        [targetUserId],
      );
      if (targetRes.rows.length === 0) {
        throw Errors.notFound('Target user not found.', 'المستخدم المستهدف غير موجود.');
      }
      if (targetRes.rows[0].account_status !== 'active') {
        throw Errors.conflict(
          'TARGET_USER_NOT_ACTIVE',
          'Platform roles can only be assigned to active verified accounts.',
          'لا يمكن إسناد أدوار إدارية إلا لحساب نشط ومفعّل.',
        );
      }

      const roleRes = await tx.query<{ id: string | number; code: string }>(
        `SELECT id, code FROM roles WHERE code = $1`,
        [roleCode],
      );
      if (roleRes.rows.length === 0) {
        throw Errors.notFound('Role not found.', 'الدور غير موجود.');
      }

      const before = await this.getUserRolesAndPermissions(targetUserId, tx);
      if (before.roles.includes(roleCode)) {
        throw Errors.conflict('ROLE_ALREADY_ASSIGNED', 'User already has this role.', 'المستخدم يمتلك هذا الدور بالفعل.');
      }

      await tx.query(
        `INSERT INTO user_roles (user_id, role_id, assigned_by) VALUES ($1, $2, $3)`,
        [targetUserId, roleRes.rows[0].id, actor.userId],
      );

      const after = await this.getUserRolesAndPermissions(targetUserId, tx);

      await this.audit.record(
        {
          actorUserId: actor.userId,
          actorRoleSnapshot: this.highestRole(actor.roles),
          actionCode: 'ROLE_ASSIGNED',
          targetType: 'user',
          targetId: targetUserId,
          reason: reason ?? `Assigned role ${roleCode}`,
          beforeData: { roles: before.roles },
          afterData: { roles: after.roles },
          ipAddress: ctx.ipAddress,
          requestId: ctx.requestId,
        },
        tx,
      );

      return { userId: targetUserId, roles: after.roles };
    });
  }

  async revokeRole(
    actor: AuthContext,
    targetUserId: string,
    roleCode: 'SUPER_ADMIN' | 'ADMIN' | 'MODERATOR',
    reason: string | undefined,
    ctx: RequestContext,
  ): Promise<{ userId: string; roles: string[] }> {
    this.assertAccountCanPerform(actor, 'admin');

    if (roleCode === 'MODERATOR') {
      if (!this.hasPermission(actor, 'roles:assign:moderator') && !this.hasPermission(actor, 'roles:assign:admin')) {
        throw Errors.forbidden(
          'ROLE_REVOKE_FORBIDDEN',
          'Insufficient permissions to revoke MODERATOR role.',
          'ليست لديك صلاحية سحب دور المشرف.',
        );
      }
    } else if (!this.hasPermission(actor, 'roles:assign:admin')) {
      throw Errors.forbidden(
        'ROLE_REVOKE_ADMIN_FORBIDDEN',
        'Only SUPER_ADMIN can revoke ADMIN or SUPER_ADMIN roles.',
        'يحق لمدير النظام الأعلى فقط سحب أدوار المدير أو مدير النظام الأعلى.',
      );
    }

    return this.db.transaction(async (tx) => {
      const roleRes = await tx.query<{ id: string | number }>(
        `SELECT id FROM roles WHERE code = $1`,
        [roleCode],
      );
      if (roleRes.rows.length === 0) {
        throw Errors.notFound('Role not found.', 'الدور غير موجود.');
      }

      const before = await this.getUserRolesAndPermissions(targetUserId, tx);
      if (!before.roles.includes(roleCode)) {
        throw Errors.notFound('User does not hold this role.', 'المستخدم لا يحمل هذا الدور.');
      }

      // Governance invariant: platform must ALWAYS retain at least one active SUPER_ADMIN
      if (roleCode === 'SUPER_ADMIN') {
        const countRes = await tx.query<{ cnt: string | number }>(
          `SELECT COUNT(*) AS cnt
           FROM user_roles ur
           JOIN roles r ON r.id = ur.role_id
           JOIN users u ON u.id = ur.user_id
           WHERE r.code = 'SUPER_ADMIN' AND u.account_status = 'active'`,
        );
        if (Number(countRes.rows[0].cnt) <= 1) {
          throw Errors.conflict(
            'LAST_SUPER_ADMIN_PROTECTED',
            'Cannot revoke the last active SUPER_ADMIN in the platform.',
            'لا يمكن سحب صلاحية آخر مدير نظام أعلى نشط في المنصة.',
          );
        }
      }

      await tx.query(`DELETE FROM user_roles WHERE user_id = $1 AND role_id = $2`, [
        targetUserId,
        roleRes.rows[0].id,
      ]);

      const after = await this.getUserRolesAndPermissions(targetUserId, tx);

      await this.audit.record(
        {
          actorUserId: actor.userId,
          actorRoleSnapshot: this.highestRole(actor.roles),
          actionCode: 'ROLE_REVOKED',
          targetType: 'user',
          targetId: targetUserId,
          reason: reason ?? `Revoked role ${roleCode}`,
          beforeData: { roles: before.roles },
          afterData: { roles: after.roles },
          ipAddress: ctx.ipAddress,
          requestId: ctx.requestId,
        },
        tx,
      );

      return { userId: targetUserId, roles: after.roles };
    });
  }
}
