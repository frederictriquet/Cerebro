import { createContext } from 'react';
import type { PipelineState } from './usePipeline.ts';

/** The view of the scope on screen, read once by the frame (`PipelineProvider`); null outside of it. */
export const SharedPipeline = createContext<{ projectId: string | null; state: PipelineState } | null>(null);
