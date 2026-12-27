// Optional analytic data for the OCCT worker. Only accept STEP surfaces in
// the displayed coordinate system whose boundary and tessellation agree.
self.attachStepSurfaces = function (bytes, meshes) {
  if (bytes.byteLength > 24 * 1024 * 1024) return;
  const text = new TextDecoder().decode(bytes).replace(/'(?:[^']|'')*'|\/\*[\s\S]*?\*\//g, " ").toUpperCase();
  const units = text.split(";").filter(s => s.includes("LENGTH_UNIT"));
  if (!units.length || units.some(s => !/SI_UNIT\s*\(\s*\.MILLI\.\s*,\s*\.METRE\.\s*\)/.test(s))) return;
  const records = new Map(), shells = [];
  for (const match of text.matchAll(/#(\d+)\s*=\s*(\w+)\s*\(([^;]*)\)\s*;/g)) {
    const [, id, kind, args] = match;
    if (!/^(CLOSED_SHELL|OPEN_SHELL|ADVANCED_FACE|FACE_BOUND|FACE_OUTER_BOUND|EDGE_LOOP|ORIENTED_EDGE|EDGE_CURVE|VERTEX_POINT|CARTESIAN_POINT|DIRECTION|AXIS2_PLACEMENT_3D|PLANE|CYLINDRICAL_SURFACE|SURFACE_CURVE|SEAM_CURVE|LINE|CIRCLE)$/.test(kind)) continue;
    const refs = Array.from(args.matchAll(/#(\d+)/g), m => +m[1]);
    records.set(+id, { kind, refs, args });
    if (kind === "CLOSED_SHELL" || kind === "OPEN_SHELL") shells.push(refs);
  }
  if (shells.length !== meshes.length) return;
  const get = id => records.get(id);
  const vec = id => get(id).args.replace(/[()\s]/g, "").split(",").slice(1).map(Number);
  const sub = (a, b) => [a[0]-b[0], a[1]-b[1], a[2]-b[2]];
  const dot = (a, b) => a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
  const cross = (a, b) => [a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0]];
  const radius = rec => Number(rec.args.split(",").at(-1));
  function inspect(id, mesh, face) {
    const rec = get(id);
    if (rec.kind !== "ADVANCED_FACE" || face.last < face.first) return;
    const surface = get(rec.refs.at(-1));
    if (!surface || !["PLANE", "CYLINDRICAL_SURFACE"].includes(surface.kind)) return;
    const frame = get(surface.refs[0]);
    if (frame.kind !== "AXIS2_PLACEMENT_3D" || frame.refs.length !== 3) return;
    const origin = vec(frame.refs[0]), axis = vec(frame.refs[1]);
    const length = Math.hypot(...axis);
    if (origin.length !== 3 || axis.length !== 3 || !length) return;
    const n = axis.map(v => v / length);
    const r = surface.kind === "PLANE" ? 0 : radius(surface);
    if (!Number.isFinite(r) || r < 0) return;
    const corners = new Set();
    const areas = [], circles = [];
    for (const bound of rec.refs.slice(0, -1)) {
      const loop = get(get(bound).refs[0]);
      if (loop.kind !== "EDGE_LOOP") return;
      let twice = 0, disk = 0;
      for (const edgeId of loop.refs) {
        const oriented = get(edgeId);
        const edge = get(oriented.refs[0]);
        if (edge.kind !== "EDGE_CURVE") return;
        const [a, b, ref] = edge.refs;
        const p = vec(get(a).refs[0]), q = vec(get(b).refs[0]);
        corners.add(p.map(Math.fround).join());
        corners.add(q.map(Math.fround).join());
        let curve = get(ref);
        if (curve?.kind === "SURFACE_CURVE" || curve?.kind === "SEAM_CURVE") curve = get(curve.refs[0]);
        if (curve?.kind === "LINE") {
          twice += dot(n, cross(sub(p, origin), sub(q, origin))) * (/\.F\.\s*$/.test(oriented.args) ? -1 : 1);
        } else if (curve?.kind === "CIRCLE" && a === b) {
          const cr = radius(curve);
          if (!r && loop.refs.length !== 1) return;
          if (r && Math.abs(cr - r) > 1e-7) return;
          disk = Math.PI * cr * cr;
          circles.push(dot(n, sub(p, origin)));
        } else if (!r) return;
      }
      areas.push(disk || Math.abs(twice) / 2);
    }
    // A shell ordinal alone is insufficient for assemblies with placements.
    const seen = new Set();
    for (let i = face.first * 3; i < (face.last + 1) * 3; i++) {
      const v = mesh.indices ? mesh.indices[i] : i;
      if (seen.has(v)) continue;
      seen.add(v);
      const p = mesh.positions.subarray(v * 3, v * 3 + 3);
      const d = sub(p, origin);
      const error = r ? Math.abs(Math.hypot(...cross(d, n)) - r) : Math.abs(dot(d, n));
      if (!(error <= Math.max(1e-5, Math.hypot(...p) * 2e-7))) return;
      corners.delete(p.join());
    }
    if (corners.size || seen.size < 3 || !areas.length) return;
    if (r) {
      const height = Math.abs(circles[0] - circles[1]);
      return { id, diameter: 2*r, area: circles.length === 2 && height > 0 && areas.length === 1 ? 2*Math.PI*r*height : undefined };
    }
    const area = 2*Math.max(...areas) - areas.reduce((a,b) => a+b, 0);
    if (area > 0 && Number.isFinite(area)) return { id, plane: { origin, normal: n }, area };
  }
  meshes.forEach((mesh, i) => {
    if (mesh.faces.length !== shells[i].length) return;
    mesh.faces.forEach((face, j) => {
      try {
        const surface = inspect(shells[i][j], mesh, face);
        if (surface) face.surface = surface;
      } catch { /* Incomplete or unsupported topology uses mesh measurements. */ }
    });
  });
};
