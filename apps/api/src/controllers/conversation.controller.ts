import type { NextFunction, Request, Response } from 'express';
import {
  createConversationRequestSchema,
  sendMessageRequestSchema,
} from '@doculens/shared';
import * as conversationService from '../services/conversation.service.js';
import { AppError } from '../utils/errors.js';

function requireUserId(req: Request): string {
  if (!req.user) {
    throw new AppError('Authentication required.', {
      statusCode: 401,
      code: 'UNAUTHENTICATED',
    });
  }
  return req.user.id;
}

export async function createConversation(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const userId = requireUserId(req);
    const body = createConversationRequestSchema.parse(req.body ?? {});
    const conversation = await conversationService.createConversation({
      userId,
      documentId: body.documentId,
      title: body.title,
    });
    res.status(201).json({ conversation });
  } catch (error) {
    next(error);
  }
}

export async function listConversations(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const userId = requireUserId(req);
    const conversations = await conversationService.listConversations(userId);
    res.json({ conversations });
  } catch (error) {
    next(error);
  }
}

export async function getConversation(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const userId = requireUserId(req);
    const conversationId = String(req.params.id ?? '');
    const conversation = await conversationService.getConversation({
      userId,
      conversationId,
    });
    res.json({ conversation });
  } catch (error) {
    next(error);
  }
}

export async function deleteConversation(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const userId = requireUserId(req);
    const conversationId = String(req.params.id ?? '');
    await conversationService.deleteConversation({ userId, conversationId });
    res.json({ ok: true as const });
  } catch (error) {
    next(error);
  }
}

export async function sendMessage(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const userId = requireUserId(req);
    const conversationId = String(req.params.id ?? '');
    const body = sendMessageRequestSchema.parse(req.body ?? {});
    const result = await conversationService.sendMessage({
      userId,
      conversationId,
      content: body.content,
      documentIds: body.documentIds,
    });
    res.status(201).json(result);
  } catch (error) {
    next(error);
  }
}
