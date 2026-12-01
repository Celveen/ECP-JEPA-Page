(() => {
  const root = document.querySelector("[data-playground]");
  const SP = window.StallPlayground;
  if (!root || !SP) return;

  const C = {
    native: "#b95b38", ecp: "#087d83", memory: "#5c7e99", memoryFill: "rgba(224, 230, 234, .72)",
    ink: "#293640", wall: "#8a96a0", grid: "rgba(41, 54, 64, .06)", contour: "rgba(41, 54, 64, .11)",
    reference: "#d9a592",
  };
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const arenas = [...root.querySelectorAll("[data-pg-arena]")].map((figure) => ({
    figure,
    kind: figure.dataset.pgArena,
    canvas: figure.querySelector("canvas"),
    status: figure.querySelector("[data-pg-status]"),
    badge: figure.querySelector("[data-pg-badge]"),
    heat: document.createElement("canvas"),
    heatKey: "",
  }));
  const chart = root.querySelector("[data-pg-chart]");
  const live = root.querySelector("[data-pg-live]");
  const playButton = root.querySelector("[data-pg-play]");
  const stepButton = root.querySelector("[data-pg-step]");
  const resetButton = root.querySelector("[data-pg-reset]");
  const speedButtons = [...root.querySelectorAll("[data-pg-speed]")];
  let speed = 1;
  for (const button of speedButtons) {
    button.addEventListener("click", () => {
      speed = Number(button.dataset.pgSpeed);
      for (const b of speedButtons) b.setAttribute("aria-pressed", String(b === button));
    });
  }
  const scenarioButtons = [...root.querySelectorAll("[data-pg-scenario]")];
  const gammaInput = root.querySelector("[data-pg-gamma]");
  const kappaInput = root.querySelector("[data-pg-kappa]");
  const landscapeInput = root.querySelector("[data-pg-landscape]");
  const planInput = root.querySelector("[data-pg-plan]");
  const batchButton = root.querySelector("[data-pg-batch]");
  const batchOut = root.querySelector("[data-pg-batch-result]");

  let scenario = "wall";
  let task = SP.cloneTask(SP.SCENARIOS[scenario]);
  let seed = 1;
  let runs = null;          // { native, ecp }
  let playing = false;
  let phase = "plan";       // plan -> move -> commit
  let moveIndex = 0;
  let moveClock = 0;
  let lastTime = null;
  let frame = null;
  let drag = null;
  let autoplayed = false;
  let announced = new Set();

  function params() {
    return { gamma: Number(gammaInput.value), kappa: Number(kappaInput.value) };
  }

  function outputFor(input) { return root.querySelector(`output[for="${input.id}"]`); }
  function syncOutputs() {
    outputFor(gammaInput).textContent = Number(gammaInput.value).toFixed(2);
    const lo = root.querySelector("[data-pg-gamma-lo]");
    if (lo) lo.textContent = (Number(gammaInput.value) / 3).toFixed(2);
    outputFor(kappaInput).textContent = Number(kappaInput.value).toFixed(0);
  }

  function reset(keepPlaying = false) {
    const p = params();
    runs = {
      native: SP.createRun(task, { seed, ecp: false, params: p }),
      ecp: SP.createRun(task, { seed, ecp: true, params: p }),
    };
    phase = "plan"; moveIndex = 0; moveClock = 0;
    announced = new Set();
    if (!keepPlaying) setPlaying(false);
    for (const arena of arenas) arena.heatKey = "";
    render();
  }

  function setPlaying(value) {
    playing = value;
    playButton.textContent = value ? "Pause" : (runs && runs.native.done && runs.ecp.done ? "Replay" : "Play");
    playButton.setAttribute("aria-pressed", String(value));
    if (value && frame === null) { lastTime = null; frame = requestAnimationFrame(tick); }
  }

  function announce(text) { live.textContent = text; }

  function handleEvent(kind, run, event) {
    if (!event) return;
    const key = `${kind}:${event}`;
    if (event === "stall" && kind === "ecp" && !announced.has(key)) {
      announced.add(key);
      announce(`Stall detected at replan ${run.replan}. ECP stores the stalled state in memory S.`);
    }
    if (event === "success" && !announced.has(key)) {
      announced.add(key);
      announce(`${kind === "ecp" ? "With ECP" : "Native planning"}: goal reached at replan ${run.replan}.`);
    }
    if (event === "budget" && !announced.has(key)) {
      announced.add(key);
      announce(`${kind === "ecp" ? "With ECP" : "Native planning"}: budget of ${run.p.budget} replans used without reaching the goal.`);
    }
  }

  // Advance the simulation by one control step (or a plan/commit boundary).
  function advance() {
    const list = [runs.native, runs.ecp];
    if (phase === "plan") {
      for (const run of list) if (!run.done) SP.replan(run);
      phase = "move"; moveIndex = 0; moveClock = 0;
      return;
    }
    if (phase === "move") {
      moveIndex += 1;
      const longest = Math.max(...list.map((run) => run.queue.length));
      if (moveIndex >= longest) phase = "commit";
      return;
    }
    for (const [kind, run] of [["native", runs.native], ["ecp", runs.ecp]]) {
      if (!run.done || run.queue.length) handleEvent(kind, run, SP.commit(run));
    }
    phase = "plan"; moveIndex = 0;
    if (runs.native.done && runs.ecp.done) setPlaying(false);
  }

  function stepReplan() {
    if (runs.native.done && runs.ecp.done) return;
    do advance(); while (phase !== "plan");
    render();
  }

  function tick(time) {
    frame = null;
    if (!playing) return;
    const dt = lastTime === null ? 0 : Math.min(80, time - lastTime);
    lastTime = time;
    const stepMs = 46 / speed;
    moveClock += dt;
    let guard = 0;
    while (moveClock >= stepMs && guard < 40 && playing) {
      moveClock -= stepMs; advance(); guard += 1;
      if (phase === "plan") moveClock -= stepMs * 0.6; // brief pause at each replan
    }
    render(Math.max(0, Math.min(1, moveClock / stepMs)));
    if (playing) frame = requestAnimationFrame(tick);
  }

  // ---------- drawing ----------
  function fitCanvas(canvas) {
    const rect = canvas.getBoundingClientRect();
    const scale = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(1, Math.round(rect.width * scale)), h = Math.max(1, Math.round(rect.height * scale));
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    return [w, h];
  }

  function updateHeat(arena, run) {
    const mem = arena.kind === "ecp" ? run.memory : [];
    const key = JSON.stringify([task.goal, mem.length, run.p.kappa, run.p.beta]);
    if (key === arena.heatKey) return;
    arena.heatKey = key;
    const N = 200, heat = arena.heat; heat.width = N; heat.height = N;
    const ctx = heat.getContext("2d"), img = ctx.createImageData(N, N);
    const field = new Float32Array(N * N), memField = new Float32Array(N * N);
    for (let j = 0; j < N; j += 1) {
      for (let i = 0; i < N; i += 1) {
        const x = (i + .5) / N, y = (j + .5) / N;
        const m = mem.length ? SP.memoryCost(x, y, mem, run.p) : 0;
        const g = SP.goalCost(x, y, task.goal);
        field[j * N + i] = Math.sqrt(g * g + m);   // the planner's objective, shown on a distance scale
        memField[j * N + i] = m / (m + g * g + .02);
      }
    }
    const spacing = .07;
    for (let j = 0; j < N; j += 1) {
      for (let i = 0; i < N; i += 1) {
        const k = j * N + i, c = field[k];
        // anti-aliased iso-cost lines: distance to the nearest level divided by the local gradient
        const gx = field[j * N + Math.min(N - 1, i + 1)] - field[j * N + Math.max(0, i - 1)];
        const gy = field[Math.min(N - 1, j + 1) * N + i] - field[Math.max(0, j - 1) * N + i];
        const grad = Math.max(1e-6, Math.hypot(gx, gy) / 2);
        const f = c / spacing, dl = Math.min(f - Math.floor(f), Math.ceil(f) - f) * spacing / grad;
        const line = Math.max(0, 1 - dl / .9) * (grad * N > 12 ? .35 : 1);
        const memT = memField[k];
        const g = Math.min(1, c * 1.2);
        let r = 252 - 6 * g, gg = 253 - 4 * g, b = 253 - 3 * g;
        r += (92 - r) * memT * .45; gg += (126 - gg) * memT * .45; b += (153 - b) * memT * .45;
        r -= 34 * line; gg -= 30 * line; b -= 26 * line;
        const o = 4 * k;
        img.data[o] = r; img.data[o + 1] = gg; img.data[o + 2] = b; img.data[o + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
  }

  function star(ctx, x, y, r, fill) {
    ctx.beginPath();
    for (let i = 0; i < 10; i += 1) {
      const a = -Math.PI / 2 + i * Math.PI / 5, rr = i % 2 ? r * .45 : r;
      ctx.lineTo(x + rr * Math.cos(a), y + rr * Math.sin(a));
    }
    ctx.closePath(); ctx.fillStyle = fill; ctx.fill();
  }

  function shownMoves(run) {
    if (phase === "commit") return run.queue.length;
    if (phase === "move") return Math.min(moveIndex, run.queue.length);
    return 0;
  }

  function agentPosition(run, t) {
    const k = shownMoves(run);
    if (!run.queue.length || phase === "plan") return [run.x, run.y];
    if (phase === "commit" || k >= run.queue.length) return run.queue[run.queue.length - 1];
    const from = k === 0 ? [run.x, run.y] : run.queue[k - 1];
    const to = run.queue[k];
    return [from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t];
  }

  function drawArena(arena, t) {
    const run = runs[arena.kind];
    const color = arena.kind === "ecp" ? C.ecp : C.native;
    const [W, H] = fitCanvas(arena.canvas);
    const ctx = arena.canvas.getContext("2d");
    const S = W;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, W, H);
    if (landscapeInput.checked) {
      updateHeat(arena, run);
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(arena.heat, 0, 0, W, H);
    } else {
      ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, W, H);
      ctx.strokeStyle = C.grid; ctx.lineWidth = 1;
      for (let i = 1; i < 10; i += 1) {
        ctx.beginPath(); ctx.moveTo(i * S / 10, 0); ctx.lineTo(i * S / 10, H); ctx.moveTo(0, i * S / 10); ctx.lineTo(W, i * S / 10); ctx.stroke();
      }
    }
    ctx.lineCap = "round"; ctx.lineJoin = "round";

    // memory S
    if (arena.kind === "ecp") {
      ctx.setLineDash([S * .006, S * .005]);
      for (const m of run.memory) {
        ctx.beginPath(); ctx.arc(m[0] * S, m[1] * S, Math.sqrt((1 - Math.SQRT1_2) * m[4]) * S, 0, Math.PI * 2); // penalty >= half its peak
        ctx.globalAlpha = .18 + .32 * m[2];
        ctx.fillStyle = C.memoryFill; ctx.fill();
        ctx.strokeStyle = C.memory; ctx.lineWidth = Math.max(1, S * .0022); ctx.stroke();
        ctx.globalAlpha = 1;
      }
      ctx.setLineDash([]);
    }

    // walls
    ctx.strokeStyle = C.wall; ctx.lineWidth = S * .018;
    for (const w of task.walls) { ctx.beginPath(); ctx.moveTo(w[0] * S, w[1] * S); ctx.lineTo(w[2] * S, w[3] * S); ctx.stroke(); }
    if (drag && drag.kind === "wall") {
      ctx.globalAlpha = .55; ctx.beginPath(); ctx.moveTo(drag.from[0] * S, drag.from[1] * S); ctx.lineTo(drag.to[0] * S, drag.to[1] * S); ctx.stroke(); ctx.globalAlpha = 1;
    }

    // goal
    const [gx, gy] = task.goal;
    ctx.beginPath(); ctx.arc(gx * S, gy * S, run.p.tolerance * S, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(255,255,255,.9)"; ctx.fill();
    ctx.strokeStyle = arena.kind === "ecp" && run.success ? C.ecp : "rgba(41,54,64,.35)"; ctx.lineWidth = Math.max(1, S * .003); ctx.stroke();
    star(ctx, gx * S, gy * S, S * .024, C.ink);

    // trail
    const pos = agentPosition(run, t);
    const path = run.path.concat(run.queue.slice(0, shownMoves(run)));
    // older segments fade so the last few replans stay readable
    const per = run.p.execute, recent = per * 6;
    ctx.strokeStyle = color; ctx.lineWidth = Math.max(1.2, S * .0042);
    const fadeAt = (i) => { const age = path.length - 1 - i; return age <= recent ? 1 : Math.max(.18, 1 - (age - recent) / (per * 14)); };
    for (let i = 1; i < path.length; i += 1) {
      ctx.globalAlpha = fadeAt(i);
      ctx.beginPath(); ctx.moveTo(path[i - 1][0] * S, path[i - 1][1] * S); ctx.lineTo(path[i][0] * S, path[i][1] * S); ctx.stroke();
    }
    ctx.globalAlpha = 1;
    if (path.length) { ctx.beginPath(); ctx.moveTo(path[path.length - 1][0] * S, path[path.length - 1][1] * S); ctx.lineTo(pos[0] * S, pos[1] * S); ctx.stroke(); }
    ctx.fillStyle = color;
    run.checkpoints.slice(1).forEach(([x, y], i) => {
      ctx.globalAlpha = fadeAt(Math.min(path.length - 1, (i + 1) * per));
      ctx.beginPath(); ctx.arc(x * S, y * S, S * .0055, 0, Math.PI * 2); ctx.fill();
    });
    ctx.globalAlpha = 1;

    // stall markers
    for (const s of run.stalls) {
      ctx.globalAlpha = .45 + .55 * s.w;
      if (arena.kind === "ecp") {
        ctx.beginPath(); ctx.arc(s.x * S, s.y * S, S * (.0045 + .0045 * s.w), 0, Math.PI * 2); ctx.fillStyle = "#fff"; ctx.fill();
        ctx.strokeStyle = C.ink; ctx.lineWidth = Math.max(1, S * .003); ctx.stroke();
        ctx.beginPath(); ctx.arc(s.x * S, s.y * S, S * .003, 0, Math.PI * 2); ctx.fillStyle = C.ecp; ctx.fill();
      } else {
        const r = S * .008; ctx.strokeStyle = C.native; ctx.lineWidth = Math.max(1, S * .003);
        ctx.beginPath(); ctx.moveTo(s.x * S - r, s.y * S - r); ctx.lineTo(s.x * S + r, s.y * S + r); ctx.moveTo(s.x * S + r, s.y * S - r); ctx.lineTo(s.x * S - r, s.y * S + r); ctx.stroke();
      }
      ctx.globalAlpha = 1;
    }

    // planned path
    if (planInput.checked && run.predicted && !run.done) {
      ctx.setLineDash([S * .008, S * .007]); ctx.strokeStyle = color; ctx.globalAlpha = .55; ctx.lineWidth = Math.max(1, S * .003);
      ctx.beginPath(); ctx.moveTo(run.x * S, run.y * S);
      for (let k = 0; k < run.predicted.length; k += 2) ctx.lineTo(run.predicted[k] * S, run.predicted[k + 1] * S);
      ctx.stroke(); ctx.setLineDash([]); ctx.globalAlpha = 1;
    }

    // start + agent
    const [sx, sy] = task.start;
    ctx.beginPath(); ctx.arc(sx * S, sy * S, S * .014, 0, Math.PI * 2); ctx.fillStyle = "#fff"; ctx.fill();
    ctx.strokeStyle = C.ink; ctx.lineWidth = Math.max(1.2, S * .004); ctx.stroke();
    ctx.beginPath(); ctx.arc(pos[0] * S, pos[1] * S, S * .016, 0, Math.PI * 2); ctx.fillStyle = color; ctx.fill();
    ctx.strokeStyle = "#fff"; ctx.lineWidth = Math.max(1.2, S * .004); ctx.stroke();

    // status
    const d = SP.goalCost(run.x, run.y, task.goal);
    const recentStall = run.stalls.length && run.stalls[run.stalls.length - 1].replan === run.replan;
    let badge = "Planning", tone = "idle";
    if (run.success) { badge = `Goal reached · replan ${run.replan}`; tone = "ok"; }
    else if (run.done) { badge = "Budget used · stalled"; tone = "fail"; }
    else if (recentStall) { badge = arena.kind === "ecp" ? "Stall detected → memory S" : "Stalled · replanning the same"; tone = arena.kind === "ecp" ? "ecp" : "warn"; }
    else if (arena.kind === "ecp" && run.memory.length) { badge = "Escaping"; tone = "ecp"; }
    else if (run.replan > 0) { badge = "Moving"; }
    arena.badge.textContent = badge; arena.badge.dataset.tone = tone;
    const ratio = run.ratio === null ? "–" : run.ratio.toFixed(2);
    arena.status.textContent = `replan ${run.replan}/${run.p.budget} · d = ${d.toFixed(2)} · r = ${ratio}${arena.kind === "ecp" ? ` · |S| = ${run.memory.length}` : ""}`;
  }

  function drawChart() {
    const [W, H] = fitCanvas(chart);
    const ctx = chart.getContext("2d");
    const dpr = W / chart.getBoundingClientRect().width || 1;
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, W, H);
    const pad = { l: 34 * dpr, r: 10 * dpr, t: 10 * dpr, b: 22 * dpr };
    const budget = runs.native.p.budget;
    const maxD = Math.max(.2, ...runs.native.distances, ...runs.ecp.distances) * 1.08;
    const X = (i) => pad.l + (W - pad.l - pad.r) * i / budget;
    const Y = (d) => pad.t + (H - pad.t - pad.b) * (1 - d / maxD);
    ctx.font = `${11 * dpr}px Inter, sans-serif`; ctx.fillStyle = "#5a6970"; ctx.strokeStyle = "rgba(41,54,64,.12)"; ctx.lineWidth = 1;
    for (const v of [0, .25, .5, .75, 1]) {
      const d = v * maxD; if (d > maxD) continue;
      ctx.beginPath(); ctx.moveTo(pad.l, Y(d)); ctx.lineTo(W - pad.r, Y(d)); ctx.stroke();
      ctx.textAlign = "right"; ctx.textBaseline = "middle"; ctx.fillText(d.toFixed(1), pad.l - 6 * dpr, Y(d));
    }
    ctx.textAlign = "center"; ctx.textBaseline = "top";
    for (let i = 0; i <= budget; i += 20) ctx.fillText(String(i), X(i), H - pad.b + 5 * dpr);
        // tolerance band
    ctx.fillStyle = "rgba(8,125,131,.08)"; ctx.fillRect(pad.l, Y(runs.ecp.p.tolerance), W - pad.l - pad.r, Y(0) - Y(runs.ecp.p.tolerance));
    for (const [kind, color] of [["native", C.native], ["ecp", C.ecp]]) {
      const run = runs[kind];
      ctx.strokeStyle = color; ctx.lineWidth = 2 * dpr; ctx.lineJoin = "round";
      ctx.beginPath(); run.distances.forEach((d, i) => (i ? ctx.lineTo(X(i), Y(d)) : ctx.moveTo(X(i), Y(d)))); ctx.stroke();
      for (const s of run.stalls) {
        const d = run.distances[s.replan];
        ctx.beginPath(); ctx.arc(X(s.replan), Y(d), 3.2 * dpr, 0, Math.PI * 2);
        if (kind === "ecp") { ctx.fillStyle = "#fff"; ctx.fill(); ctx.strokeStyle = C.ink; ctx.lineWidth = 1.2 * dpr; ctx.stroke(); }
        else { ctx.fillStyle = color; ctx.globalAlpha = .45; ctx.fill(); ctx.globalAlpha = 1; }
      }
      if (run.success) {
        const i = run.replan, d = run.distances[i];
        ctx.fillStyle = color; ctx.beginPath(); ctx.moveTo(X(i), Y(d) - 5 * dpr); ctx.lineTo(X(i) + 5 * dpr, Y(d)); ctx.lineTo(X(i), Y(d) + 5 * dpr); ctx.lineTo(X(i) - 5 * dpr, Y(d)); ctx.fill();
      }
    }
  }

  function render(t = 0) {
    for (const arena of arenas) drawArena(arena, t);
    drawChart();
  }

  // ---------- editing ----------
  function toWorld(event, canvas) {
    const rect = canvas.getBoundingClientRect();
    return [Math.min(.98, Math.max(.02, (event.clientX - rect.left) / rect.width)), Math.min(.98, Math.max(.02, (event.clientY - rect.top) / rect.height))];
  }

  function markCustom() {
    scenario = "custom";
    for (const b of scenarioButtons) b.setAttribute("aria-pressed", String(b.dataset.pgScenario === "custom"));
  }

  for (const arena of arenas) {
    const canvas = arena.canvas;
    canvas.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      const p = toWorld(event, canvas);
      const near = (q) => Math.hypot(p[0] - q[0], p[1] - q[1]) < .045;
      if (near(task.goal)) drag = { kind: "goal" };
      else if (near(task.start)) drag = { kind: "start" };
      else drag = { kind: "wall", from: p, to: p };
      canvas.setPointerCapture(event.pointerId);
      setPlaying(false);
      event.preventDefault();
    });
    canvas.addEventListener("pointermove", (event) => {
      const p = toWorld(event, canvas);
      if (!drag) {
        const near = (q) => Math.hypot(p[0] - q[0], p[1] - q[1]) < .045;
        canvas.style.cursor = near(task.goal) || near(task.start) ? "grab" : "crosshair";
        return;
      }
      if (drag.kind === "goal" || drag.kind === "start") {
        if (!SP.insideWall(p[0], p[1], task.walls, SP.DEFAULTS.radius)) task[drag.kind] = p;
        reset(); markCustom();
      } else { drag.to = p; render(); }
    });
    const finish = () => {
      if (!drag) return;
      if (drag.kind === "wall" && Math.hypot(drag.to[0] - drag.from[0], drag.to[1] - drag.from[1]) > .04) {
        task.walls.push([drag.from[0], drag.from[1], drag.to[0], drag.to[1]]);
        markCustom();
      }
      drag = null; reset();
    };
    canvas.addEventListener("pointerup", finish);
    canvas.addEventListener("pointercancel", finish);
    canvas.addEventListener("dblclick", (event) => {
      const p = toWorld(event, canvas);
      const i = task.walls.findIndex((w) => SP.segDist(p[0], p[1], w)[0] < .025);
      if (i !== -1) { task.walls.splice(i, 1); markCustom(); reset(); }
    });
  }

  // ---------- controls ----------
  for (const button of scenarioButtons) {
    button.addEventListener("click", () => {
      const key = button.dataset.pgScenario;
      if (key === "custom") { task.walls = []; markCustom(); reset(); return; }
      scenario = key; task = SP.cloneTask(SP.SCENARIOS[key]);
      for (const b of scenarioButtons) b.setAttribute("aria-pressed", String(b === button));
      batchOut.hidden = true;
      reset(); setPlaying(true);
    });
  }
  playButton.addEventListener("click", () => {
    if (runs.native.done && runs.ecp.done) { reset(); setPlaying(true); return; }
    setPlaying(!playing);
  });
  stepButton.addEventListener("click", () => { setPlaying(false); stepReplan(); });
  resetButton.addEventListener("click", () => { seed += 1; reset(); });
  for (const input of [gammaInput, kappaInput]) input.addEventListener("input", () => { syncOutputs(); reset(); });
  for (const input of [landscapeInput, planInput]) input.addEventListener("change", () => render());

  batchButton.addEventListener("click", () => {
    const N = 30, rand = SP.mulberry32(1000 + seed), p = params();
    let i = 0, native = 0, ecp = 0, rescue = 0, harm = 0;
    batchButton.disabled = true; batchOut.hidden = false;
    const fill = (sel, v) => { root.querySelector(sel).style.setProperty("--v", v); };
    function chunk() {
      const until = Math.min(N, i + 3);
      for (; i < until; i += 1) {
        const t = SP.randomTask(task, rand);
        const a = SP.runToEnd(t, { seed: 500 + i, ecp: false, params: p });
        const b = SP.runToEnd(t, { seed: 500 + i, ecp: true, params: p });
        native += a.success; ecp += b.success; rescue += !a.success && b.success; harm += a.success && !b.success;
      }
      batchOut.querySelector("[data-pg-n]").textContent = `${native}/${i}`;
      batchOut.querySelector("[data-pg-e]").textContent = `${ecp}/${i}`;
      batchOut.querySelector("[data-pg-rh]").textContent = `${rescue} rescued · ${harm} broken`;
      fill("[data-pg-bar-n]", native / N); fill("[data-pg-bar-e]", ecp / N);
      if (i < N) setTimeout(chunk, 0);
      else {
        batchButton.disabled = false;
        announce(`${N} random tasks: native ${native}, with ECP ${ecp}. ECP rescued ${rescue} and broke ${harm}.`);
      }
    }
    chunk();
  });

  if ("ResizeObserver" in window) new ResizeObserver(() => render()).observe(root);
  else window.addEventListener("resize", () => render());

  syncOutputs();
  reset();
  root.hidden = false;
  root.closest("section")?.querySelector("[data-pg-fallback]")?.remove();

  if ("IntersectionObserver" in window) {
    let pausedByScroll = false;
    new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          if ((!autoplayed && !reduceMotion.matches) || pausedByScroll) { autoplayed = true; pausedByScroll = false; setPlaying(true); }
        } else if (playing) { pausedByScroll = true; setPlaying(false); }
      }
    }, { threshold: .35 }).observe(root.querySelector(".pg-stage"));
    for (const control of root.querySelectorAll("button, input, select")) control.addEventListener("click", () => { pausedByScroll = false; });
  }
})();
