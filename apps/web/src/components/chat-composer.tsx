'use client';

import { ArrowUp, LoaderCircle } from 'lucide-react';
import { useState, type FormEvent, type KeyboardEvent } from 'react';

export function ChatComposer(props: {
  disabled?: boolean;
  pending?: boolean;
  placeholder?: string;
  initialValue?: string;
  onSubmit: (content: string) => Promise<void> | void;
}) {
  const [value, setValue] = useState(props.initialValue ?? '');
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    const content = value.trim();
    if (!content || props.disabled || props.pending) return;
    setError(null);
    try {
      await props.onSubmit(content);
      setValue('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to send message.');
    }
  }

  function onFormSubmit(event: FormEvent) {
    event.preventDefault();
    void submit();
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      void submit();
    }
  }

  return (
    <form className="composer" aria-label="Message composer" onSubmit={onFormSubmit}>
      <textarea
        className="composer-input"
        rows={2}
        value={value}
        disabled={props.disabled || props.pending}
        placeholder={props.placeholder ?? 'Ask a question about your documents…'}
        aria-label="Message"
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={onKeyDown}
      />
      <div className="composer-toolbar">
        <div className="composer-chips">
          {error ? (
            <span className="chip chip-danger" role="alert">
              {error}
            </span>
          ) : (
            <span className="chip">Grounded answers with citations</span>
          )}
        </div>
        <button
          type="submit"
          className="send-btn"
          disabled={props.disabled || props.pending || value.trim().length === 0}
          aria-label="Send"
        >
          {props.pending ? <LoaderCircle className="spin" aria-hidden /> : <ArrowUp aria-hidden />}
        </button>
      </div>
    </form>
  );
}
