import { VERSION, kinds, units, rounded, dayKey } from './core.js';

export const SYNC_LIMITS = Object.freeze({ maxBytes: 2048, maxAttempts: 3, idleMs: 10000,
  timeoutMs: 8000, sliceMs: 4, maxItemsPerSlice: 100, cooldowns: [15*60000, 60*60000, 6*60*60000] });

// Only counters are rounded for transfer; this does not change financial calculations.
export function reportSignature(report) {
  const { day, appVersion, ...content } = report;
  return JSON.stringify(content);
}
export function preparePayload(report) {
  const body = JSON.stringify(report), bytes = new TextEncoder().encode(body).byteLength;
  if (bytes > SYNC_LIMITS.maxBytes) throw new Error('Summary exceeds the 2 KiB transfer limit. Nothing was uploaded.');
  return { body, bytes, signature: reportSignature(report) };
}
export function allowance(sync, now = new Date()) {
  const day = dayKey(now), attempts = sync.policyDay === day ? sync.attempts || 0 : 0;
  const next = sync.nextAttemptAt || 0;
  // A cooldown still applies across midnight. Counters reset by local calendar day.
  return { allowed: attempts < SYNC_LIMITS.maxAttempts && now.getTime() >= next,
    attempts, next, exhausted: attempts >= SYNC_LIMITS.maxAttempts };
}
export function startAttempt(sync, bytes, now = new Date()) {
  const budget = allowance(sync, now);
  if (!budget.allowed) throw new Error('Daily upload budget or retry cooldown reached.');
  if (sync.policyDay !== dayKey(now)) sync.bytesSent = 0;
  sync.policyDay = dayKey(now); sync.attempts = budget.attempts + 1;
  sync.bytesSent = (sync.bytesSent || 0) + bytes;
  sync.lastBytes = bytes;
  // Save before making a request so a crash or app restart cannot create a retry storm.
  sync.nextAttemptAt = now.getTime() + SYNC_LIMITS.cooldowns[sync.attempts-1];
}
export class SyncDeferred extends Error {}

export async function cooperativeReport(data, { date = new Date(), canRun = () => true,
  clock = () => performance.now(), wait = ms => new Promise(resolve => setTimeout(resolve, ms)) } = {}) {
  const cutoff = date.getTime() - 30*86400000, end = date.getTime();
  const usage = kinds.map(kind => ({ kind, lines: 0, cost: 0, grams: 0, milliliters: 0 }));
  const byKind = new Map(usage.map(item => [item.kind, item]));
  let calculations = 0, materialCost = 0, sliceStart = clock(), processed = 0;
  async function yieldIfNeeded() {
    const elapsed = clock() - sliceStart;
    if (++processed < SYNC_LIMITS.maxItemsPerSlice && elapsed < SYNC_LIMITS.sliceMs) return;
    // At most half the processing duty cycle between slices: rest >= measured work.
    await wait(Math.max(SYNC_LIMITS.sliceMs, elapsed));
    if (!canRun()) throw new SyncDeferred('Waiting until the calculator is idle.');
    sliceStart = clock(); processed = 0;
  }
  if (!canRun()) throw new SyncDeferred('Waiting until the calculator is idle.');
  // A single pass, without flattening history into large temporary arrays.
  for (const record of data.records) {
    const time = Date.parse(record.date);
    if (time >= cutoff && time <= end) {
      calculations++; materialCost += record.total;
      for (const line of record.lines) {
        const item = byKind.get(line.kind), unit = units[line.unit];
        item.lines++; item.cost += line.cost;
        item[unit.dimension === 'weight' ? 'grams' : 'milliliters'] += line.quantity * unit.factor;
        await yieldIfNeeded();
      }
    }
    await yieldIfNeeded();
  }
  if (!canRun()) throw new SyncDeferred('Waiting until the calculator is idle.');
  for (const item of usage) { item.cost = rounded(item.cost); item.grams = +item.grams.toFixed(4); item.milliliters = +item.milliliters.toFixed(4); }
  return { version: 1, appVersion: VERSION, installation: data.installation, day: dayKey(date), periodDays: 30,
    calculations, materialCost: rounded(materialCost), productCount: data.products.length,
    usage, interactions: { ...data.metrics } };
}
