import * as THREE from '../vendor/three.js';
import {cabins} from './carriages.js';

// One reusable canvas per nearby vehicle. No new texture for every stop.
export class Displays {
  constructor(scene){this.scene=scene;this.items=[];this.used=0;}
  begin(){this.used=0;}
  end(){for(let i=this.used;i<this.items.length;i++)this.items[i].group.visible=false;}
  draw(m,car){
    const ref=m.route?.ref||m.ref;
    if(!ref||this.used>=32)return;
    const i=this.used++;
    if(!this.items[i]){
      const canvas=document.createElement('canvas');canvas.width=256;canvas.height=64;
      const map=new THREE.CanvasTexture(canvas);map.colorSpace=THREE.SRGBColorSpace;
      const mat=new THREE.MeshBasicMaterial({map,toneMapped:false});
      const group=new THREE.Group(),signs=[];
      for(let j=0;j<4;j++){
        const sign=new THREE.Mesh(new THREE.PlaneGeometry(1.34,.32),mat);
        group.add(sign);signs.push(sign);
      }
      this.scene.add(group);this.items[i]={canvas,map,group,signs};
    }
    const a=this.items[i],{group,signs}=a,spec=cabins[m.type];
    const label=String(ref);
    if(a.label!==label){
      const ctx=a.canvas.getContext('2d');
      ctx.fillStyle='#101b1e';ctx.fillRect(0,0,256,64);
      ctx.fillStyle='#ffcf68';ctx.font='bold 59px sans-serif';ctx.textAlign='center';
      ctx.fillText(label,128,54,243);a.label=label;a.map.needsUpdate=true;
    }
    group.visible=true;group.position.set(car.x,car.z,-car.y);
    group.rotation.set(0,car.angle,car.pitch,'YXZ');
    for(let j=0;j<4;j++){
      const sign=signs[j],side=j%2?1:-1;
      if(j<2){
        sign.position.set(side*(spec.length/2+.065),spec.floor+2.08,0);
        sign.rotation.y=side*Math.PI/2;
      }else{
        sign.position.set(spec.doors.at(-1)-1.81,spec.floor+2.04,side*(spec.width/2+.089));
        sign.rotation.y=side>0?0:Math.PI;
      }
    }
  }
}
