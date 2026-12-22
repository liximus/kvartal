import {node} from './icons.js';

export function mapLinks(lat,lon){
  const links=node('div',null,'map-links');
  if(!Number.isFinite(lat+lon))return links;
  const point=lon+','+lat;
  for(const [name,url] of [
    ['Яндекс Карты','https://yandex.ru/maps/?ll='+point+'&z=19&pt='+point+',pm2rdm'],
    ['OpenStreetMap','https://www.openstreetmap.org/?mlat='+lat+'&mlon='+lon+'#map=19/'+lat+'/'+lon]
  ]){
    const link=node('a',name+' ↗');
    Object.assign(link,{href:url,target:'_blank',rel:'noopener noreferrer'});
    links.append(link);
  }
  return links;
}
