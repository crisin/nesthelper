import { NestFactory } from '@nestjs/core';
import { HttpException, ValidationPipe } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { json } from 'express';
import type { NextFunction, Request, Response } from 'express';
import { AppModule } from './app.module';
import { AllExceptionsFilter } from './common/all-exceptions.filter';
import {
  SYNC_BODY_LIMIT,
  SYNC_ROUTE_PATTERN,
} from './tikky-sync/tikky-sync.constants';

async function bootstrap() {
  // Forging a token now means handing out ADMIN, so refuse to boot on a weak
  // or missing secret. docker-compose passes JWT_SECRET with no default, and an
  // unset host variable arrives as '' — which is "defined" enough to slip past
  // ConfigService.getOrThrow.
  const jwtSecret = process.env.JWT_SECRET;
  if (!jwtSecret || jwtSecret.length < 32) {
    throw new Error(
      'JWT_SECRET must be set and at least 32 characters long — refusing to start',
    );
  }

  const app = await NestFactory.create<NestExpressApplication>(AppModule);

  // The Tikky sync route is throttled per IP. Behind a proxy (Railway) every
  // request would otherwise come from the proxy's address and share one
  // budget. TRUST_PROXY is the number of proxies in front; on Railway it
  // defaults to 1. Without a proxy it must stay off, or a client could pick
  // its own address with X-Forwarded-For.
  const trustProxy =
    process.env.TRUST_PROXY || (process.env.RAILWAY_PROJECT_ID ? '1' : '');
  if (trustProxy) {
    app.set(
      'trust proxy',
      /^\d+$/.test(trustProxy) ? Number(trustProxy) : trustProxy,
    );
  }

  // One Tikky sync call may carry 500 records of 8 kB; Express' default of
  // 100 kB stays for every other route. Registered before Nest adds its own
  // parsers, which then skip the already parsed body. It must not be passed
  // to app.use() directly: Nest looks for a middleware named `jsonParser` and,
  // finding one, would not register its default parser for the other routes.
  const syncJson = json({ limit: SYNC_BODY_LIMIT });
  app.use(
    SYNC_ROUTE_PATTERN,
    function tikkySyncBody(req: Request, res: Response, next: NextFunction) {
      syncJson(req, res, (err?: unknown) => {
        // body-parser errors (too large, malformed JSON) carry their own 4xx
        // status; passed on as they are they would end as a 500.
        const status =
          err instanceof Error
            ? (err as Error & { status?: unknown }).status
            : 0;
        if (typeof status === 'number' && status >= 400 && status < 500) {
          next(new HttpException((err as Error).message, status));
        } else {
          next(err);
        }
      });
    },
  );

  app.useGlobalPipes(
    new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true }),
  );
  app.useGlobalFilters(new AllExceptionsFilter());

  const isProd = process.env.NODE_ENV === 'production';
  // 5174 is what .claude/launch.json starts vite on; 5173 is the vite default.
  const devOrigins = [
    'http://localhost:5173',
    'http://127.0.0.1:5173',
    'http://localhost:5174',
    'http://127.0.0.1:5174',
    // Web build of Tikky Takka, served by its tools/serve_web.py.
    'http://localhost:5180',
  ];
  // Tikky Takka's web build lives on another origin (GitHub Pages) and calls
  // /tikky/v1 from there. Comma separated, e.g. https://crisin.github.io
  const tikkyOrigins = (process.env.TIKKY_ORIGINS ?? '')
    .split(',')
    .map((o) => o.trim().replace(/\/+$/, ''))
    .filter(Boolean);
  const prodOrigins = [
    ...(process.env.FRONTEND_URL ? [process.env.FRONTEND_URL] : []),
    ...tikkyOrigins,
  ];
  // Use a plain string/array (not a callback) so the cors package always
  // handles OPTIONS preflights itself with a proper 204 response.
  // With a callback returning false, OPTIONS falls through to the NestJS
  // router which returns 404, causing confusing "CORS header missing" errors.
  app.enableCors({
    origin: isProd ? prodOrigins : devOrigins,
    credentials: true,
  });

  const port = process.env.PORT ?? 3001;
  await app.listen(port);
  console.log(`Backend running on http://localhost:${port}`);
}
bootstrap().catch((err) => {
  // Print the actual error — the owner-account bootstrap and the schema now run
  // at startup, and "Backend error during startup" hides exactly what broke.
  console.error('Backend error during startup:', err);
  process.exit(1);
});
