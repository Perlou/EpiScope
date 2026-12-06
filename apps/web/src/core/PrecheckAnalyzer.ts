import {
  DEFAULT_PRECHECK_CONFIG,
  type PrecheckAnomaly,
  type PrecheckConfig,
  type PrecheckSummary,
} from '@/workers/types';

export interface PrecheckResult {
  anomalies: PrecheckAnomaly[];
  summary: PrecheckSummary;
}

/**
 * Pure TypeScript precheck engine shared by Web Workers and unit tests.
 * Scans SoA Float64Array/Float32Array directly with zero per-frame object allocations.
 */
export function analyzeSoAEpisode(
  timestamps: Float64Array,
  frameIndices: Int32Array,
  obsState: Float32Array,
  action: Float32Array,
  jointNames: string[],
  fps: number,
  partialConfig?: Partial<PrecheckConfig>,
): PrecheckResult {
  const cfg: PrecheckConfig = { ...DEFAULT_PRECHECK_CONFIG, ...partialConfig };
  const numFrames = timestamps.length;
  const numJoints = jointNames.length;

  const expectedDt = fps > 0 ? 1 / fps : 1 / 30;
  const effectiveDropThresholdSec = cfg.adaptiveDropThreshold
    ? Math.max(cfg.dropFactor * expectedDt, cfg.fixedDropThresholdSec)
    : cfg.fixedDropThresholdSec;

  const anomalies: PrecheckAnomaly[] = [];
  let anomalySeq = 0;
  const nextId = () => `precheck-${++anomalySeq}`;

  let dropFrameCount = 0;
  let velocitySpikeCount = 0;
  let trackingErrorCount = 0;
  let nanCount = 0;
  let maxVelocitySpike = 0;

  // 1. Frame drop detection
  for (let i = 1; i < numFrames; i++) {
    const dt = timestamps[i] - timestamps[i - 1];
    if (!Number.isFinite(dt)) {
      nanCount++;
      continue;
    }
    if (dt > effectiveDropThresholdSec) {
      dropFrameCount++;
      const dtMs = dt * 1000;
      anomalies.push({
        id: nextId(),
        startTimeSec: timestamps[i - 1],
        endTimeSec: timestamps[i],
        frameIndex: frameIndices[i],
        category: 'frame_drop',
        severity: dtMs > 80 ? 'critical' : 'warning',
        jointName: null,
        metricValue: Number(dtMs.toFixed(2)),
        comment: `掉帧告警：帧间隔 ${dtMs.toFixed(1)} ms (阈值 ${(effectiveDropThresholdSec * 1000).toFixed(1)} ms)`,
        source: 'auto_precheck',
      });
    }
  }

  // 2. Per-joint velocity spike, tracking error, NaN & RMSE
  let globalSqErrSum = 0;
  let globalErrSamples = 0;
  const perJointRmse: Record<string, number> = {};
  const frameHasMotion = new Uint8Array(numFrames);

  for (let j = 0; j < numJoints; j++) {
    const jointName = jointNames[j];
    const offset = j * numFrames;
    let jointSqErrSum = 0;
    let jointErrSamples = 0;

    // Velocity spike merging state
    let activeSpike: PrecheckAnomaly | null = null;

    // Tracking error sustained window state
    let errStartIdx = -1;
    let errPeakVal = 0;
    let errPeakFrameIdx = 0;

    for (let i = 0; i < numFrames; i++) {
      const q = obsState[offset + i];
      const a = action[offset + i];

      if (!Number.isFinite(q) || !Number.isFinite(a)) {
        nanCount++;
        if (nanCount <= 20) {
          anomalies.push({
            id: nextId(),
            startTimeSec: timestamps[i],
            endTimeSec: timestamps[i],
            frameIndex: frameIndices[i],
            category: 'nan_value',
            severity: 'critical',
            jointName,
            metricValue: 0,
            comment: `数值异常：${jointName} 在第 ${frameIndices[i]} 帧出现 NaN/Inf`,
            source: 'auto_precheck',
          });
        }
        continue;
      }

      const absErr = Math.abs(a - q);
      jointSqErrSum += absErr * absErr;
      jointErrSamples++;
      globalSqErrSum += absErr * absErr;
      globalErrSamples++;

      // Sustained tracking error detection
      if (absErr > cfg.trackingErrorThresholdRad) {
        if (errStartIdx === -1) {
          errStartIdx = i;
          errPeakVal = absErr;
          errPeakFrameIdx = frameIndices[i];
        } else if (absErr > errPeakVal) {
          errPeakVal = absErr;
          errPeakFrameIdx = frameIndices[i];
        }
      } else if (errStartIdx !== -1) {
        const startT = timestamps[errStartIdx];
        const endT = timestamps[i - 1];
        if (endT - startT >= cfg.trackingErrorMinDurationSec) {
          trackingErrorCount++;
          anomalies.push({
            id: nextId(),
            startTimeSec: startT,
            endTimeSec: endT,
            frameIndex: errPeakFrameIdx,
            category: 'tracking_error',
            severity: errPeakVal > 0.45 ? 'critical' : 'warning',
            jointName,
            metricValue: Number(errPeakVal.toFixed(3)),
            comment: `跟踪误差超限：${jointName} 峰值 |action - state| = ${errPeakVal.toFixed(3)} rad (持续 ${((endT - startT) * 1000).toFixed(0)} ms)`,
            source: 'auto_precheck',
          });
        }
        errStartIdx = -1;
      }

      // Joint velocity spike & motion activity
      if (i > 0) {
        const prevQ = obsState[offset + i - 1];
        const dt = Math.max(timestamps[i] - timestamps[i - 1], 1e-4);
        if (Number.isFinite(prevQ)) {
          const vel = Math.abs(q - prevQ) / dt;
          if (vel > cfg.idleVelocityThreshold) {
            frameHasMotion[i] = 1;
          }
          if (vel > maxVelocitySpike) {
            maxVelocitySpike = vel;
          }
          if (vel > cfg.velocityThresholdRadPerSec) {
            const tNow = timestamps[i];
            if (activeSpike && tNow - activeSpike.endTimeSec <= cfg.mergeWindowSec) {
              activeSpike.endTimeSec = tNow;
              if (vel > activeSpike.metricValue) {
                activeSpike.metricValue = Number(vel.toFixed(2));
                activeSpike.frameIndex = frameIndices[i];
                activeSpike.severity = vel > 6.5 ? 'critical' : 'warning';
                activeSpike.comment = `关节速度突变：${jointName} 峰值角速度 ${vel.toFixed(2)} rad/s (阈值 ${cfg.velocityThresholdRadPerSec} rad/s)`;
              }
            } else {
              velocitySpikeCount++;
              activeSpike = {
                id: nextId(),
                startTimeSec: timestamps[i - 1],
                endTimeSec: tNow,
                frameIndex: frameIndices[i],
                category: 'velocity_spike',
                severity: vel > 6.5 ? 'critical' : 'warning',
                jointName,
                metricValue: Number(vel.toFixed(2)),
                comment: `关节速度突变：${jointName} 峰值角速度 ${vel.toFixed(2)} rad/s (阈值 ${cfg.velocityThresholdRadPerSec} rad/s)`,
                source: 'auto_precheck',
              };
              anomalies.push(activeSpike);
            }
          }
        }
      }
    }

    // Flush open tracking error window at episode end
    if (errStartIdx !== -1 && numFrames > 0) {
      const startT = timestamps[errStartIdx];
      const endT = timestamps[numFrames - 1];
      if (endT - startT >= cfg.trackingErrorMinDurationSec) {
        trackingErrorCount++;
        anomalies.push({
          id: nextId(),
          startTimeSec: startT,
          endTimeSec: endT,
          frameIndex: errPeakFrameIdx,
          category: 'tracking_error',
          severity: errPeakVal > 0.45 ? 'critical' : 'warning',
          jointName,
          metricValue: Number(errPeakVal.toFixed(3)),
          comment: `跟踪误差超限：${jointName} 峰值 |action - state| = ${errPeakVal.toFixed(3)} rad (持续 ${((endT - startT) * 1000).toFixed(0)} ms)`,
          source: 'auto_precheck',
        });
      }
    }

    perJointRmse[jointName] =
      jointErrSamples > 0 ? Number(Math.sqrt(jointSqErrSum / jointErrSamples).toFixed(4)) : 0;
  }

  let idleFrames = 0;
  for (let i = 1; i < numFrames; i++) {
    if (frameHasMotion[i] === 0) idleFrames++;
  }

  anomalies.sort((a, b) => a.startTimeSec - b.startTimeSec);

  const summary: PrecheckSummary = {
    dropFrameCount,
    velocitySpikeCount,
    trackingErrorCount,
    nanCount,
    idleFrameRatio: numFrames > 1 ? Number((idleFrames / (numFrames - 1)).toFixed(3)) : 0,
    trackingRmse:
      globalErrSamples > 0 ? Number(Math.sqrt(globalSqErrSum / globalErrSamples).toFixed(4)) : 0,
    maxVelocitySpike: Number(maxVelocitySpike.toFixed(2)),
    effectiveDropThresholdMs: Number((effectiveDropThresholdSec * 1000).toFixed(1)),
    perJointRmse,
  };

  return { anomalies, summary };
}
