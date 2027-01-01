/**
 * Forbidden turns and closed streets, put into a graph before it is searched.
 *
 * The route tiles know the streets and which of them are one-way. What a sign
 * at a junction says comes in files of its own, cut by `services/maps/turns.py`
 * into squares of one degree.
 *
 * **A ban is made part of the graph, not of the search.** Whoever arrives at
 * the junction by the street with the sign arrives at a copy of it, from which
 * the forbidden street does not leave. So the search stays the plain one over
 * nodes, and it still finds the best way that is allowed.
 */
/** Seconds that a closed street costs: in where one must, never through. */
export const CLOSED_S = 600;
const AHEAD_M = 20;
const NEAR_DEG = 45;
/** In which direction an edge leaves a node, as `heading` in turns.py. */
function heading(graph, e, node) {
    const [lon, lat] = graph.coords.get(node);
    const far = graph.coords.get(e.from === node ? e.to : e.from);
    const shape = e.from === node ? e.shape : [...e.shape].reverse();
    const k = 111320 * Math.cos((lat * Math.PI) / 180);
    let x = 0;
    let y = 0;
    let left = AHEAD_M;
    for (const p of far ? [...shape, far] : shape) {
        const nx = (p[0] - lon) * k;
        const ny = (p[1] - lat) * 111132;
        const step = Math.hypot(nx - x, ny - y);
        const t = step >= left ? left / step : 1;
        x += (nx - x) * t;
        y += (ny - y) * t;
        if (t < 1)
            break;
        left -= step;
    }
    return (Math.atan2(x, y) * 180) / Math.PI;
}
/** The street that lies in a direction, if any does. It is more than one edge
 * where the journey begins or ends in it: `splitAt` adds the part up to there. */
function lying(graph, edges, node, deg) {
    const off = edges.map((e) => Math.abs((((heading(graph, e, node) - deg) % 360) + 540) % 360 - 180));
    const best = Math.min(NEAR_DEG, ...off);
    return best < NEAR_DEG ? edges.filter((_, i) => off[i] <= best + 2) : [];
}
/** An edge as it is driven away from `node`, under other names for its ends. */
function driven(e, node, from, to) {
    const ahead = e.from === node;
    return {
        ...e, from, to: to ?? (ahead ? e.to : e.from), oneway: true,
        shape: ahead ? e.shape : [...e.shape].reverse(),
    };
}
/** Put the bans into the graph. -> how many of them found their junction. */
export function forbid(graph, turns) {
    const byLon = new Map();
    for (const t of turns) {
        const l = byLon.get(t[0]);
        if (l)
            l.push(t);
        else
            byLon.set(t[0], [t]);
    }
    const at = new Map();
    for (const [id, [lon, lat]] of graph.coords) {
        // Below zero are the ends of the journey, which are no junctions.
        const l = id < 0 ? undefined : byLon.get(Math.round(lon * 1e7));
        const here = l?.filter((t) => t[1] === Math.round(lat * 1e7));
        if (here?.length)
            at.set(id, here);
    }
    if (!at.size)
        return 0;
    // Who arrives there: a one-way street is only in the list of its beginning.
    const into = new Map();
    for (const id of at.keys())
        into.set(id, []);
    for (const [from, list] of graph.out) {
        for (const edge of list)
            into.get(edge.from === from ? edge.to : edge.from)?.push({ from, edge });
    }
    const now = new Set(); // edges of the tiles that another stands for here
    const been = new Map(); // that other one -> the edge
    const put = (list, was, is) => {
        const i = list ? list.indexOf(was) : -1;
        if (i >= 0)
            list[i] = is;
    };
    for (const [node, list] of at) {
        for (const t of list) {
            if (t[2] !== 2)
                continue;
            const all = [...(graph.out.get(node) ?? []), ...into.get(node).map((a) => a.edge)];
            for (const e of new Set(lying(graph, all.map((x) => been.get(x) ?? x), node, t[4]))) {
                if (now.has(e))
                    continue;
                const closed = { ...e, delayS: CLOSED_S };
                now.add(e);
                been.set(closed, e);
                put(graph.out.get(e.from), e, closed);
                put(graph.out.get(e.to), e, closed);
            }
        }
    }
    let found = 0;
    const copies = [];
    for (const [node, list] of at) {
        const arrive = into.get(node);
        const leave = (graph.out.get(node) ?? []).map((x) => been.get(x) ?? x);
        const no = new Map();
        for (const t of list) {
            if (t[2] === 2)
                continue;
            const by = lying(graph, arrive.map((a) => a.edge), node, t[3]);
            const to = lying(graph, leave, node, t[4]);
            if (!by.length || !to.length)
                continue;
            found++;
            for (const a of arrive) {
                if (!by.includes(a.edge))
                    continue;
                const set = no.get(a) ?? new Set();
                no.set(a, set);
                for (const e of leave)
                    if (to.includes(e) === (t[2] === 0))
                        set.add(e);
            }
        }
        for (const [{ from, edge }, set] of no) {
            const copy = graph.twin(node);
            const list2 = graph.out.get(from);
            const i = list2 ? list2.findIndex((x) => (been.get(x) ?? x) === edge
                && (x.from === from ? x.to : x.from) === node) : -1;
            if (i < 0)
                continue;
            const is = driven(list2[i], from, from, copy);
            been.set(is, edge);
            list2[i] = is;
            copies.push({ copy, node, no: set });
        }
    }
    // Last, so that a copy leads on to the copies of the next junctions.
    for (const { copy, node, no } of copies) {
        graph.out.set(copy, (graph.out.get(node) ?? [])
            .filter((x) => !no.has(been.get(x) ?? x))
            .map((x) => driven(x, node, copy)));
    }
    return found;
}
/** The files, each read once. Without them a journey is planned as before. */
export class TurnBook {
    constructor(base) {
        this.base = base;
        this.cells = null;
        this.read = new Map();
    }
    async get(name) {
        const r = await fetch(this.base + name);
        if (!r.ok)
            throw new Error(`${name}: ${r.status}`);
        return r.json();
    }
    async near(points) {
        this.cells ?? (this.cells = this.get('index.json').then((d) => new Set(d.cells)));
        let cells;
        try {
            cells = await this.cells;
        }
        catch {
            this.cells = null; // perhaps the next journey has a network
            return [];
        }
        const want = new Set();
        for (const [lon, lat] of points)
            want.add(`${Math.floor(lon)}_${Math.floor(lat)}`);
        const parts = await Promise.all([...want].filter((c) => cells.has(c)).map((c) => {
            let p = this.read.get(c);
            if (!p) {
                p = this.get(`${c}.json`).then((d) => d.turns);
                this.read.set(c, p);
            }
            return p.catch(() => { this.read.delete(c); return []; });
        }));
        return parts.flat();
    }
}
