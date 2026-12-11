import { Router } from 'express';
import { loadSession } from '../middleware/auth.js';
import { requireOriginForMutations } from '../middleware/require-origin.js';
import { authRouter } from './auth.routes.js';
import { conversationRouter } from './conversation.routes.js';
import { documentRouter } from './document.routes.js';
import { healthRouter } from './health.routes.js';

export const apiRouter = Router();

apiRouter.use(loadSession);
apiRouter.use(requireOriginForMutations);

apiRouter.use('/health', healthRouter);
apiRouter.use('/auth', authRouter);
apiRouter.use('/documents', documentRouter);
apiRouter.use('/conversations', conversationRouter);
