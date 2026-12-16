/* C&C Family — мини-апп. Без фреймворков: быстро открывается и не лагает. */
(function () {
"use strict";

var tg = window.Telegram && window.Telegram.WebApp;
var BIRD = '<svg viewBox="2 2 251 252" aria-hidden="true"><path fill="currentColor" fill-rule="evenodd" d="M97.2 6.2 L107.0 65.2 L158.0 106.0 L182.8 90.0Z M5.8 5.8 L15.0 45.0 L54.0 80.2 L52.8 81.0 L21.5 65.2 L28.0 94.2 L71.5 129.2 L35.5 119.0 L43.0 151.2 L96.5 176.2 L121.5 169.2 L105.5 179.0 L97.0 186.8 L65.0 249.5 L132.5 187.8 L180.5 150.8 L205.5 135.8 L230.5 124.8 L248.2 123.8 L239.2 113.5 L226.2 103.0 L214.0 95.0 L207.8 93.0 L192.0 95.0 L166.0 109.2 L165.5 110.5 L176.2 120.0 L176.2 121.8Z"/></svg>';
var S = {
  boot: null,          // ответ /api/bootstrap
  cache: {},           // списки и страницы материалов
  admin: { tab: "overview", users: null, q: "", filter: "all", kind: "lesson" },
  waitingPay: 0
};

// ---------- Мелочи ----------

function $(sel, root) { return (root || document).querySelector(sel); }
function esc(v) {
  return String(v == null ? "" : v).replace(/[&<>"']/g, function (c) {
    return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
  });
}
function ic(name, cls) {
  var body = (window.ICONS || {})[name] || "";
  return '<span class="ic' + (cls ? " " + cls : "") + '" aria-hidden="true"><svg viewBox="0 0 24 24">' + body + "</svg></span>";
}
function plural(n, one, few, many) {
  var a = Math.abs(n) % 10, b = Math.abs(n) % 100;
  if (a === 1 && b !== 11) return one;
  if (a >= 2 && a <= 4 && (b < 12 || b > 14)) return few;
  return many;
}
function money(n) { return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, " ") + " ₽"; }
function fmtDate(ts) {
  var m = ["января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября", "октября", "ноября", "декабря"];
  var d = new Date(ts * 1000);
  return d.getDate() + " " + m[d.getMonth()];
}
function haptic(kind) {
  try { if (tg && tg.HapticFeedback) kind === "ok" ? tg.HapticFeedback.notificationOccurred("success") : tg.HapticFeedback.impactOccurred("light"); } catch (e) {}
}
function toast(text) {
  var t = $("#toast");
  if (window.ccTr) text = window.ccTr(String(text));
  t.textContent = text;
  t.classList.add("show");
  clearTimeout(toast.timer);
  toast.timer = setTimeout(function () { t.classList.remove("show"); }, Math.max(2600, String(text).length * 55));
}
function openLink(url) {
  try {
    if (tg && /^https:\/\/t\.me\//.test(url)) return tg.openTelegramLink(url);
    if (tg && /^https?:/.test(url)) return tg.openLink(url);
  } catch (e) {}
  window.open(url, "_blank", "noopener");
}
function chatWith(username, text) {
  openLink("https://t.me/" + username + (text ? "?text=" + encodeURIComponent(text) : ""));
}
function copyText(text) {
  var done = function () { toast("Скопировано"); haptic(); };
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(done, function () { fallbackCopy(text, done); });
  } else fallbackCopy(text, done);
}
function fallbackCopy(text, done) {
  var a = document.createElement("textarea");
  a.value = text; a.style.position = "fixed"; a.style.opacity = "0";
  document.body.appendChild(a); a.select();
  try { document.execCommand("copy"); done(); } catch (e) { toast("Выдели текст и скопируй вручную"); }
  document.body.removeChild(a);
}

// ---------- Сервер ----------

function api(path, opts) {
  opts = opts || {};
  var headers = { "X-Init-Data": tg && tg.initData ? tg.initData : "" };
  try {
    var role = sessionStorage.getItem("cc_view_as");
    if (role === "guest" || role === "resident") headers["X-CC-View"] = role;
  } catch (_) {}
  if (opts.body && !(opts.body instanceof FormData)) {
    headers["Content-Type"] = "application/json";
    opts.body = JSON.stringify(opts.body);
  }
  return fetch(path, { method: opts.method || "GET", headers: headers, body: opts.body })
    .catch(function () { throw new Error("Нет связи с сервером. Проверь интернет и попробуй ещё раз."); })
    .then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (data) {
        if (!r.ok) {
          var d = data.detail, msg = d;
          if (r.status === 503 && d && d.code === "maintenance") {
            document.body.hidden = true;
            location.reload();
          }
          if (d && typeof d === "object" && !Array.isArray(d)) msg = d.message;
          if (Array.isArray(d)) msg = "Проверь, что всё заполнено правильно.";
          var err = new Error(msg || "Ошибка сервера: " + r.status);
          err.status = r.status; err.detail = d;
          throw err;
        }
        return data;
      });
    });
}

function me() { return S.boot ? S.boot.me : {}; }
function resident() { return !!(S.boot && S.boot.me.access.resident); }
function isAdmin() { return !!(S.boot && S.boot.me.access.admin); }
function links() { return S.boot ? S.boot.links : { support: "", personal: "", bot: "" }; }

// ---------- Тема ----------

function setTheme(theme, save) {
  document.documentElement.dataset.theme = theme;
  var bg = theme === "light" ? "#f2f2f2" : "#101010";
  var meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = bg;
  try { if (tg) { tg.setHeaderColor(bg); tg.setBackgroundColor(bg); if (tg.setBottomBarColor) tg.setBottomBarColor(bg); } } catch (e) {}
  if (save) {
    try { localStorage.setItem("cc_theme", theme); } catch (e) {}
    api("/api/prefs", { method: "POST", body: { theme: theme } }).catch(function () {});
  }
}
function theme() { return document.documentElement.dataset.theme || "dark"; }

// Язык: выбранный в профиле, иначе как на устройстве (язык Telegram или браузера).
var LANGS = [["ru", "Русский"], ["uk", "Українська"], ["en", "English"], ["kk", "Қазақша"], ["be", "Беларуская"],
  ["az", "Azərbaycanca"], ["tg", "Тоҷикӣ"]];
function deviceLang() {
  var code = "";
  try { code = (tg && tg.initDataUnsafe && tg.initDataUnsafe.user && tg.initDataUnsafe.user.language_code) || ""; } catch (e) {}
  if (!code) code = navigator.language || "ru";
  return window.ccDetectLang ? window.ccDetectLang(code) : "ru";
}
function applyLang() {
  var saved = (S.boot && S.boot.me && S.boot.me.lang) || "";
  if (!saved) { try { saved = localStorage.getItem("cc_lang") || ""; } catch (e) {} }
  window.CC_LANG = saved || deviceLang();
}

// ---------- Маршруты ----------

var ROOTS = { "": 1, categories: 1, profile: 1 };
function route() {
  var h = location.hash.replace(/^#\/?/, "");
  if (h.indexOf("=") >= 0 || h.indexOf("tgWebApp") >= 0) h = "";   // служебный хвост Telegram
  var parts = h.split("/");
  return { name: parts[0] || "", arg: parts.slice(1).join("/") };
}
function go(hash) {
  if (("#" + hash) === location.hash || (hash === "" && !location.hash)) { render(); return; }
  S.depth = (S.depth || 0) + 1;
  location.hash = hash;
}

window.addEventListener("hashchange", function () { if(window.ccTurn && S.boot) window.ccTurn(); closeSheet(); render(); window.scrollTo(0, 0); });

function updateBack() {
  if (!tg || !tg.BackButton) return;
  var r = route();
  try { ROOTS[r.name] ? tg.BackButton.hide() : tg.BackButton.show(); } catch (e) {}
}
function goBack() {
  if ($("#sheet").classList.contains("show")) { closeSheet(); return; }
  if (S.depth > 0) { S.depth--; history.back(); return; }
  var n = route().name;
  if (/^(item|list|course|marathon|skills|plugins|chat|free)$/.test(n)) location.replace("#categories");
  else if (n === "admin") location.replace("#profile");
  else location.replace("#");
}

// ---------- Нижнее меню ----------

var NAV = [
  ["", "home", "Главная"],
  ["categories", "grid", "Категории"],
  ["profile", "user", "Профиль"]
];
function navActive() {
  var n = route().name;
  if (n === "categories" || n === "course" || n === "list" || n === "item" || n === "marathon" ||
      n === "skills" || n === "plugins" || n === "chat" || n === "free") return "categories";
  if (n === "profile" || n === "admin") return "profile";
  return "";
}
function renderNav() {
  var on = navActive();
  $("#rail").innerHTML = railHtml();
  $("#nav").innerHTML = NAV.map(function (n) {
    return '<button data-nav="' + n[0] + '" class="' + (n[0] === on ? "on" : "") + '" aria-label="' + n[2] + '">' + ic(n[1]) + "<span class=\"lbl\">" + n[2] + "</span></button>";
  }).join("");
}
function openModule(name) {
  if (window.ccTurn) window.ccTurn(true);
  // Парсер — отдельная страница того же приложения, вход Telegram сохраняется.
  try { sessionStorage.setItem("cc_return", location.hash || "#"); } catch (e) {}
  location.href = name === "clients" ? "/parser/#leads" : "/parser/";
}

// ---------- Разметка уроков ----------

function inline(s) {
  return s
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" data-ext>$1</a>');
}
// Схемы в памятках: ```compare (две колонки), ```flow (лесенка шагов), ```cards (наборы).
function richRows(code) { return code.split("\n").map(function (l) { return l.trim(); }).filter(Boolean); }
var RICH = {
  compare: function (code) {
    var rows = richRows(code), head = rows.shift().split("|");
    var cell = function (txt, on) {
      var p = txt.split(/:\s*/), title = p.length > 1 ? p.shift() : "", body = p.join(": ");
      return '<div class="cmp-c' + (on ? " on" : "") + '">' + (title ? "<b>" + inline(title) + "</b>" : "") + "<span>" + inline(body) + "</span></div>";
    };
    return '<div class="cmp"><div class="cmp-h"><span>' + ic("close") + inline(head[0].trim()) + "</span><span>" + ic("check") + inline((head[1] || "").trim()) + "</span></div>" +
      rows.map(function (r) { var c = r.split("|"); return '<div class="cmp-r">' + cell(c[0].trim()) + cell((c[1] || "").trim(), true) + "</div>"; }).join("") + "</div>";
  },
  flow: function (code) {
    return '<div class="flow">' + richRows(code).map(function (r) {
      var p = r.split("|"), on = p[0].charAt(0) === "!";
      return (on ? '<div class="flow-arrow">' + ic("arrow") + "</div>" : "") +
        '<div class="flow-step' + (on ? " on" : "") + '"><b>' + ic(p[0].replace("!", "") || "check") + inline(p[1] || "") + "</b><span>" + inline(p[2] || "") + "</span></div>";
    }).join("") + "</div>";
  },
  cards: function (code) {
    return '<div class="kits">' + richRows(code).map(function (r) {
      var p = r.split("|");
      return '<div class="kit"><b>' + ic(p[0] || "box") + inline(p[1] || "") + "</b><span>" + inline(p[2] || "") + "</span></div>";
    }).join("") + "</div>";
  }
};
function md(text) {
  var src = esc(text || "").replace(/\r/g, "");
  var blocks = [], langs = [], rich = [];
  src = src.replace(/```([a-z]*)\n?([\s\S]*?)```/g, function (_, lang, code) {
    code = code.replace(/\n$/, "");
    if (RICH[lang]) { rich.push(RICH[lang](code)); return "\n@@RICH" + (rich.length - 1) + "@@\n"; }
    blocks.push(code); langs.push(lang);
    return "\n@@CODE" + (blocks.length - 1) + "@@\n";
  });
  var out = [], list = null, para = [];
  function flushPara() { if (para.length) { out.push("<p>" + inline(para.join(" ")) + "</p>"); para = []; } }
  function flushList() { if (list) { out.push("<" + list.tag + ">" + list.items.map(function (i) { return "<li>" + inline(i) + "</li>"; }).join("") + "</" + list.tag + ">"); list = null; } }
  src.split("\n").forEach(function (line) {
    var t = line.trim(), m;
    if (!t) { flushPara(); flushList(); return; }
    if ((m = /^@@CODE(\d+)@@$/.exec(t))) {
      flushPara(); flushList();
      out.push('<pre class="has-copy"><span class="lang">' + (langs[+m[1]] || "текст") + '</span><button class="copy" data-copy="' + m[1] + '" aria-label="Скопировать">' + ic("copy") + "</button><code>" + blocks[+m[1]] + "</code></pre>");
      return;
    }
    if ((m = /^@@RICH(\d+)@@$/.exec(t))) { flushPara(); flushList(); out.push(rich[+m[1]]); return; }
    if ((m = /^#{2,3}\s+(.+)/.exec(t))) { flushPara(); flushList(); out.push("<h2>" + inline(m[1]) + "</h2>"); return; }
    if ((m = /^&gt;\s?(.*)/.exec(t))) { flushPara(); flushList(); out.push("<blockquote>" + inline(m[1]) + "</blockquote>"); return; }
    if ((m = /^[-•]\s+(.+)/.exec(t))) { flushPara(); if (!list || list.tag !== "ul") { flushList(); list = { tag: "ul", items: [] }; } list.items.push(m[1]); return; }
    if ((m = /^\d+[.)]\s+(.+)/.exec(t))) { flushPara(); if (!list || list.tag !== "ol") { flushList(); list = { tag: "ol", items: [] }; } list.items.push(m[1]); return; }
    flushList(); para.push(t);
  });
  flushPara(); flushList();
  S.codeBlocks = blocks.map(function (b) { var d = document.createElement("textarea"); d.innerHTML = b; return d.value; });
  return out.join("");
}

// ---------- Общие куски ----------

function avatar(big) {
  var m = me();
  var letter = esc((m.name || "C").trim().charAt(0).toUpperCase());
  return '<span class="ava' + (big ? " big" : "") + '">' + (m.photo ? '<img src="' + esc(m.photo) + '" alt="" referrerpolicy="no-referrer">' : letter) + "</span>";
}
function kindName(kind, free) {
  var k = { lesson: "Курс", material: "Материалы", prompt: "Промпты", resource: "Подборка", agent: "AI-офис", marathon: "Марафон", post: "Пост",
    skill: "Скиллы Claude", plugin: "Плагины Claude", cskill: "Скиллы Codex", cplugin: "Плагины Codex", guide: "Памятка", free: "FreeBot-марафон" }[kind] || "C&C";
  if (kind === "guide") return k;
  return k + (free ? ", бесплатно" : ", для резидентов");
}
// Vector covers. Each SVG keeps its own paint servers, including when a sheet is open.
var sceneId=0;
var motionWatcher = null;
var reducedMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)");
var movieMap={signpost:"compass",tools:"blocks",code:"knot",book:"book",cap:"book",parser:"city",magnifier:"city",chats:"chat",chat:"chat",pen:"pen"};
function motionSource(path){return path;}
function canPlayMotion(){
  return !(reducedMotion && reducedMotion.matches) && !(navigator.connection && navigator.connection.saveData);
}
function watchMotion(){
  if(motionWatcher) motionWatcher.disconnect();
  var containers=document.querySelectorAll(".art, .family-cover");
  function toggle(node,on){
    var active=on && !document.hidden && !node.closest(".sheet:not(.show)") && canPlayMotion();
    node.classList.toggle("in-view",active);
    var video=node.querySelector("video[data-movie]");
    if(!video) return;
    if(active) {
      if(!video.getAttribute("src")) video.src=motionSource(video.dataset.movie);
      if(video.paused) {var play=video.play(); if(play) play.catch(function(){});}
    } else if(!video.paused) video.pause();
  }
  if("IntersectionObserver" in window){
    motionWatcher=new IntersectionObserver(function(entries){
      entries.forEach(function(entry){toggle(entry.target, entry.isIntersecting && entry.intersectionRatio>=.12);});
    },{threshold:[0,.12]});
    containers.forEach(function(node){motionWatcher.observe(node);});
  } else containers.forEach(function(node){toggle(node,false);});
}
document.addEventListener("visibilitychange",function(){
  if(document.hidden) document.querySelectorAll("video[data-movie]").forEach(function(v){if(!v.paused)v.pause();});
  else watchMotion();
});
if (reducedMotion && reducedMotion.addEventListener) reducedMotion.addEventListener("change",watchMotion);
function scene(icon, seed) {
  var name=movieMap[icon];
  if(typeof name==="string" && window.HTMLVideoElement && document.createElement("video").canPlayType("video/mp4")) {
    var path="media/"+name;
    return '<video aria-hidden="true" class="scene-film" muted loop playsinline preload="none" poster="'+esc(motionSource(path+".jpg"))+'" data-movie="'+path+'.mp4"></video>';
  }
  var uid="art"+(++sceneId)+"-", art="", n=Number(seed)||0;
  function paint(id){return 'url(#'+uid+id+')';}
  function many(size, draw){return Array.from({length:size},function(_,i){return draw(i);}).join("");}
  function group(transform,children,cls){return '<g transform="'+transform+'" class="'+(cls||'')+'">'+children+'</g>';}
  function path(d,fill,stroke,width,attrs){
    return '<path d="'+d+'" fill="'+(fill||"none")+'" stroke="'+(stroke||"none")+'" stroke-width="'+(width||1)+'" '+(attrs||"")+'/>';
  }
  function orb(x,y,r,fill,cls){
    return '<circle cx="'+x+'" cy="'+y+'" r="'+r+'" fill="'+(fill||paint("metal"))+'" class="'+(cls||'')+'"/>';
  }
  function ellipse(x,y,rx,ry,stroke,w,attrs){
    return '<ellipse cx="'+x+'" cy="'+y+'" rx="'+rx+'" ry="'+ry+'" fill="none" stroke="'+stroke+'" stroke-width="'+w+'" '+(attrs||'')+'/>';
  }
  function textAt(x,y,v,size,c){
    return '<text x="'+x+'" y="'+y+'" text-anchor="middle" fill="'+(c||"#fff")+'" font-size="'+size+'" font-weight="550" letter-spacing="1.8">'+v+'</text>';
  }
  var silver=paint('silver'), dark=paint('graphite'), ice=paint('glass');
  var defs='<defs>'+
    '<linearGradient id="'+uid+'silver" x1="0" y1="0" x2="1" y2=".3"><stop stop-color="#777"/><stop offset=".23" stop-color="#fff"/><stop offset=".38" stop-color="#999"/><stop offset=".58" stop-color="#eee"/><stop offset=".86" stop-color="#656565"/><stop offset="1" stop-color="#ddd"/></linearGradient>'+
    '<linearGradient id="'+uid+'graphite" x2=".3" y2="1"><stop stop-color="#777"/><stop offset=".3" stop-color="#343434"/><stop offset="1" stop-color="#090909"/></linearGradient>'+
    '<linearGradient id="'+uid+'glass" x2=".8" y2="1"><stop stop-color="#fff"/><stop offset=".55" stop-color="#e4e4e4"/><stop offset="1" stop-color="#808080"/></linearGradient>'+
    '<radialGradient id="'+uid+'metal" cx=".35" cy=".18" r=".86"><stop stop-color="#fff"/><stop offset=".24" stop-color="#dedede"/><stop offset=".49" stop-color="#808080"/><stop offset=".56" stop-color="#161616"/><stop offset=".8" stop-color="#353535"/><stop offset="1" stop-color="#ddd"/></radialGradient>'+
    '<radialGradient id="'+uid+'light"><stop stop-color="#fff" stop-opacity=".55"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient></defs>';
  function orbit(){
    return many(64,function(i){
      var a=i*Math.PI/32, x=300+83*Math.cos(a),y=125+48*Math.sin(a)-24*Math.cos(a);
      return group('rotate('+(i*5.625+37+n*3)+' '+x+' '+y+')',ellipse(x,y,34,53,silver,1.3,'opacity="'+(.48+.42*Math.sin(a+1.5))+'"'));
    });
  }
  function cube(x,y,size,white){
    return group('translate('+x+' '+y+') scale('+size+')',
      path('M0 0L45 22 0 44-45 22Z',white?ice:dark,silver,.9)+
      path('M-45 22L0 44V96L-45 74Z',white?'#a0a0a0':'#202020',silver,.85)+
      path('M0 44L45 22V74L0 96Z',white?'#e4e4e4':dark,silver,.85));
  }
  function mapLines(){
    return many(14,function(i){
      var y=75+i*14;
      return path('M-5 '+y+' Q98 '+(y-63)+' 198 '+(y-34)+' T380 '+(y-32)+' T610 '+(y-65),'','#fff',.8,'opacity=".10"');
    });
  }
  function page(i,side){
    var y=96-i*10, x=114-i*6;
    return group('translate(300 0) scale('+side+' 1)',
      path('M0 114Q35 '+(y-51)+' '+x+' '+(y-26)+'L'+(x+10)+' '+(y+70)+'Q46 '+(y+36)+' 0 211Z',
        i===4?ice:dark,silver,1.15)+
      (i===4?many(7,function(k){return path('M14 '+(109+k*10)+'Q39 '+(57+k*12)+' 79 '+(61+k*12),'','#333',k?1.4:4,'opacity=".69"');}):""));
  }
  if (icon==="signpost" || icon==="magnifier" || icon==="parser") {
    var road='M-10 207 C83 209 83 92 173 116 S250 227 332 163 S388 41 460 72 S534 106 614 21';
    art=mapLines()+path(road,'','#111',13)+path(road,'',silver,5)+path(road,'','#fff',2.4,'stroke-dasharray="2 8" class="trace"');
    [[95,157],[173,116],[276,188],[332,163],[435,66],[538,84]].forEach(function(pt,i){
      art+=orb(pt[0],pt[1],11,'#181818')+orb(pt[0],pt[1],7)+textAt(pt[0],pt[1]+24,'0'+(i+1),10,'#bbb');
    });
    art+=ellipse(332,163,43,12,'#eee',1,'class="signal"')+ellipse(332,163,28,8,'#bbb',1)+orb(332,163,38,paint("light"));
    art+=group("translate(332 151)",group("",path("M0 0 C-7 -16 -46 -54 -46 -80 A46 46 0 1 1 46 -80 C46 -54 7 -16 0 0Z",silver,"#eee")+
      orb(0,-80,28,"#111")+orb(0,-80,21,dark)+path("M-12 -75L13 -92 4 -65-1 -77Z","#fff"),"float"));
    if(icon!=="signpost") art+=group("translate(178 110)",many(3,function(i){return ellipse(0,0,i*20+31,i*20+31,"#ccc",1,'opacity=".42"');})+path('M0 0L-64 -25A69 69 0 0 1 -21 -65Z',paint("light")),"radar");
  } else if (icon==="tools" || icon==="server" || icon==="form") {
    art=many(9,function(i){return path('M'+(i*70-200)+' 245l470 -235M'+(i*70+200)+' 245L'+(i*70-270)+' 10','','#333',1);});
    art+=cube(300,74,1,false)+cube(243,101,1,false)+cube(357,101,1,true)+cube(300,130,1,false);
    art+=group("",cube(300,12,1.05,true)+path('M286 60l-10 4 10 14M314 60l10 4-10 14M304 61l-8 22','','#121212',2.2),"float");
    art+=orb(192,91,12)+orb(424,144,6);
  } else if(icon==="book" || icon==="cap" || icon==="document"){
    art=ellipse(300,185,170,41,"#555",.8);
    for(var i=0;i<5;i++) art+=group("",page(i,1)+page(i,-1),i===4?"pages":"");
    art+=path("M300 116v95l18 -17v-96Z",dark,silver,.7)+orb(300,51,12)+orb(300,51,41,paint("light"));
  } else if(icon==="pen" || icon==="magic" || icon==="palette"){
    art=path('M0 192 C138 238 249 23 165 73 S60 239 231 167 Q299 134 251 177 T302 178','','#777',1.5)+
      path('M0 192 C138 238 249 23 165 73 S60 239 231 167 Q299 134 251 177 T302 178','','#fff',2,'stroke-dasharray="80 450" class="ink"')+
      group("translate(302 178) rotate(44)",group("",path("M-23 -250H23V-70H-23Z",dark,silver)+path("M-24 -83H24V-68H-24Z",silver,"#ccc")+
        path("M-17 -68L-22 -35 0 0 22 -35 17 -68Z",silver,"white")+path("M0 0V-38","","#111",1.3)+orb(0,-38,3,'#151515'),"float"))+orb(302,178,4,"#fff");
  } else if(icon==="rocket" || icon==="run"){
    art=many(20,function(i){return path('M'+(i*30-75)+' 252l150 -150','','#797979',.8,'opacity=".35"');})+
      group("",path("M160 143L411 26 327 213 277 151 245 195 240 158Z",ice,"#fafafa")+
        path("M240 158L411 26 277 151 245 195Z",dark,silver)+path("M160 143L411 26 240 158Z",silver,"#fff"),"flight");
  } else if(icon==="chat" || icon==="chats" || icon==="bot"){
    art=group("translate(177 93)",path("M16 0H147Q169 0 169 20V73Q169 94 147 94H46L20 115 24 94Q0 94 0 74V22Q0 0 16 0Z",dark,silver)+
      path("M27 33H107M27 49H85M27 65H117","","#ddd",4))+
      group("translate(259 36)",group("",path("M16 0H147Q169 0 169 20V73Q169 94 147 94L150 113 125 94H20Q0 94 0 74V22Q0 0 16 0Z",ice,silver)+
        many(3,function(i){return orb(56+i*29,48,9,dark,"dot"+i);}),"float"));
  } else if(icon==="globe" || icon==="lock" || icon==="shield") {
    art=orb(300,125,94,dark)+many(10,function(i){return ellipse(300,125,9*i+5,94,silver,.85);})+
      many(9,function(i){var a=(i+1)*Math.PI/10;return ellipse(300,125+94*Math.cos(a),94*Math.sin(a),12*Math.sin(a),"#bbb",.85);})+
      group("rotate(-24 300 125)",ellipse(300,125,165,32,silver,2)+orb(448,111,12));
  } else {
    art=group("",orbit(),"twine")+orb(300,124,31,paint("light"))+orb(300,124,14)+orb(127,149,7)+orb(467,72,11);
  }
  var guides=path("M24 28h12m-6 -6v12M564 28h12m-6 -6v12M24 222h12m-6 -6v12M564 222h12m-6 -6v12","","#777",1);
  return '<svg class="scene" viewBox="0 0 600 250" aria-hidden="true" focusable="false" xmlns="http://www.w3.org/2000/svg">'+defs+guides+art+'</svg>';
}
function lessonArt(item,locked) {
  return '<div class="art'+(locked?' locked':'')+'">'+scene(item.icon,item.id)+
    (locked?'<span class="lockmark">'+ic("lock")+'Для резидентов</span>':"")+'</div>';
}

function logo(cls) { return '<span class="ava logo' + (cls ? " " + cls : "") + '">' + BIRD + "</span>"; }
function empty(icon, text, action) {
  return '<div class="empty">' + ic(icon) + "<p>" + esc(text) + "</p>" + (action || "") + "</div>";
}
function membersText(n) { return n > 0 ? n + " " + plural(n, "участник", "участника", "участников") : "Закрытое сообщество"; }

// ---------- Главная ----------

// Static covers from the publishers. New images supplied in the admin panel take priority.
var siteCovers = {"awwwards":"jpeg","refero":"png","21st":"png","3dicons":"jpeg","coolors":"png","fontshare":"jpeg",
  "googlefonts":"png","realtimecolors":"png","shadcn":"png","solar":"png","tweakcn":"png"};
function coverSource(m){
  var hit=/^img\/picks\/([a-z0-9]+)\.jpg$/.exec(m);
  if(hit && siteCovers[hit[1]]) m="img/sites/"+hit[1]+"."+siteCovers[hit[1]];
  return esc(m);
}
function gallery(media,id){
  if (!media || !media.length) return "";
  return '<div class="gal"><div class="gal-track drag" data-gal="'+id+'">'+media.map(function(m,i){
    return '<button class="web-shot" data-zoom="'+i+'" aria-label="Увеличить обложку '+(i+1)+'"><img loading="lazy" src="'+coverSource(m)+'" alt="Превью '+(i+1)+'" draggable="false"></button>';
  }).join("")+'</div>'+(media.length>1?'<span class="gal-count">1 / '+media.length+'</span><div class="gal-btns"><button data-shift="-1" aria-label="Предыдущий сайт">‹</button><button data-shift="1" aria-label="Следующий сайт">›</button></div>':"")+'</div>';
}
function galleryClick(t) {
  var el = t.closest("[data-shift],[data-zoom]");
  if (!el) return false;
  var track=el.closest(".gal").querySelector(".gal-track");
  if (el.hasAttribute("data-shift")) {
    var width=track.clientWidth, n=track.children.length;
    var index=(Math.round(track.scrollLeft/Math.max(1,width))+n+Number(el.dataset.shift))%n;
    track.scrollTo({left:width*index,behavior:window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches?"auto":"smooth"});
  } else {
    var preview=document.createElement("dialog");
    preview.className="zoom-view";
    preview.innerHTML='<button autofocus aria-label="Закрыть превью">×</button>';
    var pic=el.querySelector("img").cloneNode();
    pic.loading="eager";
    preview.appendChild(pic);
    preview.addEventListener("close",function(){preview.remove();});
    preview.addEventListener("click",function(){preview.close();});
    document.body.appendChild(preview);
    if(preview.showModal) preview.showModal(); else {preview.remove();sheet('<img style="width:100%" alt="Превью" src="'+esc(pic.src)+'">');}
  }
  return true;
}
function paper(item) {
  var title=item.title, n=(item.id%5);
  var type=/цен|оплат|доход/i.test(title)?"sum":/чек|бриф|договор/i.test(title)?"checklist":/сайт|дизайн|портфолио/i.test(title)?"layout":"article";
  return '<div class="paper-scene variant-'+n+'" aria-hidden="true"><div class="paper '+type+'"><div class="folio"><strong>C&amp;C</strong><span>№ '+pad2(item.id)+'</span></div><b>'+esc(title)+'</b><div class="paper-lines">' +
    [85,64,92,77,54].map(function(w,i){return '<i style="width:'+w+'%">'+(type==="checklist" && i<3?"✓":"")+'</i>';}).join("")+
    '</div></div></div>';
}
function library(kind,items){
  var sites=kind==="resource";
  return '<section class="view library"><h1>'+(sites?"Сайты и ресурсы":"Материалы")+'</h1>'+
    '<div class="seg lib-tabs"><button data-go="list/material" class="'+(sites?"":"on")+'">Материалы</button><button data-go="list/resource" class="'+(sites?"on":"")+'">Сайты и ресурсы</button></div>'+
    '<p class="lead">'+(sites?"Выбери подборку. Листай обложки и нажми на изображение, чтобы рассмотреть его.":"Брифы, инструкции и примеры для работы с клиентом.")+'</p>'+
    (!resident()?'<button class="course-join" data-go="join">'+ic("lock")+'Открыть всю библиотеку'+ic("chev")+'</button>':"")+
    '<div class="lib-grid">'+items.map(function(item){
      var hasPic=item.media&&item.media.length;
      return '<article class="lib-card">'+(hasPic?gallery(item.media,item.id):'<button class="paper-open" aria-label="'+esc(item.title)+'" data-item="'+item.id+'">'+paper(item)+'</button>')+
        '<button class="lib-caption" data-item="'+item.id+'"><span class="lib-label">'+(item.locked?ic("lock")+"Для резидентов":item.done?ic("check")+"Прочитано":item.minutes?item.minutes+" мин":"Открыто")+
        '</span><b>'+esc(item.title)+'</b><span>'+esc(item.subtitle)+'</span>'+ic("chev")+'</button></article>';
    }).join("")+'</div></section>';
}

function lessonPost(l) {
  return '<article class="post">' + logo() + "<div>" +
    '<div class="post-meta"><b>C&amp;C</b>' + kindName("lesson", l.free) + "</div>" +
    "<h3>" + esc(l.title) + "</h3>" + lessonArt(l, l.locked) +
    '<button class="pill" data-item="' + l.id + '">' + (l.locked ? "Что внутри" : l.done ? "Перечитать" : "Читать") + "</button></div></article>";
}
function pickPost(p) {
  return '<article class="post">' + logo() + "<div>" +
    '<div class="post-meta"><b>C&amp;C</b>Подборка' + (p.locked ? ", для резидентов" : "") + "</div>" +
    "<h3>" + esc(p.title) + "</h3>" + (p.subtitle ? '<p class="post-text">' + esc(p.subtitle) + "</p>" : "") +
    gallery(p.media, p.id) +
    '<button class="pill" data-item="' + p.id + '">' + (p.locked ? "Что в подборке" : "Смотреть подборку") + "</button></div></article>";
}
function navPost() {
  return '<article class="post">' + logo() + "<div>" +
    '<div class="post-meta"><b>C&amp;C</b>Навигация, для новичков</div>' +
    "<h3>Ты здесь впервые? Начни отсюда</h3>" +
    '<p class="post-text">От первого урока до первого клиента. Узнай, с чего начать и что делать дальше.</p>' +
    '<div class="art">' + scene("signpost") + "</div>" +
    '<button class="pill" data-go="nav">Открыть навигацию</button></div></article>';
}
function homeFeed() {
  var lessons = S.boot.lessons;
  var free = lessons.filter(function (l) { return l.free; });
  var closed = lessons.filter(function (l) { return !l.free; }).slice(0, 3);
  var list = free.slice(0, 6).concat(closed);
  var picks = (S.boot.picks || []).filter(function (p) { return p.media && p.media.length; });
  var out = [navPost()], k = 0;
  list.forEach(function (l, i) {
    out.push(lessonPost(l));
    if (picks[k]) out.push(pickPost(picks[k++]));
  });
  while (picks[k]) out.push(pickPost(picks[k++]));
  return out.join("");
}

function bindGalleries() {
  document.querySelectorAll(".gal-track").forEach(function (t) {
    var count = t.parentNode.querySelector(".gal-count");
    if (!count) return;
    var n = t.children.length;
    t.addEventListener("scroll", function () {
      var i = Math.round(t.scrollLeft / Math.max(1, t.clientWidth));
      count.textContent = (i + 1) + " / " + n;
    }, { passive: true });
  });
}

function nextLesson() {
  var ls = S.boot.lessons;
  return ls.filter(function (l) { return !l.locked && !l.done; })[0] || ls[0];
}

// Единый каталог для меню, поиска и недавних разделов.
var FAMILY_GROUPS = [
  ["", [
    ["", "home", "Главная"], ["categories", "grid", "Категории"],
    ["community", "users", "Сообщество", "Тарифы и доступ к команде"]
  ]],
  ["Обучение", [
    ["nav", "signpost", "С чего начать", "Первые шаги в C&C"],
    ["course", "cap", "Курс", "Программа и мой прогресс"],
    ["marathon", "run", "Марафон", "Первый заказ"],
    ["free", "rocket", "Первый проект", "Сайт или бот за 1–2 дня"],
  ]],
  ["Инструменты", [
    ["@parser", "parser", "Парсер клиентов", "Найти бизнес без сайта или бота"],
    ["@clients", "case", "Мои клиенты", "Контакты, переписка и статусы"],
    ["list/agent", "users", "AI-офис", "Помощники под задачу"],
    ["skills", "bolt", "Скиллы", "Для Claude Code и Codex"],
    ["plugins", "plug", "Плагины", "Расширения для работы"]
  ]],
  ["Библиотека", [
    ["list/material", "doc", "Материалы", "Бриф, договор и сдача работы"],
    ["list/prompt", "magic", "Промпты", "Готовые запросы для ИИ"],
    ["list/resource", "palette", "Ресурсы", "Дизайн, шрифты и иконки"],
    ["chat", "chats", "Чат резидентов", "Общение и поддержка"]
  ]]
];
function catalogLinks() {
  var links = [].concat.apply([], FAMILY_GROUPS.map(function (g) { return g[1]; }));
  if (isAdmin()) links.push(["admin", "shield", "Админ-панель"]);
  return links;
}

function railHtml() {
  var r = route();
  var current = r.name === "join" ? "community" : r.name === "list" ? "list/" + r.arg : r.name;
  return '<button class="wordmark" data-nav="">' + BIRD + 'C&amp;C Family</button><div class="rail-scroll">' +
    FAMILY_GROUPS.map(function (group) {
      return (group[0] ? '<small>' + group[0] + '</small>' : "") + group[1].map(function (v) {
        return '<button data-nav="' + v[0] + '"' + (current === v[0] ? ' aria-current="page"' : '') + '>' + ic(v[1]) + v[2] + '</button>';
      }).join("");
    }).join("") + (isAdmin() ? '<button data-nav="admin">' + ic("shield") + 'Админ-панель</button>' : "") +
    '</div><button class="rail-profile" data-nav="profile">' + avatar() + '<span><b class="notr">' + esc(me().name) +
    '</b><small>' + (isAdmin() ? "Администратор" : resident() ? "Резидент" : "Гость") + '</small></span></button>';
}

function historyKey() { return "cc_sections_" + me().id; }
function recentLinks() {
  var ids, links = catalogLinks();
  try { ids = JSON.parse(localStorage.getItem(historyKey()) || "[]"); } catch (_) {}
  return (Array.isArray(ids) ? ids.slice(0,3) : []).map(function (id) {
    return links.find(function (l) { return l[0] === id; });
  }).filter(Boolean);
}
function visit(id) {
  if (!id || id === "categories" || !catalogLinks().some(function (l) { return l[0] === id; })) return;
  var ids = recentLinks().map(function (v) { return v[0]; }).filter(function (k) { return k !== id; });
  try { localStorage.setItem(historyKey(), JSON.stringify([id].concat(ids).slice(0,3))); } catch (_) {}
}
function sectionRow(r) {
  return '<button class="section-row" data-nav="' + esc(r[0]) + '">' + ic(r[1]) +
    '<span class="row-text"><b>' + esc(r[2]) + '</b><span>' + esc(r[3]) + '</span></span>' + ic("chev") + '</button>';
}
function searchButton(wide) {
  return '<button class="find' + (wide ? " wide" : "") + '" data-find aria-label="Поиск">' +
    ic("magnifier") + (wide ? "Поиск по C&amp;C Family" : "") + '</button>';
}
function finder() {
  var data = catalogLinks().slice(1).concat(S.boot.lessons.concat(S.boot.picks || []).map(function (item) {
    return ["item/" + item.id, item.locked ? "lock" : "doc", item.title, kindName(item.kind, item.free)];
  }));
  sheet('<div class="find-head"><h2>Поиск</h2><button data-dismiss aria-label="Закрыть">' + ic("close") + '</button></div>' +
    '<input id="query" type="search" aria-label="Поиск" placeholder="Раздел, урок или подборка" autocomplete="off">' +
    '<div id="matches" aria-live="polite"></div>');
  var input = $("#query");
  input.oninput = function () {
    var q = input.value.toLowerCase().trim().replace(/ё/g,"е");
    $("#matches").innerHTML = data.filter(function (l) {
      return l.slice(2).join(" ").toLowerCase().replace(/ё/g,"е").includes(q);
    }).map(sectionRow).join("") || '<p class="muted">Ничего не найдено. Попробуйте другое слово.</p>';
    if (window.ccTranslate) window.ccTranslate();
  };
  input.oninput();
  input.focus();
}

function sidePanel() {
  var links = recentLinks(), picks = (S.boot.picks || []).filter(function (p) { return p.media && p.media.length; });
  var defaults = catalogLinks().filter(function (l) { return ["nav","marathon","list/material"].includes(l[0]); });
  return '<aside class="right-pane">' + searchButton(true) + '<h2>' + (links.length ? "Недавние" : "Быстрый доступ") +
    '</h2>' + (links.length ? links : defaults).map(sectionRow).join("") +
    (picks.length ? '<button class="find-head" data-go="list/resource"><h2>Подборки</h2>' + ic("arrow") +
      '</button><div class="thumbs">' + picks.slice(0,3).map(function (v) {
        return '<button data-item="' + v.id + '" title="' + esc(v.title) + '"><img src="' + coverSource(v.media[0]) + '" alt=""><span>'+esc(v.title)+'</span>'+ic("chev")+'</button>';
      }).join("") + '</div>' : "") + '</aside>';
}

// Видеофайл подключается после получения обложки. Картинка остаётся запасным вариантом.
var COVER_VIDEO = "";
function cover(inside) {
  return '<button class="family-cover" ' + (inside ? 'data-inside' : 'data-go="' + (resident() ? "community" : "join") + '"') +
    '><img src="media/family.png" fetchpriority="high" alt="">' +
    (COVER_VIDEO && !(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) ?
      '<video muted loop playsinline preload="none" poster="media/family.png" data-movie="' + esc(COVER_VIDEO) + '" aria-hidden="true"></video>' : "") +
    '<span class="cover-caption">' + ic("users") + '<span>' + membersText(S.boot.community.members) +
    '<small>Количество мест ограничено</small></span></span><b>' + (inside ? "Что внутри" : ic("arrow")) + '</b></button>';
}
function viewHome() {
  var next = nextLesson(), started = S.boot.lessons.some(function (l) { return l.done; });
  var action = !resident() ? ["join", "Вступить в C&C Family", "bolt"] :
    (next && !next.done && !next.locked ? ["item/" + next.id, started ? "Продолжить курс" : "Начать курс", "play"] :
    ["@parser", "Найти клиентов", "parser"]);
  return '<div class="home-layout"><section class="view family-home"><div class="greeting"><h1>Привет, ' + esc(me().name || "друг") +
    '</h1>' + searchButton(false) + '<button class="ava-btn" data-nav="profile" aria-label="Профиль">' + avatar() +
    '</button></div>' + cover(false) +
    (resident() ? '<button class="family-action" data-nav="' + action[0] + '">' + ic(action[2]) + esc(action[1]) + '</button>' :
      '<button class="family-action join-primary" data-nav="join">' + ic("bolt") + '<span>' + esc(action[1]) + '</span>' + ic("arrow") + '</button>') +
    '<div class="shortcuts"><button data-nav="categories">' + ic("grid") + 'Все категории</button>' +
    '<button data-nav="course">' + ic("cap") + (resident() ? "Программа курса" : "Начать курс") + '</button>' +
    (action[0] === "@parser" ? '<button data-nav="@clients">' + ic("case") + 'Мои клиенты' :
      '<button data-nav="@parser">' + ic("parser") + 'Найти клиентов') +
    '</button></div><h2 class="feed-title">Лента</h2>' + homeFeed() + '</section>' + sidePanel() + '</div>';
}

function courseStart() {
  var lessons = S.boot.lessons, c = S.boot.counts;
  return '<button class="course-start" data-go="course"><span>' + ic("cap") + 'Курс' + ic("arrow") + '</span>' +
    '<small>' + c.modules + ' ' + plural(c.modules,"модуль","модуля","модулей") +
    '<span>' + lessons.length + ' ' + plural(lessons.length,"урок","урока","уроков") + '</span></small>' +
    '<span class="segs">' + lessons.map(function (l) { return '<i class="' + (l.done ? "d" : "") + '"></i>'; }).join("") + '</span></button>';
}


// ---------- Категории ----------

function viewCategories() {
  var c = S.boot.counts, mara = S.boot.marathon;
  var tile = function (go, icon, title, sub, cls, flag) {
    return '<button class="tile' + (cls ? " " + cls : "") + '" ' + go + '><div class="tile-top">' + ic(icon) + ic("arrow", "arr") + "</div><div><h3>" + title + "</h3><p>" + sub + "</p></div>" + (flag || "") + "</button>";
  };
  return '<section class="view directory"><div class="greeting"><h1>Категории</h1>' + searchButton(false) + '</div>' +
    courseStart() + '<div class="tiles">' +
    tile('data-nav="@parser"', "parser", "Парсер клиентов", "Без сайта или бота", "tall parser-tile", '<div class="art">'+scene("parser")+'</div>') +
    tile('data-nav="@clients"', "case", "Мои клиенты", "Контакты и статусы") +
    tile('data-go="nav"', "signpost", "С чего начать", "Пошаговый план") +
    tile('data-go="community"', "users", "C&C Family", "Что внутри, доступ и тарифы", "wide") +
    tile('data-go="free"', "rocket", "Первый проект", "Собери первый сайт или бот") +
    tile('data-go="marathon"', "run", "Марафон", "Практика, " + mara.total + " " + plural(mara.total, "день", "дня", "дней") + ", первый день бесплатно") +
    tile('data-go="skills"', "bolt", "Скиллы", ((c.skill || 0) + (c.cskill || 0)) + " " + plural((c.skill || 0) + (c.cskill || 0), "скилл", "скилла", "скиллов") + " для Claude и Codex") +
    tile('data-go="plugins"', "plug", "Плагины", ((c.plugin || 0) + (c.cplugin || 0)) + " " + plural((c.plugin || 0) + (c.cplugin || 0), "плагин", "плагина", "плагинов") + " для Claude и Codex") +
    tile('data-go="list/prompt"', "magic", "Промпты", c.prompt + " " + plural(c.prompt, "промпт", "промпта", "промптов") + " под задачи") +
    tile('data-go="list/material"', "doc", "Материалы", (c.material || 0) + " " + plural(c.material || 0, "материал", "материала", "материалов") + ": бриф, договор, деплой") +
    tile('data-go="list/resource"', "palette", "Ресурсы", "Референсы, шрифты, иконки") +
    tile('data-go="list/agent"', "users", "AI-офис", (c.agent || 0) + " " + plural(c.agent || 0, "помощник", "помощника", "помощников") + " с готовыми ролями") +
    tile('data-go="chat"', "chats", "Чат резидентов", "Помогаем друг другу, общаемся и делимся результатами", "wide", resident() ? "" : '<span class="flag">' + ic("lock") + "по заявке</span>") +
    "</div></section>";
}

// ---------- Курс и разделы (как у SGX) ----------

var SECTIONS = {
  lesson: { title: "Курс", icon: "cap", unit: ["урок", "урока", "уроков"], numbers: "Курс в цифрах",
    lead: "Вайбкодинг с нуля: от первого промпта до сайта, за который платят. Сайты, боты, поиск клиентов и сдача работы." },
  material: { title: "Материалы", icon: "doc", unit: ["материал", "материала", "материалов"], numbers: "Раздел в цифрах",
    lead: "Бриф, чек-лист сдачи, конструктор цены, штрафы и разборы реальных задач." },
  prompt: { title: "Промпты", icon: "magic", unit: ["промпт", "промпта", "промптов"], numbers: "Раздел в цифрах",
    lead: "Проверенные постановки задач: копируй, подставляй своё и получай результат с первого раза." },
  agent: { title: "AI-офис", icon: "users", unit: ["помощник", "помощника", "помощников"], numbers: "Раздел в цифрах",
    lead: "Помощники с готовыми ролями. Вставь роль в проект Claude или ChatGPT — и у тебя есть продажник, верстальщик и тестировщик." },
  resource: { title: "Ресурсы", icon: "palette", unit: ["подборка", "подборки", "подборок"], numbers: "Раздел в цифрах",
    lead: "Где брать референсы, компоненты, шрифты, иконки, цвета и анимации." }
};
function pad2(n) { return n < 10 ? "0" + n : String(n); }
function sectionItems(kind) {
  if (kind === "lesson") return S.boot.lessons;
  return S.cache["list:" + kind];
}
function viewSection(kind) {
  var meta = SECTIONS[kind];
  if (!meta) return viewNotFound();
  var items = sectionItems(kind);
  if (!items) {
    api("/api/content?kind=" + kind).then(function (d) { S.cache["list:" + kind] = d.items; render(); }).catch(showError);
    return '<section class="view"><h1>' + meta.title + '</h1><div class="skel" style="height:240px;margin-top:16px"></div></section>';
  }
  if (kind==="resource" || kind==="material") return library(kind,items);
  var groups = [];
  items.forEach(function (l) {
    var name = l.module || meta.title, g = groups[groups.length - 1];
    if (!g || g.name !== name) groups.push(g = { name: name, items: [] });
    g.items.push(l);
  });
  var free = items.filter(function (l) { return l.free; });
  var locked = items.filter(function (l) { return l.locked; });
  var done = items.filter(function (l) { return l.done; }).length;
  var u = meta.unit, R = resident();
  var gw = kind === "lesson" ? ["модуль", "модуля", "модулей"] : ["раздел", "раздела", "разделов"];
  var sub = (groups.length > 1 ? groups.length + " " + plural(groups.length, gw[0], gw[1], gw[2]) + ", " : "") +
    items.length + " " + plural(items.length, u[0], u[1], u[2]) + (free.length && !R ? ", " + free.length + " бесплатно" : "");
  var where = function (l) {
    var g = groups.filter(function (x) { return x.items.indexOf(l) >= 0; })[0];
    return (kind === "lesson" ? "Урок " + (g.items.indexOf(l) + 1) + ", " : "") + (g.name === meta.title ? (l.subtitle || "") : g.name);
  };
  var numbers = '<div class="card nums"><h3>' + meta.numbers + '</h3><div class="nums-row">' +
    (groups.length > 1 ? '<div><b>' + groups.length + "</b><span>" + plural(groups.length, gw[0], gw[1], gw[2]) + "</span></div>" : "") +
    "<div><b>" + items.length + "</b><span>" + plural(items.length, u[0], u[1], u[2]) + "</span></div>" +
    (R ? "<div><b>" + done + "</b><span>пройдено</span></div>" : "<div><b>" + free.length + "</b><span>бесплатно</span></div>") + "</div>" +
    (items.length > 30 ? '<div class="segs bar"><i class="' + (R ? "d" : "f") + '" style="flex:0 0 ' + Math.round((R ? done : free.length) / items.length * 100) + '%"></i><i></i></div>' :
      '<div class="segs">' + items.map(function (l) { return '<i class="' + (l.done ? "d" : !l.locked ? "f" : "") + '"></i>'; }).join("") + "</div>") +
    '<p class="muted small">' + (R ? "Пройдено " + done + " из " + items.length : free.length + " из " + items.length + " открыты бесплатно") + "</p></div>";
  var start = kind !== "lesson" && !R && free.length ? "<h2>Начать бесплатно</h2><div class=\"cards\">" + free.map(function (l) {
    return '<button class="lcard" data-item="' + l.id + '"><span class="sq">' + ic(l.done ? "check" : "doc") + '</span><span class="row-text"><b>' + esc(l.title) + "</b><span>" + esc(where(l)) + "</span></span></button>";
  }).join("") + "</div>" : "";
  var more = !R && locked.length ? '<div class="card more"><h3>Ещё ' + locked.length + " " + plural(locked.length, u[0], u[1], u[2]) + ' для резидентов</h3><p class="muted">Открой описание и посмотри, что входит в программу.</p><button class="btn main" data-go="join">Получить доступ</button></div>' : "";
  var list = groups.map(function (g) {
    return "<h2>" + esc(g.name) + '</h2><div class="cards">' + g.items.map(function (l, k) {
      var st = l.done ? "Пройдено" : l.locked ? "Для резидентов" : l.free && !R ? "Бесплатно" : (l.minutes ? l.minutes + " мин" : "Открыто");
      return '<button class="nrow' + (l.locked ? " lock" : "") + (l.done ? " done" : "") + '" data-item="' + l.id + '"><span class="num">' + pad2(k + 1) + '</span><span class="row-text"><b>' + esc(l.title) + "</b><span>" + st + '</span></span><span class="row-end">' + ic(l.done ? "check" : l.locked ? "lock" : "play") + "</span></button>";
    }).join("") + "</div>";
  }).join("");
  if (kind === "lesson") {
    var next = nextLesson();
    return '<section class="view course-page"><h1>Курс</h1><p class="lead">' + sub + '</p>' +
      '<div class="art course-illustration">'+scene("cap")+'</div>'+
      '<div class="course-progress">Пройдено ' + done + ' из ' + items.length +
      '<div class="segs">' + items.map(function (l) { return '<i class="' + (l.done ? "d" : "") + '"></i>'; }).join("") + '</div></div>' +
      (next && !next.done && !next.locked ? '<button class="family-action" data-item="' + next.id + '">' + ic("play") +
        (done ? "Продолжить курс" : "Начать курс") + "</button>" : "") +
      (locked.length ? '<button class="course-join" data-go="join">' + ic("lock") + "Открыть все уроки" + ic("chev") + "</button>" : "") +
      list + "</section>";
  }
  return '<section class="view section"><h1>' + meta.title + '</h1><p class="lead">' + sub + "</p>" +
    '<div class="art big">' + scene(meta.icon, true) + "</div>" +
    '<p class="sec-lead">' + meta.lead + "</p>" + numbers + start + more + list + "</section>";
}
// ---------- Скиллы и плагины (как у SGX) ----------

var AUTHOR = "Авторские C&C", SITES = "Сайты: UI и UX", TOP = "Главное: Strix и UI Skills";
var CATALOG = {
  skill: { title: "Скиллы", route: "skills", memo: "Скиллы", unit: ["скилл", "скилла", "скиллов"],
    lead: "Готовые навыки для Claude Code и других агентов: ставишь одной командой",
    memoTitle: "Как выбирать скиллы",
    memoText: "Ставь в проект пять-восемь скиллов ровно под задачу, а не всё подряд: лишние занимают память агента и спорят друг с другом. Внутри схемы и готовые наборы." },
  plugin: { title: "Плагины", route: "plugins", memo: "Плагины", unit: ["плагин", "плагина", "плагинов"],
    lead: "Команды, агенты и подключения для Claude Code: ставишь одной командой",
    memoTitle: "Как выбирать плагины",
    memoText: "Начни с трёх-четырёх плагинов, а сервисы подключай только в тех проектах, где они есть. Внутри: чем плагин отличается от скилла и готовые наборы." }
};
function catRow(i) {
  return '<button class="krow' + (i.locked ? " lock" : "") + '" data-item="' + i.id + '"><span class="sq">' + ic("bolt") + '</span><span class="row-text"><b>' + esc(i.title) + "</b><span>" + esc(i.subtitle) + '</span></span><span class="row-end">' + ic(i.locked ? "lock" : "chev") + "</span></button>";
}
function catMore(items, meta) {
  var u = meta.unit;
  return '<button class="krow lock more" data-go="join"><span class="sq">' + ic("lock") + '</span><span class="row-text"><b>Ещё ' + items.length + " " + plural(items.length, u[0], u[1], u[2]) + " для резидентов</b><span>" +
    esc(items.map(function (i, k) { var t = i.subtitle || i.title; return k && /^[А-ЯЁ][а-яё]/.test(t) ? t.charAt(0).toLowerCase() + t.slice(1) : t; }).join(", ")) + '</span></span><span class="row-end">' + ic("lock") + "</span></button>";
}
function platform() {
  if (!S.platform) { try { S.platform = localStorage.getItem("cc_platform") || "claude"; } catch (e) { S.platform = "claude"; } }
  return S.platform;
}
function viewCatalog(base) {
  var codex = platform() === "codex";
  var kind = codex ? "c" + base : base;
  var meta = Object.assign({}, CATALOG[base], codex ? {
    lead: base === "skill" ? "Готовые навыки для Codex: ставишь одной командой или через $skill-installer" :
      "Плагины для Codex: скиллы, подключения и команды, ставятся во вкладке Plugins" } : {});
  var items = S.cache["list:" + kind], guides = S.cache["list:guide"];
  var tabs = '<div class="seg pf"><button class="' + (!codex ? "on" : "") + '" data-act="platform" data-v="claude">Claude Code</button>' +
    '<button class="' + (codex ? "on" : "") + '" data-act="platform" data-v="codex">Codex</button></div>';
  if (!items || !guides) {
    if (!items) api("/api/content?kind=" + kind).then(function (d) { S.cache["list:" + kind] = d.items; render(); }).catch(showError);
    if (!guides) api("/api/content?kind=guide").then(function (d) { S.cache["list:guide"] = d.items; render(); }).catch(showError);
    return '<section class="view"><h1>' + meta.title + '</h1><p class="lead">' + meta.lead + "</p>" + tabs + '<div class="skel" style="height:180px"></div><div class="skel" style="height:300px;margin-top:14px"></div></section>';
  }
  var R = resident(), f = (S.catFilter || {})[kind] || "all";
  var memo = guides.filter(function (g) { return g.module === meta.memo; })[0];
  var groups = [];
  items.forEach(function (i) {
    var name = i.module || meta.title, g = groups.filter(function (x) { return x.name === name; })[0];
    if (!g) groups.push(g = { name: name, items: [] });
    g.items.push(i);
  });
  var free = items.filter(function (i) { return i.free; });
  var chips = [["all", "Все"]].concat(free.length ? [["free","Бесплатные"]] : []).concat(groups.map(function (g) { return [g.name, g.name === SITES ? "Для сайтов" : g.name === TOP ? "Strix и UI Skills" : g.name]; }));
  var groupHtml = function (g) {
    var open = g.items.filter(function (i) { return !i.locked; }), locked = g.items.filter(function (i) { return i.locked; });
    var rows = g.name === AUTHOR || !locked.length ? g.items.map(catRow).join("") : open.map(catRow).join("") + catMore(locked, meta);
    var head = '<h2 class="khead">' + esc(g.name) + "<span>" + g.items.length + "</span></h2>";
    if (g.name === TOP) {
      return '<div class="hl-group top"><span class="hl-tag">' + ic("shield") + 'Самое важное</span>' + head +
        '<p class="muted small">Strix ищет дыры в безопасности с доказательством, UI Skills доводят интерфейс до аккуратного. Ставь первыми.</p><div class="cards">' + rows + "</div></div>";
    }
    if (g.name === SITES) {
      return '<div class="hl-group"><span class="hl-tag">' + ic("star") + 'Главное для сайтов</span>' + head +
        '<p class="muted small">Интерфейс, UX и проверка вёрстки. С этого начинай любой сайт.</p><div class="cards">' + rows + "</div></div>";
    }
    return head + '<div class="cards">' + rows + "</div>";
  };
  var body;
  if (f === "free") body = '<h2 class="khead">Бесплатные<span>' + free.length + '</span></h2><div class="cards">' + free.map(catRow).join("") + "</div>";
  else body = groups.filter(function (g) { return f === "all" || g.name === f; }).map(groupHtml).join("");
  var lockedAll = items.filter(function (i) { return i.locked; }).length;
  return '<section class="view catalog"><h1>' + meta.title + '</h1><p class="lead">' + meta.lead + "</p>" + tabs +
    (memo ? '<div class="card ring memo"><h3>' + ic("doc") + esc(meta.memoTitle) + "</h3><p>" + meta.memoText + '</p><button class="btn main" data-item="' + memo.id + '">Читать памятку</button></div>' : "") +
    '<div class="chips drag">' + chips.map(function (c) { return '<button class="chip' + (c[0] === f ? " on" : "") + '" data-cat="' + kind + '" data-cf="' + esc(c[0]) + '">' + esc(c[1]) + "</button>"; }).join("") + "</div>" +
    body +
    (!R && lockedAll ? '<div class="card more"><h3>Полный доступ для резидентов</h3><p class="muted">' + lockedAll + " " + plural(lockedAll, meta.unit[0], meta.unit[1], meta.unit[2]) +
      ' из этого раздела, включая авторские C&amp;C, открываются после вступления в C&amp;C Family.</p><button class="btn main" data-go="join">Стать резидентом</button></div>' : "") +
    "</section>";
}
function lessonRow(l) {
  var end = l.done ? ic("check") : l.locked ? ic("lock") : (l.minutes ? l.minutes + " мин" : ic("chev"));
  return '<button class="row' + (l.done ? " done" : "") + '" data-item="' + l.id + '"><span class="ava">' + ic(l.done ? "check" : (l.icon || "doc")) + '</span><span class="row-text"><b>' + esc(l.title) + "</b><span>" + esc(l.subtitle) + '</span></span><span class="row-end">' + end + "</span></button>";
}

// ---------- Страница материала ----------

function viewItem(id) {
  var item = S.cache["item:" + id];
  if (!item) {
    api("/api/content/" + id).then(function (d) { S.cache["item:" + id] = d; render(); }).catch(showError);
    return '<section class="view"><div class="skel" style="height:24px;width:60%;margin-top:22px"></div><div class="skel" style="height:190px;margin-top:18px"></div><div class="skel" style="height:220px;margin-top:18px"></div></section>';
  }
  var head = '<div class="crumbs"><span class="ava">' + ic(item.icon || "code") + "</span><b>C&amp;C</b>" + kindName(item.kind, item.free) +
    (item.minutes ? " · " + item.minutes + " мин" : "") + "</div><h1>" + esc(item.title) + "</h1>" +
    (item.subtitle ? '<p class="lead">' + esc(item.subtitle) + "</p>" : "");
  var plain = /^(c?skill|c?plugin|guide|free)$/.test(item.kind);
  if (item.locked) {
    var reason = item.closed_reason;
    return '<section class="view lesson">' + head + (item.media && item.media.length ? gallery(item.media,item.id) : item.kind==="material" ? paper(item) : plain ? "" : lessonArt(item,true)) +
      (item.intro ? '<div class="md"><p>' + inline(esc(item.intro)) + "</p></div>" : "") +
      (item.outline && item.outline.length ? "<h2>Что внутри</h2><ul class=\"outline\">" + item.outline.map(function (o) { return "<li>" + ic("lock") + esc(o) + "</li>"; }).join("") + "</ul>" : "") +

      (reason ? '<div class="locked-card">' + ic("calendar") + "<h3>" + esc(reason) + "</h3><p>Марафон идёт по дню в день: так задания успевают сработать.</p><button class=\"btn main\" data-go=\"marathon\">К марафону</button></div>"
        : '<div class="locked-card">' + ic("lock") + "<h3>" + (item.kind === "lesson" ? "Урок для резидентов" : /skill$/.test(item.kind) && item.module === AUTHOR ? "Авторский скилл C&amp;C" : /plugin$/.test(item.kind) && item.module === AUTHOR ? "Авторский плагин C&amp;C" : "Открыто резидентам") + "</h3><p>Вступи в C&amp;C Family, чтобы продолжить обучение и получить доступ к инструментам, парсеру и чату резидентов.</p><button class=\"btn main\" data-go=\"join\">Стать резидентом</button></div>") +
      "</section>";
  }
  if (item.kind === "free") {
    var last = item.module === "done";
    return '<section class="view lesson">' + head + '<div class="md">' + md(item.body) + "</div>" +
      (last ? (resident() ? '<button class="btn main" data-go="nav">Открыть навигацию</button>' : '<button class="btn glow" data-go="join">' + ic("crown") + "Вступить в C&amp;C Family</button>" +
          '<button class="btn" data-go="community">Что входит</button>') :
        (item.module === "start" ? '<button class="btn" data-act="done" data-id="' + item.id + '">' + (item.done ? ic("check") + "Пройдено" : "Отметить пройденным") + "</button>" : "") +
        '<button class="btn main" data-go="free">К FreeBot-марафону</button>') +
      "</section>";
  }
  var next = item.next;
  var nextBlock = next ? '<p class="next-hint">' + (item.kind === "lesson" ? "В следующем уроке: " : "Дальше: ") + esc(next.subtitle || next.title).replace(/^./, function (c) { return c.toLowerCase(); }) + ".</p>" : "";
  if (/^c?(skill|plugin)$/.test(item.kind)) {
    var isSkill = /skill$/.test(item.kind);
    return '<section class="view lesson">' + head + '<div class="md">' + md(item.body) + "</div>" +
      '<button class="btn" data-act="share" data-id="' + item.id + '">Переслать</button>' +
      '<button class="btn line" data-go="' + (isSkill ? "skills" : "plugins") + '">' + (isSkill ? "Все скиллы" : "Все плагины") + "</button></section>";
  }
  return '<section class="view lesson">' + head + (item.media && item.media.length ? gallery(item.media, item.id) : plain ? "" : lessonArt(item, false)) +
    '<div class="md">' + md(item.body) + "</div>" +
    nextBlock +
    '<button class="btn" data-act="done" data-id="' + item.id + '">' + (item.done ? ic("check") + "Пройдено" : "Отметить пройденным") + "</button>" +
    '<button class="btn" data-act="share" data-id="' + item.id + '">Переслать</button>' +
    (next ? '<button class="btn main" data-item="' + next.id + '"><span class="ell">Дальше: ' + esc(next.title) + "</span></button>" :
      item.kind === "lesson" ? '<button class="btn main" data-go="course">К списку уроков</button>' : "") +
    "</section>";
}

// ---------- FreeBot-марафон: бесплатный старт за 1–2 дня ----------

var FREE_PATHS = [["site", "code", "Сайт", "Лендинг для местного бизнеса. Продаётся проще всего", "Приоритет"],
  ["bot", "bot", "Telegram-бот", "Бот записи для мастера или салона", ""],
  ["dash", "chart", "Дашборд", "Цифры бизнеса на одном экране", ""]];
function freePath() {
  if (S.freePath === undefined) { try { S.freePath = localStorage.getItem("cc_free_path") || ""; } catch (e) { S.freePath = ""; } }
  return S.freePath;
}
function viewFree() {
  if (!resident()) return '<section class="view"><h1>Первый проект</h1><p class="lead">За два дня собери сайт, бота для записи или панель управления для клиента.</p><div class="art big">'+scene("rocket",true)+'</div><div class="locked-card"><h3>Практика для резидентов</h3><p>Выбери проект и получи готовое задание, промпт и инструкции по запуску.</p><button class="btn main" data-go="join">Вступить в C&amp;C Family</button></div></section>';
  var items = S.cache["list:free"];
  if (!items) {
    api("/api/content?kind=free").then(function (d) { S.cache["list:free"] = d.items; render(); }).catch(showError);
    return '<section class="view"><h1>FreeBot-марафон</h1><div class="skel" style="height:300px;margin-top:16px"></div></section>';
  }
  var by = {}; items.forEach(function (i) { by[i.module] = i; });
  var start = by.start || {}, done = by.done, path = freePath(), chosen = by[path];
  var finished = chosen && chosen.done;
  var stepCls = function (isDone, isNow) { return isDone ? "done" : isNow ? "now" : ""; };
  return '<section class="view navpage freebot"><h1>FreeBot-марафон</h1><p class="lead">Первый сайт, бот или дашборд за 1–2 дня. Пошаговая практика для резидентов</p>' +
    '<div class="art big">' + scene("rocket", true) + "</div>" +
    '<ol class="stairs">' +
      '<li class="' + stepCls(start.done, !start.done) + '"><i class="n">' + (start.done ? ic("check") : "1") + '</i><div class="st-card"><b>' + ic("tools") + esc(start.title || "Подготовка") + "</b>" +
        "<p>VPN, установка Claude или Codex и проверка, что всё работает. 30–40 минут.</p>" +
        '<div class="st-btns"><button class="pill" data-item="' + (start.id || "") + '">' + (start.done ? "Перечитать" : "Открыть") + "</button></div></div></li>" +
      '<li class="' + stepCls(!!path, start.done && !path) + '"><i class="n">' + (path ? ic("check") : "2") + '</i><div class="st-card"><b>' + ic("target") + "Выбери, что делаешь</b>" +
        "<p>Только что-то одно. Не знаешь — бери сайт.</p><div class=\"pick\">" + FREE_PATHS.map(function (p) {
          return '<button class="pick-item' + (path === p[0] ? " on" : "") + '" data-act="free-path" data-v="' + p[0] + '">' + ic(p[1]) +
            "<span><b>" + p[2] + (p[4] ? ' <em>' + p[4] + "</em>" : "") + "</b><small>" + p[3] + "</small></span></button>";
        }).join("") + "</div></div></li>" +
      '<li class="' + stepCls(finished, !!path && !finished) + '"><i class="n">' + (finished ? ic("check") : "3") + '</i><div class="st-card"><b>' + ic("bolt") +
        (chosen ? esc(chosen.title) : "День 2. Делаешь проект") + "</b>" +
        "<p>" + (chosen ? esc(chosen.subtitle) + ". Готовый промпт и пошаговая инструкция внутри." : "Появится после выбора. Внутри — готовый промпт и как выложить по ссылке.") + "</p>" +
        (chosen ? '<div class="st-btns"><button class="pill" data-item="' + chosen.id + '">Открыть</button></div>' : "") + "</div></li>" +
    "</ol>" +
    (chosen ? (finished ? '<div class="card ring done-card"><h3>' + ic("check") + "Первый проект готов</h3><p class=\"muted\">Дальше — как найти клиента и продать.</p>" +
        '<button class="btn main" data-item="' + (done ? done.id : "") + '">Что дальше</button></div>' :
      '<div class="cta-row"><button class="btn glow" data-act="free-done" data-id="' + chosen.id + '">' + ic("check") + "Сделал</button></div>") : "") +
    "</section>";
}

// ---------- Чат резидентов ----------

function viewChat() {
  var R = resident();
  var tile = function (icon, title, text) { return '<div class="tile"><div class="tile-top">' + ic(icon) + "</div><div><h3>" + title + "</h3><p>" + text + "</p></div></div>"; };
  return '<section class="view chatpage"><h1>Чат резидентов</h1><p class="lead">Закрытый чат единомышленников C&amp;C Family</p>' +
    '<div class="art big">' + scene("chats", true) + "</div>" +
    '<p class="sec-lead">Здесь резиденты помогают друг другу, общаются и делятся результатами: первыми заказами, сайтами, ботами и цифрами. Вопрос, на котором застрял один, другой уже решал на прошлой неделе.</p>' +
    '<div class="tiles inside">' +
      tile("question", "Помощь", "Застрял с ботом, деплоем или клиентом — спроси, ответят те, кто уже прошёл") +
      tile("chart", "Результаты", "Первые заказы, сайты и деньги: делимся и разбираем, что сработало") +
      tile("chats", "Общение", "Свои люди без спама, рекламы и продаж курсов") +
      tile("eye", "Разборы", "Скидываешь работу — получаешь честный фидбек от резидентов") +
    "</div>" +
    "<h2>Как попасть</h2>" +
    '<ol class="ladder">' +
      '<li class="' + (R ? "done" : "now") + '"><i>' + (R ? ic("check") : "1") + "</i><div><b>Стань резидентом</b><span>Чат входит в доступ к C&amp;C Family</span></div></li>" +
      '<li class="' + (R ? "now" : "") + '"><i>2</i><div><b>Нажми «Подать заявку»</b><span>Откроется Telegram, подтверди заявку</span></div></li>' +
      "<li><i>3</i><div><b>Бот одобрит сам</b><span>Обычно за пару секунд. Если доступ закончится, бот уберёт из чата</span></div></li>" +
    "</ol>" +
    "<h2>Правила</h2><ul class=\"checks\">" +
      check("Помогаем и отвечаем по делу, без снисхождения") +
      check("Делимся результатами и ошибками — на них учатся все") +
      check("Без рекламы, ссылок на свои курсы и спама") +
      check("Что обсуждают в чате, остаётся в чате") +
    "</ul>" +
    '<div class="chat-cta">' +
      (R ? '<button class="btn glow" data-act="chat-join">' + ic("send") + "Подать заявку</button>" +
           '<p class="muted small">Заявку одобряет бот: ты резидент, поэтому без ожидания.</p>'
         : '<button class="btn locked" data-act="chat-locked">' + ic("lock") + "Подать заявку</button>" +
           '<p class="muted small">Заявка откроется после оплаты доступа.</p><button class="btn main" data-go="join">Стать резидентом</button>') +
    "</div></section>";
}

// ---------- Навигация для новичков ----------

function viewNavigation() {
  var b = S.boot, R = resident(), c = b.counts;
  if (!S.cache["list:free"] && !S.freeLoading) {
    S.freeLoading = true;
    api("/api/content?kind=free").then(function (d) { S.cache["list:free"] = d.items; S.freeLoading = false; if (route().name === "nav") render(); }).catch(function () { S.freeLoading = false; });
  }
  var first = b.lessons[0] || {};
  var started = b.lessons.some(function (l) { return l.done; });
  var steps = [
    { done: true, icon: "compass", title: "Ты здесь", text: "C&amp;C Family — закрытое сообщество про вайбкодинг. Учишься делать сайты и ботов вместе с нейросетями и продаёшь их местному бизнесу. Код пишет нейросеть, ты ставишь задачу и проверяешь." },
    { done: !!(S.cache["list:free"] || []).filter(function (i) { return i.module !== "start" && i.module !== "done" && i.done; }).length, icon: "rocket",
      title: "Пройди FreeBot-марафон", text: "За 1–2 дня ставишь VPN и Claude или Codex, выбираешь сайт, бота или дашборд и делаешь первый проект по готовому промпту.",
      btn: '<button class="pill" data-go="free">Начать</button>' },
    { done: started, icon: "cap", title: "Прочитай первый урок", text: "«" + esc(first.title || "Что такое вайбкодинг") + "» — 7 минут. Объясняет, чем ты будешь заниматься и почему это работает.",
      btn: '<button class="pill" data-item="' + (first.id || "") + '">Читать</button>' },
    { done: b.marathon.done > 0, icon: "run", title: "Пройди марафон «Первый заказ»", text: b.marathon.total + " дней по 20–40 минут. Первое задание бесплатно. Каждый день — одно задание, к концу недели у тебя первое сообщение клиенту.",
      btn: '<button class="pill" data-go="marathon">Открыть</button>' },
    { icon: "bolt", title: "Поставь скиллы и плагины", text: "Отдельно для Claude Code и для Codex. Начни с памятки и раздела «Strix и UI Skills»: безопасность и аккуратный интерфейс.",
      btn: '<button class="pill" data-go="skills">Скиллы</button><button class="pill ghost" data-go="plugins">Плагины</button>' },
    { icon: "magic", title: "Собери первый сайт по промпту", text: (c.prompt || 0) + " " + plural(c.prompt || 0, "промпт", "промпта", "промптов") + " по разделам: сайты, дизайн, тексты, боты. Начни с «План сайта до первой строчки кода».",
      btn: '<button class="pill" data-go="list/prompt">Промпты</button>' },
    { icon: "parser", title: "Найди клиента и напиши ему", text: "Парсер находит бизнесы без сайта по нише и городу. Во вкладке «Скрипты» — готовые сообщения, а свои варианты сохраняются в библиотеку.",
      btn: '<button class="pill" data-nav="@parser">Парсер</button>' },
    { done: R, icon: "chats", title: R ? "Заходи в чат резидентов" : "Стань резидентом", text: R ? "Помогаем друг другу, делимся результатами и разбираем работы." : "Открываются весь курс, авторские скиллы и плагины, парсер без ограничений и чат резидентов.",
      btn: R ? '<button class="pill" data-go="chat">Чат</button>' : '<button class="pill" data-go="join">Что входит</button>' }
  ];
  var cur = steps.filter(function (x) { return !x.done; })[0];
  var doneN = steps.filter(function (x) { return x.done; }).length;
  return '<section class="view navpage"><h1>Навигация</h1><p class="lead">С чего начать, если ты здесь впервые. Иди по ступенькам сверху вниз</p>' +
    '<div class="card nums"><h3>Твой путь в C&amp;C</h3><div class="nums-row"><div><b>' + doneN + "</b><span>из " + steps.length + " ступенек</span></div>" +
    (cur ? '<div><b class="now-step">' + cur.title + "</b><span>следующий шаг</span></div>" : "") + "</div>" +
    '<div class="segs">' + steps.map(function (x) { return '<i class="' + (x.done ? "d" : x === cur ? "f" : "") + '"></i>'; }).join("") + "</div></div>" +
    '<ol class="stairs">' + steps.map(function (x, k) {
      var st = x.done ? "done" : x === cur ? "now" : "";
      return '<li class="' + st + '"><i class="n">' + (x.done ? ic("check") : k) + '</i><div class="st-card"><b>' + ic(x.icon) + x.title + "</b><p>" + x.text + "</p>" +
        (x.btn ? '<div class="st-btns">' + x.btn + "</div>" : "") + "</div></li>";
    }).join("") + "</ol>" +
    "<h2>Где что лежит</h2>" +
    '<div class="rows">' +
      '<button class="row" data-nav=""><span class="ava">' + ic("home") + '</span><span class="row-text"><b>Главная</b><span>Видео, карусель и лента: новые уроки и подборки</span></span><span class="row-end">' + ic("chev") + "</span></button>" +
      '<button class="row" data-nav="categories"><span class="ava">' + ic("grid") + '</span><span class="row-text"><b>Категории</b><span>Все разделы: курс, парсер, скиллы, плагины, промпты, чат</span></span><span class="row-end">' + ic("chev") + "</span></button>" +
      '<button class="row" data-nav="profile"><span class="ava">' + ic("user") + '</span><span class="row-text"><b>Профиль</b><span>Доступ, тема, уведомления, поддержка</span></span><span class="row-end">' + ic("chev") + "</span></button>" +
    "</div>" +
    '<div class="card" style="margin-top:14px"><h3>Застрял?</h3><p class="muted" style="margin:6px 0 12px">Напиши в поддержку — ответит живой человек из команды.</p><button class="btn" data-act="support">Написать в поддержку</button></div>' +
    "</section>";
}

// ---------- Марафон ----------

function viewMarathon() {
  var m = S.boot.marathon;
  var pct = m.total ? Math.round(m.done / m.total * 100) : 0;
  var cur = m.current;
  return '<section class="view"><h1>Марафон «Первый заказ»</h1><p class="lead">' + m.total + " " + plural(m.total, "день", "дня", "дней") + " по 20–40 минут. Первое задание бесплатно. У резидентов следующий день открывается наутро после выполнения предыдущего.</p>" +
    '<div class="mara-head"><div class="ringp" style="--p:' + pct + '"><b>' + m.done + "/" + m.total + "</b></div><div>" +
    (cur ? "<h3>День " + cur.day + ": " + esc(cur.title) + '</h3><p class="muted small" style="margin:0">' + (cur.open ? "Открыт, можно начинать" : esc(cur.reason)) + "</p>" :
      "<h3>Марафон пройден</h3><p class=\"muted small\" style=\"margin:0\">Повторяй эту неделю, пока не возьмёшь заказ.</p>") + "</div></div>" +
    (cur && cur.locked ? '<button class="family-action" data-go="join">Открыть весь марафон</button>' : "") +
    (cur && cur.open ? '<div class="cta-row"><button class="btn glow" data-item="' + cur.id + '">' + ic("bolt") + "Открыть день " + cur.day + "</button></div>" : "") +
    '<div class="segs">' + m.days.map(function (d) { return '<i class="' + (d.done ? "d" : d.open ? "f" : "") + '"></i>'; }).join("") + '</div>' +
    '<div class="marathon-links"><button class="chip" data-nav="@parser">Найти клиентов</button><button class="chip" data-nav="@clients">Мои клиенты</button><button class="chip" data-nav="list/material">Материалы</button></div>' +
    '<h2>Все дни</h2><div class="rows">' + m.days.map(function (d) {
      var now = cur && cur.id === d.id;
      return '<button class="row day' + (d.done ? " done" : "") + (!d.open ? " lock" : "") + (now ? " now" : "") + '" data-item="' + d.id + '"><span class="ava">' + (d.done ? ic("check") : d.day) + '</span><span class="row-text"><b>' + esc(d.title) + "</b><span>" + esc(d.open || d.done ? d.subtitle : d.reason) + '</span></span><span class="row-end">' + (d.open ? ic("chev") : ic("lock")) + "</span></button>";
    }).join("") + "</div></section>";
}

// ---------- Сообщество и тарифы ----------

// «Что входит» как у SGX: столбцы — тарифы с ценой, строки — что даёт каждый. Цены и сроки — из админки.
function accessWord(t) {
  if (!t.days) return "навсегда";
  if (t.days === 30) return "пока платишь";
  return t.days + " " + plural(t.days, "день", "дня", "дней");
}
function usd(t) {
  var v = Number(t.price_usd || 0);
  if (!v) return "";
  return "$" + (Math.round(v * 100) / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, " ");
}
function priceShort(t) {
  return money(t.price) + (t.days === 30 ? "/мес" : "");
}
function compareCell(t, row) {
  var v = row.cells && row.cells[t.id] != null && row.cells[t.id] !== "" ? row.cells[t.id] : row["default"];
  v = String(v == null ? "" : v).trim();
  var on = t.id === S.tariff ? " on" : "";
  if (v === "+") return '<td class="' + on.trim() + '">' + ic("check") + "</td>";
  if (v === "-" || v === "—" || !v) return '<td class="no' + on + '">—</td>';
  if (v.toLowerCase() === "срок") return '<td class="word' + on + '">' + accessWord(t) + "</td>";
  return '<td class="word' + on + '">' + esc(v) + "</td>";
}
function compareTable(tariffs) {
  var rows = (S.boot.compare && S.boot.compare.length) ? S.boot.compare : [];
  return '<div class="card"><table class="compare' + (tariffs.length > 2 ? " many" : "") + '"><thead><tr><th></th>' + tariffs.map(function (t) {
      return '<th class="' + (t.id === S.tariff ? "on" : "") + '">' + priceShort(t) + (usd(t) ? '<small class="usd">' + usd(t) + "</small>" : "") + "</th>";
    }).join("") + "</tr></thead><tbody>" +
    rows.map(function (r) { return "<tr><td>" + esc(r.label) + "</td>" + tariffs.map(function (t) { return compareCell(t, r); }).join("") + "</tr>"; }).join("") +
    "</tbody></table></div>";
}

function checkout() {
  var t = S.boot.tariffs.find(function (t) { return t.id === S.tariff && t.available; });
  if (!t) return '<p class="muted">Сейчас нет открытых тарифов.</p>';
  return '<details class="plan-info"><summary>' + esc(t.subtitle || t.title) + '</summary>' +
    (t.weekly_seats ? '<p>Осталось мест на неделе — ' + t.seats_left + '</p>' : "") +
    '<ul class="checks">' + (t.features || []).map(function (v) { return check(esc(v)); }).join("") +
    '</ul>' + (t.note ? '<p>' + esc(t.note) + '</p>' : "") + '</details>' + payButtons();
}

function payButtons() {
  var t = (S.boot.tariffs || []).filter(function (x) { return x.id === S.tariff; })[0];
  if (!t || !t.available) return "";
  var m = S.boot.methods;
  var out = "";
  if (m.indexOf("card") >= 0 && t.card) out += '<button class="btn main" data-pay="card">Оплатить картой · ' + money(t.price) + "</button>";
  else if (S.boot.card_link) out += '<button class="btn main" data-pay="cardlink">Оплатить картой · ' + money(t.price) + "</button>";
  var both = m.indexOf("crypto") >= 0 && m.indexOf("xrocket") >= 0;
  if (m.indexOf("crypto") >= 0) out += '<button class="btn" data-pay="crypto">' + (both ? "Криптой через CryptoBot" : "Оплатить криптой") + "</button>";
  if (m.indexOf("xrocket") >= 0 && Number(t.price_usd || 0) > 0) out += '<button class="btn" data-pay="xrocket">' + (both ? "Криптой через xRocket" : "Оплатить криптой") + " · " + usd(t) + "</button>";
  if (m.indexOf("stars") >= 0 && t.stars) out += '<button class="btn" data-pay="stars">Оплатить звёздами · ' + t.stars + " ⭐</button>";
  if (!out) out = '<button class="btn main" data-act="pay-support">Оплатить</button>';
  return out;
}

function productStory() {
  var steps = [
    ["Собрать сайт", "tools", "Начни с задачи для ИИ", "Допустим, ты хочешь сделать сайт для кофейни. В библиотеке есть примеры страниц, шрифты и готовые задания для Claude и Codex. Подключи скиллы для дизайна, собери меню и проверь, удобно ли сделать заказ с телефона.", "Посмотреть скиллы", "skills"],
    ["Найти клиента", "parser", "Кому пригодится этот сайт?", "Выбери Дублин и нишу «Кофейни». Парсер соберёт компании, у которых в найденных источниках нет ссылки на сайт. В карточке увидишь доступные телефоны и соцсети. Проверь профиль и посмотри, как кофейня принимает заказы.", "Посмотреть парсер", "@parser"],
    ["Написать", "chats", "Покажи, как упростить заказ", "Если меню спрятано в старых публикациях, покажи владельцу, как оно может выглядеть на одной странице. В карточке клиента есть подсказки для первого сообщения. Сохрани ответ и договорённости в разделе «Мои клиенты».", "Посмотреть материалы", "list/material"]
  ];
  var index = S.storyIndex || 0, current = steps[index];
  return '<div class="story-tabs" role="group" aria-label="Этап проекта">' + steps.map(function(step,i){
    return '<button aria-pressed="'+(i===index)+'" data-story="'+i+'">'+step[0]+'</button>';
  }).join("") + '</div><div class="story-example" aria-live="polite"><div class="art">'+scene(current[1])+'</div><div><h3>'+current[2]+
    '</h3><p>'+current[3]+'</p><button class="pill" data-nav="'+current[5]+'">'+current[4]+ic("arrow")+'</button></div></div>';
}
function viewCommunity(join) {
  var c = S.boot.counts, n = S.boot.community.members, tariffs = S.boot.tariffs;
  if (!tariffs.some(function (t) { return t.available && t.id === S.tariff; })) S.tariff = (tariffs.find(function (t) { return t.available; }) || {}).id;
  var a = me().access;
  var inside = [
    ["cap", "Курс с нуля", c.lesson + " уроков: от первого промпта до сайта, за который платят"],
    ["parser", "Парсер клиентов", "Бизнесы с открытыми контактами и подсказки для переписки"],
    ["users", "AI-офис", (c.agent || 0) + " помощников с готовыми ролями для Claude и ChatGPT"],
    ["run", "Марафон", "Практика на " + c.marathon + " дней от выбора ниши до разговора о цене"],
    ["bolt", "Скиллы и плагины", ((c.skill || 0) + (c.cskill || 0)) + " скиллов и " + ((c.plugin || 0) + (c.cplugin || 0)) + " плагинов для Claude и Codex"],
    ["magic", "Промпты", (c.prompt || 0) + " проверенных постановок задач"],
    ["doc", "Материалы", "Бриф, договор, деплой, абонентка"],
    ["chats", "Чат резидентов", "Помогаем друг другу и делимся результатами"]
  ];
  var reviews = S.boot.reviews || [];
  var html = '<section class="view community"><div class="about-top"><div><h1>C&amp;C Family</h1>'+cover(true)+'</div>'+
    '<div class="about-message"><h2>Вайбкодить проще, когда знаешь, чем пользоваться и где искать клиентов</h2>'+
    '<p class="summary">В C&amp;C Family я собрал инструменты, которыми пользуюсь сам и которые используют опытные вайбкодеры. Здесь ты увидишь, что подключить к Claude или Codex, как собрать сайт или бота и кому предложить свой проект.</p>'+
    '<button data-act="to-tariffs" class="family-action">'+(a.resident?"Мой доступ":"Вступить в C&amp;C Family")+ic("arrow")+'</button></div></div>'+
    '<h2>Что будет у тебя под рукой</h2><div class="tool-choices">'+
      '<button data-nav="skills">'+ic("bolt")+'<b>Скиллы и плагины</b><span>Настрой ИИ под задачу. Улучши дизайн, проверь интерфейс и подготовь проект к запуску.</span></button>'+
      '<button data-nav="list/prompt">'+ic("magic")+'<b>Промпты и примеры</b><span>Выбери основу под проект и адаптируй под клиента. Внутри есть задания для сайтов, ботов и текстов.</span></button>'+
      '<button data-nav="@parser">'+ic("parser")+'<b>Поиск клиентов</b><span>Ищи бизнесы по городу и нише, проверяй контакты и решай, что стоит предложить каждому.</span></button></div>'+
    '<h2>Как это работает на примере кофейни</h2><div id="story">'+productStory()+'</div>'+
    '<div class="about-guidance"><h2>С чего начать</h2><p><b>Если ты только пробуешь вайбкодинг,</b> открой вводный урок и выбери направление. В курсе соберёшь проект шаг за шагом. В марафоне разберёшься, как перейти от примера к разговору с заказчиком.</p>'+
    '<p><b>Если уже делаешь проекты,</b> начни с библиотеки и парсера. Подбери инструменты под текущую задачу, найди бизнесы в своей нише и обсуди сложные моменты в чате резидентов.</p></div>'+
    '<details id="inside"><summary>Всё, что входит в C&amp;C Family</summary><div class="tiles inside">'+inside.map(function(t) {
      return '<div class="tile"><div class="tile-top">'+ic(t[0])+'</div><div><h3>'+t[1]+'</h3><p>'+t[2]+'</p></div></div>';
    }).join("")+'</div></details><div class="buy-area">'+
    '<div class="find-head"><h2 id="tariffs">Тарифы</h2><button class="chip" data-compare aria-controls="compare" aria-expanded="false">Сравнить</button></div>' +
    '<div id="compare" hidden>' + compareTable(tariffs) + '</div>' +
    (a.resident ? '<p class="muted">Ты резидент. ' + (a.forever ? "Доступ навсегда." : a.until ? "Доступ до " + fmtDate(a.until) : "Доступ через группу.") + '</p>' : '') +
    '<div class="plan-list">' + tariffs.map(function (t) {
      return '<button class="plan" data-tariff="' + esc(t.id) + '" aria-pressed="' + (S.tariff === t.id) +
        '" ' + (t.available ? "" : "disabled") + '><span class="row-text"><b>' + esc(t.title) + '</b><span>' +
        (t.days ? t.days + ' ' + plural(t.days, "день", "дня", "дней") : "Навсегда") + (t.badge ? " · " + esc(t.badge) : "") +
        '</span></span><b>' + (t.available ? money(t.price) : t.active ? "Нет мест" : "Закрыт") + '</b>' + ic(t.available ? "chev" : "lock") + '</button>';
    }).join("") + '</div>' +
    '<div id="paybox">' + checkout() + '</div>' +
    '<button class="paid-row" data-act="check-access"><span class="ava">' + ic("shield") + '</span><span><b>Проверить доступ</b><span>Если уже оплатили участие</span></span><span class="chevr">' + ic("chev") + '</span></button>' +
    '</div>' +
    (reviews.length ? '<h2>Отзывы</h2><div class="reviews">' + reviews.map(function (r) {
      return '<div class="review"><p>' + esc(r.text) + "</p><b>" + esc(r.name) + "</b><span>" + esc(r.role) + "</span></div>";
    }).join("") + "</div>" : "") +
    '<h2>Остались вопросы?</h2><details class="about-faq"><summary>Что нужно для начала?</summary><p>Для первого урока достаточно Telegram. Для практики удобнее компьютер с доступом к выбранному ИИ. Сторонние сервисы могут требовать собственную подписку.</p></details>'+
    '<details class="about-faq"><summary>Парсер сам пишет клиентам?</summary><p>Нет. Ты видишь источник, доступные контакты и черновик. Проверяешь компанию и сам решаешь, кому и что написать. Ответ или заказ заранее гарантировать нельзя.</p></details>'+
    '<details class="about-faq"><summary>Что произойдёт после оплаты?</summary><p>После подтверждения платежа бот пришлёт сообщение с доступом. Если статус не обновился, нажми «Проверить доступ» под тарифами.</p></details>'+
    "<h2>Попробуй бесплатно</h2><div class=\"tags\">" + S.boot.lessons.filter(function (l) { return l.free; }).map(function (l) {
      return '<button class="chip" data-item="' + l.id + '">' + esc(l.title) + "</button>";
    }).join("") + '<button class="chip" data-go="marathon">День 1 марафона</button></div>' +
    "</section>";
  return html;
}
function stat(v, label) { return '<div class="stat"><b>' + esc(v) + "</b><span>" + label + "</span></div>"; }
function check(t) { return "<li>" + ic("check") + "<span>" + t + "</span></li>"; }

function pay(method) {
  if (me().view_as) {toast("Оплата отключена в режиме просмотра.");return;}
  var t = S.tariff;
  var btn = $('[data-pay="' + method + '"]');
  if (btn) btn.disabled = true;
  api("/api/checkout", { method: "POST", body: { tariff: t, method: method } }).then(function (res) {
    if (btn) btn.disabled = false;
    if (res.kind === "manual") {
      openLink(res.url);
      sheet("<h2>Оплата картой</h2><p class=\"muted\">Откроется чат с менеджером: напиши ему, он пришлёт реквизиты. Как только оплата придёт, доступ откроется сам, а бот пришлёт сообщение.</p>" +
        '<button class="btn main" data-ext-tg="' + esc(res.url) + '">Открыть чат ещё раз</button>');
      return;
    }
    S.waitingPay = Date.now();
    if (res.kind === "invoice" && tg && tg.openInvoice) {
      tg.openInvoice(res.url, function (status) {
        if (status === "paid") { haptic("ok"); toast("Оплата прошла, открываю доступ"); waitAccess(); }
        else if (status === "failed") toast("Платёж не прошёл. Попробуй ещё раз или напиши в поддержку");
      });
    } else {
      openLink(res.url);
      toast("После оплаты вернись сюда — доступ откроется сам");
    }
  }).catch(function (e) { if (btn) btn.disabled = false; toast(e.message); });
}

function waitAccess(tries) {
  tries = tries || 0;
  api("/api/access/check", { method: "POST" }).then(function (r) {
    if (r.access.resident) { S.waitingPay = 0; return reloadBoot().then(function () { toast("Доступ открыт. Ссылка в группу — в чате с ботом"); }); }
    if (tries < 10) setTimeout(function () { waitAccess(tries + 1); }, 3000);
  }).catch(function () {});
}

document.addEventListener("mouseover", function (ev) {
  var el = ev.target.closest && ev.target.closest("[data-day]");
  if (el) pickChartDay(+el.getAttribute("data-day"));
});

// Онлайн: пока приложение открыто и на экране, раз в 45 секунд отмечаемся.
function pingOnline() { if (!document.hidden && tg && tg.initData && !me().view_as) api("/api/ping", { method: "POST" }).catch(function () {}); }
setInterval(pingOnline, 20000);

document.addEventListener("visibilitychange", function () {
  if (!document.hidden) pingOnline();
  if (!document.hidden && S.boot && S.boot.gate && S.gateOpened) {
    api("/api/gate/check", { method: "POST" }).then(function (r) { if (r.ok) reloadBoot(); }).catch(function () {});
  }
  // Вернулся из CryptoBot — проверяем оплату.
  if (!document.hidden && S.waitingPay && Date.now() - S.waitingPay < 30 * 60 * 1000 && !resident()) waitAccess(5);
});

// ---------- Профиль ----------

function viewProfile() {
  var m = me(), a = m.access;
  var status = a.admin ? "Админ" : a.resident ? "Резидент" : "Гость";
  var accessText = a.resident ?
    (a.forever ? "Доступ навсегда." : a.until ? "Доступ до " + fmtDate(a.until) + "." : "Доступ через закрытую группу.") + " Все уроки, парсер и скрипты открыты." :
    "Попробуй первый урок и первое задание марафона. Остальные материалы и поиск клиентов доступны резидентам.";
  return '<section class="view"><h1>Профиль</h1>' +
    '<div class="me">' + avatar(true) + "<div><b>" + esc(m.name + (m.last_name ? " " + m.last_name : "")) + "</b><span>" + status + "</span></div></div>" +
    '<div class="card"><h3>Доступ к C&amp;C Family</h3><p class="muted">' + accessText + "</p>" +
    (a.resident ? '<button class="btn" data-go="community">Что входит</button>' : '<button class="btn main" data-go="join">Стать резидентом</button>') + "</div>" +
    "<h2>Настройки</h2>" +
    '<div class="set">' +
      '<button class="set-row" data-act="theme"><span class="t"><b>Тёмная тема</b><span>Цвет приложения</span></span><span class="switch' + (theme() === "dark" ? " on" : "") + '" role="switch" aria-checked="' + (theme() === "dark") + '"></span></button>' +
      '<button class="set-row" data-act="lang"><span class="ava">' + ic("globe") + '</span><span class="t"><b>Язык</b><span class="notr">' +
        (LANGS.filter(function (l) { return l[0] === window.CC_LANG; })[0] || LANGS[0])[1] + (S.boot.me.lang ? "" : (window.CC_LANG === "en" ? " · auto" : window.CC_LANG === "az" ? " · avto" : " · авто")) + "</span></span>" + ic("chev") + "</button>" +
      '<button class="set-row" data-act="notify"><span class="t"><b>Уведомления</b><span>Бот напишет, когда выйдет урок, промпт или пост</span></span><span class="switch' + (m.notify ? " on" : "") + '" role="switch" aria-checked="' + !!m.notify + '"></span></button>' +
    "</div>" +
    '<div class="set">' +
      (a.resident && links().group && !a.group ? '<button class="set-row" data-act="group"><span class="ava">' + ic("users") + '</span><span class="t"><b>Закрытая группа</b><span>Подай заявку — бот одобрит сам</span></span>' + ic("chev") + "</button>" : "") +
      '<button class="set-row" data-act="check-access"><span class="ava">' + ic("check") + '</span><span class="t"><b>Проверить доступ</b><span>Если уже состоишь в закрытой группе или оплатил</span></span>' + ic("chev") + "</button>" +
      '<button class="set-row" data-act="support"><span class="ava">' + ic("chat") + '</span><span class="t"><b>Поддержка</b><span>Связаться с командой</span></span>' + ic("chev") + "</button>" +
      (a.admin ? '<button class="set-row" data-go="admin"><span class="ava">' + ic("settings") + '</span><span class="t"><b>Админка</b><span>Люди, оплаты, тарифы, материалы, рассылки</span></span>' + ic("chev") + "</button>" : "") +
    "</div>" +
    '<p class="credit">Иконки Solar, 480 Design, CC BY 4.0 · Шрифт Onest, OFL</p>' +
    "</section>";
}

function viewNotFound() {
  return '<section class="view">' + empty("question", "Такой страницы нет.", '<button class="btn main" data-go="">На главную</button>') + "</section>";
}

// ---------- Админка ----------

var ATABS = [["overview", "Обзор"], ["users", "Пользователи"], ["tariffs", "Тарифы"], ["content", "Материалы"], ["broadcast", "Рассылка"], ["texts", "Тексты"], ["settings", "Настройки"], ["more", "Ещё"]];

var availabilityModes = {
  open: ["Обычный доступ", "Все смогут войти с правами своего тарифа."],
  update: ["Обновление продукта", "Все, кроме тебя, увидят экран «Продукт обновляется»."],
  issues: ["Технические неполадки", "Все, кроме тебя, увидят сообщение о неполадках."]
};
function adminMore() {
  var mode = me().availability;
  return '<div class="more-card"><h2>Посмотреть как</h2><p>Проверь, что видит участник. В режиме просмотра изменения и оплата отключены.</p>' +
    '<div class="role-options">' + [["guest","Гость"],["resident","Резидент"],["admin","Админ"]].map(function(a){
      return '<button class="chip" data-view-as="'+a[0]+'">'+a[1]+'</button>';
    }).join("") + '</div></div>' + (!me().owner || !availabilityModes[mode] ? "" :
    '<div class="more-card"><h2>Доступ к продукту</h2><p>Сейчас действует режим «'+availabilityModes[mode][0]+'».</p>' +
    Object.keys(availabilityModes).map(function(key){
      var a=availabilityModes[key], on=mode===key;
      return '<button class="mode-row" data-availability="'+key+'" aria-pressed="'+on+'" '+(on?"disabled":"")+'><span><b>'+a[0]+'</b><small>'+a[1]+'</small></span><i aria-hidden="true"></i></button>';
    }).join("") + '</div>');
}
function viewRole(next) {
  try {
    sessionStorage.removeItem("cc_boot_v18");
    sessionStorage.removeItem("cc_return");
    if (next === "guest" || next === "resident") sessionStorage.setItem("cc_view_as",next);
    else sessionStorage.removeItem("cc_view_as");
  } catch (_) { toast("Для смены вида разреши хранение данных в приложении."); return; }
  history.replaceState(null,"",location.pathname + location.search + (next==="return" ? "#admin/more" : ""));
  location.reload();
}
function askMode(key) {
  var option=availabilityModes[key];
  sheet('<h2>'+option[0]+'</h2><p class="lead">'+option[1]+' Сроки подписок останутся прежними.</p>' +
    '<button class="btn main" data-save-mode="'+key+'">'+(key==="open"?"Открыть доступ":"Включить заставку")+'</button>' +
    '<button class="btn" data-dismiss>Отмена</button>');
}
function saveMode(button) {
  button.disabled=true;
  api("/api/admin/availability",{method:"PUT",body:{mode:button.dataset.saveMode,expected:me().availability}})
    .then(function(d){
      me().availability=d.mode;
      try { sessionStorage.removeItem("cc_boot_v18"); } catch (_) {}
      closeSheet(); render(); toast(availabilityModes[d.mode][0]);
    }).catch(function(e){button.disabled=false; closeSheet(); showError(e);});
}

function viewAdmin(tab) {
  if (!isAdmin()) return viewNotFound();
  tab = tab || S.admin.tab;
  if (!ATABS.some(function(x){return x[0]===tab;})) tab="overview";
  S.admin.tab = tab;
  var body = ({ overview: adminOverview, users: adminUsers, tariffs: adminTariffs, content: adminContent,
    broadcast: adminBroadcast, texts: adminTexts, settings: adminSettings, more: adminMore }[tab] || adminOverview)();
  return '<section class="view control-center"><div class="panel-top"><h1>Управление</h1><button data-nav="" class="chip">В приложение</button></div><div class="atabs">'  + ATABS.map(function (t) {
    return '<button class="chip' + (t[0] === tab ? " on" : "") + '" data-go="admin/' + t[0] + '">' + t[1] + "</button>";
  }).join("") + "</div>" + body + "</section>";
}

function loading(key, url, map) {
  if (S.admin[key] === undefined || S.admin[key] === null) {
    S.admin[key] = false;
    api(url).then(function (d) { S.admin[key] = map ? map(d) : d; render(); }).catch(function (e) { S.admin[key] = null; showError(e); });
  }
  return S.admin[key] ? S.admin[key] : null;
}
var SKEL = '<div class="skel" style="height:260px"></div>';

var MONTHS_SHORT = ["янв", "фев", "мар", "апр", "мая", "июн", "июл", "авг", "сен", "окт", "ноя", "дек"];
function dayLabel(key, full) {
  var p = key.split("-"), d = +p[2], m = MONTHS_SHORT[+p[1] - 1];
  return full ? d + " " + m : String(d);
}
function chartRead(x) {
  return '<b>' + dayLabel(x.date, true) + "</b><span>" + x.seen + " " + plural(x.seen,"участник","участника","участников") + "</span>";
}

function adminOverview() {
  var d = loading("overview", "/api/admin/overview", function (r) { S.admin.overviewAt = Date.now(); return r; });
  if (!d) return SKEL;
  if (Date.now() - (S.admin.overviewAt || 0) > 30000) {
    S.admin.overviewAt = Date.now();
    api("/api/admin/overview").then(function (r) { S.admin.overview = r; if (S.admin.tab === "overview" && document.getElementById("onlineNum")) render(); }).catch(function () {});
  }
  var max = Math.max.apply(null, d.days.map(function (x) { return x.seen; }).concat([1]));
  var sel = S.admin.chartDay == null ? d.days.length - 1 : S.admin.chartDay;
  startOnlinePoll();
  return '<h2>Аудитория</h2><div class="stats audience">' +
    stat(d.users, "всего в боте") + stat(d.residents, "резидентов сейчас") +
    stat(d.seen_today, "заходили сегодня") +
    '<div class="stat live"><b id="onlineNum">' + esc(d.online) + '</b><span><i class="dot"></i>онлайн сейчас</span></div>' +
    "</div>" +
    '<div class="card chart people-chart" style="margin-top:10px"><div class="chart-head"><h3>Посещаемость</h3><div class="chart-read" id="chartRead">' +
      chartRead(d.days[sel]) + "</div></div>" +
    '<div class="bars2">' + d.days.map(function (x, k) {
      return '<button class="bar-day' + (k === sel ? " on" : "") + '" data-day="' + k + '" aria-label="' + dayLabel(x.date, true) + '">' +
        '<span class="cols"><i style="height:' + (x.seen / max * 100) + '%"></i></span>' +
        "<em>" + dayLabel(x.date) + "</em></button>";
    }).join("") + '</div></div>';
}

var onlineTimer = 0;
function startOnlinePoll() {
  if (onlineTimer) return;
  onlineTimer = setInterval(function () {
    var el = document.getElementById("onlineNum");
    if (!el) { clearInterval(onlineTimer); onlineTimer = 0; return; }
    if (document.hidden) return;
    api("/api/admin/online").then(function (r) {
      el.textContent = r.online;
      if (S.admin.overview) S.admin.overview.online = r.online;
    }).catch(function () {});
  }, 10000);
}
function pickChartDay(k) {
  var d = S.admin.overview;
  if (!d || !d.days[k]) return;
  S.admin.chartDay = k;
  document.querySelectorAll(".bar-day").forEach(function (b) { b.classList.toggle("on", +b.getAttribute("data-day") === k); });
  var r = document.getElementById("chartRead");
  if (r) r.innerHTML = chartRead(d.days[k]);
}

function userRow(u) {
  var a = u.access;
  var st = a.admin ? "админ" : a.resident ? (a.forever ? "навсегда" : a.until ? "до " + fmtDate(a.until) : "группа") : u.banned ? "бан" : "гость";
  return '<button class="row" data-user="' + u.id + '"><span class="ava">' + (u.photo ? '<img src="' + esc(u.photo) + '" alt="" style="width:100%;height:100%;object-fit:cover;border-radius:12px">' : esc((u.name || u.username || "?").charAt(0))) + '</span><span class="row-text"><b>' + esc(u.name || "Без имени") + "</b><span>" + (u.username ? "@" + esc(u.username) + " · " : "") + u.id + (u.blocked_bot ? " · остановил бота" : "") + '</span></span><span class="status' + (a.resident ? " done" : "") + '">' + st + "</span></button>";
}
function adminUsers() {
  var d = loading("users", "/api/admin/users?q=" + encodeURIComponent(S.admin.q) + "&filter=" + S.admin.filter, function (x) { return x.users; });
  var filters = [["all", "Все"], ["residents", "Резиденты"], ["guests", "Гости"], ["banned", "Бан"]];
  return '<input class="input" id="user-q" placeholder="Имя, @username или ID" value="' + esc(S.admin.q) + '" enterkeyhint="search">' +
    '<div class="chips">' + filters.map(function (f) { return '<button class="chip' + (S.admin.filter === f[0] ? " on" : "") + '" data-ufilter="' + f[0] + '">' + f[1] + "</button>"; }).join("") + "</div>" +
    '<div style="height:12px"></div>' +
    (d === null ? SKEL : d.length ? '<div class="rows">' + d.map(userRow).join("") + "</div>" : empty("users", "Никого не нашли."));
}
function userSheet(id) {
  var u = (S.admin.users || []).filter(function (x) { return x.id === id; })[0];
  if (!u) return;
  var a = u.access;
  sheet('<h2>' + esc(u.name || "Без имени") + "</h2>" +
    '<div class="card"><div class="kv"><span>ID</span><b>' + u.id + "</b></div>" +
    (u.username ? '<div class="kv"><span>Username</span><b>@' + esc(u.username) + "</b></div>" : "") +
    '<div class="kv"><span>Доступ</span><b>' + (a.admin ? "админ" : a.resident ? (a.forever ? "навсегда" : a.until ? "до " + fmtDate(a.until) : "через группу") : "нет") + "</b></div>" +
    '<div class="kv"><span>Пришёл</span><b>' + fmtDate(u.created_at) + (u.source ? " · " + esc(u.source) : "") + "</b></div>" +
    '<div class="kv"><span>Бот</span><b>' + (u.blocked_bot ? "остановил" : u.started ? "запускал" : "не запускал") + "</b></div></div>" +
    "<h3>Выдать доступ</h3><p class=\"muted small\" style=\"margin:-4px 0 10px\">Человеку придёт сообщение «Оплата прошла» с кнопками в группу и чат.</p><div class=\"btns grant\">" +
      (S.boot.tariffs || []).map(function (t) {
        return '<button class="btn" data-grant="' + (t.days || 0) + '" data-tariff-id="' + esc(t.id) + '" data-uid="' + u.id + '">' + esc(t.title) +
          "<small>" + accessWord(t) + "</small></button>";
      }).join("") +
    "</div>" +
    '<div class="btns">' +
      (a.resident && !a.admin ? '<button class="btn line" data-revoke="' + u.id + '">Закрыть доступ</button>' : "") +
      (!a.admin ? '<button class="btn line" data-ban="' + u.id + '" data-v="' + (u.banned ? 0 : 1) + '">' + (u.banned ? "Разбанить" : "Забанить") + "</button>" : "") +
      (u.username ? '<button class="btn line" data-chat="' + esc(u.username) + '">Написать</button>' : "") +
    "</div>");
}

function duration(t) {
  return t.days ? t.days + " " + plural(t.days, "день", "дня", "дней") : "Навсегда";
}
function pricePreview(t) {
  return '<span class="muted small">Как увидит покупатель</span><h2>'+esc(t.title || "Название тарифа")+'</h2>' +
    '<p class="muted">'+esc(t.subtitle)+'</p><div class="price-number">'+money(t.price)+' <small> · '+duration(t)+'</small></div>' +
    (t.badge ? '<span class="chip">'+esc(t.badge)+'</span>' : "") +
    '<ul class="checks">'+t.features.map(function(f){ return check(esc(f)); }).join("")+'</ul>' +
    '<p class="small">'+esc(t.note)+'</p><div class="plan-state">'+(t.active ? "Продажи открыты" : "Скоро · покупка недоступна")+'</div>';
}
function readPlan() {
  var root = $("[data-tform]"), f = readForm(root);
  f.title=f.title.trim();
  f.features = f.features.split("\n").map(function(s){return s.trim();}).filter(Boolean);
  if ($("#forever").checked) f.days=0;
  if ($("#uncapped").checked) f.weekly_seats=0;
  return Object.assign({}, S.admin.planDraft, f);
}
function planEditor(t) {
  function checkRow(label, attr, checked) {
    return '<label class="check"><span>'+label+'</span><input type="checkbox" '+attr+(checked?" checked":"")+'></label>';
  }
  return '<button class="chip" data-act="plan-back">← Все тарифы</button><div class="composer plan-edit"><div class="card" data-tform><h2>Условия тарифа</h2>' +
    field("Название","title",t.title)+field("Описание","subtitle",t.subtitle)+field("Цена в рублях","price",t.price,"number")+
    checkRow("Бессрочный доступ",'id="forever"',!t.days)+'<div id="day-fields"'+(!t.days?" hidden":"")+'>'+field("Срок в днях","days",t.days||30,"number")+'</div>'+
    checkRow("Без ограничения мест",'id="uncapped"',!t.weekly_seats)+'<div id="seat-fields"'+(!t.weekly_seats?" hidden":"")+'>'+field("Мест в неделю","weekly_seats",t.weekly_seats||5,"number")+'</div>'+
    checkRow("Открыть продажи",'data-f="active"',t.active)+checkRow("С наставником",'data-f="mentor"',t.mentor)+
    '<label class="field"><span>Что входит · один пункт на строку</span><textarea rows="5" class="input" data-f="features">'+esc(t.features.join("\n"))+'</textarea></label>'+
    '<details><summary>Метка и примечание</summary>'+field("Метка","badge",t.badge)+field("Примечание","note",t.note)+'</details>'+
    '<details><summary>Валюты и Tribute</summary>'+field("Цена в долларах","price_usd",t.price_usd||0,"number")+
    field("Цена в Telegram Stars","stars",t.stars||0,"number")+field("Ссылка Tribute","tribute_link",t.tribute_link)+field("ID в Tribute","tribute_id",t.tribute_id||0,"number")+
    '</details></div><div class="card plan-aside"><div id="plan-preview">'+pricePreview(t)+'</div><button class="btn main" data-act="save-tariffs">Сохранить тариф</button>' +
    '<button class="btn line" data-act="plan-back">Отменить</button>'+
    (S.admin.tariffs.length>1 && S.admin.tariffs.some(function(p){return p.id===t.id;}) ? '<button class="btn line" data-act="tariff-del">Удалить тариф</button>' : '') + '</div></div>';
}
function adminTariffs() {
  var d = loading("tariffs","/api/admin/tariffs",function(x){return x.tariffs;});
  if (!d) return SKEL;
  if (S.admin.planDraft) return planEditor(S.admin.planDraft);
  if (S.admin.comparing) return compareEditor(d);
  return '<h2>Тарифы доступа</h2><div class="plan-list">'+d.map(function(t,i){
    return '<button data-act="plan-edit" data-i="'+i+'"><span><small>'+ (t.active?'В продаже':'Скоро') + (t.weekly_seats?' · мест в неделю '+t.weekly_seats:'') +'</small><b>'+esc(t.title)+'</b></span>'+
      '<span><b>'+money(t.price)+'</b><small>'+duration(t)+'</small></span>'+ic("chev")+'</button>';
  }).join("")+'</div><div class="btns">'+(d.length<6?'<button class="btn main" data-act="tariff-add">'+ic("plus")+'Создать тариф</button>':'')+
    '<button class="btn" data-act="compare-open">Таблица сравнения</button></div>';
}
function compareEditor(d) {
  var cmp = loading("compare","/api/admin/compare",function(x){return x.rows;});
  if (!cmp) return SKEL;
  return '<button class="chip" data-act="plan-back">← Все тарифы</button><h2>Сравнение тарифов</h2><div class="card cmp-edit">'+cmp.map(function(r,k){
    return '<div class="cmp-row" data-crow="'+k+'"><div class="cmp-row-top"><input class="input" aria-label="Что входит" data-c="label" value="'+esc(r.label)+'" placeholder="Что входит">'+
      '<button class="mini-btn" data-act="crow-del" data-i="'+k+'" aria-label="Убрать строку">'+ic("trash")+'</button></div><div class="cmp-cells">'+d.map(function(t){
        var v = r.cells[t.id] || r["default"] || "-", choices=[["+","Входит"],["-","Не входит"],["срок","Срок доступа"],["custom","Свой текст"]];
        var custom = !["+","-","срок"].includes(v);
        return '<label><span>'+esc(t.title)+'</span><select class="input" data-cell="'+esc(t.id)+'">'+choices.map(function(c){
          return '<option value="'+c[0]+'"'+((custom?"custom":v)===c[0]?' selected':'')+'>'+c[1]+'</option>';
        }).join("")+'</select><input class="input" placeholder="Свой текст" maxlength="40" value="'+(custom?esc(v):'')+'"'+(custom?'':' hidden')+'></label>';
      }).join("")+'</div></div>';
  }).join("")+(cmp.length<12?'<button class="btn line" data-act="crow-add">Добавить строку</button>':'')+
    '<button class="btn main" data-act="save-compare">Сохранить сравнение</button></div>';
}
function savePlan(button, remove) {
  var t = readPlan(), d = S.admin.tariffs.slice(), index = d.findIndex(function(x){return x.id===t.id;});
  if (remove) {
    if (index<0 || d.length===1) return;
    if (!button.dataset.sure) { button.dataset.sure="yes";button.textContent="Подтвердить удаление";return; }
    d.splice(index,1);
  } else {
    if (!t.title || t.title.length>40 || t.subtitle.length>120) return toast("До 40 знаков в названии, до 120 в описании");
    if (t.features.length>12 || t.features.some(function(f){return f.length>140;})) return toast("До 12 пунктов по 140 знаков");
    if (t.price<0 || !Number.isInteger(t.price) || (t.active && !t.price && !t.stars && !t.tribute_link)) return toast("Проверь цену тарифа");
    if (!$("#forever").checked && (!Number.isInteger(t.days) || t.days<1 || t.days>3650)) return toast("Укажи срок от 1 до 3650 дней");
    if (!$("#uncapped").checked && (!Number.isInteger(t.weekly_seats)||t.weekly_seats<1||t.weekly_seats>100)) return toast("Укажи от 1 до 100 мест");
    if (t.tribute_link && !/^https:\/\/\S+$/.test(t.tribute_link)) return toast("Для Tribute нужна ссылка с https://");
    if (index<0) d.push(t); else d[index]=t;
  }
  button.disabled=true;
  api("/api/admin/tariffs",{method:"PUT",body:d}).then(function(r){
    S.admin.tariffs=r.tariffs; S.admin.planDraft=null;
    toast(r.demo?"Демо · сохранено до перезагрузки":"Тарифы сохранены");refreshContent();render();
  }).catch(function(e){button.disabled=false;toast(e.message);});
}
document.addEventListener("input",function(e){
  if(e.target.closest("[data-tform]")){
    $("#day-fields").hidden=$("#forever").checked;
    $("#seat-fields").hidden=$("#uncapped").checked;
    S.admin.planDraft=readPlan();
    $("#plan-preview").innerHTML=pricePreview(S.admin.planDraft);
  }
  if(e.target.matches("[data-cell]")) e.target.nextElementSibling.hidden=e.target.value!=="custom";
});

function readCompare() {
  return Array.prototype.map.call(document.querySelectorAll("[data-crow]"), function (row) {
    var cells = {};
    row.querySelectorAll("[data-cell]").forEach(function (i) { cells[i.getAttribute("data-cell")] = i.value === "custom" ? i.nextElementSibling.value.trim() : i.value; });
    return { label: row.querySelector('[data-c="label"]').value.trim(), cells: cells, "default": "-" };
  });
}
function field(label, key, value, type) {
  return '<label class="field"><span>' + label + '</span><input class="input" data-f="' + key + '" type="' + (type || "text") + '" value="' + esc(value) + '"></label>';
}

var KINDS = [["lesson", "Уроки"], ["marathon", "Марафон"], ["free", "FreeBot"], ["material", "Материалы"], ["prompt", "Промпты"], ["skill", "Скиллы Claude"], ["cskill", "Скиллы Codex"], ["plugin", "Плагины Claude"], ["cplugin", "Плагины Codex"], ["guide", "Памятки"], ["agent", "AI-офис"], ["resource", "Ресурсы"], ["review", "Отзывы"]];
function adminContent() {
  var key = "content_" + S.admin.kind;
  var d = loading(key, "/api/admin/content?kind=" + S.admin.kind, function (x) { return x.items; });
  return '<div class="chips" style="margin-top:0">' + KINDS.map(function (k) { return '<button class="chip' + (S.admin.kind === k[0] ? " on" : "") + '" data-ckind="' + k[0] + '">' + k[1] + "</button>"; }).join("") + "</div>" +
    '<div class="cta-row"><button class="btn main" data-cedit="new">' + ic("plus") + (S.admin.kind === "review" ? "Добавить отзыв" : "Добавить") + "</button></div><div style=\"height:12px\"></div>" +
    (d === null || d === false ? SKEL : d.length ? '<div class="rows">' + d.map(function (c) {
      return '<button class="row" data-cedit="' + c.id + '"><span class="ava">' + ic(c.icon || "doc") + '</span><span class="row-text"><b>' + esc(c.title) + "</b><span>" +
        (c.module ? esc(c.module) + " · " : "") + (c.guest ? "открыто гостям" : "для резидентов") + (c.published ? "" : " · скрыто") + " · №" + c.position + '</span></span><span class="row-end">' + ic("pen") + "</span></button>";
    }).join("") + "</div>" : empty("box", "Пока пусто."));
}
function renderMedia() {
  var box = $("#cmedia");
  if (!box) return;
  box.innerHTML = (S.cmedia || []).map(function (m, i) {
    return '<div class="thumb"><img src="' + esc(m) + '" alt=""><button type="button" data-act="cmedia-del" data-i="' + i + '" aria-label="Убрать">' + ic("close") + "</button></div>";
  }).join("");
}
function contentSheet(id) {
  var list = S.admin["content_" + S.admin.kind] || [];
  var c = id === "new" ? { kind: S.admin.kind, title: "", subtitle: "", module: "", body: "", icon: "", free: S.admin.kind === "review" || S.admin.kind === "marathon", position: (list.length + 1) * 10, published: true, minutes: 0 } :
    list.filter(function (x) { return String(x.id) === String(id); })[0];
  if (!c) return;
  var review = c.kind === "review";
  sheet('<h2>' + (id === "new" ? "Новый материал" : "Редактировать") + "</h2>" +
    '<div data-cform="' + (id === "new" ? "" : c.id) + '" data-kind="' + c.kind + '">' +
    field(review ? "Имя" : "Заголовок", "title", c.title) +
    field(review ? "Кто он (ниша, город)" : "Подзаголовок", "subtitle", c.subtitle) +
    (/^(lesson|prompt|c?skill|c?plugin|guide|free)$/.test(c.kind) ? field(c.kind === "lesson" ? "Модуль" : "Раздел (например «Авторские C&C» или «Сайты: UI и UX»)", "module", c.module) : "") +
    '<label class="field"><span>' + (review ? "Текст отзыва" : "Текст: ## подзаголовок, - список, **жирный**, `код`, > совет") + '</span><textarea class="input" data-f="body" style="min-height:240px">' + esc(c.body) + "</textarea></label>" +
    (review ? "" : '<div class="field"><span>Картинки — скриншоты сайтов, до 6 (показываются в ленте каруселью)</span><div class="thumbs" id="cmedia"></div>' +
      '<input type="file" id="cfile" accept="image/jpeg,image/png,image/webp" hidden><button class="btn" type="button" data-act="cmedia-add" style="margin-top:8px">' + ic("gallery_add") + "Добавить картинку</button></div>") +
    '<div class="grid2">' + field("Порядок", "position", c.position, "number") + (review ? "" : field("Минут", "minutes", c.minutes || 0, "number")) + "</div>" +
    (review ? "" : field("Иконка (code, rocket, bot, wallet, chat, palette…)", "icon", c.icon)) +
    (!/^(lesson|marathon)$/.test(c.kind) ? '<p class="muted small">Полный текст доступен резидентам.</p>' : '<label class="check"><span>Доступ гостям, если это первый пункт программы</span><input type="checkbox" data-f="free"' + (c.free ? " checked" : "") + "></label>") +
    '<label class="check"><span>Опубликовано</span><input type="checkbox" data-f="published"' + (c.published ? " checked" : "") + "></label>" +
    '<button class="btn main" data-act="save-content">Сохранить</button>' +
    (id !== "new" && !review ? '<button class="btn" data-cnotify="' + c.id + '">Разослать уведомление</button>' : "") +
    (id !== "new" ? '<button class="btn line" data-cdelete="' + c.id + '">Удалить</button>' : "") +
    "</div>");
  S.cmedia = (c.media || []).slice();
  renderMedia();
}

var postAudiences = {notify:"С включёнными уведомлениями", residents:"Резиденты", guests:"Гости", all:"Все, кто запускал бота"};
var postRange, sendingPost = false;
function postUrl(v) {
  try {
    var u = new URL(v);
    return /^(https?:)$/.test(u.protocol) && u.hostname && !u.username && !u.password ? u.href : "";
  } catch (_) { return ""; }
}
// Only produce a small Telegram-compatible subset. Never reinsert arbitrary editor HTML.
function postMarkup(root) {
  function collect(node) {
    if (node.nodeType === 3) return esc(node.nodeValue.replace(/\u00a0/g," "));
    if (node.nodeType !== 1) return "";
    if (node.tagName === "BR") return "\n";
    var result = "", block = false;
    Array.from(node.childNodes).forEach(function (child) {
      var paragraph = /^(DIV|P|LI)$/.test(child.nodeName);
      if ((block || paragraph) && child.previousSibling) result += "\n";
      var value = collect(child);
      result += paragraph && value === "\n" ? "" : value;
      block = paragraph;
    });
    if (node === root || !result) return result;
    var tags = {B:"b",STRONG:"b",I:"i",EM:"i",S:"s",DEL:"s",STRIKE:"s",U:"u"};
    var tag = tags[node.tagName], link = node.tagName === "A" && postUrl(node.getAttribute("href"));
    if (link) return '<a href="' + esc(link) + '">' + result + "</a>";
    if (tag) return "<"+tag+">"+result+"</"+tag+">";
    if (/bold|[6-9]00/.test(node.style.fontWeight)) result = "<b>"+result+"</b>";
    if (node.style.fontStyle === "italic") result = "<i>"+result+"</i>";
    if (/underline/.test(node.style.textDecoration)) result = "<u>"+result+"</u>";
    if (/line-through/.test(node.style.textDecoration)) result = "<s>"+result+"</s>";
    return result;
  }
  return root.textContent.trim() ? collect(root).trim() : "";
}
function postCount() {
  var element = document.createElement("div");
  element.innerHTML = S.bcText || "";
  return Array.from(element.textContent).length;
}
function postPreview() {
  var separate = S.bcImage && postCount() > 1024;
  return '<div class="post-bubble"><strong>C&amp;C Family</strong>' +
    (S.bcImage ? '<img alt="Вложение" src="' + esc(S.bcImage) + '">' : "") +
    (separate ? '</div><div class="post-bubble">' : "") +
    '<div class="post-copy">' + (S.bcText || (!S.bcImage ? '<span class="muted">Здесь появится текст сообщения</span>' : '')) + '</div></div>' +
    (S.bcButton !== false ? '<div class="post-link">Открыть C&amp;C ↗</div>' : "") +
    (separate ? '<p class="small muted">Сначала фото, затем текст отдельным сообщением.</p>' : "");
}
function adminBroadcast() {
  postRange = null;
  var tools = [["bold","<b>B</b>","Жирный"],["italic","<i>I</i>","Курсив"],["underline","<u>U</u>","Подчёркнутый"],
    ["strikeThrough","<s>S</s>","Зачёркнутый"],["link","Ссылка","Вставить ссылку"],["clear","T×","Убрать оформление"]];
  return '<div class="composer"><div class="card edit-post"><h2>Сообщение</h2><div class="writing"><div class="writing-tools" role="group" aria-label="Оформление текста">' +
    tools.map(function (t) {return '<button type="button" data-fmt="'+t[0]+'" title="'+t[2]+'" aria-label="'+t[2]+'">'+t[1]+'</button>';}).join("") +
    '</div><div id="bc-link" hidden><input class="input" type="url" aria-label="Адрес ссылки" placeholder="https://"><button data-act="bc-apply">Вставить</button><button aria-label="Закрыть" data-act="bc-cancel">×</button></div>' +
    '<div id="bc-text" contenteditable="true" role="textbox" aria-multiline="true" aria-label="Текст рассылки" data-placeholder="Напиши сообщение…">' + (S.bcText || "") +
    '</div><div class="writing-foot"><button data-act="bc-image">' + ic("gallery_add") + (S.bcImage ? "Заменить" : "Фото") +
    '</button>' + (S.bcImage ? '<button data-act="bc-noimage">Убрать</button>' : '') + '<span id="bc-count">'+postCount()+' / 4096</span></div></div>' +
    '<input type="file" id="bc-file" accept="image/jpeg,image/png,image/webp" hidden>' +
    '<label class="check"><span>Кнопка «Открыть C&amp;C»</span><input type="checkbox" id="bc-btn"' + (S.bcButton !== false ? " checked" : "") + '></label>' +
    '<label class="field"><span>Получатели рассылки</span><select id="bc-aud" class="input">' +
    Object.keys(postAudiences).map(function (k) {return '<option value="'+k+'"'+(S.bcAud === k ? " selected" : "")+'>'+postAudiences[k]+'</option>';}).join("") +
    '</select></label></div><div class="card see-post"><h2>Предпросмотр</h2><div class="post-screen" id="bc-preview">' + postPreview() +
    '</div><button class="btn main" data-act="bc-test">Отправить себе</button><p class="muted small" role="status" id="bc-result">Тест придёт только тебе в Telegram.</p>' +
    '<button class="btn" data-act="bc-send">Перейти к рассылке</button></div></div>';
}
function updatePost() {
  var ed = $("#bc-text");
  if (!ed) return;
  S.bcText = postMarkup(ed);
  S.bcButton = $("#bc-btn").checked;
  S.bcAud = $("#bc-aud").value;
  $("#bc-preview").innerHTML = postPreview();
  $("#bc-count").textContent = postCount() + " / 4096";
  $("#bc-result").textContent = postCount()>4096 ? "Сократи текст до 4096 символов." : "Тест придёт только тебе в Telegram.";
}
function saveCaret() {
  var ed = $("#bc-text"), sel = window.getSelection();
  if (!ed || !sel.rangeCount || !ed.contains(sel.getRangeAt(0).commonAncestorContainer)) return;
  postRange = sel.getRangeAt(0).cloneRange();
  document.querySelectorAll("[data-fmt]").forEach(function (button) {
    if (/^(link|clear)$/.test(button.dataset.fmt) || !document.queryCommandState) return;
    button.setAttribute("aria-pressed", String(document.queryCommandState(button.dataset.fmt)));
  });
}
function editPost(cmd) {
  var ed = $("#bc-text"), range = postRange, link = $("#bc-link"), field = link.querySelector("input");
  if (cmd === "link") {
    link.hidden = false; field.value = ""; field.focus(); return;
  }
  var url = postUrl(field.value.trim());
  if (cmd === "apply" && !url) return toast("Введи ссылку с https:// или http://");
  link.hidden = true;
  ed.focus();
  if (range && ed.contains(range.commonAncestorContainer)) {
    window.getSelection().removeAllRanges(); window.getSelection().addRange(range);
  }
  if (cmd === "cancel") return;
  if (cmd === "apply") {
    if (window.getSelection().isCollapsed) document.execCommand("insertHTML",false,'<a href="'+esc(url)+'">'+esc(url)+'</a>');
    else document.execCommand("createLink",false,url);
  } else if (cmd === "clear") {
    document.execCommand("unlink"); document.execCommand("removeFormat");
  } else document.execCommand(cmd,false,null);
  updatePost(); saveCaret();
}
document.addEventListener("selectionchange",saveCaret);
document.addEventListener("mousedown",function(e){ if (e.target.closest("[data-fmt]")) { saveCaret(); e.preventDefault(); } });
document.addEventListener("input",function(e){ if(e.target.id==="bc-text") updatePost(); });
document.addEventListener("paste",function(e){
  if (!e.target.closest("#bc-text")) return;
  e.preventDefault(); document.execCommand("insertText",false,e.clipboardData.getData("text/plain"));
});
document.addEventListener("drop",function(e){ if(e.target.closest("#bc-text")) e.preventDefault(); });
document.addEventListener("keydown",function(e){
  if (e.target.closest("#bc-link") && e.key==="Enter") { e.preventDefault(); editPost("apply"); }
});
function sendPost(mode, button) {
  if (sendingPost) return;
  updatePost();
  if (!S.bcText && !S.bcImage) return toast("Добавь текст или фото");
  if (postCount()>4096) return toast("Сократи текст до 4096 символов");
  if (mode==="confirm") {
    sheet('<h2>Отправить рассылку?</h2><p>Получатели — <b>'+esc(postAudiences[S.bcAud])+'</b>. Отменить отправку нельзя.</p><div class="post-screen">'+postPreview()+
      '</div><div class="btns"><button class="btn" data-dismiss>Назад</button><button class="btn main" data-act="bc-final">Разослать</button></div>');
    return;
  }
  var test = mode==="test", draft = {text:S.bcText, image:S.bcImage||"", button:S.bcButton};
  if (!test) draft.audience = S.bcAud;
  sendingPost = true;
  button.disabled = true;
  api("/api/admin/broadcast"+(test?"/test":""), {method:"POST",body:draft})
    .then(function(res){
      if (!test) {
        closeSheet();
        if (S.bcText===draft.text && (S.bcImage||"")===draft.image) { S.bcText=""; S.bcImage=""; render(); }
      } else if ($("#bc-result")) $("#bc-result").textContent=res.message;
      toast(res.message);
    }).catch(function(e){ toast(e.message); })
    .finally(function(){sendingPost=false; button.disabled=false;});
}


function adminTexts() {
  var d = loading("texts", "/api/admin/texts", function (x) { return x.texts; });
  if (!d) return SKEL;
  return d.map(function (t) {
    return '<div class="card" data-text="' + t.key + '"><h3>' + esc(t.title) + (t.changed ? ' <span class="status">изменён</span>' : "") + "</h3>" +
      (t.hint ? '<p class="muted small">' + esc(t.hint) + "</p>" : "") +
      '<textarea class="input" style="min-height:140px">' + esc(t.text) + "</textarea>" +
      '<div class="btns"><button class="btn" data-tsave="' + t.key + '">Сохранить</button><button class="btn line" data-ttest="' + t.key + '">Прислать мне</button>' +
      (t.changed ? '<button class="btn line" data-treset="' + t.key + '">Вернуть как было</button>' : "") + "</div></div>";
  }).join("");
}

function adminSettings() {
  var d = loading("settings", "/api/admin/settings");
  if (!d) return SKEL;
  return '<div class="card"><h3>Число участников</h3><p class="muted small">0 — считать автоматически: участники закрытой группы, а без группы — резиденты. Любое другое число покажется на главной как есть.</p>' +
    field("Показывать участников", "members_manual", d.members_manual, "number") +
    '<h3 style="margin-top:16px">Оплата картой</h3><p class="muted small">Кнопка «Оплатить картой» откроет эту ссылку (чат с менеджером). Когда деньги придут, подтверди оплату во вкладке «Оплаты». Пусто — кнопки не будет.</p>' +
    field("Ссылка для оплаты картой", "card_link", d.card_link, "text") +
    '<button class="btn main" data-act="save-settings" style="margin-top:12px">Сохранить</button></div>' +
    '<div class="card"><h3>xRocket</h3><p class="muted small">' + (d.xrocket ? "Токен добавлен. Нажми, чтобы проверить, что xRocket его принимает." : "Нет переменной XROCKET_PAY_TOKEN в Railway.") + "</p>" +
      '<div id="xrCheck"></div><button class="btn" data-act="xrocket-check" style="margin-top:10px">Проверить xRocket</button></div>' +
    '<div class="card"><h3>Подключения</h3>' +
      '<div class="kv"><span>Адрес приложения</span><b>' + esc(d.public_url || "не задан") + "</b></div>" +
      '<div class="kv"><span>Бот</span><b>@' + esc(d.bot) + "</b></div>" +
      '<div class="kv"><span>ID группы</span><b>' + esc(d.group_id || "не задан") + "</b></div>" +
      '<div class="kv"><span>Поддержка</span><b>@' + esc(d.support) + "</b></div>" +
      '<div class="kv"><span>Оплата</span><b>' + (d.methods.length ? d.methods.join(", ") : "не подключена") + "</b></div>" +
      '<p class="muted small" style="margin:10px 0 0">Эти значения задаются в переменных Railway: GROUP_ID, SUPPORT_USERNAME, PAYMENT_PROVIDER_TOKEN, CRYPTO_PAY_TOKEN, XROCKET_PAY_TOKEN.</p>' +
    "</div>";
}

// ---------- Лист снизу ----------

function parserExample(bot) {
  return '<h3>Студия «Пример» · Дублин</h3><p>' + (bot ?
    'У студии есть сайт. Ссылка на Telegram-бота не найдена. Запись по телефону.' :
    'В карточке есть телефон и Instagram. Сайт в источниках не найден.') +
    '</p><b>Что предложить</b><p>' + (bot ?
    'Бот для записи на услугу с выбором мастера и напоминанием о визите.' :
    'Страница с ценами, примерами работ и записью на свободное время.') + '</p>';
}

function previewParser() {
  sheet('<h2>Поиск клиентов</h2><p class="muted small">Пример на вымышленных данных</p><div class="art">'+scene("magnifier")+'</div>'+
    '<div class="example-modes"><button aria-pressed="true" data-example="site">Без сайта</button>'+
    '<button aria-pressed="false" data-example="bot">Без бота</button></div>'+
    '<div id="example-lead" aria-live="polite">'+parserExample(false)+'</div>'+
    '<p class="muted">Резидентам доступны поиск по городам, контакты, тексты для первого сообщения и сохранение клиентов.</p>'+
    '<button class="btn main" data-nav="join">Вступить в C&amp;C Family</button>');
}

function sheet(html) {
  $("#sheet").innerHTML = '<div class="grip"></div>' + html;
  $("#sheet").classList.add("show");
  watchMotion();
  $("#sheet-bg").classList.add("show");
  document.body.style.overflow = "hidden";
  if (window.ccTranslate) window.ccTranslate();
}
function closeSheet() {
  $("#sheet").classList.remove("show");
  $("#sheet").querySelectorAll("video").forEach(function(v){if(!v.paused)v.pause();});
  $("#sheet").querySelectorAll(".art").forEach(function(node){if(motionWatcher)motionWatcher.unobserve(node);});
  $("#sheet-bg").classList.remove("show");
  document.body.style.overflow = "";
}

// ---------- Отрисовка ----------

function render() {
  if (!S.boot) return;
  var r = route();
  var html;
  if (S.boot.gate) {
    $("#app").innerHTML = viewGate();
    $("#nav").innerHTML = "";
    $("#rail").innerHTML = "";
    try { tg && tg.BackButton && tg.BackButton.hide(); } catch (e) {}
    afterRender();
    return;
  }
  switch (r.name) {
    case "": html = viewHome(); break;
    case "categories": html = viewCategories(); break;
    case "course": html = viewSection("lesson"); break;
    case "list": html = viewSection(r.arg); break;
    case "item": html = viewItem(r.arg); break;
    case "marathon": html = viewMarathon(); break;
    case "skills": html = viewCatalog("skill"); break;
    case "plugins": html = viewCatalog("plugin"); break;
    case "chat": html = viewChat(); break;
    case "nav": html = viewNavigation(); break;
    case "free": html = viewFree(); break;
    case "community": html = viewCommunity(false); break;
    case "join": html = viewCommunity(true); break;
    case "profile": html = viewProfile(); break;
    case "admin": html = viewAdmin(r.arg); break;
    default: html = viewNotFound();
  }
  var roleBar = me().view_as ? '<div class="role-bar"><span>Просмотр · ' + (me().view_as==="resident"?"Резидент":"Гость") +
    '</span><button data-view-as="return">В админку '+ic("arrow")+'</button></div>' : "";
  $("#app").innerHTML = roleBar + (!ROOTS[r.name] && !(tg && tg.BackButton) ?
    '<button class="family-back" data-back>' + ic("back") + 'Назад</button>' : "") + html;
  renderNav();
  updateBack();
  visit(r.name + (r.name === "list" ? "/" + r.arg : ""));
  bindGalleries();
  watchMotion();
  afterRender();
}
function afterRender() {
  document.querySelectorAll("[data-bird]").forEach(function (b) { b.innerHTML = BIRD; });
  if (window.ccTranslate) window.ccTranslate();
}

function viewGate() {
  var g = S.boot.gate;
  return '<section class="view gate"><div class="gate-logo">' + BIRD + "</div>" +
    "<h1>Подпишись на канал " + esc(g.name) + "</h1>" +
    '<p class="lead">Приложение C&amp;C открывается подписчикам канала. Там гайды, промпты, разборы и новости сообщества.</p>' +
    '<ol class="ladder">' +
      '<li class="now"><i>1</i><div><b>Подай заявку в канал</b><span>Кнопка ниже откроет Telegram</span></div></li>' +
      "<li><i>2</i><div><b>Вернись и нажми «Проверить»</b><span>Бот увидит заявку и сразу всё откроет</span></div></li>" +
    "</ol>" +
    '<div class="gate-btns"><button class="btn glow" data-act="gate-join">' + ic("send") + "Подать заявку в канал</button>" +
    '<button class="btn" data-act="gate-check">Проверить</button></div></section>';
}

function showError(e) {
  if (e && e.status === 401) {
    $("#app").innerHTML = '<section class="view">' + empty("lock", "Открой приложение через бота в Telegram. Если окно было открыто долго — закрой и открой снова.") + "</section>";
    return;
  }
  toast(e && e.message ? e.message : "Что-то пошло не так");
}

// ---------- Действия ----------

function reloadBoot() {
  return api("/api/bootstrap").then(function (d) {
    S.boot = d; S.cache = {};
    try { sessionStorage.setItem("cc_boot_v18", JSON.stringify(d)); } catch (e) {}
    applyLang();
    render();
  });
}

function toggleDone(id) {
  var item = S.cache["item:" + id];
  var done = !(item && item.done);
  api("/api/content/" + id + "/done", { method: "POST", body: { done: done } }).then(function (r) {
    if (item) item.done = done;
    S.boot.lessons.forEach(function (l) { if (String(l.id) === String(id)) l.done = done; });
    if (r.marathon) S.boot.marathon = r.marathon;
    Object.keys(S.cache).forEach(function (k) { if (k.indexOf("list:") === 0) (S.cache[k] || []).forEach(function (l) { if (String(l.id) === String(id)) l.done = done; }); });
    haptic(done ? "ok" : "");
    if (done && item && item.kind === "marathon") toast("День закрыт. Следующий откроется завтра");
    else if (done) toast("Отмечено");
    render();
  }).catch(function (e) { toast(e.message); });
}

function share(id) {
  var item = S.cache["item:" + id];
  var url = "https://t.me/" + links().bot + "?startapp=item-" + id;
  var text = item ? item.title + " — в C&C Family" : "C&C Family";
  openLink("https://t.me/share/url?url=" + encodeURIComponent(url) + "&text=" + encodeURIComponent(text));
}

function checkAccess() {
  toast("Проверяю…");
  api("/api/access/check", { method: "POST" }).then(function (r) {
    toast(r.message);
    if (r.access.resident !== resident()) reloadBoot();
  }).catch(function (e) { toast(e.message); });
}

function readForm(root) {
  var out = {};
  root.querySelectorAll("[data-f]").forEach(function (el) {
    var k = el.getAttribute("data-f");
    out[k] = el.type === "checkbox" ? el.checked : el.type === "number" ? Number(el.value || 0) : el.value;
  });
  return out;
}

document.addEventListener("keydown", function (ev) {
  if (ev.key === "Escape" && $("#sheet").classList.contains("show")) closeSheet();
});
document.addEventListener("click", function (ev) {
  var t = ev.target;
  var el;
  if ((el=t.closest("[data-view-as]"))) { viewRole(el.dataset.viewAs); return; }
  if ((el=t.closest("[data-availability]"))) { askMode(el.dataset.availability); return; }
  if ((el=t.closest("[data-save-mode]"))) { saveMode(el); return; }
  if (galleryClick(t)) return;
  if ((el = t.closest("[data-fmt]"))) { editPost(el.dataset.fmt); return; }
  if (t.closest("#bc-text a, .post-screen a")) { ev.preventDefault(); return; }
  if (t.closest("[data-back]")) { goBack(); return; }
  if (t.closest("[data-find]")) { finder(); return; }
  if (t.closest("[data-dismiss]")) { closeSheet(); return; }
  if ((el=t.closest("[data-story]"))) {
    S.storyIndex=Number(el.dataset.story);
    $("#story").innerHTML=productStory();
    watchMotion();
    $("#story [aria-pressed=true]").focus({preventScroll:true});
    return;
  }
  if (t.closest("[data-inside]")) {
    $("#inside").open = true;
    $("#inside").scrollIntoView({block:"start"}); return;
  }
  if (t.closest("[data-compare]")) {
    var table = $("#compare");
    table.hidden = !table.hidden;
    t.closest("[data-compare]").setAttribute("aria-expanded", String(!table.hidden)); return;
  }
  if ((el = t.closest("a[data-ext]"))) { ev.preventDefault(); openLink(el.href); return; }
  if ((el = t.closest("[data-day]"))) { haptic(); pickChartDay(+el.getAttribute("data-day")); return; }
  if ((el = t.closest("[data-copy]"))) { copyText(S.codeBlocks[+el.getAttribute("data-copy")] || ""); return; }
  if ((el = t.closest("[data-example]"))) {
    el.parentElement.querySelectorAll("button").forEach(function(btn){btn.setAttribute("aria-pressed",String(btn===el));});
    $("#example-lead").innerHTML=parserExample(el.dataset.example==="bot");
    return;
  }
  if ((el = t.closest("[data-nav]"))) {
    var n = el.getAttribute("data-nav");
    haptic();
    if (el.closest("#sheet")) closeSheet();
    if ((n === "@parser" || n === "@clients") && !resident() && !me().parser_access) {
      previewParser();
      return;
    }
    if (n.charAt(0) === "@") { visit(n); openModule(n.slice(1)); } else go(n);
    return;
  }
  if ((el = t.closest("[data-cat]"))) {
    S.catFilter = S.catFilter || {};
    S.catFilter[el.getAttribute("data-cat")] = el.getAttribute("data-cf");
    haptic(); var y = window.scrollY, x = el.parentNode.scrollLeft; render(); window.scrollTo(0, y);
    var ch = document.querySelector(".catalog .chips"); if (ch) ch.scrollLeft = x;
    return;
  }
  if ((el = t.closest("[data-go]"))) { go(el.getAttribute("data-go")); return; }
  if ((el = t.closest("[data-item]"))) { if (el.getAttribute("data-item")) go("item/" + el.getAttribute("data-item")); return; }
  if ((el = t.closest("[data-tariff]"))) {
    var tid = el.getAttribute("data-tariff");
    var tt = S.boot.tariffs.filter(function (x) { return x.id === tid; })[0];
    if (!tt) return;
    if (!tt.available) { toast(tt.active ? "Места на эту неделю закончились" : "Этот тариф скоро откроется"); return; }
    S.tariff = tid; haptic();
    document.querySelectorAll(".plan").forEach(function (n) { n.setAttribute("aria-pressed", String(n.getAttribute("data-tariff") === tid)); });
    $("#paybox").innerHTML = checkout();
    if ($("#compare")) $("#compare").innerHTML = compareTable(S.boot.tariffs);
    if (window.ccTranslate) window.ccTranslate();
    return;
  }
  if ((el = t.closest("[data-pay]"))) { pay(el.getAttribute("data-pay")); return; }
  if ((el = t.closest("[data-ext-tg]"))) { openLink(el.getAttribute("data-ext-tg")); return; }
  if (t.closest("#sheet-bg")) { closeSheet(); return; }
  if ((el = t.closest("[data-user]"))) { userSheet(+el.getAttribute("data-user")); return; }
  if ((el = t.closest("[data-grant]"))) {
    var uid = +el.getAttribute("data-uid");
    el.disabled = true;
    api("/api/admin/users/" + uid + "/grant", { method: "POST", body: { days: +el.getAttribute("data-grant"), tariff: el.getAttribute("data-tariff-id") || "base", notify: true } })
      .then(function () { toast("Доступ выдан, человеку пришло сообщение"); closeSheet(); S.admin.users = null; render(); })
      .catch(function (e) { el.disabled = false; toast(e.message); });
    return;
  }
  if ((el = t.closest("[data-revoke]"))) {
    api("/api/admin/users/" + el.getAttribute("data-revoke") + "/revoke", { method: "POST" })
      .then(function () { toast("Доступ закрыт"); closeSheet(); S.admin.users = null; render(); }).catch(function (e) { toast(e.message); });
    return;
  }
  if ((el = t.closest("[data-ban]"))) {
    api("/api/admin/users/" + el.getAttribute("data-ban") + "/ban", { method: "POST", body: { banned: el.getAttribute("data-v") === "1" } })
      .then(function () { toast("Готово"); closeSheet(); S.admin.users = null; render(); }).catch(function (e) { toast(e.message); });
    return;
  }
  if ((el = t.closest("[data-chat]"))) { chatWith(el.getAttribute("data-chat")); return; }
  if ((el = t.closest("[data-ufilter]"))) { S.admin.filter = el.getAttribute("data-ufilter"); S.admin.users = null; render(); return; }
  if ((el = t.closest("[data-ckind]"))) { S.admin.kind = el.getAttribute("data-ckind"); render(); return; }
  if ((el = t.closest("[data-cedit]"))) { contentSheet(el.getAttribute("data-cedit")); return; }
  if ((el = t.closest("[data-cnotify]"))) {
    api("/api/admin/content/" + el.getAttribute("data-cnotify") + "/notify", { method: "POST" }).then(function (r) { toast(r.message); }).catch(function (e) { toast(e.message); });
    return;
  }
  if ((el = t.closest("[data-cdelete]"))) {
    if (el.getAttribute("data-sure") !== "1") { el.setAttribute("data-sure", "1"); el.textContent = "Точно удалить? Нажми ещё раз"; return; }
    api("/api/admin/content/" + el.getAttribute("data-cdelete"), { method: "DELETE" }).then(function () {
      toast("Удалено"); closeSheet(); S.admin["content_" + S.admin.kind] = null; refreshContent(); render();
    }).catch(function (e) { toast(e.message); });
    return;
  }
  if ((el = t.closest("[data-tsave]")) || (el = t.closest("[data-treset]"))) {
    var key = el.getAttribute("data-tsave") || el.getAttribute("data-treset");
    var box = t.closest("[data-text]");
    var value = el.hasAttribute("data-treset") ? "" : box.querySelector("textarea").value;
    api("/api/admin/texts/" + key, { method: "PUT", body: { text: value } }).then(function () { toast("Сохранено"); S.admin.texts = null; render(); }).catch(function (e) { toast(e.message); });
    return;
  }
  if ((el = t.closest("[data-ttest]"))) {
    api("/api/admin/texts/" + el.getAttribute("data-ttest") + "/test", { method: "POST" }).then(function (r) { toast(r.ok ? "Отправил в чат с ботом" : "Не смог написать: нажми /start в боте"); }).catch(function (e) { toast(e.message); });
    return;
  }
  if ((el = t.closest("[data-act]"))) action(el.getAttribute("data-act"), el);
});

document.addEventListener("keydown", function (ev) {
  if (ev.key === "Enter" && ev.target.id === "user-q") { S.admin.q = ev.target.value.trim(); S.admin.users = null; render(); }
});
document.addEventListener("change", function (ev) {
  if (ev.target.id === "cfile") {
    var file = ev.target.files[0];
    ev.target.value = "";
    if (!file) return;
    var fd = new FormData(); fd.append("file", file, file.name);
    toast("Загружаю…");
    api("/api/admin/upload", { method: "POST", body: fd }).then(function (r) {
      S.cmedia = (S.cmedia || []).concat([r.url]); renderMedia(); toast("Картинка добавлена");
    }).catch(function (e) { toast(e.message); });
    return;
  }
  if (ev.target.id === "bc-aud" || ev.target.id === "bc-btn") updatePost();
  if (ev.target.id === "bc-file") {
    var f = ev.target.files[0];
    if (!f) return;
    if (f.size > 9 * 1024 * 1024) { toast("Картинка больше 9 МБ"); return; }
    if (!/^image\/(png|webp|jpeg)$/.test(f.type)) return toast("Выбери JPG, PNG или WebP");
    var r = new FileReader();
    r.onload = function () { S.bcImage = r.result; render(); };
    r.readAsDataURL(f);
  }
});

function refreshContent() {
  api("/api/bootstrap").then(function (d) { S.boot = d; S.cache = {}; }).catch(function () {});
}

function action(act, el) {
  switch (act) {
    case "done": toggleDone(el.getAttribute("data-id")); break;
    case "share": share(el.getAttribute("data-id")); break;
    case "support": chatWith(links().support); break;
    case "group": openLink(links().group); break;
    case "chat-join": if (links().chat) { haptic("ok"); openLink(links().chat); } else toast("Ссылка на чат пока не настроена — напиши в поддержку"); break;
    case "gate-join": openLink(S.boot.gate.link); S.gateOpened = Date.now(); break;
    case "gate-check":
      el.disabled = true;
      api("/api/gate/check", { method: "POST" }).then(function (r) {
        el.disabled = false;
        if (r.ok) { haptic("ok"); reloadBoot().then(function () { toast(r.message); }); } else toast(r.message);
      }).catch(function (e) { el.disabled = false; toast(e.message); });
      break;
    case "platform":
      S.platform = el.getAttribute("data-v");
      try { localStorage.setItem("cc_platform", S.platform); } catch (e) {}
      haptic(); render();
      break;
    case "free-path":
      S.freePath = el.getAttribute("data-v");
      try { localStorage.setItem("cc_free_path", S.freePath); } catch (e) {}
      haptic(); render();
      break;
    case "free-done":
      var fid = el.getAttribute("data-id");
      el.disabled = true;
      api("/api/content/" + fid + "/done", { method: "POST", body: { done: true } }).then(function () {
        haptic("ok");
        (S.cache["list:free"] || []).forEach(function (i) { if (String(i.id) === String(fid)) i.done = true; });
        var d = (S.cache["list:free"] || []).filter(function (i) { return i.module === "done"; })[0];
        if (d) go("item/" + d.id); else render();
      }).catch(function (e) { el.disabled = false; toast(e.message); });
      break;
    case "chat-locked": haptic(); toast("Заявка откроется после оплаты доступа"); break;
    case "pay-support": chatWith(links().support, "Привет! Хочу оплатить C&C Family"); break;
    case "check-access": checkAccess(); break;
    case "to-tariffs": var el2 = $("#tariffs"); if (el2) el2.scrollIntoView({ behavior: window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto":"smooth" }); break;
    case "theme": setTheme(theme() === "dark" ? "light" : "dark", true); render(); break;
    case "lang":
      var curL = S.boot.me.lang || "";
      sheet("<h2>Язык</h2>" + '<div class="set">' + [["", "Как на устройстве"]].concat(LANGS).map(function (l) {
        return '<button class="set-row" data-act="lang-set" data-v="' + l[0] + '"><span class="t"><b class="' + (l[0] ? "notr" : "") + '">' + l[1] + "</b></span>" +
          (curL === l[0] ? ic("check") : "") + "</button>";
      }).join("") + "</div>" + (window.CC_LANG !== "ru" ? '<p class="muted small">Уроки и материалы пока на русском</p>' : ""));
      break;
    case "lang-set":
      var nl = el.getAttribute("data-v");
      S.boot.me.lang = nl;
      try { if (nl) localStorage.setItem("cc_lang", nl); else localStorage.removeItem("cc_lang"); } catch (e) {}
      applyLang(); closeSheet(); render(); haptic("ok");
      api("/api/prefs", { method: "POST", body: { lang: nl } }).catch(function () {});
      break;
    case "notify":
      var v = !me().notify;
      S.boot.me.notify = v; render();
      api("/api/prefs", { method: "POST", body: { notify: v } }).then(function () { toast(v ? "Бот напишет о новых уроках" : "Уведомления выключены"); }).catch(function (e) { toast(e.message); });
      break;
    case "plan-edit": S.admin.planDraft=Object.assign({},S.admin.tariffs[+el.dataset.i]);render();break;
    case "plan-back": S.admin.planDraft=null; S.admin.comparing=false; S.admin.compare=null; render();break;
    case "compare-open": S.admin.comparing=true;render();break;
    case "save-tariffs": savePlan(el,false);break;
    case "tariff-del": savePlan(el,true);break;
    case "tariff-add":
      S.admin.planDraft={id:"t"+Date.now().toString(36),title:"",subtitle:"",price:0,price_usd:0,days:30,
        stars:0,active:false,mentor:false,weekly_seats:0,badge:"",features:[],note:"",tribute_link:"",tribute_id:0};
      render();break;
    case "crow-add":
      S.admin.compare = readCompare().concat([{ label: "", cells: {}, "default": "+" }]); render();
      break;
    case "crow-del":
      var rows = readCompare(); rows.splice(+el.getAttribute("data-i"), 1); S.admin.compare = rows; render();
      break;
    case "save-compare":
      api("/api/admin/compare", { method: "PUT", body: readCompare().filter(function (r) { return r.label; }) }).then(function (d) {
        S.admin.compare = d.rows; S.admin.comparing=false; toast(d.demo?"Демо · сохранено до перезагрузки":"Таблица сохранена"); refreshContent(); render();
      }).catch(function (e) { toast(e.message); });
      break;
    case "save-content":
      var root = el.closest("[data-cform]");
      var data = readForm(root);
      data.kind = root.getAttribute("data-kind");
      data.module = data.module || "";
      data.icon = data.icon || "";
      data.minutes = data.minutes || 0;
      if (data.kind === "review") data.free = true;
      data.media = (S.cmedia || []).slice(0, 6);
      if (data.free === undefined) data.free = !!((S.admin["content_" + S.admin.kind] || []).find(function(i){return String(i.id)===String(root.getAttribute("data-cform"));}) || {}).free;
      var id = root.getAttribute("data-cform");
      api("/api/admin/content" + (id ? "/" + id : ""), { method: id ? "PUT" : "POST", body: data }).then(function () {
        toast("Сохранено"); closeSheet(); S.admin["content_" + S.admin.kind] = null; refreshContent(); render();
      }).catch(function (e) { toast(e.message); });
      break;
    case "cmedia-add":
      if ((S.cmedia || []).length >= 6) { toast("Не больше 6 картинок"); return; }
      $("#cfile").click(); break;
    case "cmedia-del": S.cmedia.splice(+el.getAttribute("data-i"), 1); renderMedia(); break;
    case "bc-image": $("#bc-file").click(); break;
    case "bc-noimage": S.bcImage = ""; render(); break;
    case "bc-apply": editPost("apply"); break;
    case "bc-cancel": editPost("cancel"); break;
    case "bc-test": sendPost("test",el); break;
    case "bc-send": sendPost("confirm",el); break;
    case "bc-final": sendPost("final",el); break;
    case "xrocket-check":
      el.disabled = true;
      api("/api/admin/xrocket/check", { method: "POST" }).then(function (r) {
        el.disabled = false;
        var box = $("#xrCheck");
        if (box) box.innerHTML = '<p class="small" style="margin:8px 0 0;color:' + (r.ok ? "var(--tx)" : "#e5786d") + '">' + esc(r.message) + "</p>" +
          (r.webhook ? '<p class="muted small" style="margin:6px 0 0">Адрес для вебхука в xRocket: <b class="notr" data-copy-text="' + esc(r.webhook) + '">' + esc(r.webhook) + "</b></p>" : "");
      }).catch(function (e) { el.disabled = false; toast(e.message); });
      break;
    case "save-settings":
      var s = readForm(el.closest(".card"));
      api("/api/admin/settings", { method: "PUT", body: s }).then(function () { toast("Сохранено"); S.admin.settings = null; S.admin.overview = null; refreshContent(); }).catch(function (e) { toast(e.message); });
      break;
  }
}

// ---------- Листание мышью (ПК) ----------

(function () {
  var drag = null, lastDrag = 0;
  document.addEventListener("pointerdown", function (e) {
    if (e.pointerType !== "mouse" || e.button !== 0) return;
    var box = e.target.closest(".chips, .reviews, .atabs, .gal-track");
    if (!box || box.scrollWidth <= box.clientWidth + 2) return;
    drag = { box: box, x: e.clientX, left: box.scrollLeft, moved: false };
  });
  document.addEventListener("pointermove", function (e) {
    if (!drag) return;
    var dx = e.clientX - drag.x;
    if (!drag.moved && Math.abs(dx) > 5) {
      drag.moved = true;
      drag.box.classList.add("dragging");
    }
    if (drag.moved) { drag.box.scrollLeft = drag.left - dx; e.preventDefault(); }
  });
  function end() {
    if (!drag) return;
    var d = drag; drag = null;
    d.box.classList.remove("dragging");
    if (d.moved) {
      lastDrag = Date.now();
      if (d.box.classList.contains("gal-track")) {
        var w = d.box.clientWidth, j = Math.round(d.box.scrollLeft / w);
        d.box.scrollTo({ left: j * w, behavior: "smooth" });
      }
      if (d.box.classList.contains("slides")) {
        var first = d.box.firstElementChild, step = first ? first.offsetWidth + 10 : d.box.clientWidth;
        var i = Math.max(0, Math.min(d.box.children.length - 1, Math.round(d.box.scrollLeft / step)));
        d.box.scrollTo({ left: i * step, behavior: "smooth" });
      }
    }
  }
  document.addEventListener("pointerup", end);
  document.addEventListener("pointercancel", end);
  document.addEventListener("click", function (e) {
    if (Date.now() - lastDrag < 250) { e.stopPropagation(); e.preventDefault(); }
  }, true);
  document.addEventListener("dragstart", function (e) { if (e.target.closest(".chips, .gal-track")) e.preventDefault(); });
})();

// ---------- Запуск ----------

function startParam() {
  var p = "";
  try { p = (tg && tg.initDataUnsafe && tg.initDataUnsafe.start_param) || ""; } catch (e) {}
  if (!p) { var m = /[?&]startapp=([^&#]+)/.exec(location.search); if (m) p = decodeURIComponent(m[1]); }
  return p;
}

function boot() {

  if (tg) {
    try {
      tg.ready(); tg.expand();
      if (tg.disableVerticalSwipes) tg.disableVerticalSwipes();
      tg.BackButton.onClick(goBack);
    } catch (e) {}
  }
  // Telegram открывает приложение с #tgWebAppData=… в адресе — убираем, это не страница.
  if (/tgWebApp|=/.test(location.hash)) {
    try { history.replaceState(null, "", location.pathname + location.search); } catch (e) { location.hash = ""; }
  }
  var saved = null;
  try { saved = localStorage.getItem("cc_theme"); } catch (e) {}
  setTheme(saved || (tg && tg.colorScheme === "light" ? "light" : document.documentElement.dataset.theme || "dark"), false);

  // Возврат из парсера/скриптов — показываем сразу, данные обновляем в фоне.
  var cached = null;
  try {
    var snapshot = JSON.parse(sessionStorage.getItem("cc_boot_v18") || "null");
    if (snapshot && tg && tg.initDataUnsafe && tg.initDataUnsafe.user &&
        !snapshot.me.view_as && !sessionStorage.getItem("cc_view_as") && snapshot.me.id === tg.initDataUnsafe.user.id) cached = snapshot;
  } catch (e) {}
  var param = startParam(), handled = false;
  try { handled = sessionStorage.getItem("cc_param") === param; sessionStorage.setItem("cc_param", param); } catch (e) {}
  if (param && !handled && !location.hash) {
    if (param === "join") location.hash = "join";
    else if (/^item-\d+$/.test(param)) location.hash = "item/" + param.slice(5);
    else if (/^(marathon|course|profile|categories|nav|skills|plugins|chat|free)$/.test(param)) location.hash = param;
  }
  try {
    var ret = sessionStorage.getItem("cc_return");
    if (ret && !location.hash) { location.hash = ret.replace(/^#/, ""); }
    sessionStorage.removeItem("cc_return");
  } catch (e) {}

  var splash = $("#splash");
  if (cached && window.ccTurn) {splash.classList.add("out");window.ccTurn(true);}
  var started = Date.now();
  var hide = function () {
    if(window.ccLoaded) window.ccLoaded();
    var wait = cached || document.documentElement.dataset.preview ? 0 : Math.max(0, 280 - (Date.now() - started));
    setTimeout(function () { splash.classList.add("out"); }, wait);
  };
  if (cached) { S.boot = cached; applyLang(); render(); hide(); }
  api("/api/bootstrap").then(function (d) {
    S.boot = d;
    try { sessionStorage.setItem("cc_boot_v18", JSON.stringify(d)); } catch (e) {}
    if (d.me.theme && !saved) setTheme(d.me.theme, false);
    applyLang();
    render();
    hide();
  }).catch(function (e) {
    hide();
    var banned = e.detail && e.detail.code === "banned";
    $("#app").innerHTML = '<section class="view">' + empty(banned ? "lock" : "info",
      banned ? e.message : e.status === 401 ? "Открой приложение через бота в Telegram. Если окно было открыто долго — закрой и открой снова." : e.message,
      banned ? '<button class="btn" data-act="support">Написать в поддержку</button>' : '<button class="btn main" onclick="location.reload()">Обновить</button>') + "</section>";
    $("#nav").innerHTML = "";
    $("#rail").innerHTML = "";
  });
}

window.addEventListener("pageshow", function (e) { if (e.persisted) reloadBoot().catch(function () {}); });
document.querySelectorAll("[data-bird]").forEach(function (b) { b.innerHTML = BIRD; });
boot();
})();
