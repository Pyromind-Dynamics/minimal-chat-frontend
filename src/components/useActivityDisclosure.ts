import { createContext, useContext } from 'react';
import type { ChatEvent } from '../types';

type Disclosure = {
  first: string;
  preview?: string;
  thinking: boolean;
  toggleThinking: () => void;
  toolsOpen: boolean;
  toggleTools: () => void;
  merged?: ChatEvent[];
};

export const ActivityContext = createContext<Disclosure | null>(null);
export function useActivityDisclosure() {
  return useContext(ActivityContext);
}
