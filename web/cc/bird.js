/* Extruded C&C mark. Both outlines are from /img/bird.svg. */
(function(){
  "use strict";
  if(window.ccTurn || !window.CanvasRenderingContext2D || !window.requestAnimationFrame) return;
  var paths = [[[-29.8,-119.8],[-20.0,-60.8],[31.0,-20.0],[55.8,-36.0]],[[-121.2,-120.2],[-112.0,-81.0],[-73.0,-45.8],[-74.2,-45.0],[-105.5,-60.8],[-99.0,-31.8],[-55.5,3.2],[-91.5,-7.0],[-84.0,25.2],[-30.5,50.2],[-5.5,43.2],[-21.5,53.0],[-30.0,60.8],[-62.0,123.5],[5.5,61.8],[53.5,24.8],[78.5,9.8],[103.5,-1.2],[121.2,-2.2],[112.2,-12.5],[99.2,-23.0],[87.0,-31.0],[80.8,-33.0],[65.0,-31.0],[39.0,-16.8],[38.5,-15.5],[49.2,-6.0],[49.2,-4.2]]];
  var layer = document.createElement("div"), canvas=document.createElement("canvas");
  layer.setAttribute("aria-hidden","true");
  layer.style.cssText="position:fixed;inset:0;display:grid;place-items:center;pointer-events:none;z-index:5000;background:radial-gradient(ellipse at center,#1b1b1bf5,#0b0b0bf5);opacity:0";
  canvas.style.cssText="display:block;width:156px;height:176px;max-width:60vw";
  var ratio=Math.min(3,window.devicePixelRatio || 1);
  canvas.width=156*ratio; canvas.height=176*ratio;
  var ctx=canvas.getContext("2d");
  if(!ctx) return;
  ctx.scale(ratio,ratio);
  layer.appendChild(canvas);
  var frame=0, started=0, hold=false;
  var reduced=window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)");
  function polygon(points,fill,line) {
    ctx.beginPath();
    points.forEach(function(p,i){if(i)ctx.lineTo(p[0],p[1]);else ctx.moveTo(p[0],p[1]);});
    ctx.closePath();ctx.fillStyle=fill;ctx.fill();
    ctx.strokeStyle=line;ctx.lineWidth=0.56;ctx.lineJoin="round";ctx.stroke();
  }
  function draw(angle,beat){
    ctx.clearRect(0,0,156,176);
    var c=Math.cos(angle), s=Math.sin(angle);
    var w=0.395*beat, tilt=-0.13;
    function project(p,z){
      var x=p[0]*c+z*s, depth=z*c-p[0]*s;
      var y=p[1]*Math.cos(tilt)-depth*Math.sin(tilt);
      depth=depth*Math.cos(tilt)+p[1]*Math.sin(tilt);
      var k=w*680/(680-depth);
      return [78+k*x,72+k*y,depth];
    }
    ctx.save();ctx.translate(78,144);ctx.scale(1,0.16);
    var shade=ctx.createRadialGradient(0,0,1,0,0,52);
    shade.addColorStop(0,"#000c");shade.addColorStop(1,"#0000");
    ctx.fillStyle=shade;ctx.fillRect(-54,-54,108,108);
    ctx.beginPath();ctx.arc(0,0,48,0,2*Math.PI);
    ctx.lineWidth=1.6;ctx.strokeStyle="#ffffff33";ctx.stroke();
    ctx.beginPath();ctx.arc(0,0,48,angle,angle+1.5);
    ctx.strokeStyle="#ffffffce";ctx.lineWidth=3.5;ctx.stroke();ctx.restore();
    paths.forEach(function(path){
      var a=path.map(function(p){return project(p,-10);});
      var b=path.map(function(p){return project(p,10);});
      var faces=a.map(function(v,i){
        var j=(i+1)%a.length, dx=path[j][0]-path[i][0], dy=path[j][1]-path[i][1];
        var light=Math.round(68+145*Math.abs((dx*0.85+dy*0.5*c)/Math.hypot(dx,dy)));
        return {points:[v,a[j],b[j],b[i]],z:v[2]+a[j][2],color:"rgb("+[light,light,light].join(",")+")"};
      }).sort(function(l,r){return l.z-r.z;});
      polygon(c>0?a:b,"#777","#ccc");
      faces.forEach(function(f){polygon(f.points,f.color,"#dedede77");});
      var shine=ctx.createLinearGradient(22,28,127,124);
      shine.addColorStop(0,"#e9e9e9");shine.addColorStop(0.24,"#a6a6a6");
      shine.addColorStop(0.46+0.19*s,"#fff");shine.addColorStop(0.78,"#b8b8b8");shine.addColorStop(1,"#f7f7f7");
      polygon(c>0?b:a,shine,"#ffffff");
    });
  }
  function tick(now){
    var t=Math.max(0,now-started), speed=710;
    if(document.hidden || !layer.isConnected || (reduced && reduced.matches) || t>12000){
      layer.remove();hold=false;frame=0;return;
    }
    var phase=2*Math.PI*t/speed;
    draw(phase,1+0.055*Math.sin(phase*2));
    var opacity=hold?1:Math.min(1,(speed-t)/195);
    layer.style.opacity=String(Math.max(0,Math.min(opacity,0.95)));
    if(!hold && t>=speed){layer.remove();frame=0;return;}
    frame=requestAnimationFrame(tick);
  }
  function turn(wait) {
    if(reduced && reduced.matches) return;
    if(frame) cancelAnimationFrame(frame);
    hold=!!wait;started=performance.now();
    document.body.appendChild(layer);tick(started);
  }
  window.ccTurn=turn;
  window.ccLoaded=function(){
    if(!hold) return;
    hold=false;
    // End the current revolution without forcing the user to wait for another.
    var elapsed=(performance.now()-started)%710;
    started=performance.now()-elapsed;
  };
  window.ccStopTurn=function(){if(frame) cancelAnimationFrame(frame);frame=0;hold=false;layer.remove();};
  window.addEventListener("pagehide",window.ccStopTurn);
})();
