/* Coordinates are supplied by the selected search. Only the visible basemap
   tiles leave the browser. Do not send names, CRM details or Telegram data. */
window.ClientMap = (function () {
  "use strict";
  var map, pins, records=[], active=0, layer, resize, observer;
  var previous=null, chosen=null, drawn=null;
  function point(lead) {
    var info=lead.info||{}, a=info.lat, b=info.lon;
    if (![a,b].every(function(n){return (typeof n==="number" || (typeof n==="string" && n.trim())) && Number.isFinite(Number(n));})) return null;
    a=Number(a);b=Number(b);
    return Math.abs(a)<=85.0511 && Math.abs(b)<=180 && (a||b) ? [a,b] : null;
  }
  function shell(rows) {
    var count=rows.filter(point).length;
    if(!count) return '<div class="geo-empty">У этих карточек нет точных координат. Адреса и контакты доступны в списке.<button class="btn" data-act="lead-view" data-v="list">Показать список</button></div>';
    return '<div class="geo-shell"><div class="geo-top"><span>На карте <b>'+count+' из '+rows.length+'</b></span>'+
      '<button data-map-fit>Все точки</button></div><div class="geo-window"><div id="geo-canvas" role="region" aria-label="Карта найденных компаний"></div></div>'+
      '<div class="geo-message" role="status" hidden></div><div class="geo-active" aria-live="polite"></div></div>'+
      (count<rows.length?'<p class="geo-missing">Без координат · '+(rows.length-count)+'. Эти компании доступны в списке.</p>':'')+
      '<div id="geo-card"></div>';
  }
  function destroy() {
    clearTimeout(resize);
    if(observer) observer.disconnect();
    if(map) {
      previous={center:map.getCenter(), zoom:map.getZoom(), stamp:drawn};
      map.off("moveend",paint);
      map.remove();
    }
    map=null; layer=null; pins=null; records=[];
  }
  function fit() {
    if(!map) return;
    if(records.length===1) map.setView(records[0].xy,16,{animate:false});
    else map.fitBounds(records.map(function(r){return r.xy;}),{padding:[44,45],maxZoom:16,animate:false});
  }
  function select(index,follow) {
    if(!records.length) return;
    active=(index+records.length)%records.length;
    var current=records[active], lead=current.lead, xy=current.xy;
    chosen=lead.id;
    var lon=xy[1].toFixed(6),lat=xy[0].toFixed(6);
    var y="https://yandex.ru/maps/?ll="+lon+"%2C"+lat+"&z=17&pt="+lon+"%2C"+lat;
    var g="https://2gis.ru/search/"+lat+"%2C%20"+lon+"?m="+lon+"%2C"+lat+"%2F17";
    var panel=document.querySelector(".geo-active");
    panel.innerHTML='<div class="geo-arrows"><button aria-label="Предыдущая компания" data-step="-1">‹</button><span>'+
      (active+1)+' / '+records.length+'</span><button aria-label="Следующая компания" data-step="1">›</button></div>'+
      '<div class="geo-label"><b>'+esc(lead.name)+'</b><small>'+esc(lead.c.address||lead.city||lead.niche)+'</small></div>'+
      '<div class="geo-links"><a data-ext target="_blank" rel="noopener noreferrer" href="'+esc(y)+'">Яндекс Карты ↗</a>'+
      '<a data-ext target="_blank" rel="noopener noreferrer" href="'+esc(g)+'">2ГИС ↗</a></div>';
    panel.querySelectorAll("button").forEach(function(btn){
      btn.disabled=records.length<2; btn.onclick=function(){select(active+Number(btn.dataset.step),true);};
    });
    document.getElementById("geo-card").innerHTML=leadCard(lead,0);
    if(follow && map) map.setView(xy,Math.max(map.getZoom(),15),{animate:false});
    paint();
    highlight();
  }
  function highlight(){
    var spot=document.querySelector("#geo-canvas .geo-marker.selected span");
    if(spot)spot.classList.add("geo-chosen");
  }
  function paint() {
    if(!map || !pins) return;
    pins.clearLayers();
    var grid=new Map(), zoom=map.getZoom(), visible=map.getBounds().pad(0.1);
    records.forEach(function(rec,i) {
      if(!visible.contains(rec.xy)) return;
      var p=map.project(rec.xy,zoom), key=Math.floor(p.x/44)+":"+Math.floor(p.y/44);
      if(!grid.has(key)) grid.set(key,[]);
      grid.get(key).push(i);
    });
    grid.forEach(function(ids) {
      var hot=ids.indexOf(active)>=0, ix=hot?active:ids[0], row=records[ix], multi=ids.length>1;
      var title=multi?"Компаний в группе · "+ids.length:row.lead.name;
      var icon=L.divIcon({className:"geo-marker"+(hot?" selected":"")+(multi?" grouped":""),
        html:"<span>"+(multi?ids.length:ix+1)+"</span>",iconSize:[40,40],iconAnchor:[20,20]});
      var marker=L.marker(row.xy,{icon:icon,title:title,keyboard:true,zIndexOffset:hot?1000:0}).addTo(pins);
      marker.getElement().setAttribute("aria-label",title);
      marker.on("click",function(){
        if(multi && map.getZoom()<18){
          map.setView(row.xy,Math.min(map.getZoom()+3,18),{animate:false});
        } else select(multi?ids[(ids.indexOf(active)+1)%ids.length]:ix,false);
      });
    });
  }
  function tiles(key) {
    var dgis=!!key, errors=0, loaded=0, owner=map;
    if(layer) layer.remove();
    var url=dgis?"https://tile0.maps.2gis.com/v2/tiles/online_sd/{z}/{x}/{y}.png?key="+encodeURIComponent(key):
      "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
    var note=document.querySelector(".geo-message");
    var current=L.tileLayer(url,{maxZoom:18,updateWhenIdle:true,keepBuffer:1,referrerPolicy:"origin",
      attribution:dgis?'<a href="https://2gis.ru/" target="_blank" rel="noopener">© 2ГИС</a>':
        '<a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">© OpenStreetMap contributors</a>'});
    layer=current;
    current.on("tileload",function(){if(layer===current){loaded++;note.hidden=true;}});
    current.on("loading",function(){errors=0;loaded=0;});
    current.on("tileerror",function(){errors++;});
    current.on("load",function(){
      if(map!==owner||layer!==current||loaded||!errors) return;
      if(dgis){tiles("");return;}
      note.textContent="Не загрузилась подложка. Выберите компанию стрелками и откройте её в Яндекс Картах или 2ГИС.";
      note.hidden=false;
    });
    current.addTo(map);
  }
  function start(rows,key) {
    var node=document.getElementById("geo-canvas");
    if(!node) return;
    records=rows.filter(point).map(function(lead){return {lead:lead,xy:point(lead)};});
    if(!records.length) return;
    drawn=records.map(function(r){return r.lead.id;}).join(",");
    var same=previous && previous.stamp===drawn;
    var selected=same?records.findIndex(function(r){return r.lead.id===chosen;}):0;
    select(Math.max(0,selected),false);
    if(!window.L){node.textContent="Карта недоступна. Выберите точку ниже.";return;}
    map=L.map(node,{zoomControl:false,scrollWheelZoom:false,attributionControl:true,maxZoom:18,minZoom:1,
      worldCopyJump:true,zoomAnimation:false,fadeAnimation:false,markerZoomAnimation:false});
    map.attributionControl.setPrefix(false);
    L.control.zoom({position:"topright",zoomInTitle:"Приблизить",zoomOutTitle:"Отдалить"}).addTo(map);
    if(same) map.setView(previous.center,previous.zoom); else fit();
    tiles(key);
    pins=L.layerGroup().addTo(map);
    map.on("moveend",paint);
    paint();
    highlight();
    document.querySelector("[data-map-fit]").onclick=fit;
    if(window.ResizeObserver){
      observer=new ResizeObserver(function(){
        clearTimeout(resize);
        resize=setTimeout(function(){if(map && node.isConnected)map.invalidateSize({animate:false});},80);
      });
      observer.observe(node);
    }
  }
  function locate(id) {
    var index=records.findIndex(function(r){return r.lead.id===id;});
    if(index>=0)select(index,true);
  }
  return {start:start,destroy:destroy,shell:shell,point:point,locate:locate};
})();
