import { useCallback, useEffect, useRef, useState } from 'react';
import { practiceRequest } from './usePracticeSession';

const terminationLabels = {
  natural: 'Conversation concluded',
  learner: 'You ended the conversation',
  turn_limit: 'Conversation reached the turn limit',
};

export const adaptiveTerminationLabel = reason => terminationLabels[reason] ?? 'Conversation ended';

export function useAdaptiveRoleplay({ sessionId, activeReply, clearPending }) {
  const [scenarios, setScenarios] = useState(null);
  const [conversation, setConversation] = useState(null);
  const current = useRef(null);
  const restoreVersion = useRef(0);
  const invalidateAdaptiveRestore = useCallback(() => { restoreVersion.current++; }, []);

  const applyConversation = useCallback(value => {
    current.current = value;
    setConversation(value);
  }, []);

  const restoreAdaptive = useCallback(async ({ conversationId, signal } = {}) => {
    const version = restoreVersion.current;
    try {
      const saved = await practiceRequest('/api/adaptive/session', {
        session_id: sessionId, conversation_id: conversationId,
      }, signal);
      if (signal?.aborted || version !== restoreVersion.current || activeReply.current || clearPending.current) return;
      if (saved.conversation || !conversationId) applyConversation(saved.conversation);
    } catch {
      // Preserve the state already visible when the session cannot be reloaded.
    }
  }, [sessionId, activeReply, clearPending, applyConversation]);

  useEffect(() => {
    const controller = new AbortController();
    const signal = controller.signal;
    async function load() {
      try {
        const response = await fetch('/api/adaptive/scenarios', { signal });
        if (!response?.ok) return;
        const result = await response.json();
        if (result?.enabled === true && Array.isArray(result.scenarios) && !signal.aborted) {
          // Load the saved conversation before offering to start a new one.
          await restoreAdaptive({ signal });
          if (!signal.aborted) setScenarios(result.scenarios);
        }
      } catch {
        // Feature discovery is optional for the two established modes.
      }
    }
    void load();
    return () => controller.abort();
  }, [restoreAdaptive]);

  return { scenarios, conversation, current, applyConversation, restoreAdaptive, invalidateAdaptiveRestore };
}
