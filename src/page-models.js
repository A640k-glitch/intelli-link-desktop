/* Small orthographic models. Camera-space depth orders the polygon faces. */
function part(faces, outline, depth, tint) {
  const back = outline.map(([x,y,z])=>[x,y,z-depth]);
  faces.push([back,tint[2]], [outline,tint[0]]);
  outline.forEach((v,i)=>{
    const j=(i+1)%outline.length;
    faces.push([[v,outline[j],back[j],back[i]],tint[i%2+1]]);
  });
}
function folder() {
  const faces=[];
  const metal=['#d4d4d8','#71717a','#3f3f46'];
  part(faces,[[-1,-.65,-.35],[1,-.65,-.35],[1,.61,-.35],[-.23,.61,-.35],[-.42,.82,-.35],[-1,.82,-.35]],.08,metal);
  for(const z of [-.16,.02]) part(faces,[[-.88,-.6,z],[.88,-.6,z],[.88,.49,z],[-.88,.49,z]],.035,['#e4e4e7','#a1a1aa','#52525b']);
  part(faces,[[-1,-.65,.13],[1,-.65,.13],[1,.30,.48],[.91,.39,.48],[-.92,.39,.48],[-1,.30,.48]],.055,['#fafafa','#a1a1aa','#52525b']);
  return faces;
}
function branches() {
  const faces=[];
  const light=['#fafafa','#a1a1aa','#52525b'];
  const gray=['#d4d4d8','#71717a','#3f3f46'];
  function rod(x1,y1,x2,y2,radius,color) {
    const dx=x2-x1,dy=y2-y1,len=Math.hypot(dx,dy);
    const ring=(x,y,i)=>{const t=i*Math.PI/8;return [x-radius*dy/len*Math.cos(t),y+radius*dx/len*Math.cos(t),radius*Math.sin(t)];};
    for(let i=0;i<16;i++) faces.push([[ring(x1,y1,i),ring(x2,y2,i),ring(x2,y2,i+1),ring(x1,y1,i+1)],color[Math.floor(i/3)%3]]);
  }
  rod(-.52,-.69,-.52,.78,.095,gray);rod(-.52,-.1,.55,.40,.095,light);rod(.55,.40,.55,.76,.095,light);
  for(const [x,y,color] of [[-.52,-.68,gray],[-.52,.75,gray],[.55,.75,light]]){
    const rim=Array.from({length:20},(_,i)=>[x+.235*Math.cos(i*Math.PI/10),y+.235*Math.sin(i*Math.PI/10),.17]);
    part(faces,rim,.30,color);
  }
  return faces;
}
function terminal() {
  const faces = [];
  function plate(left, bottom, right, top, depth, tint) {
    part(faces, [[left,bottom,depth],[right,bottom,depth],[right,top,depth],[left,top,depth]], .08, tint);
  }
  plate(-1,-.68,1,.72,0,['#a1a1aa','#52525b','#27272a']);
  plate(-.88,-.55,.88,.52,.09,['#18181b','#3f3f46','#27272a']);
  for (const [y,end] of [[.24,.30],[-.03,.58],[-.3,-.12]]) {
    plate(-.62,y,end,y+.08,.18,['#fafafa','#a1a1aa','#52525b']);
  }
  return faces;
}
function slab(faces, x, y, width, height, z, depth, tint) {
  const bevel = Math.min(width, height) * .16;
  part(faces, [
    [x+bevel,y,z],[x+width-bevel,y,z],[x+width,y+bevel,z],[x+width,y+height-bevel,z],
    [x+width-bevel,y+height,z],[x+bevel,y+height,z],[x,y+height-bevel,z],[x,y+bevel,z]
  ], depth, tint);
}

function relay() {
  const faces = [];
  const shell = ['#a1a1aa','#52525b','#27272a'];
  const signal = ['#fafafa','#d4d4d8','#71717a'];
  slab(faces,-1,-.58,2,1.16,.06,.32,shell);
  slab(faces,-.24,-.25,.48,.5,.24,.18,signal);
  for (const y of [-.34,0,.34]) {
    slab(faces,-.98,y-.045,.69,.09,.12,.055,signal);
    slab(faces,.29,y-.045,.69,.09,.12,.055,signal);
  }
  return faces;
}

function scheduler() {
  const faces = [];
  for (let i=0;i<3;i++) {
    const y=.53-i*.54;
    slab(faces,-.94,y-.16,1.88,.32,.1,.28,['#a1a1aa','#52525b','#27272a']);
    slab(faces,-.76,y-.06,.44+i*.2,.12,.18,.055,['#fafafa','#d4d4d8','#71717a']);
  }
  return faces;
}

function modules() {
  const faces = [];
  for (const [x,y,z] of [[-.82,-.68,.12],[.06,-.68,.31],[-.38,.18,.23]]) {
    slab(faces,x,y,.77,.74,z,.38,['#a1a1aa','#52525b','#27272a']);
    slab(faces,x+.19,y+.18,.39,.38,z+.07,.07,['#fafafa','#d4d4d8','#71717a']);
  }
  return faces;
}

for(const canvas of document.querySelectorAll('[data-page-model]')) {
  const faces=({folder, branches, terminal, relay, scheduler, modules})[canvas.dataset.pageModel]();
  const context=canvas.getContext('2d');
  function draw() {
    const {width,height}=canvas.getBoundingClientRect();
    if (!context||!width||!height) return;
    const dpr=Math.min(devicePixelRatio,2);
    canvas.width=Math.round(width*dpr); canvas.height=Math.round(height*dpr);
    const scale=Math.min(width/2.5,height/2.1)*dpr;
    context.setTransform(scale,0,0,-scale,canvas.width/2,canvas.height*.54);
    const projected=faces.map(([vertices,color])=>{
      const points=vertices.map(([x,y,z])=>{const u=x*.90+z*.436,w=z*.90-x*.436;return [u,y*.95-w*.31,y*.31+w*.95];});
      return {points,color,depth:points.reduce((n,p)=>n+p[2],0)/points.length};
    });
    for(const {points,color} of projected.sort((a,b)=>a.depth-b.depth)){
      context.beginPath();points.forEach(([x,y],i)=>i?context.lineTo(x,y):context.moveTo(x,y));
      context.closePath();context.fillStyle=color;context.fill();
    }
  }
  new ResizeObserver(draw).observe(canvas);
}
