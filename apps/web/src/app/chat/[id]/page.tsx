'use client';

import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useState } from 'react';
import { LoaderCircle, Trash2 } from 'lucide-react';
import { ChatComposer } from '@/components/chat-composer';
import { ChatMessages } from '@/components/chat-messages';
import { getAuthErrorMessage } from '@/hooks/use-auth';
import {
  useConversation,
  useDeleteConversation,
  useSendMessage,
} from '@/hooks/use-conversations';

export default function ConversationPage() {
  const params = useParams<{ id: string }>();
  const conversationId = params.id;
  const router = useRouter();
  const { data, isLoading, isError, error, refetch } = useConversation(conversationId);
  const send = useSendMessage(conversationId);
  const remove = useDeleteConversation();
  const [draft, setDraft] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);
  const [insufficient, setInsufficient] = useState(false);

  const conversation = data?.conversation;
  const messages = conversation?.messages ?? [];

  async function handleSend(content: string) {
    setLocalError(null);
    setDraft(content);
    try {
      const result = await send.mutateAsync({ content });
      setInsufficient(result.insufficientEvidence);
      setDraft('');
    } catch (err) {
      setLocalError(getAuthErrorMessage(err));
      throw err;
    }
  }

  async function handleDelete() {
    try {
      await remove.mutateAsync(conversationId);
      router.push('/');
    } catch (err) {
      setLocalError(getAuthErrorMessage(err));
    }
  }

  if (isLoading) {
    return (
      <div className="stage-column">
        <div className="doc-state" role="status">
          <LoaderCircle className="spin" aria-hidden />
          Loading conversation…
        </div>
      </div>
    );
  }

  if (isError || !conversation) {
    return (
      <div className="stage-column">
        <div className="doc-state doc-state-error" role="alert">
          <p>{getAuthErrorMessage(error) || 'Conversation not found.'}</p>
          <div className="doc-actions">
            <button type="button" className="ghost-btn" onClick={() => void refetch()}>
              Try again
            </button>
            <Link className="ghost-btn" href="/">
              New chat
            </Link>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="stage-column chat-stage">
      <header className="chat-header">
        <div className="chat-header-copy">
          <h1 className="chat-title">{conversation.title?.trim() || 'New chat'}</h1>
          {conversation.documentId ? (
            <p className="stage-note">
              Scoped to{' '}
              <Link href={`/documents/${conversation.documentId}`}>one document</Link>
            </p>
          ) : null}
        </div>
        <button
          type="button"
          className="ghost-btn chat-header-action"
          onClick={() => void handleDelete()}
          disabled={remove.isPending}
        >
          <Trash2 aria-hidden />
          Delete
        </button>
      </header>

      <div className="chat-body">
        <ChatMessages messages={messages} insufficientBanner={insufficient} />
      </div>

      {localError ? (
        <p className="chat-note chat-note-error" role="alert">
          {localError}
        </p>
      ) : null}

      <div className="chat-composer-dock">
        <ChatComposer
          pending={send.isPending}
          initialValue={draft}
          onSubmit={handleSend}
        />
      </div>
    </div>
  );
}
