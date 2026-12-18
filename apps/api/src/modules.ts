import { Global, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { AssistantService } from './ai/assistant.service';
import { ExtractionService } from './ai/extraction.service';
import { ExtractionsController } from './ai/extractions.controller';
import { GeminiProvider } from './ai/providers/gemini.provider';
import { LLM_PROVIDER, LlmProvider } from './ai/providers/llm-provider';
import { MockLlmProvider } from './ai/providers/mock.provider';
import { AuditService } from './audit/audit.service';
import { AuditEngine } from './audit/engine/audit-engine';
import { CategoryRuleRegistry } from './audit/engine/categories/category-registry';
import { FindingsController } from './audit/findings.controller';
import { FindingsService } from './audit/findings.service';
import { AuditLogService } from './audit-log/audit-log.service';
import { AuthController } from './auth/auth.controller';
import { AuthService } from './auth/auth.service';
import { JwtAuthGuard, RolesGuard } from './auth/guards';
import { APP_ENV, AppEnv, loadEnv } from './config/env';
import { ContractsController } from './contracts/contracts.controller';
import { ContractsRepository } from './contracts/contracts.repository';
import { ContractsService } from './contracts/contracts.service';
import { DocumentsController } from './contracts/documents.controller';
import { DashboardController } from './dashboard/dashboard.controller';
import { DatabaseModule } from './database/database.module';
import { HealthController } from './health/health.controller';
import { IngestionService } from './ingestion/ingestion.service';
import { LedgerService } from './ledger/ledger.service';

@Global()
@Module({ providers: [{ provide: APP_ENV, useFactory: () => loadEnv() }], exports: [APP_ENV] })
export class ConfigModule {}

@Global()
@Module({ providers: [AuditLogService], exports: [AuditLogService] })
export class AuditLogModule {}

@Module({ providers: [LedgerService], exports: [LedgerService] })
export class LedgerModule {}

@Module({ imports: [LedgerModule], providers: [ContractsRepository, ContractsService], exports: [ContractsRepository, ContractsService] })
export class ContractsModule {}

@Module({
  imports: [ContractsModule],
  providers: [{ provide: AuditEngine, useFactory: () => new AuditEngine(new CategoryRuleRegistry()) }, AuditService, FindingsService],
  exports: [AuditService, FindingsService],
})
export class AuditModule {}

export function createLlmProvider(env: AppEnv): LlmProvider {
  return env.AI_PROVIDER === 'gemini'
    ? new GeminiProvider(env)
    : new MockLlmProvider({ latencyMinMs: env.MOCK_AI_LATENCY_MIN_MS, latencyMaxMs: env.MOCK_AI_LATENCY_MAX_MS });
}

@Module({
  imports: [ContractsModule, AuditModule, LedgerModule],
  providers: [{ provide: LLM_PROVIDER, inject: [APP_ENV], useFactory: createLlmProvider }, ExtractionService, AssistantService],
  exports: [LLM_PROVIDER, ExtractionService, AssistantService],
})
export class AiModule {}

@Module({ imports: [LedgerModule], providers: [IngestionService], exports: [IngestionService] })
export class IngestionModule {}

@Module({
  imports: [
    JwtModule.registerAsync({
      global: true,
      inject: [APP_ENV],
      useFactory: (env: AppEnv) => ({ secret: env.JWT_SECRET, signOptions: { expiresIn: env.JWT_TTL_SECONDS, issuer: 'contract-guard' }, verifyOptions: { issuer: 'contract-guard' } }),
    }),
  ],
  providers: [AuthService, { provide: APP_GUARD, useClass: JwtAuthGuard }, { provide: APP_GUARD, useClass: RolesGuard }],
  controllers: [AuthController],
})
export class AuthModule {}

/** HTTP surface (BFF): controllers only, depending on the domain modules above. */
@Module({
  imports: [ContractsModule, AuditModule, AiModule],
  controllers: [ContractsController, DocumentsController, FindingsController, ExtractionsController, DashboardController, HealthController],
})
export class HttpApiModule {}

export const CORE_MODULES = [ConfigModule, DatabaseModule, AuditLogModule, LedgerModule, ContractsModule, AuditModule, AiModule, IngestionModule];
