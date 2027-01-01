// Works out the car's path beside the picture. {links}: the streets from now on.
// {id, pts, avoid, humps, from, to}: the path along pts -> {id, data} for pathFrom().
import { pathData, linkFinder } from './path.js';

let links = null, find = null;
onmessage = ({ data: job }) => {
  if (job.links !== undefined) { links = job.links; find = links && linkFinder(links); return; }
  try {
    const { id, pts, ...options } = job, data = pathData(pts, { ...options, links, find });
    postMessage({ id, data }, [...new Set(Object.values(data).filter(ArrayBuffer.isView).map((a) => a.buffer))]);
  } catch (e) { postMessage({ id: job.id, error: String(e.stack || e) }); }
};
