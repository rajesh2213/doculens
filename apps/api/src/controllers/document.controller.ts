import type { NextFunction, Request, Response } from 'express';
import * as documentService from '../services/document.service.js';
import { AppError } from '../utils/errors.js';

export async function listDocuments(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!req.user) {
      throw new AppError('Authentication required.', {
        statusCode: 401,
        code: 'UNAUTHENTICATED',
      });
    }

    const result = await documentService.listDocuments(req.user.id);
    res.status(200).json(result);
  } catch (error) {
    next(error);
  }
}

export async function getDocument(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!req.user) {
      throw new AppError('Authentication required.', {
        statusCode: 401,
        code: 'UNAUTHENTICATED',
      });
    }

    const documentId = String(req.params.id ?? '');
    const result = await documentService.getDocumentForUser(documentId, req.user.id);
    res.status(200).json(result);
  } catch (error) {
    next(error);
  }
}
