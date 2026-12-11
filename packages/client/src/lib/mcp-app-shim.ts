/**
 * The script of a connected app's own sandboxed page (docs/adr/doug-0133-mcp-apps-inline-cards.md), put first in it
 * (`mcpAppPage`): text the page runs, never code of ours. It gives the page stand-ins for the storage an opaque origin
 * refuses, tells us it started, measures its height (an app that reports its own is heard over this; a height that only
 * grew because its frame did, as `100vh` and a margin does, is marked `follows`), follows the app's theme and tells us
 * when the person presses inside the page. A press carries a word made up here, before any of
 * the page's own scripts run, so the page can't claim one: only a real pointer (`isTrusted`) is told.
 */
export const MCP_APP_SHIM = `<script>(function(){
var say=window.parent.postMessage.bind(window.parent),key="";
try{var b=new Uint32Array(4);crypto.getRandomValues(b);key=Array.prototype.join.call(b,"-")}catch(_){}
function post(m){try{say(m,"*")}catch(_){}}
function press(up){return function(e){if(e.isTrusted&&(!up||e.button===0))post({agentesMcpApp:"press",key:key,up:up})}}
window.addEventListener("pointerdown",press(false),true);
window.addEventListener("pointerup",press(true),true);
function mem(){var d={};return{getItem:function(k){k=String(k);return Object.prototype.hasOwnProperty.call(d,k)?d[k]:null},setItem:function(k,v){d[String(k)]=String(v)},removeItem:function(k){delete d[String(k)]},clear:function(){d={}},key:function(i){var k=Object.keys(d)[i];return k===undefined?null:k},get length(){return Object.keys(d).length}}}
["localStorage","sessionStorage"].forEach(function(n){try{void window[n].length}catch(e){try{Object.defineProperty(window,n,{value:mem(),configurable:true})}catch(_){}}});
try{void document.cookie}catch(e){try{Object.defineProperty(document,"cookie",{get:function(){return""},set:function(){},configurable:true})}catch(_){}}
var last=-1,queued=false,wasHigh=0,wasView=null,changed=false;
function moving(){try{return document.getAnimations().some(function(a){return a.playState==="running"&&a.effect.getTiming().iterations!==Infinity})}catch(_){return false}}
function measure(){queued=false;var d=document.documentElement;if(!d||!document.body)return;var was=d.style.height;d.style.height="max-content";var h=Math.ceil(d.getBoundingClientRect().height);d.style.height=was;
var view=window.innerHeight,more=wasView===null?0:view-wasView,grew=h-wasHigh,follows=more>0&&grew>=more&&(!changed||grew-more<=1)&&!moving();wasHigh=h;wasView=view;changed=false;
if(h!==last){last=h;post({jsonrpc:"2.0",method:"ui/notifications/size-changed",params:follows?{height:h,shim:true,follows:true}:{height:h,shim:true}})}}
function later(){if(queued)return;queued=true;(window.requestAnimationFrame||setTimeout)(measure)}
function watch(){if(window.ResizeObserver){var r=new ResizeObserver(later);r.observe(document.documentElement);if(document.body)r.observe(document.body)}if(window.MutationObserver&&document.body)new MutationObserver(function(){changed=true;later()}).observe(document.body,{subtree:true,childList:true,attributes:true,characterData:true});later()}
if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",watch);else watch();
window.addEventListener("load",later);window.addEventListener("resize",later);
window.addEventListener("message",function(e){if(e.source!==parent)return;var m=e.data;if(m&&m.method==="ui/notifications/host-context-changed"&&m.params&&(m.params.theme==="light"||m.params.theme==="dark")){var d=document.documentElement;d.style.colorScheme=m.params.theme;d.setAttribute("data-theme",m.params.theme)}});
post({agentesMcpApp:"ready",key:key});
})();</script>`;
