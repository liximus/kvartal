// OSM clipping can discard sub-metre pieces at tile boundaries. Join only
// tangent ends of the same way or consecutive directed route members.
export function linkRails(life){
  const grid=new Map(),ends=[];
  const cell=(x,y)=>Math.floor(x)+'/'+Math.floor(y);
  for(const list of life.network.values())for(const seg of list){
    if(!['rail','subway','tram'].includes(seg.kind))continue;
    const k=cell(...seg.e.a);
    if(!grid.has(k))grid.set(k,[]);
    grid.get(k).push(seg);
    ends.push(seg);
  }
  for(const a of ends){
    const [x,y]=a.e.b;
    const local=life.network.get(a.v)||[];
    if(local.some(b=>b.v!==a.u&&Math.cos(a.e.angle-b.e.angle)>.8))continue;
    let best,d=.85;
    for(let i=-1;i<=1;i++)for(let j=-1;j<=1;j++){
      for(const b of grid.get(cell(x+i,y+j))||[]){
        if(b.kind!==a.kind||b.u===a.v||b.v===a.u||b===a||Math.cos(a.e.angle-b.e.angle)<.94)continue;
        if(!!b.road.underground!==!!a.road.underground)continue;
        if(a.road.id!==b.road.id&&!a.routes.some(r=>b.routes.some(q=>q.id===r.id&&q.index===r.index+1)))continue;
        const gap=Math.hypot(b.e.a[0]-x,b.e.a[1]-y);
        if(gap<d){best=b;d=gap;}
      }
    }
    if(!best)continue;
    life.network.set(a.v,[...local,best]);
    life.incoming.set(best.u,[...(life.incoming.get(best.u)||[]),a]);
  }
}

// Distances refer to the centre of the leading car. Include all four cars
// even on physics-only frames where the renderer hasn't made a trail yet.
export function trackGap(life,m,limit,others=life.movers){
  let edge=m.seg,d=-m.s,nearest=Infinity;
  for(let n=0;edge&&n<256&&d<limit;n++){
    for(const b of others){
      if(b===m||b.type!==m.type)continue;
      const forward=b.seg===edge||b.seg.u===edge.u&&b.seg.v===edge.v;
      const reverse=b.seg.v===edge.u&&b.seg.u===edge.v;
      if(!forward&&!reverse)continue;
      const gap=d+(forward?b.s:edge.e.len-b.s);
      if(gap>0&&gap<nearest)nearest=gap;
    }
    if(nearest<Infinity)return nearest;
    d+=edge.e.len;
    if(d<limit)edge=life.next(edge,m.seed,m.route);
  }
  return nearest;
}

// A pair may start on two separate branches and still meet at the next
// turnout. Compare the directed sections before dispatch, independent of
// line number. On a shared single track do not dispatch opposing trains.
function sections(life,m,limit,visit){
  let edge=m.seg,d=-m.s;
  const seen=new Set();
  while(edge&&d<limit&&seen.size<512&&!seen.has(edge)){
    seen.add(edge);
    if(visit(edge,d))return true;
    d+=edge.e.len;
    if(d<limit)edge=life.next(edge,m.seed,m.route);
  }
  return false;
}

export function reservedTrack(life,m){
  const span=m.type==='tram'?260:520;
  let path;
  for(const b of life.movers){
    if(b.type!==m.type||b===m)continue;
    const distance=Math.hypot(b.x-m.x,b.y-m.y);
    if(distance<11)return true;
    if(!path){
      path=new Map();
      sections(life,m,1400,(e,d)=>{path.set(e.u+'>'+e.v,d);});
    }
    if(sections(life,b,1400,(e,d)=>{
      const reverse=path.get(e.v+'>'+e.u);
      if(reverse!=null&&reverse+d+e.e.len>=0)return true;
      const shared=path.get(e.u+'>'+e.v);
      return shared!=null&&Math.abs(shared-d)<span&&Math.max(shared,d)<span;
    }))return true;
    if(distance<(m.type==='tram'?18:80)&&m.seg.road.underground===b.seg.road.underground&&
        Math.abs(Math.sin(m.angle)*(b.x-m.x)-Math.cos(m.angle)*(b.y-m.y))<2.8)return true;
  }
  return false;
}
