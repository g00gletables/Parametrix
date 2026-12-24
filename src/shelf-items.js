// Нумерация по очереди добавления, независимо от отсека и группировки геометрии.
export function shelfItems(zones=[]){
 const result=[];
 zones.forEach((zone,zi)=>(zone.heights??[]).forEach((height,item)=>{
  const settings=zone.itemSettings?.[item]??{},index=result.length;
  result.push({zone,zi,item,height,settings,index,order:Number.isFinite(settings.order)?settings.order:index});
 }));
 return result.sort((a,b)=>a.order-b.order||a.index-b.index).map((entry,i)=>({...entry,number:i+1}));
}
