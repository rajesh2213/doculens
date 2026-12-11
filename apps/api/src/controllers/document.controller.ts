import type { NextFunction, Request, Response } from 'express';
import * as documentService from '../services/document.service.js';
import * as documentUploadService from '../services/document-upload.service.js';
import { AppError } from '../utils/errors.js';

function requireUser(req: Request) {
  if (!req.user) {
    throw new AppError('Authentication required.', {
      statusCode: 401,
      code: 'UNAUTHENTICATED',
    });
  }
  return req.user;
}

export async function listDocuments(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const user = requireUser(req);
    const result = await documentService.listDocuments(user.id);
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
    const user = requireUser(req);
    const documentId = String(req.params.id ?? '');
    const result = await documentService.getDocumentForUser(documentId, user.id);
    res.status(200).json(result);
  } catch (error) {
    next(error);
  }
}

export async function uploadDocument(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const user = requireUser(req);
    const name = typeof req.query.name === 'string' ? req.query.name : undefined;

    const result = await documentUploadService.uploadNewDocument({
      userId: user.id,
      req,
      name,
    });

    res.status(201).json(result);
  } catch (error) {
    next(error);
  }
}

export async function uploadDocumentVersion(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const user = requireUser(req);
    const documentId = String(req.params.id ?? '');

    const result = await documentUploadService.uploadReplacementVersion({
      userId: user.id,
      documentId,
      req,
    });

    res.status(201).json(result);
  } catch (error) {
    next(error);
  }
}

export async function downloadDocument(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const user = requireUser(req);
    const documentId = String(req.params.id ?? '');
    const versionId =
      typeof req.query.versionId === 'string' ? req.query.versionId : undefined;

    const { createDownloadUrl } = await import('../services/document-download.service.js');
    const result = await createDownloadUrl({
      userId: user.id,
      documentId,
      versionId,
    });

    res.status(200).json(result);
  } catch (error) {
    next(error);
  }
}

export async function deleteDocument(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const user = requireUser(req);
    const documentId = String(req.params.id ?? '');
    const result = await documentService.softDeleteDocument(documentId, user.id);
    res.status(200).json({ ok: true, alreadyDeleted: result.alreadyDeleted });
  } catch (error) {
    next(error);
  }
}

export async function getIngestionStatus(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const user = requireUser(req);
    const documentId = String(req.params.id ?? '');
    const versionId =
      typeof req.query.versionId === 'string' ? req.query.versionId : undefined;

    const { getIngestionStatusForUser } = await import('../services/ingestion-status.service.js');
    const result = await getIngestionStatusForUser({
      userId: user.id,
      documentId,
      versionId,
    });
    res.status(200).json(result);
  } catch (error) {
    next(error);
  }
}
