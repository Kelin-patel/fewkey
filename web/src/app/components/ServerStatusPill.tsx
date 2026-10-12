import { describeServer } from '../serverHealth.ts';
import { useServerHealth } from '../services.ts';

/** Live LLM-server status (polled every 5 s while shown). */
export function ServerStatusPill() {
  const health = useServerHealth();
  return (
    <span className="fk-pill" data-state={health.state} role="status" title={health.health ? JSON.stringify(health.health) : undefined}>
      {describeServer(health)}
    </span>
  );
}
