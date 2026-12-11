'use client';

import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { ChatComposer } from '@/components/chat-composer';
import { HealthIndicator } from '@/components/health-indicator';
import { getAuthErrorMessage, useSession } from '@/hooks/use-auth';
import { useCreateConversation } from '@/hooks/use-conversations';
import { sendConversationMessage } from '@/lib/api';

function HomeChat() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const documentId = searchParams.get('documentId') ?? undefined;
  const { data: user } = useSession();
  const create = useCreateConversation();
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const greetingName = user?.name?.trim() || user?.email || 'there';

  async function handleSubmit(content: string) {
    setError(null);
    setPending(true);
    try {
      const created = await create.mutateAsync(documentId ? { documentId } : {});
      await sendConversationMessage({
        conversationId: created.conversation.id,
        body: { content },
      });
      router.push(`/chat/${created.conversation.id}`);
    } catch (err) {
      setError(getAuthErrorMessage(err));
      throw err;
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="stage-column">
      <h1 className="stage-greeting">Ask your documents</h1>
      <p className="stage-note">
        Signed in as {greetingName}.
        {documentId
          ? ' This chat is scoped to one document.'
          : ' Questions search your active, ingested PDFs.'}
      </p>
      {error ? (
        <p className="chat-note chat-note-error" role="alert">
          {error}
        </p>
      ) : null}
      <ChatComposer pending={pending || create.isPending} onSubmit={handleSubmit} />
      <HealthIndicator />
    </div>
  );
}

export default function HomePage() {
  return (
    <Suspense
      fallback={
        <div className="stage-column">
          <h1 className="stage-greeting">Ask your documents</h1>
        </div>
      }
    >
      <HomeChat />
    </Suspense>
  );
}
