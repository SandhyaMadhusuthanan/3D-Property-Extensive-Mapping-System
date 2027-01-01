'use strict';
const $=id=>document.getElementById(id);
const map=L.map('map').setView([11.0168,76.9558],11);
L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',{attribution:'&copy; OpenStreetMap contributors',maxZoom:19}).addTo(map);
const layer=L.layerGroup().addTo(map); let listings=[], mapped=[], center=null, seq=0, dbMessage='';
function el(tag,text){const n=document.createElement(tag);if(text!=null)n.textContent=text;return n;}
function safeLink(url,label){try{const u=new URL(url);if(!['https:','http:'].includes(u.protocol))return null;const a=el('a',label);a.href=u.href;a.target='_blank';a.rel='noopener noreferrer';return a;}catch{return null;}}
function matches(p){return (!$('type').value||p.property_type===$('type').value)&&(!$('deal').value||p.transaction_type===$('deal').value);}
function viewer(p){const q=new URLSearchParams({seed:String(p.id),floors:String(Math.max(1,Math.min(60,parseInt(p.levels)||3)))});return '/building-viewer.html?'+q;}
function detail(p,isMap){const box=el('div');box.append(el('strong',p.title||p.label||'Mapped feature'),el('p',isMap?'Mapped feature · vacancy unknown':`${p.property_type} · ${p.transaction_type}`));
if(!isMap){box.append(el('p',`Price: ${p.price==null?'Not supplied':'₹'+Number(p.price).toLocaleString('en-IN')}${p.transaction_type==='rent'&&p.price!=null?' / month':''}`));if(p.area_sqft)box.append(el('p',`${p.area_sqft} sq ft`));if(p.bedrooms!=null)box.append(el('p',`${p.bedrooms} bedrooms`));box.append(el('p','Updated: '+(p.updated_at||'Not supplied')));}
box.append(el('p',`${p.distanceKm??'—'} km from search`));const source=safeLink(isMap?p.sourceUrl:p.source_url,'View source');if(source)box.append(source,el('br'));
if(!isMap||p.category!=='land'){const a=el('a','Open estimated 3D viewer');a.href=viewer(p);a.target='_blank';a.rel='noopener';box.append(a);}return box;}
function render(){layer.clearLayers();$('results').replaceChildren();if(center){L.circle([center.lat,center.lng],{radius:Number($('radius').value)*1000,weight:1,fillOpacity:.03}).addTo(layer);}
const rows=listings.filter(matches).map(p=>[p,false]);
// Map features are not classified as vacant or for rent/sale.
if($('mapped').checked&&!$('deal').value&&!$('type').value)rows.push(...mapped.map(p=>[p,true]));
for(const [p,isMap] of rows){const lat=Number(p.latitude??p.lat),lng=Number(p.longitude??p.lng);if(!Number.isFinite(lat)||!Number.isFinite(lng))continue;
const marker=L.marker([lat,lng],{icon:L.divIcon({className:'',html:`<div class="dot ${isMap?'mapped':'listing'}"></div>`,iconSize:[15,15]})}).addTo(layer).bindPopup(detail(p,isMap));
const card=el('div');card.className='item';card.append(detail(p,isMap));const b=el('button','Show on map');b.type='button';b.onclick=()=>{map.setView([lat,lng],16);marker.openPopup();};card.append(b);$('results').append(card);}
if(!rows.length)$('results').append(el('p','No matching listings.'));}
$('search').addEventListener('submit',async e=>{e.preventDefault();const id=++seq;const radius=Number($('radius').value);const button=$('search').querySelector('button');button.disabled=true;$('status').textContent='Searching location and listings…';listings=[];mapped=[];center=null;render();
try{const r=await fetch('/api/place?q='+encodeURIComponent($('place').value.trim()));const p=await r.json();if(!r.ok||!p.success)throw Error(p.message||'Location search failed');if(id!==seq)return;center={lat:p.lat,lng:p.lng};map.setView([p.lat,p.lng],radius<=1?14:radius<=3?13:12);
const params=new URLSearchParams({lat:p.lat,lng:p.lng,radiusKm:radius});
const results=await Promise.allSettled([fetch('/api/property-finder/listings?'+params).then(async r=>{const d=await r.json();if(!r.ok)throw Error(d.error);return d;}),fetch('/api/nearby?'+params).then(async r=>{const d=await r.json();if(!r.ok||!d.success)throw Error('Map data unavailable');return d;})]);if(id!==seq)return;
const a=results[0],b=results[1];if(a.status==='fulfilled'){listings=a.value.listings;dbMessage=!a.value.configured?'Database not configured.':`${listings.length} published listings${a.value.truncated?' (partial results)':''}.`;}else dbMessage='Listing database unavailable.';
if(b.status==='fulfilled')mapped=b.value.features||[];
$('status').textContent=p.name+' — '+dbMessage+' '+(b.status==='fulfilled'?`${mapped.length} mapped features${b.value.truncated?' (partial)':''}.`:'Map features unavailable.');render();
}catch(e){if(id===seq)$('status').textContent=e.message;}finally{if(id===seq)button.disabled=false;}});
for(const id of ['type','deal','mapped'])$(id).addEventListener('change',render);
$('radius').addEventListener('change',()=>{$('status').textContent='Press Search to apply the new radius.';});

// Open the same location search from the dashboard's Property Finder.
const initialPlace=new URLSearchParams(location.search).get('place');
if(initialPlace){$('place').value=initialPlace;$('search').requestSubmit();}
