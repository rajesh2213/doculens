import { Router } from 'express';
import * as documentController from '../controllers/document.controller.js';
import { requireAuth } from '../middleware/auth.js';
import { uploadRateLimiter } from '../middleware/upload-rate-limit.js';

export const documentRouter = Router();

documentRouter.use(requireAuth);

documentRouter.get('/', documentController.listDocuments);
documentRouter.post('/', uploadRateLimiter, documentController.uploadDocument);
documentRouter.get('/:id/download', documentController.downloadDocument);
documentRouter.get('/:id/ingestion', documentController.getIngestionStatus);
documentRouter.get('/:id', documentController.getDocument);
documentRouter.post(
  '/:id/versions',
  uploadRateLimiter,
  documentController.uploadDocumentVersion,
);
documentRouter.delete('/:id', documentController.deleteDocument);
