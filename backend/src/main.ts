import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { ValidationPipe } from '@nestjs/common';
import { SwaggerModule, DocumentBuilder } from '@nestjs/swagger';
import 'dotenv/config';

const MAX_PORT_RETRIES = 10;

async function bootstrap() {
  const app = await NestFactory.create(AppModule);

  const corsOrigin = process.env.CORS_ORIGIN ?? 'http://localhost:5173';
  app.enableCors({
    origin: corsOrigin === '*' ? true : corsOrigin.split(','),
    credentials: true,
  });

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
    }),
  );

  const config = new DocumentBuilder()
    .setTitle('DADN API')
    .setDescription('API documentation')
    .setVersion('1.0')
    .addTag('api')
    .build();

  const document = SwaggerModule.createDocument(app, config);
  SwaggerModule.setup('api', app, document);

  const port = Number(process.env.PORT ?? 3000);
  const actualPort = await listenWithPortFallback(app, port);
  console.log(`REST API listening on http://localhost:${actualPort}`);
}
void bootstrap();

async function listenWithPortFallback(
  app: Awaited<ReturnType<typeof NestFactory.create>>,
  preferredPort: number,
): Promise<number> {
  for (let offset = 0; offset <= MAX_PORT_RETRIES; offset += 1) {
    const candidatePort = preferredPort + offset;

    try {
      await app.listen(candidatePort);
      if (candidatePort !== preferredPort) {
        console.warn(
          `REST port ${preferredPort} is busy; using ${candidatePort} instead.`,
        );
      }
      return candidatePort;
    } catch (error) {
      if (!isAddressInUseError(error) || offset === MAX_PORT_RETRIES) {
        throw error;
      }
    }
  }

  throw new Error(
    `Unable to bind REST API after ${MAX_PORT_RETRIES + 1} attempts`,
  );
}

function isAddressInUseError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === 'EADDRINUSE'
  );
}
