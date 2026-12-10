import { Router } from 'express';
import * as documentController from '../controllers/document.controller.js';
import { requireAuth } from '../middleware/auth.js';

export const documentRouter = Router();

documentRouter.use(requireAuth);

documentRouter.get('/', documentController.listDocuments);
documentRouter.get('/:id', documentController.getDocument);
