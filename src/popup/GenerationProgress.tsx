import { useEffect, useState } from "react";
import type { JobState } from "../shared/messages";
import { STAGES, estimateProgress, stageIndex } from "./progress";

type LoadingJob = Extract<JobState, { status: "loading" }>;

const RING_SIZE = 124;
const RING_STROKE = 8;
const RADIUS = (RING_SIZE - RING_STROKE) / 2;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

// 経過時間を滑らかに表示するための現在時刻。
function useNow(intervalMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs]);
  return now;
}

export function GenerationProgress({ job, onCancel }: { job: LoadingJob; onCancel: () => void }) {
  const now = useNow(200);
  const percent = estimateProgress(job.stage, now - job.stageStartedAt);
  const elapsedSeconds = Math.max(0, Math.floor((now - job.startedAt) / 1000));
  const current = stageIndex(job.stage);
  const currentLabel = STAGES[current]?.label ?? "";

  return (
    <div className="progress">
      <h2 className="progress-title">生成中…</h2>

      <div
        className="ring"
        role="progressbar"
        aria-label="生成の進み具合（目安）"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.min(99, Math.max(0, Math.round(percent)))}
        aria-valuetext={`${currentLabel}（${current + 1}/${STAGES.length}）`}
      >
        <svg width={RING_SIZE} height={RING_SIZE} viewBox={`0 0 ${RING_SIZE} ${RING_SIZE}`} aria-hidden="true">
          <circle className="ring-track" cx={RING_SIZE / 2} cy={RING_SIZE / 2} r={RADIUS} strokeWidth={RING_STROKE} fill="none" />
          <circle
            className="ring-fill"
            cx={RING_SIZE / 2}
            cy={RING_SIZE / 2}
            r={RADIUS}
            strokeWidth={RING_STROKE}
            fill="none"
            strokeLinecap="round"
            strokeDasharray={CIRCUMFERENCE}
            strokeDashoffset={CIRCUMFERENCE * (1 - percent / 100)}
            transform={`rotate(-90 ${RING_SIZE / 2} ${RING_SIZE / 2})`}
          />
        </svg>
        <div className="ring-center" aria-hidden="true">
          <span className="ring-seconds">{elapsedSeconds}</span>
          <span className="ring-unit">秒</span>
        </div>
      </div>

      <p className="progress-stage" role="status">{currentLabel}…</p>

      <ol className="steps">
        {STAGES.map((info, index) => {
          const state = index < current ? "done" : index === current ? "current" : "pending";
          return (
            <li key={info.stage} className={`step ${state}`} aria-current={state === "current" ? "step" : undefined}>
              <span className="step-mark" aria-hidden="true">
                {state === "done" ? "✓" : ""}
              </span>
              {info.label}
            </li>
          );
        })}
      </ol>

      <p className="muted">進み具合は目安です。ページによっては、1 分以上かかることがあります。</p>

      <button type="button" className="cancel" onClick={onCancel}>
        中止
      </button>
    </div>
  );
}
