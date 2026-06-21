const MAX_SAMPLES = 1000;
const latencies: number[] = [];

export function recordLatency(ms: number): void {
  latencies.push(ms);
  if (latencies.length > MAX_SAMPLES) latencies.shift();
}

export function getLatencyStats(): {
  p50: number;
  p95: number;
  p99: number;
  count: number;
  avgMs: number;
} {
  if (latencies.length === 0) {
    return { p50: 0, p95: 0, p99: 0, count: 0, avgMs: 0 };
  }
  const sorted = [...latencies].sort((a, b) => a - b);
  const pct = (p: number) => sorted[Math.max(0, Math.ceil(sorted.length * p) - 1)];
  const avg = sorted.reduce((s, v) => s + v, 0) / sorted.length;
  return {
    p50: pct(0.5),
    p95: pct(0.95),
    p99: pct(0.99),
    count: latencies.length,
    avgMs: Math.round(avg * 100) / 100,
  };
}
