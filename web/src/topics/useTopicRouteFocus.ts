import { useEffect } from 'react';
import { requestFocus } from '../focus-request.ts';
import type { Space } from '../route.ts';

/** [SPEC-TP-7] `#/topics/<topicId>` and `#/p/<projectId>/topics/<topicId>`: the Topics space picks the topic. */
export function useTopicRouteFocus(space: Space | undefined, topicId: string | undefined): void {
  useEffect(() => {
    if (space === 'topics' && topicId !== undefined) requestFocus('topics', topicId);
  }, [space, topicId]);
}
