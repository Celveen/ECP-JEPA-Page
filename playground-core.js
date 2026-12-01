// Stall playground: a small 2D planning toy that reproduces the ECP mechanism.
// A sampling-based MPC planner minimises predicted goal distance over a short horizon.
// Native replanning can get trapped against obstacles; ECP detects the stall from
// execution history (net movement vs. remaining distance), stores the stalled state in
// memory S, and adds a local revisit cost to future plans.
(function (root) {
  "use strict";

  const DEFAULTS = {
    vmax: 0.018,        // max displacement per control
    radius: 0.014,      // agent radius used for collision
    horizon: 8,         // controls per plan
    execute: 5,         // controls executed before replanning
    samples: 48,
    elites: 8,
    iterations: 3,
    budget: 80,         // replans
    tolerance: 0.035,   // success radius
    window: 3,          // replans in the stall-detection window
    gamma: 0.18,        // gamma_hi: stall weight > 0 when r_t = net / distance < gamma_hi
    kappa: 6,           // regulariser strength (toy scale)
    beta: 0.25,         // squared support radius as a fraction of the memory's squared goal distance
  };

  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function gaussian(rand) {
    let u = 0;
    while (u === 0) u = rand();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand());
  }

  function segDist(px, py, w) {
    const dx = w[2] - w[0], dy = w[3] - w[1];
    const len2 = dx * dx + dy * dy || 1e-9;
    let t = ((px - w[0]) * dx + (py - w[1]) * dy) / len2;
    t = Math.max(0, Math.min(1, t));
    const cx = w[0] + t * dx, cy = w[1] + t * dy;
    return [Math.hypot(px - cx, py - cy), cx, cy];
  }

  function crosses(ax, ay, bx, by, w) {
    const d = (bx - ax) * (w[3] - w[1]) - (by - ay) * (w[2] - w[0]);
    if (Math.abs(d) < 1e-12) return false;
    const t = ((w[0] - ax) * (w[3] - w[1]) - (w[1] - ay) * (w[2] - w[0])) / d;
    const u = ((w[0] - ax) * (by - ay) - (w[1] - ay) * (bx - ax)) / d;
    return t >= 0 && t <= 1 && u >= 0 && u <= 1;
  }

  // One control: move by (ax, ay), sliding along walls and the arena border.
  function step(x, y, ax, ay, walls, r) {
    let nx = x + ax, ny = y + ay;
    for (let pass = 0; pass < 2; pass += 1) {
      for (const w of walls) {
        const [d, cx, cy] = segDist(nx, ny, w);
        if (d < r || crosses(x, y, nx, ny, w)) {
          // normal pointing to the side the agent came from
          let mx = x - cx, my = y - cy;
          let m = Math.hypot(mx, my);
          if (m < 1e-9) { mx = -(w[3] - w[1]); my = w[2] - w[0]; m = Math.hypot(mx, my); }
          mx /= m; my /= m;
          const [, qx, qy] = segDist(nx, ny, w);
          // place the agent on the agent's side of the wall at distance r
          const side = (nx - qx) * mx + (ny - qy) * my;
          if (side < r) { nx += (r - side) * mx; ny += (r - side) * my; }
        }
      }
    }
    nx = Math.min(1 - r, Math.max(r, nx));
    ny = Math.min(1 - r, Math.max(r, ny));
    return [nx, ny];
  }

  // Stagnation memory, following the paper: a compact-support quadratic hinge
  // K_j(z) = [1 - |z - m_j|^2 / rho_j]_+^2 with rho_j = beta * d_j and amplitude s_j = d_j,
  // where d_j is the memory's squared distance to the goal. Because beta < 1 the support
  // never reaches the goal, so the goal is never penalised.
  function memoryCost(x, y, memory, p) {
    let c = 0;
    for (const m of memory) {
      const dx = x - m[0], dy = y - m[1];
      const u = 1 - (dx * dx + dy * dy) / m[4];
      if (u > 0) c += m[2] * m[3] * u * u;
    }
    return p.kappa * c;
  }

  function goalCost(x, y, g) { return Math.hypot(x - g[0], y - g[1]); }

  function rollout(x, y, actions, walls, p, out) {
    for (let k = 0; k < p.horizon; k += 1) {
      [x, y] = step(x, y, actions[2 * k], actions[2 * k + 1], walls, p.radius);
      if (out) { out[2 * k] = x; out[2 * k + 1] = y; }
    }
    return [x, y];
  }

  function planCost(x, y, actions, task, memory, p, buf) {
    rollout(x, y, actions, task.walls, p, buf);
    const H = p.horizon;
    const ex = buf[2 * H - 2] - task.goal[0], ey = buf[2 * H - 1] - task.goal[1];
    let c = ex * ex + ey * ey;   // squared goal distance, the same scale as the memory amplitude
    if (memory.length) {
      let m = 0, norm = 0;
      for (let k = 0; k < H; k += 1) {
        const w = 2 ** (k + 1); norm += w;
        m += w * memoryCost(buf[2 * k], buf[2 * k + 1], memory, p);
      }
      c += m / norm;
    }
    return c;
  }

  function clampAction(a, k, vmax) {
    const n = Math.hypot(a[2 * k], a[2 * k + 1]);
    if (n > vmax) { a[2 * k] *= vmax / n; a[2 * k + 1] *= vmax / n; }
  }

  // Cross-entropy method over the action sequence, warm-started from the previous plan.
  function plan(state, task, p) {
    const H = p.horizon, D = 2 * H, rand = state.rand;
    const mean = new Float64Array(D), std = new Float64Array(D).fill(p.vmax * 0.9);
    if (state.lastPlan) {
      for (let i = 0; i < D - 2 * p.execute; i += 1) mean[i] = state.lastPlan[i + 2 * p.execute];
    }
    const buf = new Float64Array(D);
    let best = null, bestCost = Infinity;
    const samples = Array.from({ length: p.samples }, () => new Float64Array(D));
    const costs = new Float64Array(p.samples);
    for (let it = 0; it < p.iterations; it += 1) {
      for (let s = 0; s < p.samples; s += 1) {
        const a = samples[s];
        for (let i = 0; i < D; i += 1) a[i] = mean[i] + std[i] * gaussian(rand);
        for (let k = 0; k < H; k += 1) clampAction(a, k, p.vmax);
        costs[s] = planCost(state.x, state.y, a, task, state.memory, p, buf);
        if (costs[s] < bestCost) { bestCost = costs[s]; best = Float64Array.from(a); }
      }
      const order = Array.from(costs.keys()).sort((i, j) => costs[i] - costs[j]).slice(0, p.elites);
      for (let i = 0; i < D; i += 1) {
        let m = 0; for (const e of order) m += samples[e][i]; m /= order.length;
        let v = 0; for (const e of order) v += (samples[e][i] - m) ** 2; v /= order.length;
        mean[i] = m; std[i] = Math.max(Math.sqrt(v), p.vmax * 0.08);
      }
    }
    const predicted = new Float64Array(D);
    rollout(state.x, state.y, best, task.walls, p, predicted);
    return { actions: best, predicted, cost: bestCost };
  }

  function createRun(task, opts) {
    const p = Object.assign({}, DEFAULTS, opts.params || {});
    const state = {
      ecp: !!opts.ecp, p, task,
      rand: mulberry32(opts.seed || 1),
      x: task.start[0], y: task.start[1],
      replan: 0, done: false, success: false,
      memory: [], stalls: [], firstStall: null,
      path: [[task.start[0], task.start[1]]],
      checkpoints: [[task.start[0], task.start[1]]], // position at each replan boundary
      distances: [goalCost(task.start[0], task.start[1], task.goal)],
      ratio: null,
      lastPlan: null, predicted: null, queue: [],
    };
    return state;
  }

  // Plan once and queue the controls to execute; returns the queued positions.
  function replan(state) {
    if (state.done) return [];
    const { p, task } = state;
    const result = plan(state, task, p);
    state.lastPlan = result.actions;
    state.predicted = result.predicted;
    const moves = [];
    let x = state.x, y = state.y;
    for (let k = 0; k < p.execute; k += 1) {
      [x, y] = step(x, y, result.actions[2 * k], result.actions[2 * k + 1], task.walls, p.radius);
      moves.push([x, y]);
      if (goalCost(x, y, task.goal) < p.tolerance) break;
    }
    state.queue = moves;
    return moves;
  }

  // Apply the queued controls and run stall detection at the replan boundary.
  function commit(state) {
    const { p, task } = state;
    for (const [x, y] of state.queue) { state.x = x; state.y = y; state.path.push([x, y]); }
    state.queue = [];
    state.replan += 1;
    const d = goalCost(state.x, state.y, task.goal);
    state.checkpoints.push([state.x, state.y]);
    state.distances.push(d);
    let event = null;
    if (d < p.tolerance) {
      state.done = true; state.success = true; event = "success";
    } else {
      const W = p.window, n = state.checkpoints.length - 1;
      if (n >= W) {
        const prev = state.checkpoints[n - W];
        const net = Math.hypot(state.x - prev[0], state.y - prev[1]);
        const r = net / Math.max(d, 1e-6);
        const lo = p.gamma / 3;
        const w = Math.max(0, Math.min(1, (p.gamma - r) / (p.gamma - lo)));
        state.ratio = r;
        if (w > 0) {
          state.stalls.push({ replan: state.replan, x: state.x, y: state.y, w, r });
          if (state.firstStall === null) state.firstStall = state.replan;
          if (state.ecp) {
            const dj = d * d;
            state.memory.push([state.x, state.y, w, dj, Math.max(p.beta * dj, 1e-9)]);
          }
          event = "stall";
        }
      }
      if (state.replan >= p.budget) { state.done = true; event = event || "budget"; }
    }
    return event;
  }

  function runToEnd(task, opts) {
    const s = createRun(task, opts);
    while (!s.done) { replan(s); commit(s); }
    return s;
  }

  function insideWall(x, y, walls, r) {
    return walls.some((w) => segDist(x, y, w)[0] < r * 2.2);
  }

  const SCENARIOS = {
    wall: {
      label: "Wall",
      start: [0.22, 0.8], goal: [0.78, 0.22],
      walls: [[0.3, 0.33, 0.67, 0.7]],
    },
    trap: {
      label: "U-trap",
      start: [0.5, 0.9], goal: [0.5, 0.13],
      walls: [[0.31, 0.62, 0.31, 0.36], [0.31, 0.36, 0.69, 0.36], [0.69, 0.36, 0.69, 0.62]],
    },
    pocket: {
      label: "Pocket",
      start: [0.2, 0.5], goal: [0.85, 0.5],
      walls: [[0.55, 0.3, 0.55, 0.7], [0.55, 0.3, 0.4, 0.22], [0.55, 0.7, 0.4, 0.78]],
    },
    open: {
      label: "Open field",
      start: [0.18, 0.78], goal: [0.82, 0.24],
      walls: [],
    },
  };

  function cloneTask(t) {
    return { start: t.start.slice(), goal: t.goal.slice(), walls: t.walls.map((w) => w.slice()) };
  }

  function randomTask(base, rand) {
    const t = cloneTask(base);
    for (let tries = 0; tries < 200; tries += 1) {
      const s = [0.08 + 0.84 * rand(), 0.08 + 0.84 * rand()];
      const g = [0.08 + 0.84 * rand(), 0.08 + 0.84 * rand()];
      if (Math.hypot(s[0] - g[0], s[1] - g[1]) < 0.45) continue;
      if (insideWall(s[0], s[1], t.walls, DEFAULTS.radius) || insideWall(g[0], g[1], t.walls, DEFAULTS.radius)) continue;
      t.start = s; t.goal = g; return t;
    }
    return t;
  }

  const api = { DEFAULTS, SCENARIOS, createRun, replan, commit, runToEnd, step, memoryCost, goalCost, segDist, insideWall, randomTask, cloneTask, mulberry32 };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.StallPlayground = api;
})(typeof self !== "undefined" ? self : this);
