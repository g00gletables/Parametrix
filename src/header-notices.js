// Независимые источники, один временный баннер. Повторный render не продлевает TTL.
export function createHeaderNotices(element,{duration=7000,setTimer=setTimeout,clearTimer=clearTimeout}={}){
 const previous=new Map();let timer;
 return function notify(channel,message,level='error'){
  const text=String(message||'');const key=level+':'+text;
  if(previous.get(channel)===key)return;
  previous.set(channel,key);if(!text)return;
  if(timer)clearTimer(timer);
  element.textContent=text; element.title=text; element.dataset.level=level;element.hidden=false;
  timer=setTimer(()=>{element.hidden=true;element.textContent='';element.removeAttribute('title');timer=null;},duration);
 };
}
