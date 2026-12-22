// Only request visible tiles after panning stops. The browser owns HTTP caching.
export class Basemap {
  constructor(atlas){
    this.atlas=atlas;this.images=new Map();this.tiles=[];
  }
  clear(){
    clearTimeout(this.timer);this.tiles=[];this.key=null;
  }
  paint(c,x,y,s,w,h){
    const {world}=this.atlas;
    if(world.info.cache_only)return;
    const key=[x,y,s,w,h].join('/');
    if(this.key!==key){
      this.key=key;clearTimeout(this.timer);
      this.timer=setTimeout(async()=>{
        if(!this.atlas.active)return;
        try{
          const url=(world.info.prefix||'')+'/api/basemap?'+new URLSearchParams({x,y,s,w,h});
          const tiles=await fetch(url).then(r=>r.json());
          if(this.key!==key||!this.atlas.active)return;
          this.tiles=tiles;
          for(const [id] of tiles){
            let img=this.images.get(id);
            if(!img){
              img=new Image();
              img.onload=()=>this.atlas.dirty();
              img.src='https://tile.openstreetmap.org/'+id+'.png';
            }
            this.images.delete(id);this.images.set(id,img);
            if(this.images.size>160)this.images.delete(this.images.keys().next().value);
          }
          this.atlas.dirty();
        }catch{/* Local vector layers are always available. */}
      },240);
    }
    for(const [id,a,b,d] of this.tiles){
      const img=this.images.get(id);
      if(!img?.naturalWidth)continue;
      c.save();c.globalAlpha=.63;
      c.transform((b[0]-a[0])*s,(a[1]-b[1])*s,(d[0]-a[0])*s,(a[1]-d[1])*s,w/2+(a[0]-x)*s,h/2+(y-a[1])*s);
      c.drawImage(img,0,0,1.002,1.002);c.restore();
    }
  }
}
