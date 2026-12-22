// One bar = 2 seconds at 120 BPM. Camera keyframes use metres and radians.
// Lock height to the first ground sample so that terrain noise never shakes the lens.
export const TRAILER_META = {title:'KVARTAL', platforms:['Android','macOS','Linux','Windows']};
const spb='spb', msk='moscow';
function fly(id, label, city, duration, weather, a, b, extra={}) {
  const key = ([x,y,h,yaw,pitch,fov,roll=0],t) => ({t,x,y,h,yaw,pitch,fov,roll});
  return {id,label,city,duration,weather,mode:'cinematic',easing:'linear',transition:'cut',
    keyframes:[key(a,0),key(b,1)],...extra};
}

export const STORYBOARD = [
  // Unbroken crane and dive. Equal two-second knots share tangents through
  // the change from the game's geometry to the plan and back.
  {id:'atlas',label:'От Мойки до Большой Конюшенной',city:spb,duration:14,
    mode:'cinematic',easing:'linear',opening:0,weather:'golden',fog:.56,
    weatherTimeline:[{at:0,weather:'golden'},{at:8,weather:'day'}],weatherBlend:1.75,
    keyframes:[
      [281,-261,7,.01,-.02,52],
      [283,-215,24,-.02,-.16,51],
      [327,-189,111,-.13,-.65,50],
      [414,-158,314,-.21,-1.43,50],
      [458,-131,325,-.26,-1.52,49],
      [477,-77,163,-.28,-1.21,51],
      [497,-2,47,-.28,-.48,52],
      [520,76,19,-.273,-.153,49],
    ].map(([x,y,h,yaw,pitch,fov],i)=>({x,y,h,yaw,pitch,fov,t:i/7})),
    map:{pin:[476,-109],street:'Большая Конюшенная',road:'Большая Конюшенная улица',
         enter:[5.27,6.04],reveal:[8.48,10.56]},
    cues:[
      [6.05,8.85,'Санкт-Петербург','Выбери точку на карте'],
      [8.98,13.85,'Данные OpenStreetMap','Игра загружает город','в реальном времени'],
    ],
  },
  fly('trafalgar','Трафальгарская площадь','london',4,'day',
    [-139,120,70,-2.27,-.56,50],[-69,92,60,-2.56,-.49,46],{
      cues:[[.06,3.88,'Лондон  /  Трафальгарская площадь','Реальные улицы','в масштабе 1:1']],
    }),
  fly('strand','Стрэнд','london',3,'golden',
    [160,138,15,-.84,-.14,56],[214,187,8,-.85,-.06,54]),
  {id:'rail',label:'Московское центральное кольцо',mode:'train-ext',city:msk,duration:3,weather:'golden',
    railAnchor:[725,-10886,1.688],ref:'МЦК',camSide:1,fog:.56,
    cues:[[.03,2.95,'Москва','Поезд МЦК']]},
  {id:'passenger',label:'Дмитровское шоссе',mode:'bus-ride',city:msk,duration:5,weather:'day',
    busAnchor:[2493,1888,2.38],ref:'т78',traffic:1.55,seat:0,seed:55507,
    cues:[[.15,4.85,'Москва  /  Автобус т78','Реальные маршруты','общественного транспорта']]},
  fly('search','Выбор города',msk,4,'day',
    [2400,2290,80,-.2,-.41,52],[2350,2337,164,-.66,-1.23,48],{
      destination:'Кострома',
    }),
  // The Kostroma tiles in the game cache use the same local origin as Moscow.
  fly('square','Сусанинская площадь',msk,4,'day',
    [207551,215178,135,2.50,-.90,47],[207466,215134,95,2.80,-.81,46],{
      cues:[[.03,3.89,'Сусанинская площадь','Кострома']],
    }),
  fly('blocks','Малоэтажные кварталы',msk,3,'day',
    [206878,215093,39,-2.36,-.44,53],[206949,215024,26,-2.33,-.25,52]),
  {id:'volga',label:'Прогулка вдоль Волги',mode:'walk',city:msk,duration:3,weather:'day',
    path:[[207441.9,214386.47],[207401.98,214415.06]],start:{pitch:0},
    cues:[[.03,2.94,'Кострома','Набережная Волги']]},
  fly('hill','Молочная Гора',msk,3.5,'golden',
    [207155,214752,12,-.78,-.01,52],[207197,214793,9,-.75,.01,51]),
  {id:'home',label:'Прогулка с друзьями',mode:'friends',weather:'golden',duration:3,thirdPerson:true,
    path:[[2444.08,2609.22],[2432.01,2585.93]],start:{pitch:-.109},
    cues:[[.02,2.98,'Мультиплеер','Играй с друзьями']]},
  {id:'car',label:'Селигерская улица',mode:'drive',weather:'golden',duration:3.5,transition:'cut',
    path:[[2361.6,2322.84],[2356.14,2336.41],[2343.88,2365.97],[2324.98,2411.57]],
    startSpeed:12.5,maxKmh:49,burstCars:0,
    cues:[[.04,3.38,'Селигерская улица','Садись за руль']]},
  fly('avenue','Алтуфьевское шоссе',msk,3,'golden',[4236,2012,16,2.808,-.52,32],[4229,1959,8,2.865,-.39,31],{
    traffic:1.8,burstCars:58,artery:'Алтуфьевское шоссе',
  }),
  fly('skyline','Москва-Сити',msk,6,'day',[1520,-10810,137,.78,.073,48],[1340,-10865,97,.49,.114,48],{
    weatherTimeline:[{at:0,weather:'day'},{at:2.4,weather:'golden'},{at:5.25,weather:'evening'}],
    weatherBlend:1.75,cues:[[1.02,5.61,'Москва-Сити','А куда поедешь ты?']],
  }),
  fly('final','Квартал',msk,6,'golden',[4615,-2920,39,2.13,-.035,46],[4520,-2970,40,2.13,-.05,46],{mode:'end-card'}),
];
