/* Two interlocking machined links. The stadium centreline and bevelled tube
   cross-section form a reusable mesh in local coordinates. */
const faces = [];
const tau = Math.PI * 2;
function linkPoint(t, angle, link) {
  const radius = 0.55;
  const straight = 0.83;
  const arc = Math.PI * radius;
  let distance = t * (2 * straight + 2 * arc);
  let x, y, normal;
  if (distance < straight) {
    x = distance - straight / 2; y = radius; normal = Math.PI / 2;
  } else if ((distance -= straight) < arc) {
    normal = Math.PI / 2 - distance / radius;
    x = straight / 2 + radius * Math.cos(normal); y = radius * Math.sin(normal);
  } else if ((distance -= arc) < straight) {
    x = straight / 2 - distance; y = -radius; normal = -Math.PI / 2;
  } else {
    normal = -Math.PI / 2 - (distance - straight) / radius;
    x = -straight / 2 + radius * Math.cos(normal); y = radius * Math.sin(normal);
  }
  const tube = 0.205;
  x += tube * Math.cos(angle) * Math.cos(normal);
  y += tube * Math.cos(angle) * Math.sin(normal);
  const z = tube * Math.sin(angle);
  const tilt = link ? 1.03 : -0.48;
  return [x + (link ? 0.67 : -0.67), y * Math.cos(tilt) - z * Math.sin(tilt), y * Math.sin(tilt) + z * Math.cos(tilt)];
}
for (let link = 0; link < 2; link++) {
  for (let i = 0; i < 72; i++) {
    for (let j = 0; j < 18; j++) {
      const points = [[i,j],[i+1,j],[i+1,j+1],[i,j+1]].map(([u,v]) => linkPoint(u / 72, v * tau / 18, link));
      faces.push({points, link});
    }
  }
}
for (const canvas of document.querySelectorAll('.core-model')) {
const context = canvas.getContext('2d');
function draw(yaw = -0.31) {
  const {width, height} = canvas.getBoundingClientRect();
  if (!context || !width || !height) return;
  const ratio = Math.min(devicePixelRatio, 2);
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(height * ratio);
  const scale = Math.min(width / 4.1, height / 2.15);
  context.setTransform(ratio * scale, 0, 0, -ratio * scale, canvas.width / 2, canvas.height / 2);
  const painted = faces.map(({points, link}) => {
    const vertices = points.map(([x,y,z]) => {
      const u = x * Math.cos(yaw) + z * Math.sin(yaw);
      return [u * .94 - y * .34, u * .34 + y * .94, z * Math.cos(yaw) - x * Math.sin(yaw)];
    });
    const [a,b,c] = vertices;
    const v = b.map((n,i) => n-a[i]), w = c.map((n,i) => n-a[i]);
    const normal = [v[1]*w[2]-v[2]*w[1],v[2]*w[0]-v[0]*w[2],v[0]*w[1]-v[1]*w[0]];
    const length = Math.hypot(...normal) || 1;
    const [nx,ny,nz] = normal.map(n => -n / length);
    const light = Math.max(0, -.38*nx + .76*ny + .52*nz);
    const reflection = Math.pow(Math.max(0, .24*nx + .62*ny + .74*nz), 14);
    const edge = Math.pow(1-Math.min(1, Math.abs(nz)), 3);
    const base = link ? [160,180,164] : [150,212,83];
    const color = base.map(n => Math.round(n * (.17+.79*light+.27*edge) + reflection*105));
    return {vertices, depth: vertices.reduce((sum,p) => sum+p[2],0), color: 'rgb('+color.join(',')+')'};
  });
  painted.sort((a,b) => a.depth-b.depth);
  context.lineWidth = .006;
  for (const {vertices,color} of painted) {
    context.beginPath();
    vertices.forEach(([x,y],i) => i ? context.lineTo(x,y) : context.moveTo(x,y));
    context.closePath();
    context.fillStyle = context.strokeStyle = color;
    context.fill(); context.stroke();
  }
}
let frame = 0;
function schedule(yaw) {
  cancelAnimationFrame(frame);
  frame = requestAnimationFrame(() => draw(yaw));
}
new ResizeObserver(() => schedule()).observe(canvas);
canvas.addEventListener('pointermove', event => {
  if (!matchMedia('(prefers-reduced-motion: reduce)').matches) schedule(-.31 + (event.offsetX/canvas.clientWidth-.5)*.65);
});
canvas.addEventListener('pointerleave', () => schedule());

}
