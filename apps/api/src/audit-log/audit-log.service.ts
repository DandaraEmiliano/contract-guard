import { Injectable } from '@nestjs/common';
import { DatabaseService, Queryable } from '../database/database.service';
import { currentCorrelationId } from '../shared/request-context';

export interface AuditLogEntry {
  actorId: string | null;
  action: string;
  entityType: string;
  entityId: string | null;
  details?: Record<string, unknown>;
}

/** Append-only trail of critical operations, correlated with request logs. */
@Injectable()
export class AuditLogService {
  constructor(private readonly db: DatabaseService) {}

  async record(entry: AuditLogEntry, client?: Queryable): Promise<void> {
    await (client ?? this.db.pool).query(
      'INSERT INTO core.audit_log (actor_id, action, entity_type, entity_id, correlation_id, details) VALUES ($1, $2, $3, $4, $5, $6)',
      [entry.actorId, entry.action, entry.entityType, entry.entityId, currentCorrelationId(), entry.details ?? {}],
    );
  }
}
