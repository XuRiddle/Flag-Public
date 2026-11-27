import 'reflect-metadata';
import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { trustedProxyHops, validateDeploymentEnvironment } from './deployment-config';

async function bootstrap() {
  validateDeploymentEnvironment();
  const app = await NestFactory.create(AppModule);
  // The production API has no published port; Caddy overwrites forwarded headers.
  app.getHttpAdapter().getInstance().set('trust proxy', trustedProxyHops());
  app.getHttpAdapter().getInstance().disable('x-powered-by');
  app.enableShutdownHooks();
  app.setGlobalPrefix('api');
  app.enableCors({
    origin: (process.env.WEB_ORIGIN ?? 'http://localhost:5173').split(','),
    credentials: true,
  });
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
    }),
  );

  const port = Number(process.env.API_PORT ?? 3000);
  await app.listen(port, process.env.API_HOST ?? '0.0.0.0');
}

void bootstrap();
