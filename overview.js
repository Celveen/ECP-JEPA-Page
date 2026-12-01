(() => {
  const figure = document.getElementById("paper-overview");
  if (!figure) return;

  const stage = figure.querySelector(".paper-teaser-stage");
  const canvas = stage.querySelector("canvas");
  const context = canvas.getContext("2d");
  if (!context || !window.IntersectionObserver || !window.ResizeObserver) return;

  const { width, height, colors, paths, markers, labels } = paperFigureGeometry();
  const approachEnd = 1550;
  const detectedAt = 3550;
  const detourAt = 4250;
  const goalAt = 8000;
  const fadeAt = 9950;
  const duration = 10500;

  const traces = Object.fromEntries(Object.entries(paths).map(([name, path]) => {
    const timeAxis = name.endsWith("Distance") || name.endsWith("Reference");
    let length = 0;
    const points = path.points.map(([x, y], index, coordinates) => {
      if (index) {
        const [lastX, lastY] = coordinates[index - 1];
        length += timeAxis ? x - lastX : Math.hypot(x - lastX, y - lastY);
      }
      return { x, y, length };
    });
    return [name, { points, length, width: path.width, dash: path.dash ?? [] }];
  }));

  const firstInsetX = traces.ecpDistance.points[0].x;
  const insetTrigger = (markers.insetDetection[0] - firstInsetX) / traces.ecpDistance.length;

  function ramp(time, start, end) {
    return Math.max(0, Math.min(1, (time - start) / (end - start)));
  }

  function drawTrace(trace, progress, color) {
    const { points, length, width: lineWidth } = trace;
    const target = progress * length;
    let { x, y } = points[0];
    if (target <= 0) return [x, y];

    context.beginPath();
    context.moveTo(x, y);
    for (let index = 1; index < points.length; index += 1) {
      const next = points[index];
      if (next.length >= target) {
        const start = points[index - 1];
        const fraction = next.length === start.length ? 1 : (target - start.length) / (next.length - start.length);
        x = start.x + (next.x - start.x) * fraction;
        y = start.y + (next.y - start.y) * fraction;
        context.lineTo(x, y);
        break;
      }
      ({ x, y } = next);
      context.lineTo(x, y);
    }
    context.strokeStyle = color;
    context.lineWidth = lineWidth;
    context.setLineDash(trace.dash);
    context.stroke();
    context.setLineDash([]);
    return [x, y];
  }

  function circle([x, y], radius, fill, stroke, lineWidth = .75) {
    context.beginPath();
    context.arc(x, y, radius, 0, Math.PI * 2);
    if (fill) {
      context.fillStyle = fill;
      context.fill();
    }
    if (stroke) {
      context.strokeStyle = stroke;
      context.lineWidth = lineWidth;
      context.stroke();
    }
  }

  function drawLabel(label, color, italic = false) {
    context.fillStyle = color;
    context.font = `${italic ? "italic" : "600"} ${label.size}px ${italic ? "Georgia, serif" : "sans-serif"}`;
    context.fillText(label.text, ...label.position);
  }

  function region(marker, opacity, label, stroke, fill) {
    if (opacity <= 0) return;
    context.save();
    context.globalAlpha *= opacity;
    context.setLineDash(marker.dash ?? []);
    circle(marker.center, marker.radius, fill, stroke, marker.width);
    drawLabel(label, stroke, true);
    context.restore();
  }

  function dots(points, progress, color) {
    points.slice(0, Math.floor(points.length * progress)).forEach((point) => {
      circle(point, markers.stallDotRadius, color);
    });
  }

  function render(time) {
    context.clearRect(0, 0, width, height);
    context.save();
    context.globalAlpha = 1 - ramp(time, fadeAt, duration);
    context.lineCap = "round";
    context.lineJoin = "round";

    const approach = ramp(time, 0, approachEnd);
    const nativeStall = ramp(time, approachEnd, goalAt);
    const ecpStall = ramp(time, approachEnd, detectedAt);
    const detour = ramp(time, detourAt, goalAt);
    const detect = ramp(time, detectedAt, detourAt);
    const memory = ramp(time, detectedAt + 160, detourAt + 240);
    const reweight = ramp(time, detourAt + 420, detourAt + 1200);
    const ecpClock = time < detectedAt
      ? insetTrigger * ramp(time, 0, detectedAt)
      : insetTrigger + (1 - insetTrigger) * detour;

    region(markers.memory, memory, labels.memory, colors.memory, `${colors.memoryFill}a0`);
    region(markers.reweight, reweight, labels.reweight, colors.reweight);
    drawTrace(traces.nativeDistance, ramp(time, 0, goalAt), colors.native);
    drawTrace(traces.ecpReference, ramp(time, 0, goalAt), colors.distanceReference);
    drawTrace(traces.ecpDistance, ecpClock, colors.ecp);

    const nativeApproachEnd = drawTrace(traces.nativeApproach, approach, colors.native);
    const nativeStallEnd = drawTrace(traces.nativeStall, nativeStall, colors.native);
    dots(markers.nativeStallDots, nativeStall, colors.native);
    if (nativeStall > .23) drawLabel(labels.stall, colors.native);
    const ecpApproachEnd = drawTrace(traces.ecpApproach, approach, colors.ecp);
    const ecpStallEnd = drawTrace(traces.ecpStall, ecpStall, colors.ecp);
    dots(markers.ecpStallDots, ecpStall, colors.ecp);

    if (detect > 0) {
      context.save();
      context.globalAlpha *= detect;
      circle(markers.detection, markers.detectionRadius, "#fff", colors.ink, markers.detectionStrokeWidth);
      circle(markers.detection, markers.detectionInnerRadius, colors.ecp);
      circle(markers.insetDetection, markers.insetDetectionRadius, colors.ecp, "#fff", .55);
      context.restore();
    }

    const ecpDetourEnd = drawTrace(traces.ecpEscape, detour, colors.ecp);
    const nativePosition = nativeStall > 0 ? nativeStallEnd : nativeApproachEnd;
    const ecpPosition = detour > 0 ? ecpDetourEnd : ecpStall > 0 ? ecpStallEnd : ecpApproachEnd;
    circle(nativePosition, markerRadius, colors.native, "#fff");
    if (detour === 1) {
      context.beginPath();
      markers.ecpArrowHead.forEach(([x, y], index) => index ? context.lineTo(x, y) : context.moveTo(x, y));
      context.closePath();
      context.fillStyle = colors.ecp;
      context.fill();
    } else if (detour > 0 || detect === 0) {
      circle(ecpPosition, markerRadius, colors.ecp, "#fff");
    }
    context.restore();
  }

  const backdrop = new Image();
  backdrop.alt = "";
  backdrop.className = "paper-teaser-layer";
  backdrop.hidden = true;
  backdrop.src = stage.dataset.motionBackground;

  const motionPreference = window.matchMedia("(prefers-reduced-motion: reduce)");
  let inView = false;
  let frame = null;
  let lastTime;
  let elapsed = 0;
  let markerRadius;

  function resize() {
    if (canvas.hidden || !stage.clientWidth || !stage.clientHeight) return;
    const scale = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(stage.clientWidth * scale);
    canvas.height = Math.round(stage.clientHeight * scale);
    markerRadius = Math.max(1.85, 2.1 * width / stage.clientWidth);
    context.setTransform(canvas.width / width, 0, 0, canvas.height / height, 0, 0);
    render(elapsed);
  }

  function tick(time) {
    if (lastTime !== undefined) elapsed = (elapsed + time - lastTime) % duration;
    lastTime = time;
    render(elapsed);
    frame = window.requestAnimationFrame(tick);
  }

  function updatePlayback() {
    if (motionPreference.matches || !inView || document.hidden) {
      if (frame !== null) window.cancelAnimationFrame(frame);
      frame = null;
      lastTime = undefined;
      return;
    }

    if (canvas.hidden) {
      backdrop.hidden = false;
      canvas.hidden = false;
      resize();
    }
    if (frame === null) frame = window.requestAnimationFrame(tick);
  }

  backdrop.decode().then(() => {
    canvas.before(backdrop);
    const visibility = new IntersectionObserver(([entry]) => {
      inView = entry.intersectionRatio >= .45;
      updatePlayback();
    }, { threshold: .45 });
    visibility.observe(stage);
    new ResizeObserver(resize).observe(stage);
    document.addEventListener("visibilitychange", updatePlayback);
    motionPreference.addEventListener("change", () => {
      if (motionPreference.matches) {
        backdrop.hidden = true;
        canvas.hidden = true;
      }
      updatePlayback();
    });
    updatePlayback();
  }).catch(() => {
    // The complete paper figure remains visible if its animation cannot load.
  });

  // Original Figure 1 vectors sampled in PDF points, measured from the top left.
  function paperFigureGeometry() {
    return {
      width: 454.041,
      height: 234.107,
      colors: {
        native: "#b95b38",
        ecp: "#087d83",
        memory: "#5c7e99",
        memoryFill: "#e0e6ea",
        reweight: "#9b735a",
        ink: "#293640",
        distanceReference: "#d9a592"
      },
      paths: {
        nativeApproach: {
          width: 0.99628,
          points: [
            [134.046, 161.539], [134.629, 160.846], [135.211, 160.149], [135.79, 159.448],
            [136.366, 158.743], [136.94, 158.035], [137.511, 157.325], [138.08, 156.611],
            [138.645, 155.896], [139.208, 155.178], [139.768, 154.459], [140.325, 153.738],
            [140.879, 153.017], [141.43, 152.294], [141.977, 151.571], [142.521, 150.848],
            [143.062, 150.125], [143.599, 149.402], [144.133, 148.681], [144.663, 147.96],
            [145.189, 147.24], [145.712, 146.523], [146.23, 145.807], [146.745, 145.093],
            [147.255, 144.382], [147.762, 143.674], [148.264, 142.969], [148.762, 142.268],
            [149.255, 141.57], [149.744, 140.877], [150.229, 140.188], [150.709, 139.503],
            [151.184, 138.824], [151.654, 138.15], [152.12, 137.481], [152.581, 136.819],
            [153.036, 136.163], [153.487, 135.513], [153.932, 134.87], [154.372, 134.234],
            [154.807, 133.606], [155.236, 132.985], [155.66, 132.373], [156.079, 131.768],
            [156.491, 131.173], [156.898, 130.586], [157.299, 130.009], [157.695, 129.441],
            [158.084, 128.883]
          ]
        },
        nativeStall: {
          width: 0.79701,
          points: [
            [158.084, 128.883], [157.489, 112.783], [152.216, 124.433], [162.222, 116.383],
            [156.95, 128.033], [166.985, 119.983], [161.712, 131.633], [171.719, 123.555],
            [166.446, 135.205], [176.452, 127.155], [171.549, 135.517]
          ]
        },
        nativeDistance: {
          width: 0.79701,
          points: [
            [124.691, 57.79], [124.863, 58.006], [125.267, 58.513], [125.738, 59.098],
            [126.109, 59.547], [126.43, 59.914], [126.818, 60.344], [127.205, 60.766],
            [127.526, 61.107], [127.847, 61.434], [128.235, 61.82], [128.622, 62.196],
            [128.943, 62.495], [129.264, 62.775], [129.652, 63.098], [130.04, 63.41],
            [130.361, 63.658], [130.682, 63.885], [131.069, 64.145], [131.457, 64.395],
            [131.778, 64.593], [132.099, 64.775], [132.487, 64.983], [132.875, 65.18],
            [133.196, 65.33], [133.517, 65.457], [133.904, 65.596], [134.292, 65.722],
            [134.613, 65.812], [134.932, 65.895], [135.316, 65.986], [135.703, 66.039],
            [136.03, 66.01], [136.371, 65.761], [136.79, 65.338], [137.212, 64.975],
            [137.561, 64.905], [137.83, 65.272], [138.155, 65.969], [138.498, 66.758],
            [138.822, 67.399], [139.091, 67.654], [139.361, 67.33], [139.685, 66.582],
            [140.028, 65.699], [140.353, 64.969], [140.622, 64.678], [140.892, 65.031],
            [141.216, 65.839], [141.559, 66.803], [141.884, 67.621], [142.153, 67.995],
            [142.422, 67.75], [142.747, 67.095], [143.09, 66.299], [143.414, 65.63],
            [143.684, 65.358], [143.953, 65.674], [144.278, 66.401], [144.621, 67.255],
            [144.945, 67.956], [145.215, 68.221], [145.484, 67.842], [145.808, 67.001],
            [146.151, 66.001], [146.476, 65.144], [146.745, 64.735], [147.015, 64.93],
            [147.339, 65.518], [147.682, 66.243], [148.007, 66.851], [148.276, 67.088],
            [148.545, 66.769], [148.87, 66.06], [149.213, 65.23], [149.537, 64.547],
            [149.807, 64.281], [150.076, 64.63], [150.401, 65.419], [150.744, 66.357],
            [151.068, 67.152], [151.338, 67.513], [151.607, 67.264], [151.931, 66.606],
            [152.274, 65.812], [152.599, 65.153], [152.868, 64.905], [153.138, 65.263],
            [153.462, 66.052], [153.805, 66.986], [154.13, 67.776], [154.399, 68.136],
            [154.668, 67.898], [154.993, 67.261], [155.336, 66.485], [155.66, 65.83],
            [155.93, 65.557], [156.199, 65.842], [156.524, 66.511], [156.867, 67.302],
            [157.191, 67.951], [157.461, 68.193], [157.73, 67.825], [158.054, 67.016],
            [158.397, 66.062], [158.722, 65.259], [158.991, 64.905], [159.261, 65.179],
            [159.585, 65.88], [159.928, 66.731], [160.253, 67.453], [160.522, 67.768],
            [160.791, 67.514], [161.116, 66.879], [161.459, 66.11], [161.783, 65.455],
            [162.052, 65.16], [162.453, 65.478], [162.961, 66.231], [163.398, 66.994],
            [163.583, 67.342]
          ]
        },
        ecpApproach: {
          width: 0.99628,
          points: [
            [246.016, 161.539], [246.6, 160.846], [247.181, 160.149], [247.76, 159.448],
            [248.336, 158.743], [248.91, 158.035], [249.481, 157.325], [250.05, 156.611],
            [250.616, 155.896], [251.178, 155.178], [251.738, 154.459], [252.295, 153.738],
            [252.849, 153.017], [253.4, 152.294], [253.948, 151.571], [254.492, 150.848],
            [255.032, 150.125], [255.57, 149.402], [256.103, 148.681], [256.633, 147.96],
            [257.159, 147.24], [257.682, 146.523], [258.2, 145.807], [258.715, 145.093],
            [259.226, 144.382], [259.732, 143.674], [260.234, 142.969], [260.732, 142.268],
            [261.225, 141.57], [261.715, 140.877], [262.199, 140.188], [262.679, 139.503],
            [263.154, 138.824], [263.625, 138.15], [264.09, 137.481], [264.551, 136.819],
            [265.007, 136.163], [265.457, 135.513], [265.902, 134.87], [266.343, 134.234],
            [266.777, 133.606], [267.207, 132.985], [267.631, 132.373], [268.049, 131.768],
            [268.462, 131.173], [268.869, 130.586], [269.27, 130.009], [269.665, 129.441],
            [270.054, 128.883]
          ]
        },
        ecpStall: {
          width: 0.79701,
          points: [
            [270.054, 128.883], [269.459, 112.783], [264.186, 124.433], [274.193, 116.383],
            [269.487, 127.75], [279.409, 120.323], [275.61, 130.953]
          ]
        },
        ecpEscape: {
          width: 1.24535,
          points: [
            [275.61, 130.953], [276.395, 131.567], [277.148, 132.191], [277.872, 132.823],
            [278.567, 133.461], [279.235, 134.105], [279.878, 134.753], [280.497, 135.403],
            [281.093, 136.054], [281.668, 136.704], [282.224, 137.352], [282.763, 137.996],
            [283.284, 138.635], [283.791, 139.268], [284.285, 139.892], [284.767, 140.507],
            [285.238, 141.111], [285.7, 141.702], [286.156, 142.279], [286.605, 142.841],
            [287.05, 143.385], [287.493, 143.911], [287.934, 144.418], [288.375, 144.902],
            [288.818, 145.364], [289.264, 145.801], [289.715, 146.212], [290.173, 146.596],
            [290.638, 146.951], [291.112, 147.276], [291.597, 147.568], [292.095, 147.828],
            [292.606, 148.052], [293.133, 148.241], [293.676, 148.391], [294.238, 148.502],
            [294.819, 148.572], [295.422, 148.6], [296.048, 148.585], [296.723, 148.551],
            [297.387, 148.5], [298.038, 148.434], [298.678, 148.352], [299.307, 148.254],
            [299.924, 148.141], [300.529, 148.012], [301.123, 147.868], [301.706, 147.709],
            [302.278, 147.535], [302.838, 147.346], [303.388, 147.142], [303.926, 146.924],
            [304.454, 146.692], [304.971, 146.445], [305.477, 146.184], [305.972, 145.91],
            [306.457, 145.621], [306.931, 145.319], [307.395, 145.003], [307.849, 144.674],
            [308.292, 144.332], [308.725, 143.977], [309.148, 143.608], [309.561, 143.228],
            [309.964, 142.834], [310.357, 142.428], [310.74, 142.01], [311.113, 141.579],
            [311.477, 141.136], [311.831, 140.682], [312.176, 140.216], [312.511, 139.738],
            [312.837, 139.249], [313.154, 138.748], [313.461, 138.237], [313.759, 137.714],
            [314.048, 137.18], [314.328, 136.636], [314.6, 136.081], [314.862, 135.516],
            [315.116, 134.941], [315.361, 134.355], [315.597, 133.759], [315.825, 133.154],
            [316.044, 132.539], [316.255, 131.914], [316.458, 131.28], [316.653, 130.637],
            [316.839, 129.985], [317.017, 129.323], [317.188, 128.653], [317.35, 127.975],
            [317.504, 127.287], [317.651, 126.592], [317.79, 125.888], [317.922, 125.176],
            [318.046, 124.456], [318.162, 123.729], [318.272, 122.993], [318.373, 122.251],
            [318.468, 121.501], [318.555, 120.744], [318.636, 119.979], [318.709, 119.208],
            [318.776, 118.43], [318.835, 117.646], [318.888, 116.855], [318.934, 116.058],
            [318.974, 115.254], [319.007, 114.445], [319.033, 113.63], [319.053, 112.809],
            [319.067, 111.982], [319.075, 111.15], [319.076, 110.313], [319.072, 109.471],
            [319.061, 108.623], [319.044, 107.771], [319.022, 106.914], [318.994, 106.053],
            [318.96, 105.187], [318.92, 104.317], [318.875, 103.443], [318.825, 102.565],
            [318.769, 101.683], [318.707, 100.797], [318.641, 99.908], [318.569, 99.016],
            [318.492, 98.12], [318.411, 97.221], [318.324, 96.32], [318.232, 95.415],
            [318.136, 94.508], [318.035, 93.599], [317.929, 92.687], [317.819, 91.773],
            [317.704, 90.856], [317.585, 89.938], [317.461, 89.019], [317.334, 88.097],
            [317.202, 87.174], [317.066, 86.25], [316.926, 85.325], [316.782, 84.398],
            [316.634, 83.471], [316.482, 82.543], [316.327, 81.615]
          ]
        },
        ecpDistance: {
          width: 0.79701,
          points: [
            [236.662, 57.79], [236.833, 58.006], [237.238, 58.513], [237.708, 59.098],
            [238.079, 59.547], [238.4, 59.914], [238.788, 60.344], [239.176, 60.766],
            [239.497, 61.107], [239.817, 61.434], [240.205, 61.82], [240.593, 62.196],
            [240.914, 62.495], [241.235, 62.775], [241.622, 63.098], [242.01, 63.41],
            [242.331, 63.658], [242.652, 63.885], [243.04, 64.145], [243.427, 64.395],
            [243.748, 64.593], [244.069, 64.775], [244.457, 64.983], [244.845, 65.18],
            [245.166, 65.33], [245.487, 65.457], [245.875, 65.596], [246.262, 65.722],
            [246.583, 65.812], [246.902, 65.895], [247.286, 65.986], [247.673, 66.039],
            [248.0, 66.01], [248.341, 65.761], [248.76, 65.338], [249.182, 64.975],
            [249.531, 64.905], [249.8, 65.272], [250.125, 65.969], [250.468, 66.758],
            [250.792, 67.399], [251.062, 67.654], [251.331, 67.33], [251.656, 66.582],
            [251.999, 65.699], [252.323, 64.969], [252.593, 64.678], [252.862, 65.031],
            [253.186, 65.839], [253.529, 66.803], [253.854, 67.621], [254.123, 67.995],
            [254.481, 67.68], [254.919, 66.872], [255.342, 65.966], [255.654, 65.358],
            [255.887, 65.071], [256.123, 64.847], [256.344, 64.666], [256.533, 64.508],
            [256.737, 64.324], [256.986, 64.105], [257.236, 63.889], [257.44, 63.714],
            [257.64, 63.548], [257.881, 63.352], [258.12, 63.16], [258.319, 63.005],
            [258.518, 62.857], [258.758, 62.683], [258.998, 62.514], [259.197, 62.382],
            [259.396, 62.262], [259.635, 62.125], [259.876, 61.996], [260.076, 61.9],
            [260.281, 61.823], [260.53, 61.742], [260.779, 61.67], [260.983, 61.616],
            [261.184, 61.573], [261.424, 61.53], [261.664, 61.494], [261.862, 61.475],
            [262.061, 61.474], [262.301, 61.485], [262.542, 61.505], [262.741, 61.532],
            [262.939, 61.575], [263.179, 61.641], [263.419, 61.715], [263.62, 61.786],
            [263.824, 61.876], [264.073, 61.997], [264.322, 62.127], [264.527, 62.24],
            [264.727, 62.365], [264.967, 62.523], [265.207, 62.689], [265.406, 62.835],
            [265.605, 62.997], [265.845, 63.204], [266.085, 63.417], [266.284, 63.601],
            [266.483, 63.798], [266.724, 64.045], [266.964, 64.297], [267.163, 64.508],
            [267.361, 64.722], [267.601, 64.983], [267.841, 65.248], [268.041, 65.472],
            [268.246, 65.705], [268.495, 65.992], [268.744, 66.282], [268.949, 66.521],
            [269.149, 66.758], [269.39, 67.045], [269.629, 67.332], [269.827, 67.57],
            [270.026, 67.808], [270.267, 68.097], [270.507, 68.384], [270.706, 68.618],
            [270.905, 68.848], [271.144, 69.121], [271.384, 69.391], [271.585, 69.61],
            [271.789, 69.822], [272.039, 70.073], [272.288, 70.32], [272.492, 70.518],
            [272.693, 70.706], [272.933, 70.928], [273.172, 71.143], [273.371, 71.311],
            [273.57, 71.464], [273.81, 71.638], [274.051, 71.804], [274.25, 71.935],
            [274.448, 72.054], [274.688, 72.19], [274.928, 72.319], [275.128, 72.417],
            [275.333, 72.5], [275.582, 72.591], [275.831, 72.673], [276.036, 72.728],
            [276.267, 72.763], [276.558, 72.79], [276.808, 72.807], [276.914, 72.814]
          ]
        },
        ecpReference: {
          width: 0.59776,
          points: [
            [236.662, 57.79], [236.833, 58.006], [237.238, 58.513], [237.708, 59.098],
            [238.079, 59.547], [238.4, 59.914], [238.788, 60.344], [239.176, 60.766],
            [239.497, 61.107], [239.817, 61.434], [240.205, 61.82], [240.593, 62.196],
            [240.914, 62.495], [241.235, 62.775], [241.622, 63.098], [242.01, 63.41],
            [242.331, 63.658], [242.652, 63.885], [243.04, 64.145], [243.427, 64.395],
            [243.748, 64.593], [244.069, 64.775], [244.457, 64.983], [244.845, 65.18],
            [245.166, 65.33], [245.487, 65.457], [245.875, 65.596], [246.262, 65.722],
            [246.583, 65.812], [246.902, 65.895], [247.286, 65.986], [247.673, 66.039],
            [248.0, 66.01], [248.341, 65.761], [248.76, 65.338], [249.182, 64.975],
            [249.531, 64.905], [249.8, 65.272], [250.125, 65.969], [250.468, 66.758],
            [250.792, 67.399], [251.062, 67.654], [251.331, 67.33], [251.656, 66.582],
            [251.999, 65.699], [252.323, 64.969], [252.593, 64.678], [252.862, 65.031],
            [253.186, 65.839], [253.529, 66.803], [253.854, 67.621], [254.123, 67.995],
            [254.393, 67.75], [254.717, 67.095], [255.06, 66.299], [255.385, 65.63],
            [255.654, 65.358], [255.923, 65.674], [256.248, 66.401], [256.591, 67.255],
            [256.915, 67.956], [257.185, 68.221], [257.454, 67.842], [257.779, 67.001],
            [258.122, 66.001], [258.446, 65.144], [258.716, 64.735], [258.985, 64.93],
            [259.309, 65.518], [259.652, 66.243], [259.977, 66.851], [260.246, 67.088],
            [260.516, 66.769], [260.84, 66.06], [261.183, 65.23], [261.508, 64.547],
            [261.777, 64.281], [262.046, 64.63], [262.371, 65.419], [262.714, 66.357],
            [263.038, 67.152], [263.308, 67.513], [263.577, 67.264], [263.902, 66.606],
            [264.245, 65.812], [264.569, 65.153], [264.839, 64.905], [265.108, 65.263],
            [265.432, 66.052], [265.775, 66.986], [266.1, 67.776], [266.369, 68.136],
            [266.639, 67.898], [266.963, 67.261], [267.306, 66.485], [267.631, 65.83],
            [267.9, 65.557], [268.169, 65.842], [268.494, 66.511], [268.837, 67.302],
            [269.161, 67.951], [269.431, 68.193], [269.7, 67.825], [270.025, 67.016],
            [270.368, 66.062], [270.692, 65.259], [270.962, 64.905], [271.231, 65.179],
            [271.555, 65.88], [271.898, 66.731], [272.223, 67.453], [272.492, 67.768],
            [272.762, 67.514], [273.086, 66.879], [273.429, 66.11], [273.753, 65.455],
            [274.023, 65.16], [274.423, 65.478], [274.931, 66.231], [275.368, 66.994],
            [275.553, 67.342]
          ],
          dash: [1.39478, 1.0959]
        }
      },
      markers: {
        nativeStallDots: [
          [157.489, 112.783], [152.216, 124.433], [162.222, 116.383], [156.95, 128.033],
          [166.985, 119.983], [161.712, 131.633], [171.719, 123.555], [166.446, 135.205],
          [176.452, 127.155], [171.549, 135.517]
        ],
        ecpStallDots: [
          [269.459, 112.783], [264.186, 124.433], [274.193, 116.383], [269.487, 127.75],
          [279.409, 120.323]
        ],
        stallDotRadius: 1.2755,
        detection: [275.61, 130.953],
        detectionRadius: 2.4097,
        detectionInnerRadius: 0.9922,
        detectionStrokeWidth: 0.79701,
        insetDetection: [255.654, 65.358],
        insetDetectionRadius: 0.9922,
        memory: {
          center: [272.01, 122.534],
          radius: 17.5749,
          width: 0.49814,
          dash: [1.49442, 1.19553]
        },
        reweight: {
          center: [314.899, 69.695],
          radius: 10.2049,
          width: 0.79701
        },
        ecpArrowHead: [
          [315.953, 79.405], [315.176, 82.594], [316.287, 81.379], [317.736, 82.161]
        ]
      },
      labels: {
        stall: {
          text: "stall",
          position: [180.448, 145.948],
          size: 7.3325
        },
        memory: {
          text: "S",
          position: [248.896, 120.383],
          size: 8.9664
        },
        reweight: {
          text: "P",
          position: [326.053, 86.367],
          size: 8.9664
        }
      }
    };
  }
})();
