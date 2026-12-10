import { Composer } from '@/components/composer';
import { HealthIndicator } from '@/components/health-indicator';

export default function HomePage() {
  return (
    <div className="stage-column">
      <h1 className="stage-greeting">Ask your documents</h1>
      <Composer />
      <p className="stage-note">Phase 0 foundation. Verify services before upload and chat ship.</p>
      <HealthIndicator />
    </div>
  );
}
