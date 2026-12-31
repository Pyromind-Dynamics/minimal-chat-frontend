import { useState, type ReactNode } from 'react';
import { ActivityContext } from './useActivityDisclosure';
import type { ChatEvent } from '../types';

// Store explicit choices on the group. A live tool may move to a different
// execution row as the next message arrives, without changing its identity.
export function ReasoningGroup({ tools: batches, children }: {
  tools: ChatEvent[][]; children: ReactNode;
}) {
  const [thinking, setThinking] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);
  const events = batches.flat();
  const actions = events.filter(event => event.kind === 'ActionEvent');
  // The reasoning toggle controls only text. Keep the same tool rows mounted
  // so folding or expanding never resets tool details or triggers a new read.
  const merged = batches.length > 1 && actions.length > 0
    && events.every(e => e.kind === 'ActionEvent' || e.kind === 'ObservationEvent')
    && actions.every(a => a.run_id === actions[0].run_id && a.agent_role === actions[0].agent_role
      && a.turn_id === actions[0].turn_id && a.task_id === actions[0].task_id)
    && batches.every(batch => batch.some(e => e.kind === 'ActionEvent'))
    ? events : undefined;
  return <ActivityContext.Provider value={{thinking, toggleThinking: () => setThinking(v => !v),
    toolsOpen, toggleTools: () => setToolsOpen(v => !v), merged}}>
    <div className="my-2 min-w-0 text-slate-700">{children}</div>
  </ActivityContext.Provider>;
}
