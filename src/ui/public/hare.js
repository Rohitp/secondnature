// Tracehare assets/Hare/hare-poses.json. Each line is one move and twenty curves.
const hare = (() => {
  const alert = [0,252,40,252,100,258,98,226,96,190,120,150,150,120,166,104,180,90,190,70,194,60,198,52,200,44,186,20,176,-20,180,-50,182,-66,196,-68,202,-54,210,-34,212,10,210,36,208,12,208,-30,214,-52,217,-68,232,-68,236,-52,242,-28,236,12,228,36,244,38,262,50,268,64,270,72,262,78,252,80,238,84,228,92,226,106,220,150,222,210,224,244,225,254,214,256,206,251,186,246,166,243,152,234,126,220,114,196,130,178,148,160,176,176,180,206,184,232,188,254,216,254,260,254,300,252,400,252,246,56];
  const sit = [0, 252, 30, 252, 54, 256, 50, 224, 47, 198, 60, 178, 80, 162, 106, 142, 138, 128, 168, 118, 182, 114, 190, 104, 192, 92, 172, 80, 150, 50, 148, 20, 146, -4, 156, -18, 168, -12, 184, -4, 198, 36, 204, 80, 198, 58, 192, 24, 196, -2, 199, -24, 214, -30, 222, -16, 232, 2, 232, 48, 221, 80, 238, 84, 254, 98, 258, 112, 260, 120, 252, 126, 242, 128, 228, 132, 218, 140, 216, 154, 212, 184, 218, 216, 222, 244, 223, 254, 212, 256, 204, 251, 184, 246, 162, 243, 148, 234, 120, 220, 106, 196, 122, 178, 140, 160, 170, 176, 176, 206, 180, 232, 184, 254, 214, 254, 260, 254, 300, 252, 400, 252, 236, 100];
  const run = [0, 252, 24, 252, 44, 254, 42, 226, 40, 196, 70, 172, 110, 164, 150, 156, 190, 158, 214, 150, 224, 146, 228, 140, 228, 132, 210, 128, 170, 112, 152, 92, 138, 74, 146, 60, 162, 66, 190, 76, 224, 104, 238, 124, 226, 110, 200, 82, 196, 62, 194, 44, 210, 40, 220, 52, 236, 72, 250, 104, 252, 124, 268, 128, 284, 140, 288, 154, 290, 162, 282, 168, 272, 170, 260, 174, 252, 182, 250, 194, 248, 214, 252, 232, 254, 244, 255, 254, 244, 256, 236, 251, 210, 246, 180, 244, 160, 236, 130, 224, 112, 204, 126, 186, 142, 168, 176, 180, 184, 208, 188, 234, 196, 254, 240, 254, 290, 254, 340, 252, 400, 252, 268, 144];
  const settled = [0, 252, 20, 252, 40, 256, 40, 232, 40, 204, 80, 186, 130, 184, 170, 182, 200, 186, 222, 182, 232, 180, 238, 174, 240, 166, 220, 166, 176, 160, 150, 150, 134, 144, 132, 128, 148, 128, 180, 130, 226, 146, 246, 158, 234, 146, 204, 122, 184, 112, 170, 104, 174, 90, 190, 94, 218, 102, 252, 134, 262, 156, 278, 158, 296, 168, 302, 182, 304, 190, 296, 196, 286, 198, 276, 200, 270, 204, 268, 210, 266, 222, 268, 236, 270, 246, 271, 254, 260, 256, 252, 251, 220, 248, 190, 248, 168, 242, 138, 236, 118, 222, 130, 206, 144, 190, 180, 196, 190, 216, 196, 236, 204, 254, 256, 254, 300, 254, 350, 252, 400, 252, 282, 174];
  const line = p => "M" + p.slice(0,2).join(" ") + " C" + p.slice(2,122).join(" ");
  const frame = p => [(p[24]+p[60])/2, (p[25]+p[61])/2, Math.atan2(p[61]-p[25], p[60]-p[24])];
  const ease = u => u <= 0 ? 0 : u >= 1 ? 1 : u**3 * (6*u*u - 15*u + 10);
  function moving(u) {
    const body = ease(u*1.25), ears = ease(u*1.25 - .25);
    const p = sit.map((v,i) => v + (run[i]-v)*body);
    const [x,y,a] = frame(p);
    // Swing each ear around the head, taking the shortest turn.
    for (let i=24; i<66; i+=2) {
      const polar = pose => {
        const [cx,cy,angle] = frame(pose), dx = pose[i]-cx, dy = pose[i+1]-cy;
        return [Math.hypot(dx,dy), Math.atan2(dy,dx)-angle];
      };
      const [r,t] = polar(sit), [end,angle] = polar(run);
      const turn = a+t+ears*Math.atan2(Math.sin(angle-t),Math.cos(angle-t));
      const radius = r+(end-r)*ears, w = Math.min(1,(i-22)/8,(66-i)/8);
      p[i] += w*(x+radius*Math.cos(turn)-p[i]);
      p[i+1] += w*(y+radius*Math.sin(turn)-p[i+1]);
    }
    return p;
  }
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  function start(svg) {
    const paths = svg.querySelectorAll("path"), eye = svg.querySelector("circle"), at = performance.now();
    function draw(now) {
      if (!svg.isConnected) return;
      const u = reduced.matches ? 1 : Math.min(1, (now-at)/1000);
      const p = u === 1 ? run : moving(u);
      for (const path of paths) path.setAttribute("d",line(p));
      eye.setAttribute("cx",p[122]);
      eye.setAttribute("cy",p[123]);
      if (u < 1) requestAnimationFrame(draw);
      else svg.classList.add("running");
    }
    draw(at);
  }
  function picture(name) {
    const active = name === "run", p = name === "alert" ? alert : active && reduced.matches ? run : name === "settled" ? settled : sit;
    const path = '<path d="' + line(p) + '"/>';
    return `<svg class="sn-hare" data-pose="${name}" aria-hidden="true" viewBox="0 -80 400 356" width="${active ? 36 : 112}" fill="none" stroke="currentColor" stroke-width="${active || name === "alert" ? 11 : 6}" stroke-linecap="round" stroke-linejoin="round">${path}${active ? path : ""}<circle fill="currentColor" stroke="none" cx="${p[122]}" cy="${p[123]}" r="3"/></svg>`;
  }
  return { picture, start };
})();
