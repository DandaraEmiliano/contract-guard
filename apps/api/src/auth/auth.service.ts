import { Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { AuditLogService } from '../audit-log/audit-log.service';
import { DatabaseService } from '../database/database.service';
import { AuthenticatedUser, JwtPayload, Role } from './auth.types';
import { verifyPassword } from './password';

// Verifying against a dummy hash keeps response time similar for unknown e-mails.
const DUMMY_HASH = 'scrypt$16384$AAAAAAAAAAAAAAAAAAAAAA==$' + Buffer.alloc(64).toString('base64');

@Injectable()
export class AuthService {
  constructor(
    private readonly db: DatabaseService,
    private readonly jwt: JwtService,
    private readonly auditLog: AuditLogService,
  ) {}

  async login(email: string, password: string): Promise<{ accessToken: string; user: AuthenticatedUser }> {
    const rows = await this.db.query<{ id: string; email: string; display_name: string; password_hash: string; role: Role; regional_code: string }>(
      'SELECT id, email, display_name, password_hash, role, regional_code FROM core.users WHERE email = lower($1)',
      [email],
    );
    const row = rows[0];
    const valid = await verifyPassword(password, row?.password_hash ?? DUMMY_HASH);
    if (!row || !valid) {
      await this.auditLog.record({ actorId: null, action: 'LOGIN_FAILED', entityType: 'user', entityId: null, details: { email: email.toLowerCase() } });
      throw new UnauthorizedException('Invalid credentials');
    }
    const user: AuthenticatedUser = { id: row.id, email: row.email, displayName: row.display_name, role: row.role, regionalCode: row.regional_code };
    const payload: JwtPayload = { sub: user.id, email: user.email, name: user.displayName, role: user.role, regional: user.regionalCode };
    await this.auditLog.record({ actorId: user.id, action: 'LOGIN_SUCCEEDED', entityType: 'user', entityId: user.id });
    return { accessToken: await this.jwt.signAsync(payload), user };
  }
}
