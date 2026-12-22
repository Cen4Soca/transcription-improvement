import { useCallback, useEffect, useRef, useState } from 'react';
import type { FillerDetectionApi } from '../services/filler-detection-api';
import type { AppError } from '../types/api';

/** Upper bound of consecutive requests for one detection run (each covers ~24 s of work). */
export const MAX_FILLER_DETECTION_ATTEMPTS = 8;

export type FillerDetectionStatus = 'idle' | 'running' | 'done' | 'error';

export interface UseFillerDetectionReturn {
  status: FillerDetectionStatus;
  /** Deletion candidates found so far (segmentIds, display order). */
  candidates: string[];
  /** Chunks judged / total chunks of the latest response (for a progress display). */
  progress: { resolved: number; total: number } | null;
  /** True when a finished run still has unjudged chunks (attempt cap or no progress). */
  incomplete: boolean;
  error: AppError | null;
  /** Start a detection run. Ignored while one is running. */
  start: () => void;
  /** Forget the result and return to idle. */
  reset: () => void;
}

/**
 * useFillerDetection - runs filler detection and keeps calling the API until the
 * server reports `complete`.
 *
 * One request can only work for ~24 s (API Gateway limit), so long media needs a few
 * round trips. Results are cached on the server, so each call continues where the
 * previous one stopped. The loop ends when:
 *  - the server says complete,
 *  - a call fails (status 'error'; candidates found so far are kept),
 *  - a call makes no progress (no more chunks resolved), or
 *  - {@link MAX_FILLER_DETECTION_ATTEMPTS} requests were made.
 *
 * In the last two cases the run finishes as `incomplete`: the candidates are usable
 * and the user can run detection again to continue.
 */
export function useFillerDetection(
  api: FillerDetectionApi | undefined,
  sessionId: string | undefined
): UseFillerDetectionReturn {
  const [status, setStatus] = useState<FillerDetectionStatus>('idle');
  const [candidates, setCandidates] = useState<string[]>([]);
  const [progress, setProgress] = useState<{ resolved: number; total: number } | null>(null);
  const [incomplete, setIncomplete] = useState(false);
  const [error, setError] = useState<AppError | null>(null);

  // Bumped by reset()/unmount so an in-flight run stops updating state.
  const runIdRef = useRef(0);
  const runningRef = useRef(false);

  useEffect(
    () => () => {
      runIdRef.current += 1;
    },
    []
  );

  const start = useCallback(() => {
    if (!api || !sessionId || runningRef.current) return;
    runningRef.current = true;
    const runId = ++runIdRef.current;
    setStatus('running');
    setError(null);
    setIncomplete(false);

    void (async () => {
      let lastResolved = -1;
      try {
        for (let attempt = 1; attempt <= MAX_FILLER_DETECTION_ATTEMPTS; attempt++) {
          const result = await api.detectFillers(sessionId);
          if (runIdRef.current !== runId) return; // reset or unmounted

          if (!result.ok) {
            setError(result.error);
            setStatus('error');
            return;
          }

          const { candidates: found, complete, resolvedChunks, totalChunks } = result.value.data;
          setCandidates(found);
          setProgress({ resolved: resolvedChunks, total: totalChunks });

          if (complete) {
            setStatus('done');
            return;
          }
          const madeProgress = resolvedChunks > lastResolved;
          lastResolved = resolvedChunks;
          if (!madeProgress || attempt === MAX_FILLER_DETECTION_ATTEMPTS) {
            setIncomplete(true);
            setStatus('done');
            return;
          }
        }
      } catch {
        if (runIdRef.current === runId) {
          setError({
            code: 'INTERNAL_ERROR',
            message: 'Failed to detect filler segments.',
            errorCode: 'FILLER_DETECTION_FAILED',
          });
          setStatus('error');
        }
      } finally {
        if (runIdRef.current === runId) {
          runningRef.current = false;
        }
      }
    })();
  }, [api, sessionId]);

  const reset = useCallback(() => {
    runIdRef.current += 1;
    runningRef.current = false;
    setStatus('idle');
    setCandidates([]);
    setProgress(null);
    setIncomplete(false);
    setError(null);
  }, []);

  return { status, candidates, progress, incomplete, error, start, reset };
}
