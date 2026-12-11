import { Router } from 'express';
import * as conversationController from '../controllers/conversation.controller.js';
import { requireAuth } from '../middleware/auth.js';
import { chatRateLimiter } from '../middleware/chat-rate-limit.js';

export const conversationRouter = Router();

conversationRouter.use(requireAuth);

conversationRouter.get('/', conversationController.listConversations);
conversationRouter.post('/', conversationController.createConversation);
conversationRouter.get('/:id', conversationController.getConversation);
conversationRouter.delete('/:id', conversationController.deleteConversation);
conversationRouter.post(
  '/:id/messages',
  chatRateLimiter,
  conversationController.sendMessage,
);
