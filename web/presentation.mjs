import {phrases,fragments,templates} from './locale-pt.mjs';
const root=document.documentElement;let language='en',theme='dark';try{language=localStorage.getItem('ember-language')||'en';theme=localStorage.getItem('ember-theme')||'dark';}catch{}
const query=new URL(location.href).searchParams;if(['en','pt-BR'].includes(query.get('lang')))language=query.get('lang');if(['light','dark'].includes(query.get('theme')))theme=query.get('theme');
const tools=document.createElement('div');
tools.className='display-preferences';
tools.innerHTML='<div class="language-segment" role="group" aria-label="Language"><button type="button" data-language="en">EN</button><button type="button" data-language="pt-BR">PT-BR</button></div><button type="button" id="interfaceTheme" aria-label="Appearance">Light</button>';
document.querySelector('header:is(.mast,.masthead)').append(tools);
const currentPath = location.pathname.replace(/\/$/, '') || '/';
for (const link of document.querySelectorAll('header:is(.mast,.masthead) nav a')) {
    const path = link.pathname.replace(/\/$/, '') || '/';
    if (path === currentPath) link.setAttribute('aria-current', 'page');
}
const languageButtons=tools.querySelectorAll('[data-language]');
const originals=new WeakMap(),attributes=new WeakMap();
export function translateText(value){if(language==='en')return value;const trim=value.trim();if(phrases[trim])return value.replace(trim,phrases[trim]);let out=value;for(const [pattern,render]of templates){if(pattern.test(trim)){out=value.replace(trim,trim.replace(pattern,render));break;}}for(const [en,pt]of fragments)out=out.split(en).join(pt);return out;}
function visit(){observer.disconnect();root.lang=language;root.dataset.theme=theme;for(const control of languageButtons)control.setAttribute('aria-pressed',String(control.dataset.language===language));const button=document.querySelector('#interfaceTheme');button.textContent=theme==='dark'?(language==='en'?'Light':'Claro'):(language==='en'?'Dark':'Escuro');button.setAttribute('aria-pressed',String(theme==='light'));
 const walker=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);let node;while(node=walker.nextNode()){if(node.parentElement?.closest('script,style,code,pre,#interfaceTheme,#interfaceLanguage,.leaflet-control-attribution'))continue;const prior=originals.get(node);const original=prior&&node.nodeValue===prior.rendered?prior.original:node.nodeValue;const rendered=translateText(original);if(node.nodeValue!==rendered)node.nodeValue=rendered;originals.set(node,{original,rendered});}
 for(const el of document.querySelectorAll('[aria-label],[title],[alt],optgroup[label]')){const saved=attributes.get(el)||{};for(const name of ['aria-label','title','alt','label']){if(!el.hasAttribute(name))continue;const v=el.getAttribute(name),prev=saved[name],original=prev&&v===prev.rendered?prev.original:v,rendered=translateText(original);if(v!==rendered)el.setAttribute(name,rendered);saved[name]={original,rendered};}attributes.set(el,saved);}
 observer.observe(document.body,{childList:true,subtree:true,characterData:true});}
let queued=false;const observer=new MutationObserver(()=>{if(queued)return;queued=true;queueMicrotask(()=>{queued=false;visit();});});
function chooseLanguage(next){language=next;const u=new URL(location.href);u.searchParams.set('lang',language);history.replaceState(null,'',u);try{localStorage.setItem('ember-language',language);}catch{}visit();}for(const control of languageButtons)control.onclick=()=>chooseLanguage(control.dataset.language);document.querySelector('#interfaceTheme').onclick=()=>{theme=theme==='dark'?'light':'dark';const u=new URL(location.href);u.searchParams.set('theme',theme);history.replaceState(null,'',u);try{localStorage.setItem('ember-theme',theme);}catch{}visit();};visit();
