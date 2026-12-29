import type { ReactNode } from 'react';
import { SharedPipeline } from './shared-pipeline.ts';
import { usePipelineReading } from './usePipeline.ts';

/**
 * [SPEC-PL-10] Reads the view of the Pipeline once for the scope on screen: the badge of the rail, the home and the
 * Pipeline screen say the same number because they read the same answer.
 */
export function PipelineProvider({ projectId, children }: { projectId: string | null; children: ReactNode }) {
  const state = usePipelineReading(projectId, true);
  return <SharedPipeline.Provider value={{ projectId, state }}>{children}</SharedPipeline.Provider>;
}
