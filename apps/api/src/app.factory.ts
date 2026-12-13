import 'reflect-metadata';
import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import express from 'express';
import helmet from 'helmet';
import { AppModule } from './app.module';
import { AppConfig, loadConfig } from './kernel/config';
import { GlobalExceptionFilter } from './kernel/errors';
import { requestContextMiddleware, ResponseEnvelopeInterceptor } from './kernel/request-context';
import { YamnaSocketIoAdapter } from './modules/realtime/realtime-io.adapter';

export async function createYamnaApp(overrides: Partial<AppConfig> = {}): Promise<{
  app: INestApplication;
  config: AppConfig;
}> {
  const config = loadConfig(overrides);
  const app = await NestFactory.create(AppModule.register(config), {
    logger: config.nodeEnv === 'test' ? ['error'] : ['log', 'warn', 'error'],
  });

  app.setGlobalPrefix('api/v1');
  app.use(helmet());
  app.use(express.json({ limit: '1mb' }));
  app.use(requestContextMiddleware);

  const allowedOrigins = config.corsOrigin.split(',').map((o) => o.trim());
  app.enableCors({
    origin: allowedOrigins,
    credentials: true,
    methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'Accept-Language',
      'X-Request-Id',
      'Idempotency-Key',
      'Range',
      'Content-Range',
    ],
    exposedHeaders: ['Content-Range', 'Accept-Ranges', 'Content-Length', 'Content-Disposition'],
  });

  app.useWebSocketAdapter(new YamnaSocketIoAdapter(app, allowedOrigins));
  app.useGlobalFilters(new GlobalExceptionFilter());
  app.useGlobalInterceptors(new ResponseEnvelopeInterceptor());

  await app.init();
  return { app, config };
}
