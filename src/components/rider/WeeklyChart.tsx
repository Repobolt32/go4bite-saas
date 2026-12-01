'use client';

import { useState } from 'react';

export interface ChartBar {
  key: string;
  label: string;
  total: number;
  deliveries: number;
  highlight?: boolean;
}

interface WeeklyChartProps {
  bars: ChartBar[];
  title?: string;
  tone?: 'dark' | 'light';
}

function formatCurrency(amount: number): string {
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 0,
  }).format(amount);
}

export default function WeeklyChart({
  bars,
  title = 'Income Trend',
  tone = 'dark',
}: WeeklyChartProps) {
  const [activeIdx, setActiveIdx] = useState<number | null>(null);

  const maxVal = Math.max(...bars.map((bar) => bar.total), 1);
  const chartHeight = 160;
  const barWidth = 28;
  const gap = 12;
  const totalWidth = Math.max(bars.length * (barWidth + gap) - gap, 0);
  const paddingTop = 30;
  const paddingBottom = 24;
  const svgHeight = chartHeight + paddingTop + paddingBottom;
  const isLight = tone === 'light';
  const surfaceClass = isLight
    ? 'bg-white border-[#E5E5E5]'
    : 'bg-[#252525] border-[#363636]';
  const titleClass = isLight ? 'text-[#696969]' : 'text-[#9C9C9C]';
  const labelClass = isLight ? 'fill-[#696969]' : 'fill-[#9C9C9C]';
  const amountClass = isLight ? 'fill-[#1C1C1C]' : 'fill-white';
  const mutedAmountClass = isLight ? 'fill-[#696969]' : 'fill-[#9C9C9C]';
  const emptyFill = isLight ? '#E5E7EB' : '#2C2C2C';

  return (
    <div
      data-testid="weekly-chart"
      data-bars={bars.length}
      className={`rounded-2xl border p-5 ${surfaceClass}`}
    >
      <h3 className={`font-heading mb-4 text-sm font-bold tracking-wide ${titleClass}`}>
        {title}
      </h3>

      <div className="flex justify-center overflow-x-auto">
        <svg
          width={totalWidth + 20}
          height={svgHeight}
          viewBox={`0 0 ${totalWidth + 20} ${svgHeight}`}
          className="mx-auto"
        >
          {bars.map((bar, index) => {
            const barHeight = maxVal > 0 ? (bar.total / maxVal) * chartHeight : 0;
            const x = 10 + index * (barWidth + gap);
            const y = paddingTop + chartHeight - barHeight;
            const isActive = activeIdx === index;
            const fill = bar.total > 0
              ? (bar.highlight ? 'url(#barGradientToday)' : 'url(#barGradient)')
              : emptyFill;

            return (
              <g
                key={bar.key}
                onMouseEnter={() => setActiveIdx(index)}
                onMouseLeave={() => setActiveIdx(null)}
              >
                <rect
                  x={x}
                  y={y}
                  width={barWidth}
                  height={Math.max(barHeight, 2)}
                  rx={6}
                  fill={fill}
                  className="transition-all duration-300"
                  opacity={isActive ? 1 : 0.85}
                />
                <text
                  x={x + barWidth / 2}
                  y={svgHeight - 4}
                  textAnchor="middle"
                  className={`text-xs font-medium ${labelClass}`}
                >
                  {bar.label}
                </text>
                {bar.total > 0 && (
                  <text
                    x={x + barWidth / 2}
                    y={y - 6}
                    textAnchor="middle"
                    className={`text-xs font-medium ${isActive ? amountClass : mutedAmountClass}`}
                  >
                    ₹{bar.total}
                  </text>
                )}
                {isActive && bar.total > 0 && (
                  <foreignObject x={x - 40} y={y - 58} width={110} height={48}>
                    <div className={`rounded-xl border px-2 py-1 text-center shadow-xl ${surfaceClass}`}>
                      <p className={`text-xs font-medium ${isLight ? 'text-[#1C1C1C]' : 'text-white'}`}>
                        {formatCurrency(bar.total)} · {bar.deliveries} orders
                      </p>
                    </div>
                  </foreignObject>
                )}
              </g>
            );
          })}
          <defs>
            <linearGradient id="barGradient" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#3AB757" stopOpacity={0.9} />
              <stop offset="100%" stopColor="#2b9241" stopOpacity={0.7} />
            </linearGradient>
            <linearGradient id="barGradientToday" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#4edb6c" />
              <stop offset="100%" stopColor="#3AB757" />
            </linearGradient>
          </defs>
        </svg>
      </div>
    </div>
  );
}
