// Отдельный передний план для заставки. Единицы измерения — метры.
// Корпус полый: через отверстие видны поперечные пружины и нижняя дека.
import * as THREE from 'three';
import { Batcher, xf } from './set';
import { rng } from './textures';
import { simplifyLighting } from './software';

const V = (x: number,y: number,z: number) => new THREE.Vector3(x,y,z);
const HOLE = .071, RADIUS = .054, BRIDGE = -.101, NUT = .573;
const SCALE = NUT - BRIDGE;
const fretY = (i: number) => BRIDGE + SCALE * 2 ** (-i/12);

function texture(w: number,h: number,paint: (c: CanvasRenderingContext2D) => void) {
  const canvas = document.createElement('canvas');
  canvas.width=w; canvas.height=h;
  paint(canvas.getContext('2d')!);
  const t = new THREE.CanvasTexture(canvas);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

/** Рисунок еловых волокон. Сучки огибают прожилки; мелкие риски видны в лаке. */
function timber(spruce: boolean) {
  const n = spruce ? 1280 : 512, rand = rng(spruce ? 302 : 557);
  return texture(n,n,(g) => {
    g.fillStyle = spruce ? '#d48c3d' : '#6e321c';
    g.fillRect(0,0,n,n);
    if (spruce) {
      const glow = g.createRadialGradient(n*.44,n*.57,60,n*.44,n*.57,n*.58);
      glow.addColorStop(0,'#ffdc84'); glow.addColorStop(.48,'#efac55'); glow.addColorStop(.8,'#cb7338'); glow.addColorStop(1,'#9d481d');
      g.fillStyle=glow; g.fillRect(0,0,n,n);
    }
    for (let i=0;i<n*2;i++) {
      const x=rand()*n, offset=rand()*4-2;
      g.strokeStyle = rand()>.48 ? '#552407' : '#ffce77';
      g.globalAlpha = .02 + rand()*.25;
      g.lineWidth = .2 + rand()**4 * 2.5;
      g.beginPath(); g.moveTo(x,-6);
      for (let k=1;k<=32;k++) {
        const px = Math.sin(k*.19+x*.009)*7 + Math.cos(k*.37+x*.013);
        g.lineTo(x + (spruce ? .23 : .88)*px + offset*k/32 + rand()*.41,n*k/32);
      }
      g.stroke();
    }
    for (let i=0;i<n*19;i++) {
      g.fillStyle=rand()>.42?'#371a0b':'#ffd779';
      g.globalAlpha=rand()*.19;
      g.fillRect(rand()*n,rand()*n,rand()*1.6,rand()*29+.8);
    }
    g.globalAlpha=1;
    if (!spruce) return;
    // Тени: перемычка струнодержателя и край накладки грифа.
    g.translate(n*.5,n*.5); g.scale(n/.54,-n/.54);
    g.shadowColor='#1b0701b0'; g.shadowBlur=22; g.shadowOffsetY=10; g.shadowOffsetX=-8;
    g.fillStyle='#2f1d11';
    g.fillRect(-.081,BRIDGE-.017,.162,.021); g.fillRect(-.031,.14,.059,.13);
    g.shadowColor='transparent';
    for(let i=0; i<6; i++) {
      const x=(i-2.5)*.0111;
      g.beginPath();g.moveTo(x,BRIDGE);g.lineTo(x*.87-.004,.03);
      g.strokeStyle='#4d1d0c61';g.lineWidth=.0015;g.stroke();
    }
    // Парные розетки эбен/слоновая кость и сектора перламутра.
    for(const [r,width,col] of [[.062,.015,'#1e110a'],[.067,.0012,'#ffdf9b'],[.056,.002,'#d99e56'],[.058,.0007,'#fff2bf'],[.065,.0008,'#ffe8ac'],[.071,.0009,'#381e11']] as const) {
      g.strokeStyle=col; g.lineWidth=width;
      g.beginPath(); g.arc(0,HOLE,r,0,Math.PI*2); g.stroke();
    }
    for(let i=0;i<288;i++) {
      const a = i*Math.PI/144;
      g.strokeStyle = ['#6f9186','#bacaac','#bfd9dc','#9aa2a2','#607d83','#d3e4bf','#738e88'][(rand()*7)|0];
      g.lineWidth=.0048;
      g.beginPath();g.arc(0,HOLE,.06153,a,a+.0214);g.stroke();
    }
  });
}

function tortoise() {
  const rand = rng(820);
  return texture(256,384,(g)=>{
    g.fillStyle = '#260b08'; g.fillRect(0,0,256,384);
    g.transform(1.1,-.54,.0,.56,-26,-10);
    for(let i=0;i<440;i++){
      const x=rand()*256,y=rand()*1040,r=rand()**2*26+2;
      const glow=g.createRadialGradient(x,y,0,x,y,r);
      glow.addColorStop(0, i%5 ? '#591e10b0' : '#ea7e35da');
      glow.addColorStop(1,'#5e1f0b00');
      g.fillStyle=glow; g.fillRect(x-r,y-r,2*r,2*r);
    }
  });
}

function outline() {
  const p=new THREE.Shape();
  p.moveTo(0,-.261);
  p.bezierCurveTo(.122,-.261,.209,-.216,.209,-.123);
  p.bezierCurveTo(.209,-.039,.144,-.009,.144,.055);
  p.bezierCurveTo(.144,.09,.158,.117,.158,.141);
  p.bezierCurveTo(.158,.215,.093,.251,0,.251);
  p.bezierCurveTo(-.093,.251,-.158,.215,-.158,.141);
  p.bezierCurveTo(-.158,.117,-.144,.09,-.144,.055);
  p.bezierCurveTo(-.144,-.009,-.209,-.039,-.209,-.123);
  p.bezierCurveTo(-.209,-.216,-.122,-.261,0,-.261);
  return p;
}

function flatShape(path: THREE.Shape,w=.54,h=.54,cx=0,cy=0) {
  const geo = new THREE.ShapeGeometry(path,48);
  const {position,uv,normal}=geo.attributes;
  for(let i=0;i<position.count;i++){
    const x=position.getX(i),y=position.getY(i);
    uv.setXY(i,(x-cx)/w+.5,(y-cy)/h+.5);
    // Небольшая выпуклость деки ловит скользящий свет у края.
    if(w===.54) {
      const n=V(x*.89,y*.55,1).normalize();
      normal.setXYZ(i,n.x,n.y,n.z);
    }
  }
  return geo;
}

function ribs() {
  const points=outline().getPoints(40);
  const arr:number[]=[], uvs:number[]=[], index:number[]=[];
  const profile = [[0,.986],[-.002,.996],[-.006,1],[-.095,1],[-.1,.992],[-.102,.985]];
  const n=profile.length;
  points.forEach((p,i)=>{
    profile.forEach(([z,k],j)=>{
      arr.push(p.x*k,p.y*k,z);
      uvs.push((z+.102)/.103,i/(points.length-1));
      const a=i*n+j;
      if(i>0 && j>0) index.push(a-n-1,a-1,a,a-n-1,a,a-n);
    });
  });
  const geo=new THREE.BufferGeometry();
  geo.setAttribute('position',new THREE.Float32BufferAttribute(arr,3));
  geo.setAttribute('uv',new THREE.Float32BufferAttribute(uvs,2));
  geo.setIndex(index); geo.computeVertexNormals();
  return geo;
}

// Пыль в лучах: частицы ближе к плоскости фокусировки образуют точки,
// дальние огоньки расплываются в круги с лёгким ободком.
function fireflies() {
  const rand = rng(934);
  const count = 400;
  const pos = new Float32Array(3*count);
  for(let i=0; i<count; i++) {
    pos.set([(rand()-.64)*2.35,(rand()-.42)*1.37,-.3-rand()**2*1.2],3*i);
  }
  const geo=new THREE.BufferGeometry();
  geo.setAttribute('position',new THREE.BufferAttribute(pos,3));
  const mat = new THREE.ShaderMaterial({
    transparent:true, depthWrite:false, blending:THREE.AdditiveBlending, premultipliedAlpha:true,
    uniforms:{time:{value:0}, size:{value:1}},
    vertexShader:/* glsl */ `
      uniform float time,size;
      varying float bokeh;
      varying vec3 light;
      void main() {
        vec3 p=position;
        float seed=position.x*21.75 + position.z*45.;
        p.x+=.057*sin(time*.35+seed);
        p.y+=.064*sin(time*.22+seed*.84);
        bokeh=pow(clamp(-p.z-.55,0.,1.),2.2);
        gl_PointSize=(2.8+23.*bokeh)*size;
        float flicker=.55+.44*sin(time*.77+seed*1.23);
        vec3 warm=vec3(.93,.47,.096);
        vec3 cool=vec3(.094,.3,.83);
        light = mix(warm,cool,smoothstep(.0,.8,sin(seed))) * flicker;
        gl_Position=projectionMatrix*modelViewMatrix*vec4(p,1.);
      }`,
    fragmentShader:/* glsl */ `
      varying float bokeh;
      varying vec3 light;
      void main() {
        float r=length(gl_PointCoord*2.-1.);
        float nearPoint=exp(-r*r*4.)*.95;
        float disc=(1.-smoothstep(.68,1.,r))*(.27+.22*r*r);
        float br=mix(nearPoint,disc,smoothstep(.04,.45,bokeh));
        gl_FragColor=vec4(light*br,0.);
      }`,
  });
  return new THREE.Points(geo,mat);
}

export class Instrument {
  readonly target: THREE.WebGLRenderTarget;
  private scene = new THREE.Scene();
  private flecks = fireflies();
  private guitar = new THREE.Group();
  private camera = new THREE.PerspectiveCamera(27,1,.01,4);
  private key = new THREE.PointLight('#ffd8a2',.89,3);
  private halo = new THREE.PointLight('#ffc065',1.75,3);
  private textures: THREE.Texture[];

  constructor(env: THREE.Texture | null, software: boolean) {
    this.target = new THREE.WebGLRenderTarget(2,2,{type:THREE.HalfFloatType,samples:software?0:2});
    this.scene.environment=env;
    this.scene.environmentIntensity=.62;
    this.scene.background=null;
    const fill = new THREE.PointLight('#86afff',.5,3);
    fill.position.set(-.53,.16,.38);
    this.scene.add(this.guitar,this.flecks,this.key,this.halo,fill,new THREE.HemisphereLight('#ffe3c6','#704d38',.52));
    const top = timber(true), mahogany = timber(false), guard=tortoise();
    this.textures=[top,mahogany,guard];
    const physical=(options:THREE.MeshPhysicalMaterialParameters) => new THREE.MeshPhysicalMaterial(options);
    const front = physical({map:top,color:'#ffcf99',bumpMap:top,bumpScale:.00045,roughness:.4,clearcoat:.86,clearcoatRoughness:.16});
    const back = physical({map:mahogany,color:'#cbaba0',roughness:.34,clearcoat:1,clearcoatRoughness:.14,side:THREE.DoubleSide});
    const inside = physical({map:mahogany,color:'#7d4e31',roughness:.84});
    const tortoiseShell = physical({map:guard,roughness:.31,clearcoat:.82,clearcoatRoughness:.13});
    const pearl=physical({color:'#f8dd9d',roughness:.25,metalness:.1});
    const bronze=physical({color:'#e2a25f',roughness:.25,metalness:.83});
    const steel=physical({color:'#e9e0c9',roughness:.19,metalness:.92});
    const dark=physical({map:mahogany,color:'#a98269',roughness:.59});
    const ebony=physical({color:'#231510',roughness:.39});
    const b=new Batcher();
    b.add(back,ribs());
    b.add(inside,flatShape(outline()),xf([0,0,-.102]));
    for(const y of [-.02,.065,.15]) b.rounded(inside,.231,.008,.014,[0,y,-.092],.002);
    b.box(inside,.007,.36,.002,[0,.04,-.1]);
    const path=outline(), hole=new THREE.Path();
    hole.absarc(0,HOLE,RADIUS,0,Math.PI*2,true); path.holes.push(hole);
    b.add(front,flatShape(path));
    b.add(inside,new THREE.CylinderGeometry(RADIUS,RADIUS,.007,96,1,true),xf([0,HOLE,-.0035],[Math.PI*.5,0,0]));
    b.add(bronze,new THREE.TorusGeometry(RADIUS+.0007,.001,5,100),xf([0,HOLE,0]));
    // Кант огибает и верхнюю, и нижнюю деку.
    const outside=outline().getPoints(30).slice(0,-1);
    for(const [k,z,r,mat] of [[.993,-.001,.0025,pearl],[.968,.0001,.00062,ebony],[.956,.00018,.00053,pearl],[.993,-.1,.002,pearl]] as const){
      const curve = new THREE.CatmullRomCurve3(outside.map(p=>V(p.x*k,p.y*k,z)),true);
      b.add(mat,new THREE.TubeGeometry(curve,232,r,7,true));
    }
    const shield = new THREE.Shape();
    shield.moveTo(.058,.103);
    shield.bezierCurveTo(.093,.099,.101,.065,.115,.018);
    shield.bezierCurveTo(.144,-.072,.108,-.083,.068,-.071);
    shield.bezierCurveTo(.026,-.057,.024,-.018,.05,.022);
    shield.quadraticCurveTo(.078,.061,.058,.103);
    b.add(tortoiseShell,flatShape(shield,.107,.19,.077,.013),xf([0,0,.001]));
    // Струнодержатель, костяной порожек и шесть пинов с круглыми вставками.
    const bridge = new THREE.Shape();
    bridge.moveTo(-.081,.011);
    bridge.lineTo(.081,.011); bridge.lineTo(.081,-.016);
    bridge.bezierCurveTo(.044,-.016,.061,-.033,0,-.033);
    bridge.bezierCurveTo(-.061,-.033,-.044,-.016,-.081,-.016);
    bridge.closePath();
    const bridgeGeo = new THREE.ExtrudeGeometry(bridge, {
      depth:.011, bevelSize:.0012, bevelThickness:.001, bevelSegments:3, curveSegments:24,
    });
    const {position,uv} = bridgeGeo.attributes;
    for(let i=0; i<position.count;i++){
      const x=position.getX(i);
      position.setZ(i,position.getZ(i)*(1-.51*THREE.MathUtils.smoothstep(Math.abs(x),.038,.053)));
      uv.setXY(i,.5+position.getY(i)*5.8,.5+x*5.8);
    }
    bridgeGeo.computeVertexNormals();
    b.add(dark,bridgeGeo,xf([0,BRIDGE,0]));
    b.rounded(pearl,.076,.003,.007,[0,BRIDGE,.012],.0013);
    const neckLen = NUT-.131;
    b.rounded(back,.054,.38,.039,[0,.411,-.021],.017);
    b.rounded(pearl,.06,neckLen,.008,[0,NUT-neckLen*.5,.003],.0014);
    b.rounded(dark,.0565,neckLen,.006,[0,NUT-neckLen*.5,.007],.0012);
    for(let i=1; i<=18; i++){
      const y=fretY(i);
      b.rod(steel,V(-.0298,y,.0101),V(.0298,y,.0101),.00104,10);
      if([3,5,7,9,12,15,17].includes(i)){
        for(const x of i===12 ? [-.012,.012] : [0]){
          b.add(pearl,new THREE.CircleGeometry(.0027,24),xf([x,(y+fretY(i-1))*.5,.01015]));
        }
      }
    }
    for(let i=0;i<6;i++){
      const x=(i-2.5)*.0111, rad=Math.max(software ? .00073 : .00041,[.00087,.00074,.00065,.00057,.00047,.00041][i]);
      const pin=V(x,BRIDGE-.015,.012);
      b.add(pearl,new THREE.SphereGeometry(.0045,18,12),xf([pin.x,pin.y,pin.z]));
      b.add(ebony,new THREE.SphereGeometry(.00165,10,8),xf([pin.x,pin.y,.016]));
      const mid=V(x,BRIDGE,.01555+rad),metal=i<4?bronze:steel;
      b.rod(metal,pin,mid,rad,8);
      b.rod(metal,mid,V((i-2.5)*.0078,NUT,.0125),rad,10);
    }
    b.build(this.guitar,false);
    if(software) simplifyLighting(this.guitar,true);
  }

  render(renderer: THREE.WebGLRenderer,w:number,h:number,t:number,amount:number) {
    this.target.setSize(w,h);
    this.flecks.material.uniforms.time.value=t;
    this.flecks.material.uniforms.size.value=Math.max(.66,h/860);
    const aspect=w/h;
    const mobile=aspect<.8;
    this.camera.aspect=aspect;
    this.camera.position.z=mobile ? Math.max(1.46,.82/aspect) : 1.046*Math.max(1,1.56/aspect);
    this.camera.updateProjectionMatrix();
    const e=this.camera.projectionMatrix.elements;
    e[8]=(mobile ? -.19 : -.51)-(1-amount)*.88;
    e[9]=mobile ? -.286 : .206;
    this.camera.projectionMatrixInverse.copy(this.camera.projectionMatrix).invert();
    this.guitar.rotation.set(-.238+.033*Math.cos(t*.34),-.588+.077*Math.cos(t*.34),-.269+.021*Math.sin(t*.42),'ZYX');
    this.key.position.set(.14+.115*Math.sin(t*.39),.26,.44);
    this.halo.position.set(.425,.15+.115*Math.cos(t*.33),-.125);
    renderer.setRenderTarget(this.target);
    renderer.setClearColor(0,0); renderer.clear();
    renderer.render(this.scene,this.camera);
    renderer.setClearColor('#0a1022',1);
  }

  dispose() {
    this.target.dispose();
    this.flecks.geometry.dispose();
    this.flecks.material.dispose();
    this.guitar.traverse(o=>{
      if(o instanceof THREE.Mesh){o.geometry.dispose(); o.material.dispose();}
    });
    this.textures.forEach(t=>t.dispose());
  }
}
