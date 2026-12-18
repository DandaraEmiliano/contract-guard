import 'reflect-metadata';
import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module';
import { APP_ENV, AppEnv } from './config/env';

export function configureApp(app: INestApplication, env: AppEnv): void {
  app.enableCors({ origin: env.CORS_ORIGIN.split(','), exposedHeaders: ['x-correlation-id'] });
  const http = app.getHttpAdapter().getInstance() as { disable(setting: string): void; use(fn: (req: unknown, res: { setHeader(k: string, v: string): void }, next: () => void) => void): void };
  http.disable('x-powered-by');
  http.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    next();
  });
  app.enableShutdownHooks();
  const config = new DocumentBuilder()
    .setTitle('Contract Guard API')
    .setDescription('Auditoria contratual determinística com IA governada por revisão humana.')
    .setVersion('1.0')
    .addBearerAuth()
    .build();
  SwaggerModule.setup('docs', app, SwaggerModule.createDocument(app, config));
}

async function bootstrap() {
  const app = await NestFactory.create(AppModule, { bufferLogs: true });
  app.useLogger(app.get(Logger));
  const env = app.get<AppEnv>(APP_ENV);
  configureApp(app, env);
  await app.listen(env.PORT, '0.0.0.0');
}

if (require.main === module) {
  void bootstrap();
}
