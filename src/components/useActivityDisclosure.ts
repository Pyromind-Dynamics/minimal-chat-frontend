import { createContext, useContext } from 'react';
import type { ChatEvent } from '../types';

type Disclosure = {
  thinking: boolean;
  toggleThinking: () => void;
  toolsOpen: boolean;
  toggleTools: () => void;
  merged?: ChatEvent[];
};

export const ActivityContext = createContext<Disclosure | null>(null);
export const MainAgentTimelineContext = createContext(false);
export function useActivityDisclosure() {
  return useContext(ActivityContext);
}
