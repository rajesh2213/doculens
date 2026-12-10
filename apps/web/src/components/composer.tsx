import { ArrowUp, Paperclip } from 'lucide-react';

export function Composer() {
  return (
    <div className="composer" aria-label="Message composer">
      <textarea
        className="composer-input"
        rows={2}
        disabled
        placeholder="Chat arrives in a later milestone. Status below is live."
        aria-label="Message"
      />
      <div className="composer-toolbar">
        <div className="composer-chips">
          <span className="chip">
            <Paperclip aria-hidden />
            Attach
          </span>
          <span className="chip">Documents</span>
          <span className="chip">Grounded</span>
        </div>
        <button type="button" className="send-btn" disabled aria-label="Send unavailable">
          <ArrowUp aria-hidden />
        </button>
      </div>
    </div>
  );
}
