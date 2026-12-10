import type { Request, Response, NextFunction } from 'express';
import { getHealthStatus } from '../services/health.service.js';

export async function healthCheck(
  _req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const health = await getHealthStatus();
    const httpStatus = health.status === 'error' ? 503 : 200;
    res.status(httpStatus).json(health);
  } catch (error) {
    next(error);
  }
}
