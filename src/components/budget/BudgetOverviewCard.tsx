'use client';

import React from 'react';
import { Card } from '../ui/Card';
import { formatINR } from '@/lib/formatters';
import { BudgetCalculationResult } from '@/lib/types';
import { AlertTriangle } from 'lucide-react';

interface BudgetOverviewCardProps {
  calculation: BudgetCalculationResult;
  spentSoFarThisMonth?: number;
  spentToday?: number;
  spentTodayChange?: number;
  /** Today's remaining safe-to-spend and days left; shown in the ring centre */
  safeToSpendToday?: number;
  daysLeftInMonth?: number;
  monthName?: string;
  className?: string;
}

export function BudgetOverviewCard({
  calculation,
  spentSoFarThisMonth = 0,
  spentToday = 0,
  spentTodayChange = 0,
  safeToSpendToday,
  daysLeftInMonth,
  monthName = 'This Month',
  className = '',
}: BudgetOverviewCardProps) {
  const {
    income,
    totalFixedExpenses,
    savingsTarget,
    spendableBudget,
    baseSpendableBudget = 0,
    extraTransfers = 0,
    balanceAdjustments = 0,
    fixedExpensesPercent,
    savingsRatePercent,
    spendablePercent,
    isDeficit,
  } = calculation;

  // Monthly progress calculations
  const hasSpendable = spendableBudget > 0;
  const monthlyUsedPercent = hasSpendable
    ? (spentSoFarThisMonth / spendableBudget) * 100
    : 0;

  // Savings progress
  const untouchedSpendable = Math.max(0, spendableBudget - spentSoFarThisMonth);
  const isSavingsIntact = spentSoFarThisMonth <= spendableBudget;
  const savingsDeficit = Math.max(0, spentSoFarThisMonth - spendableBudget);

  const ringPercent = Math.min(100, Math.max(0, monthlyUsedPercent));
  const RING_R = 100;
  const RING_C = 2 * Math.PI * RING_R;
  const ringColor =
    monthlyUsedPercent >= 100 ? '#E11D48' : monthlyUsedPercent >= 80 ? '#D97706' : '#2F6B4F';
  const ringCentreValue = safeToSpendToday ?? untouchedSpendable;
  const ringCentreLabel = safeToSpendToday !== undefined ? 'Safe to spend today' : 'Remaining this month';

  return (
    <Card className={className}>
      <div className="flex items-baseline justify-between">
        <h2 className="font-display text-xl font-semibold text-navy-900 dark:text-white">{monthName}</h2>
        <span className="text-xs text-slate-500 dark:text-slate-400">Spendable {formatINR(spendableBudget)}</span>
      </div>

      {/* Ring */}
      <div className="relative mx-auto mt-5 w-[220px] h-[220px] sm:w-[240px] sm:h-[240px]">
        <svg viewBox="0 0 240 240" className="w-full h-full" role="img" aria-label={`${Math.round(monthlyUsedPercent)} percent of the monthly budget spent`}>
          <circle cx="120" cy="120" r={RING_R} fill="none" stroke="#DDD6C4" strokeWidth="16" className="dark:stroke-slate-800" />
          <circle
            cx="120" cy="120" r={RING_R} fill="none" stroke={ringColor} strokeWidth="16" strokeLinecap="round"
            strokeDasharray={`${(ringPercent / 100) * RING_C} ${RING_C}`}
            transform="rotate(-90 120 120)"
            style={{ transition: 'stroke-dasharray 0.6s ease' }}
          />
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center text-center px-10">
          <span className="text-xs text-slate-500 dark:text-slate-400">{ringCentreLabel}</span>
          <span className={`font-display text-4xl font-semibold leading-tight ${isDeficit ? 'text-rose-600' : 'text-navy-900 dark:text-white'}`}>
            {formatINR(ringCentreValue)}
          </span>
          {daysLeftInMonth !== undefined && (
            <span className="text-xs text-slate-500 dark:text-slate-400">{daysLeftInMonth} days left</span>
          )}
        </div>
      </div>

      <p className="text-center text-sm text-slate-500 dark:text-slate-400 mt-3">
        {hasSpendable
          ? `${formatINR(spentSoFarThisMonth)} of ${formatINR(spendableBudget)} spent · ${Math.round(monthlyUsedPercent)}%`
          : 'Set your income in Budget Setup to see your ring'}
      </p>
      {isDeficit && (
        <p className="text-center text-xs text-rose-600 mt-1 flex items-center justify-center gap-1">
          <AlertTriangle className="w-3.5 h-3.5" /> Commitments and savings target exceed income
        </p>
      )}

      {(extraTransfers > 0 || balanceAdjustments !== 0) && (
        <div className="flex flex-wrap items-center justify-center gap-2 mt-3">
          <span className="text-[11px] text-slate-500 dark:text-slate-400">Base {formatINR(baseSpendableBudget)}</span>
          {extraTransfers > 0 && (
            <span className="text-[11px] font-semibold text-brand-accent">+{formatINR(extraTransfers)} extra money</span>
          )}
          {balanceAdjustments !== 0 && (
            <span className={`text-[11px] font-semibold ${balanceAdjustments > 0 ? 'text-brand-primary' : 'text-rose-600'}`}>
              {balanceAdjustments > 0 ? '+' : ''}{formatINR(balanceAdjustments)} adjustment
            </span>
          )}
        </div>
      )}

      {/* Savings callout */}
      {savingsTarget > 0 && (
        <div className="mt-5 rounded-2xl border border-surface-border dark:border-slate-800 bg-surface-card dark:bg-slate-900/60 px-4 py-3 flex items-center justify-between gap-3">
          <div>
            <div className="text-[11px] tracking-widest font-semibold text-brand-accent">SAVINGS</div>
            <div className="text-sm text-navy-900 dark:text-slate-100 mt-0.5">
              {formatINR(savingsTarget)} target · {isSavingsIntact ? 'on track' : 'impacted'}
            </div>
          </div>
          <div className={`text-xs font-semibold text-right ${isSavingsIntact ? 'text-brand-primary' : 'text-rose-600'}`}>
            {isSavingsIntact
              ? `${formatINR(untouchedSpendable)} buffer`
              : `${formatINR(savingsDeficit)} over`}
          </div>
        </div>
      )}

      {/* Where the month's income goes */}
      <div className="mt-5">
        <div className="h-1.5 w-full bg-slate-200/70 dark:bg-slate-800 rounded-full overflow-hidden flex">
          <div style={{ width: `${Math.max(0, Math.min(100, fixedExpensesPercent))}%` }} className="h-full bg-navy-700" />
          <div style={{ width: `${Math.max(0, Math.min(100, savingsRatePercent))}%` }} className="h-full bg-brand-accent" />
          <div style={{ width: `${Math.max(0, Math.min(100, spendablePercent))}%` }} className="h-full bg-brand-primary" />
        </div>
        <div className="grid grid-cols-3 gap-2 mt-3 text-xs">
          <div>
            <div className="flex items-center gap-1.5 text-slate-500"><span className="w-2 h-2 rounded-full bg-navy-700" />Fixed bills</div>
            <div className="font-semibold text-navy-900 dark:text-slate-100 mt-0.5">{formatINR(totalFixedExpenses)}</div>
          </div>
          <div>
            <div className="flex items-center gap-1.5 text-slate-500"><span className="w-2 h-2 rounded-full bg-brand-accent" />Savings</div>
            <div className="font-semibold text-navy-900 dark:text-slate-100 mt-0.5">{formatINR(savingsTarget)}</div>
          </div>
          <div>
            <div className="flex items-center gap-1.5 text-slate-500"><span className="w-2 h-2 rounded-full bg-brand-primary" />Spendable</div>
            <div className="font-semibold text-navy-900 dark:text-slate-100 mt-0.5">{formatINR(spendableBudget)}</div>
          </div>
        </div>
      </div>

      <div className="mt-4 pt-3 border-t border-surface-border dark:border-slate-800 flex items-center justify-between text-sm">
        <span className="text-slate-500">Spent today</span>
        <span className="font-semibold text-navy-900 dark:text-slate-100">{spentToday === 0 ? 'Nothing yet' : formatINR(spentToday)}</span>
      </div>
    </Card>
  );
}
