/** Runs the plan away from the page: {type: 'plan', id, ...input} in, {type: 'plan', id, plan} or {type: 'error', id, error} out. */
import { plan, buffers } from './plan.js';

self.onmessage = ({ data }) => {
  if (data.type !== 'plan') return;
  const { type, id, ...input } = data;
  try { const p = plan(input); self.postMessage({ type: 'plan', id, plan: p }, buffers(p)); } catch (e) { self.postMessage({ type: 'error', id, error: String(e.stack || e) }); }
};
