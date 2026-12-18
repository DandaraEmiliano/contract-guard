import { randomUUID } from 'node:crypto';
import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { NextFunction, Request, Response } from 'express';
import { LoggerModule } from 'nestjs-pino';
import { APP_ENV, AppEnv } from './config/env';
import { AuthModule, CORE_MODULES, HttpApiModule } from './modules';
import { requestContext } from './shared/request-context';

const CORRELATION_HEADER = 'x-correlation-id';
const SAFE_ID = /^[A-Za-z0-9._-]{8,100}$/;

function correlationMiddleware(req: Request, res: Response, next: NextFunction) {
  const incoming = req.header(CORRELATION_HEADER);
  const correlationId = incoming && SAFE_ID.test(incoming) ? incoming : randomUUID();
  (req as Request & { id?: string }).id = correlationId;
  res.setHeader(CORRELATION_HEADER, correlationId);
  requestContext.run({ correlationId }, next);
}

@Module({
  imports: [
    ...CORE_MODULES,
    LoggerModule.forRootAsync({
      inject: [APP_ENV],
      useFactory: (env: AppEnv) => ({
        pinoHttp: {
          level: env.LOG_LEVEL,
          genReqId: (req) => (req as Request & { id?: string }).id ?? randomUUID(),
          customProps: (req) => ({ correlationId: (req as Request & { id?: string }).id }),
          redact: ['req.headers.authorization', 'req.headers.cookie', 'req.body.password'],
          // Structured JSON on stdout: Cloud Logging parses it natively on Cloud Run.
          messageKey: 'message',
          formatters: { level: (label: string) => ({ severity: label.toUpperCase() }) },
        },
      }),
    }),
    AuthModule,
    HttpApiModule,
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(correlationMiddleware).forRoutes('*path');
  }
}
