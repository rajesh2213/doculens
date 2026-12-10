import cookieParser from 'cookie-parser';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import { env } from './config/env.js';
import { logger } from './lib/logger.js';
import { errorHandler, notFoundHandler } from './middleware/error-handler.js';
import { requestIdMiddleware } from './middleware/request-id.js';
import { apiRouter } from './routes/index.js';

export function createApp() {
  const app = express();

  app.disable('x-powered-by');

  // Deliberate proxy trust for IP-based rate limiting. Default false locally;
  // set TRUST_PROXY=1 (or hop count) only when behind a known reverse proxy.
  app.set('trust proxy', env.TRUST_PROXY);

  app.use(helmet());
  app.use(
    cors({
      origin(origin, callback) {
        // Exact origin matching for credentialed browser calls.
        // CORS may allow no-Origin (non-browser) tools; mutating API routes still
        // enforce requireOriginForMutations separately (CSRF defense).
        if (!origin || origin === env.WEB_URL) {
          callback(null, true);
          return;
        }
        callback(null, false);
      },
      credentials: true,
    }),
  );
  app.use(express.json({ limit: '1mb' }));
  app.use(express.urlencoded({ extended: true }));
  app.use(cookieParser());
  app.use(requestIdMiddleware);
  app.use(
    pinoHttp({
      logger,
      customProps: (req) => ({
        requestId: 'requestId' in req ? req.requestId : undefined,
      }),
      redact: {
        paths: [
          'req.headers.cookie',
          'req.headers.authorization',
          'res.headers["set-cookie"]',
          'body.password',
        ],
        remove: true,
      },
    }),
  );

  app.get('/', (_req, res) => {
    res.json({
      name: 'DocuLens API',
      status: 'running',
      health: '/api/health',
    });
  });

  app.use('/api', apiRouter);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
