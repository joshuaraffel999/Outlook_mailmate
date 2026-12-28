import React, { useState } from 'react';
import { Clock, Shuffle, ShieldCheck, Users, User, FlaskConical } from 'lucide-react';
import type {
  BulkConfig,
  BulkField,
  ComposeMode,
  DeliveryMode,
  DryRunMode,
  ScheduleConfig,
} from '../../shared/types';
import {
  INTERVAL_PRESETS,
  clampIntervalSec,
  estimateCampaignDurationSec,
  formatDuration,
  getIntervalBoundsSec,
} from '../../shared/intervalPresets';
import { getBrowserDisplayName, getSupportedProvidersLabel } from '../../shared/platform';

interface ScheduleConfiguratorProps {
  deliveryMode: DeliveryMode;
  bulkConfig: BulkConfig;
  composeMode: ComposeMode;
  scheduleConfig: ScheduleConfig;
  recipientCount: number;
  onChangeDelivery: (mode: DeliveryMode, bulkConfig: BulkConfig) => void;
  onChangeSchedule: (next: ScheduleConfig) => void;
}

export const ScheduleConfigurator: React.FC<ScheduleConfiguratorProps> = ({
  deliveryMode,
  bulkConfig,
  composeMode,
  scheduleConfig,
  recipientCount,
  onChangeDelivery,
  onChangeSchedule,
}) => {
  const [unit, setUnit] = useState<'sec' | 'min'>(
    scheduleConfig.mainIntervalSec >= 120 && scheduleConfig.mainIntervalSec % 60 === 0
      ? 'min'
      : 'sec',
  );

  const bounds = getIntervalBoundsSec(scheduleConfig);
  const sendUnits =
    deliveryMode === 'bulk'
      ? Math.ceil(recipientCount / Math.max(1, bulkConfig.batchSize))
      : recipientCount;
  const estSec = estimateCampaignDurationSec(sendUnits, scheduleConfig);

  const displayedMainVal =
    unit === 'min'
      ? Math.max(1, Math.round(scheduleConfig.mainIntervalSec / 60))
      : scheduleConfig.mainIntervalSec;

  const handleMainIntervalChange = (val: number) => {
    const rawSec = unit === 'min' ? val * 60 : val;
    onChangeSchedule({
      ...scheduleConfig,
      preset: 'custom',
      mainIntervalSec: clampIntervalSec(rawSec),
    });
  };

  return (
    <div className="space-y-4">
      {/* Bulk vs Individual Delivery */}
      <div className="bg-white rounded-xl border border-slate-200 p-4 space-y-3">
        <h3 className="text-sm font-semibold text-slate-900">Delivery Mode (Bulk vs. Individual)</h3>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <button
            type="button"
            onClick={() => onChangeDelivery('individual', bulkConfig)}
            className={`text-left p-3.5 rounded-xl border transition ${
              deliveryMode === 'individual'
                ? 'border-brand-500 bg-brand-50/50 ring-1 ring-brand-300'
                : 'border-slate-200 hover:border-slate-300'
            }`}
          >
            <div className="flex items-center gap-2 font-semibold text-sm text-slate-900">
              <User className="w-4 h-4 text-brand-600" />
              Individual 1-to-1 Mail (Bulk OFF)
            </div>
            <p className="text-xs text-slate-600 mt-1">
              Sends one personalized email per person. Supports Tailor Mode and {'{{name}}'} fields.
            </p>
          </button>

          <button
            type="button"
            disabled={composeMode === 'tailor'}
            onClick={() => onChangeDelivery('bulk', bulkConfig)}
            className={`text-left p-3.5 rounded-xl border transition ${
              deliveryMode === 'bulk'
                ? 'border-brand-500 bg-brand-50/50 ring-1 ring-brand-300'
                : 'border-slate-200 hover:border-slate-300'
            } ${composeMode === 'tailor' ? 'opacity-50 cursor-not-allowed' : ''}`}
          >
            <div className="flex items-center gap-2 font-semibold text-sm text-slate-900">
              <Users className="w-4 h-4 text-brand-600" />
              Bulk Mail (Batch Send — Bulk ON)
            </div>
            <p className="text-xs text-slate-600 mt-1">
              Sends one email to multiple recipients at once (BCC by default).
              {composeMode === 'tailor' ? ' (Unavailable in Tailor Mode)' : ''}
            </p>
          </button>
        </div>

        {deliveryMode === 'bulk' && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2 border-t border-slate-100">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Recipient Field
              </label>
              <select
                value={bulkConfig.field}
                onChange={(e) =>
                  onChangeDelivery('bulk', { ...bulkConfig, field: e.target.value as BulkField })
                }
                className="w-full border border-slate-300 rounded-lg px-3 py-1.5 text-sm bg-white"
              >
                <option value="bcc">BCC (Recommended — hides recipients from each other)</option>
                <option value="to">To (All recipients visible)</option>
                <option value="cc">CC</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Batch Size (recipients per email)
              </label>
              <input
                type="number"
                min={2}
                max={200}
                value={bulkConfig.batchSize}
                onChange={(e) =>
                  onChangeDelivery('bulk', {
                    ...bulkConfig,
                    batchSize: Math.max(2, Math.min(200, Number(e.target.value) || 25)),
                  })
                }
                className="w-full border border-slate-300 rounded-lg px-3 py-1.5 text-sm"
              />
            </div>
          </div>
        )}
      </div>

      {/* Sending Interval Presets + Custom */}
      <div className="bg-white rounded-xl border border-slate-200 p-4 space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-1.5">
            <Clock className="w-4 h-4 text-brand-600" />
            Sending Interval & Timing
          </h3>
          <span className="text-xs text-slate-500">
            Est. total time ({sendUnits} {deliveryMode === 'bulk' ? 'batches' : 'emails'}):{' '}
            <strong className="text-slate-800">{formatDuration(estSec)}</strong>
          </span>
        </div>

        {/* Suggested Presets */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
          {INTERVAL_PRESETS.map((p) => {
            const selected = scheduleConfig.preset === p.id;
            return (
              <button
                key={p.id}
                type="button"
                onClick={() =>
                  onChangeSchedule({
                    ...scheduleConfig,
                    preset: p.id,
                    mainIntervalSec: p.mainIntervalSec,
                    randomEnabled: p.randomEnabled,
                    jitterPercent: p.jitterPercent,
                    dailyLimit: p.recommendedDailyLimit,
                  })
                }
                className={`text-left p-3 rounded-xl border transition ${
                  selected
                    ? 'border-brand-500 bg-brand-50/50 ring-1 ring-brand-300'
                    : 'border-slate-200 hover:border-slate-300'
                }`}
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="text-xs font-semibold text-slate-900">{p.name}</span>
                  <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-slate-100 text-slate-600">
                    {p.badge}
                  </span>
                </div>
                <div className="text-xs font-mono text-brand-700 mt-1">
                  Main: {formatDuration(p.mainIntervalSec)}{' '}
                  {p.randomEnabled ? `(Random ±${p.jitterPercent}%)` : '(Fixed)'}
                </div>
                <p className="text-[11px] text-slate-500 mt-1">{p.description}</p>
              </button>
            );
          })}
        </div>

        {/* Custom Controls */}
        <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Main Time Interval
              </label>
              <div className="flex gap-2">
                <input
                  type="number"
                  min={unit === 'sec' ? 5 : 1}
                  max={unit === 'sec' ? 86400 : 1440}
                  value={displayedMainVal}
                  onChange={(e) => handleMainIntervalChange(Number(e.target.value) || 5)}
                  className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm bg-white"
                />
                <select
                  value={unit}
                  onChange={(e) => setUnit(e.target.value as 'sec' | 'min')}
                  className="border border-slate-300 rounded-lg px-2.5 py-2 text-sm bg-white"
                >
                  <option value="sec">Seconds</option>
                  <option value="min">Minutes</option>
                </select>
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Per-Account Daily Send Cap (0 = unlimited)
              </label>
              <input
                type="number"
                min={0}
                max={10000}
                value={scheduleConfig.dailyLimit ?? 0}
                onChange={(e) =>
                  onChangeSchedule({
                    ...scheduleConfig,
                    dailyLimit: Math.max(0, Number(e.target.value) || 0),
                  })
                }
                className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm bg-white"
              />
            </div>
          </div>

          {/* Random Interval Toggle */}
          <div className="pt-2 border-t border-slate-200 space-y-3">
            <label className="flex items-start gap-2.5 cursor-pointer">
              <input
                type="checkbox"
                checked={scheduleConfig.randomEnabled}
                onChange={(e) =>
                  onChangeSchedule({
                    ...scheduleConfig,
                    preset: 'custom',
                    randomEnabled: e.target.checked,
                  })
                }
                className="mt-0.5 rounded border-slate-300 text-brand-600 focus:ring-brand-500"
              />
              <div>
                <div className="text-xs font-semibold text-slate-800 flex items-center gap-1.5">
                  <Shuffle className="w-3.5 h-3.5 text-brand-600" />
                  Enable Random Time Interval (Recommended)
                </div>
                <p className="text-[11px] text-slate-500">
                  {scheduleConfig.randomEnabled
                    ? `Picks a random wait time between ${formatDuration(bounds.minSec)} and ${formatDuration(bounds.maxSec)} around your ${formatDuration(scheduleConfig.mainIntervalSec)} main interval.`
                    : `Fixed regular mode: sends strictly every ${formatDuration(scheduleConfig.mainIntervalSec)}.`}
                </p>
              </div>
            </label>

            {scheduleConfig.randomEnabled && (
              <div className="pl-6">
                <div className="flex items-center justify-between text-xs text-slate-600 mb-1">
                  <span>Random Variation (Jitter): ±{scheduleConfig.jitterPercent}%</span>
                  <span className="font-mono font-semibold text-brand-700">
                    Range: {formatDuration(bounds.minSec)} – {formatDuration(bounds.maxSec)}
                  </span>
                </div>
                <input
                  type="range"
                  min={10}
                  max={70}
                  step={5}
                  value={scheduleConfig.jitterPercent}
                  onChange={(e) =>
                    onChangeSchedule({
                      ...scheduleConfig,
                      preset: 'custom',
                      jitterPercent: Number(e.target.value),
                    })
                  }
                  className="w-full accent-brand-600"
                />
              </div>
            )}
          </div>
        </div>

        {/* Dry Run / Safety Mode */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100">
          <div className="flex items-center gap-2 text-xs text-slate-700">
            <FlaskConical className="w-4 h-4 text-slate-500" />
            <span className="font-semibold">Execution Mode:</span>
          </div>
          <div className="flex flex-wrap gap-2">
            {(
              [
                { id: 'off', label: `Live Send via ${getSupportedProvidersLabel()}` },
                { id: 'save_draft', label: 'Save to Drafts (Safe Test)' },
                { id: 'simulate', label: 'Simulate Only (No Mail Tab Touch)' },
              ] as { id: DryRunMode; label: string }[]
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => onChangeSchedule({ ...scheduleConfig, dryRunMode: opt.id })}
                className={`px-3 py-1.5 text-xs font-medium rounded-lg border transition ${
                  scheduleConfig.dryRunMode === opt.id
                    ? opt.id === 'off'
                      ? 'bg-emerald-600 text-white border-emerald-600'
                      : 'bg-amber-500 text-white border-amber-500'
                    : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-start gap-2 text-[11px] text-slate-500 bg-blue-50/60 border border-blue-100 rounded-lg p-2.5">
          <ShieldCheck className="w-4 h-4 text-brand-600 shrink-0 mt-0.5" />
          <span>
            Sending runs silently in the background on this campaign&apos;s dedicated mail tab. You
            can keep working on other tabs or even close this dashboard — {getBrowserDisplayName()}{' '}
            will continue sending and notify you when done.
          </span>
        </div>
      </div>
    </div>
  );
};
