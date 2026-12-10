'use client';

import { Composer } from '@/components/composer';
import { HealthIndicator } from '@/components/health-indicator';
import { useSession } from '@/hooks/use-auth';

export default function HomePage() {
  const { data: user } = useSession();
  const greetingName = user?.name?.trim() || user?.email || 'there';

  return (
    <div className="stage-column">
      <h1 className="stage-greeting">Ask your documents</h1>
      <p className="stage-note">Signed in as {greetingName}. Upload and chat ship in later phases.</p>
      <Composer />
      <HealthIndicator />
    </div>
  );
}
