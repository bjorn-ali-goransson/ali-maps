// Builds the triangles of a file of houses beside the page. See houses.js.
import { buildHouses } from './houses_build.js';

onmessage = ({ data: { id, json, options } }) => {
  try {
    const made = buildHouses(json, options);
    postMessage({ id, made }, [made.index.buffer, ...Object.values(made.attributes).map((a) => a.data.buffer)]);
  } catch (e) { postMessage({ id, failed: String(e.stack || e) }); }
};
