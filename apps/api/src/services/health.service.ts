import type { ApiHealthResponse, DependencyHealth } from '@doculens/shared';
import { prisma } from '../lib/prisma.js';
import { redis } from '../lib/redis.js';

async function checkDatabase(): Promise<DependencyHealth> {
  const started = Date.now();

  try {
    await prisma.$queryRaw`SELECT 1`;
    return {
      status: 'ok',
      latencyMs: Date.now() - started,
    };
  } catch (error) {
    return {
      status: 'error',
      latencyMs: Date.now() - started,
      message: error instanceof Error ? error.message : 'Database check failed',
    };
  }
}

async function checkRedis(): Promise<DependencyHealth> {
  const started = Date.now();

  try {
    if (redis.status === 'wait' || redis.status === 'end') {
      await redis.connect();
    }

    const pong = await redis.ping();
    if (pong !== 'PONG') {
      return {
        status: 'error',
        latencyMs: Date.now() - started,
        message: `Unexpected Redis response: ${pong}`,
      };
    }

    return {
      status: 'ok',
      latencyMs: Date.now() - started,
    };
  } catch (error) {
    return {
      status: 'error',
      latencyMs: Date.now() - started,
      message: error instanceof Error ? error.message : 'Redis check failed',
    };
  }
}

function aggregateStatus(
  database: DependencyHealth,
  redisHealth: DependencyHealth,
): ApiHealthResponse['status'] {
  if (database.status === 'ok' && redisHealth.status === 'ok') {
    return 'ok';
  }

  if (database.status === 'error' && redisHealth.status === 'error') {
    return 'error';
  }

  return 'degraded';
}

export async function getHealthStatus(): Promise<ApiHealthResponse> {
  const [database, redisHealth] = await Promise.all([checkDatabase(), checkRedis()]);

  return {
    status: aggregateStatus(database, redisHealth),
    service: 'doculens-api',
    timestamp: new Date().toISOString(),
    uptimeSeconds: Math.floor(process.uptime()),
    dependencies: {
      database,
      redis: redisHealth,
    },
  };
}
