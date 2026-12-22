import {Batch,terrainSampler} from './geometry.js';
import {Labels,paintSurface} from './ground.js';
import {enrichGarden} from './garden.js';
import {buildHouse} from './buildings.js';
import {outerProps,streetDetails} from './street.js';

// Deliberately stateless. The renderer can abandon a request after a teleport
// without keeping a second, unbounded set of neighbourhood data in the worker.
self.onmessage = ({data})=>{
  const {job,tile,pass,size,patch}=data;
  try{
    const ground=terrainSampler(tile.terrain,tile.bounds_m);
    const cells=new Map(), atlas=new Labels(), objects=new Map();
    const at=(x,y)=>{
      const key=Math.floor(x/100)+'_'+Math.floor(y/100);
      if(!cells.has(key))cells.set(key,new Batch(1024));
      return cells.get(key);
    };
    let bitmap=null;
    if(pass==='garden'){
      const g=new Batch(32768);
      bitmap=paintSurface(tile,patch.size,patch,(pixels,ctx)=>enrichGarden(g,tile,ground,patch,pixels,ctx));
      cells.set('all',g);
    }
    if(pass==='shell'||pass==='surface')bitmap=paintSurface(tile,size);
    if(pass==='shell'||pass==='facades') {
      const g=new Batch();
      for(const b of tile.buildings)buildHouse(g,b,ground,false,null);
      outerProps(g,tile,ground);
      cells.set('all',g);
    }else if(pass==='detail'){
      for(const shop of tile.environment.storefronts){
        if(!objects.has(shop.building_id))objects.set(shop.building_id,[]);
        objects.get(shop.building_id).push(shop);
      }
      for(const b of tile.buildings)buildHouse(at(...b.centroid_m),b,ground,true,atlas,objects.get(b.id));
      streetDetails(at,tile,ground,atlas);
    }
    const labels=atlas.result();
    const transfer=[bitmap,labels].filter(Boolean);
    const meshes=[];
    for(const [key,batch] of cells){
      if(!batch.i)continue;
      const mesh=batch.result();
      transfer.push(mesh.vertices,mesh.indices.buffer,mesh.normals,mesh.tints);
      meshes.push({key,...mesh});
    }
    self.postMessage({job,pass,meshes,bitmap,labels},transfer);
  }catch(e){
    self.postMessage({job,pass,error:e.stack||String(e)});
  }
};
