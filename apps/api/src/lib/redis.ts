import { Redis } from 'ioredis';
import { env } from '../config/env.js';
import { logger } from './logger.js';

const globalForRedis = globalThis as unknown as {
  redis?: Redis;
};

export const redis =
  globalForRedis.redis ??
  new Redis(env.REDIS_URL, {
    maxRetriesPerRequest: 1,
    enableReadyCheck: true,
    lazyConnect: true,
  });

if (env.NODE_ENV !== 'production') {
  globalForRedis.redis = redis;
}

redis.on('error', (error: Error) => {
  logger.warn({ err: error }, 'Redis client error');
});

export async function disconnectRedis(): Promise<void> {
  if (redis.status !== 'end') {
    await redis.quit();
    logger.debug('Redis disconnected');
  }
}
