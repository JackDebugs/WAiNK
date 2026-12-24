const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const RAR = ['', 'Pospolite', 'Niezbyt częste', 'Rzadkie', 'Epickie', 'Legendarne'], XP = [0, 10, 25, 60, 150, 400];
const col = r => `--c:var(--r${r})`;

/* ---------- lista aut ---------- */
const parse = l => {
  const [mk, md, yr, hp, acc, r, en] = l.split('|').map(x => x.trim());
  return { key: mk + '|' + md, mk, md, yr, hp, acc, r: Math.min(5, Math.max(1, +r || 1)), en: (en || `${mk} ${md}`).replace(/Ł/g, 'L') };
};
const LINES = (await (await fetch('auta.txt')).text()).split('\n').map(l => l.trim()).filter(l => l && l[0] !== '#');
const CARS = LINES.filter(l => l[0] !== '-').map(parse), OLD = LINES.filter(l => l[0] === '-').map(l => parse(l.slice(1)));
const byKey = new Map([...OLD, ...CARS].map(c => [c.key, c])); // OLD: ogólne wpisy z pierwszej wersji, zastąpione generacjami
const info = k => byKey.get(k) || { key: k, mk: k.split('|')[0], md: k.split('|')[1] || '', yr: '', hp: '', acc: '', r: 3 };

/* ---------- baza w telefonie ---------- */
const db = await new Promise((res, rej) => { const r = indexedDB.open('lowca-garaz', 1); r.onupgradeneeded = () => r.result.createObjectStore('scans', { keyPath: 'id' }); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
const tx = (m, f) => new Promise((res, rej) => { const t = db.transaction('scans', m), q = f(t.objectStore('scans')); t.oncomplete = () => res(q?.result); t.onerror = t.onabort = () => rej(t.error); });
let scans = await tx('readonly', s => s.getAll()); // {id, key, t, img(dataURL), note}
const put = async s => { await tx('readwrite', o => o.put(s)); scans = scans.filter(x => x.id !== s.id).concat(s); };
navigator.storage?.persist?.();

/* ---------- tryb offline; bez karty graficznej jedno odświeżenie włącza też pracę na kilku rdzeniach ---------- */
if ('serviceWorker' in navigator && isSecureContext) {
  const reg = navigator.serviceWorker.register('sw.js').catch(() => {});
  let gpu = null; try { gpu = await navigator.gpu?.requestAdapter(); } catch {}
  if (!gpu && !crossOriginIsolated && !sessionStorage.iso) { sessionStorage.iso = 1; if (await reg) { await navigator.serviceWorker.ready; location.reload(); await new Promise(() => {}); } }
}

/* ---------- AI ---------- */
const ai = new Worker('worker.js', { type: 'module' });
let seq = 0, ready = false, detOK = false; const wait = new Map();
const ask = (type, px) => new Promise((res, rej) => { const id = ++seq; wait.set(id, { res, rej }); ai.postMessage({ type, id, px }, [px.buffer]); });
const status = (t, p) => { $('#status').hidden = !t; $('#status span').textContent = t || ''; $('#status i').style.width = (p || 0) * 100 + '%'; };
ai.onmessage = ({ data: d }) => {
  if (d.type === 'progress') status(d.text, d.p);
  else if (d.type === 'detector') { detOK = true; loop(); }
  else if (d.type === 'ready') { ready = true; status(''); refresh(); }
  else if (d.type === 'reply') { wait.get(d.id)?.res(d.result); wait.delete(d.id); }
  else if (d.type === 'error') { if (d.fatal) status('Nie udało się uruchomić AI: ' + d.message + '. Przy pierwszym uruchomieniu potrzebny jest internet. Odśwież stronę, aby spróbować ponownie.'); else { wait.get(d.id)?.rej(new Error(d.message)); wait.delete(d.id); } }
};
ai.onerror = e => status('Błąd uruchamiania AI: ' + (e.message || 'przeglądarka jest za stara lub plik otwarto bez serwera'));
status('Uruchamiam…', 0);
ai.postMessage({ type: 'init', prompts: CARS.map(c => c.en) });

/* ---------- obraz ---------- */
const cam = $('#cam'), still = $('#still');
let stream = null, photo = false, cover = false, box = null, busy = false, looping = false;
const src = () => photo ? still : cam;
const dim = () => photo ? [still.width, still.height] : [cam.videoWidth, cam.videoHeight];
function grab(size, r) { // wycinek dopełniony szarym do kwadratu
  const c = document.createElement('canvas'); c.width = c.height = size;
  const g = c.getContext('2d', { willReadFrequently: true }); g.fillStyle = '#727272'; g.fillRect(0, 0, size, size);
  const k = size / Math.max(r.w, r.h), w = r.w * k, h = r.h * k, ox = (size - w) / 2, oy = (size - h) / 2;
  g.drawImage(src(), r.x, r.y, r.w, r.h, ox, oy, w, h);
  return { px: g.getImageData(0, 0, size, size).data, k, ox, oy };
}
async function findCar() {
  const [W, H] = dim(); if (!W) return null;
  const f = grab(640, { x: 0, y: 0, w: W, h: H });
  const found = (await ask('detect', f.px)).map(b => {
    const x = Math.max(0, (b.x * 640 - f.ox) / f.k), y = Math.max(0, (b.y * 640 - f.oy) / f.k);
    const x2 = Math.min(W, (b.x2 * 640 - f.ox) / f.k), y2 = Math.min(H, (b.y2 * 640 - f.oy) / f.k);
    const cx = (x + x2) / 2 / W - .5, cy = (y + y2) / 2 / H - .5;
    return { x, y, w: x2 - x, h: y2 - y, rank: (x2 - x) * (y2 - y) / (W * H) * (1 - Math.hypot(cx, cy)) };
  }).filter(b => b.w > 20 && b.h > 20);
  return found.sort((a, b) => b.rank - a.rank)[0] || null;
}
function drawBox() {
  const el = $('#box'); el.hidden = !box; if (!box) return;
  const [W, H] = dim(), v = $('#hud').getBoundingClientRect();
  const k = photo && !cover ? Math.min(v.width / W, v.height / H) : Math.max(v.width / W, v.height / H);
  const ox = (v.width - W * k) / 2, oy = (v.height - H * k) / 2;
  const l = Math.max(12, ox + box.x * k), t = Math.max(70, oy + box.y * k), r = Math.min(v.width - 12, ox + (box.x + box.w) * k), b = Math.min(v.height - 12, oy + (box.y + box.h) * k);
  if (r - l < 30 || b - t < 30) { el.hidden = true; return; }
  Object.assign(el.style, { left: l + 'px', top: t + 'px', width: r - l + 'px', height: b - t + 'px' });
  $('#box b').textContent = busy ? 'Skanuję' : 'Auto w kadrze';
}
const refresh = () => { $('#snap').disabled = !ready || busy || !(photo || stream); };
async function loop() {
  if (looping || !detOK) return; looping = true;
  while (stream && !photo) {
    if (!busy && !document.hidden && $('#scan').classList.contains('on') && !$('#sheet').open) { try { const b = await findCar(); if (!busy && !photo) { box = b; drawBox(); } } catch (e) { console.error(e); } }
    await new Promise(r => setTimeout(r, 120));
  }
  looping = false;
}
async function startCam() {
  if (!navigator.mediaDevices?.getUserMedia) { $('#introTxt').textContent = 'Podgląd na żywo działa tylko przez https lub localhost. Użyj przycisku „Zdjęcie” na dole: zrobisz lub wybierzesz zdjęcie auta.'; return; }
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1080 } } });
    cam.srcObject = stream; await cam.play(); $('#intro').hidden = true;
    const tr = stream.getVideoTracks()[0]; $('#torch').hidden = !tr.getCapabilities?.().torch;
    refresh(); loop();
  } catch (e) { $('#introTxt').textContent = e.name === 'NotAllowedError' ? 'Brak zgody na kamerę. Włącz ją w ustawieniach strony albo użyj przycisku „Zdjęcie”.' : 'Nie znalazłem kamery. Użyj przycisku „Zdjęcie” na dole.'; }
}
function stopCam() { stream?.getTracks().forEach(t => t.stop()); stream = null; }
let light = false;
$('#torch').onclick = () => { light = !light; stream?.getVideoTracks()[0].applyConstraints({ advanced: [{ torch: light }] }).catch(() => {}); };
$('#camBtn').onclick = startCam;
$('#file').onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  try {
    const b = await createImageBitmap(f, { imageOrientation: 'from-image' }), k = Math.min(1, 1920 / Math.max(b.width, b.height));
    still.width = b.width * k; still.height = b.height * k; still.getContext('2d').drawImage(b, 0, 0, still.width, still.height);
  } catch { return toast('Nie umiem otworzyć tego zdjęcia'); }
  photo = true; cover = false; still.style.objectFit = ''; still.hidden = false; $('#intro').hidden = true; box = null; drawBox(); refresh();
  if (ready) scan(); else toast('Zdjęcie wczytane. Zeskanuj, gdy AI będzie gotowe.');
};
function endPhoto() { if (!photo) return; photo = cover = false; still.hidden = true; box = null; drawBox(); $('#intro').hidden = !!stream; refresh(); loop(); }

/* ---------- skan ---------- */
async function scan() {
  if (busy || !ready) return; busy = true; refresh(); document.body.classList.add('busy');
  try {
    if (!photo) { still.width = cam.videoWidth; still.height = cam.videoHeight; still.getContext('2d').drawImage(cam, 0, 0); photo = true; still.hidden = false; cover = true; }
    still.style.objectFit = cover ? 'cover' : '';
    const b = await findCar();
    if (!b) { toast('Nie widzę auta. Podejdź bliżej albo zmień kąt.'); return; }
    box = b; drawBox();
    const m = .04, [W, H] = dim(), x = Math.max(0, b.x - b.w * m), y = Math.max(0, b.y - b.h * m);
    const r = { x, y, w: Math.min(W - x, b.w * (1 + 2 * m)), h: Math.min(H - y, b.h * (1 + 2 * m)) };
    const q = Math.min(b.w, b.h), two = new Uint8ClampedArray(2 * 256 * 256 * 4);
    two.set(grab(256, r).px); two.set(grab(256, { x: b.x + (b.w - q) / 2, y: b.y + (b.h - q) / 2, w: q, h: q }).px, 256 * 256 * 4);
    const [hits] = await Promise.all([ask('identify', two), new Promise(z => setTimeout(z, 900))]);
    const c = document.createElement('canvas'), k = Math.min(1, 900 / Math.max(r.w, r.h)); c.width = r.w * k; c.height = r.h * k;
    c.getContext('2d').drawImage(still, r.x, r.y, r.w, r.h, 0, 0, c.width, c.height);
    navigator.vibrate?.(60);
    result(c.toDataURL('image/jpeg', .85), hits.map(h => ({ ...h, c: CARS[h.i] })), hits[0].i);
  } catch (e) { console.error(e); toast('Skan się nie udał: ' + e.message); }
  finally { busy = false; document.body.classList.remove('busy'); refresh(); if (!$('#sheet').open) endPhoto(); }
}
$('#snap').onclick = scan;

/* ---------- karty ---------- */
const sheet = $('#sheet');
sheet.onclose = () => { sheet.innerHTML = ''; endPhoto(); };
sheet.onclick = e => { if (e.target === sheet || e.target.closest('[data-x]')) sheet.close(); };
const show = h => { sheet.innerHTML = h; if (!sheet.open) sheet.showModal(); sheet.focus(); sheet.scrollTop = 0; };
const head = c => `<span class="tag" style="${col(c.r)}">${RAR[c.r]}</span><div class="mk">${esc(c.mk)}</div><h3>${esc(c.md)}</h3>
  ${c.yr ? `<div class="stats"><div><b>${esc(c.yr.replace('-', '–'))}</b><span>roczniki</span></div><div><b>${esc(c.hp)} KM</b><span>typowo</span></div><div><b>${+c.acc ? esc(c.acc.replace('.', ',')) + ' s' : 'brak'}</b><span>0–100, typowo</span></div></div>` : ''}`;
function blurTap(img, save) { // dotknięcie zdjęcia pikselizuje miejsce (np. tablicę)
  img.onclick = e => {
    const b = img.getBoundingClientRect(), W = img.naturalWidth, H = img.naturalHeight, k = Math.max(b.width / W, b.height / H);
    const x = (e.clientX - b.left - (b.width - W * k) / 2) / k, y = (e.clientY - b.top - (b.height - H * k) / 2) / k;
    const w = W * .24, h = w * .32, c = document.createElement('canvas'), s = document.createElement('canvas'); c.width = W; c.height = H; s.width = 6; s.height = 2;
    const g = c.getContext('2d'); g.drawImage(img, 0, 0); s.getContext('2d').drawImage(img, x - w / 2, y - h / 2, w, h, 0, 0, 6, 2);
    g.imageSmoothingEnabled = false; g.drawImage(s, x - w / 2, y - h / 2, w, h); img.src = c.toDataURL('image/jpeg', .85); save(img.src);
  };
}
function result(img, hits, pick, custom) {
  const c = custom || CARS[pick], h = hits.find(z => z.i === pick), isNew = !scans.some(s => s.key === c.key);
  show(`<img class="pic" src="${img}" alt="Zeskanowane auto"><div class="in2">${head(c)}
    <div class="fine">${h ? `Pewność AI: ${Math.round(h.p * 100)}%. ` : ''}Dotknij tablicy na zdjęciu, aby ją zamazać.</div>
    <div class="row"><button class="main" id="add">${isNew ? 'Nowe! ' : ''}Dodaj do garażu, +${XP[c.r]} XP</button><button data-x>Odrzuć</button></div>
    <h4>To nie to? Wybierz właściwe</h4><div class="alt">${hits.filter(z => z.i !== pick).slice(0, 5).map(z => `<button data-i="${z.i}">${esc(z.c.mk)} ${esc(z.c.md)}<span>${Math.round(z.p * 100)}%</span></button>`).join('')}</div>
    <input class="in" id="find" style="margin-top:10px" placeholder="Szukaj innego modelu" autocomplete="off" aria-label="Szukaj innego modelu"><div class="alt" id="hits"></div></div>`);
  blurTap(sheet.querySelector('.pic'), u => { img = u; });
  sheet.querySelectorAll('.alt [data-i]').forEach(b => b.onclick = () => result(img, hits, +b.dataset.i));
  $('#find').oninput = e => search(e.target.value, $('#hits'), i => result(img, hits, i), k => result(img, hits, -1, info(k)));
  $('#add').onclick = async () => {
    const q0 = quests().filter(q => q.n >= q.of).length;
    try { await put({ id: Date.now() + '-' + Math.random().toString(36).slice(2, 7), key: c.key, t: Date.now(), img, note: '' }); }
    catch (e) { return toast('Nie udało się zapisać: ' + e.message); }
    sheet.close(); render(); toast(quests().filter(q => q.n >= q.of).length > q0 ? 'Misja wykonana!' : `${c.mk} ${c.md} w garażu`);
  };
}
const fold = s => s.toLowerCase().replace(/ł/g, 'l').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
function search(q, out, onCar, onOwn) {
  q = q.trim(); if (!q) { out.innerHTML = ''; return; }
  const w = fold(q).split(/\s+/), r = CARS.map((c, i) => [c, i]).filter(([c]) => { const t = fold(c.mk + ' ' + c.md + ' ' + c.en); return w.every(z => t.includes(z)); }).slice(0, 6);
  out.innerHTML = r.map(([c, i]) => `<button data-i="${i}">${esc(c.mk)} ${esc(c.md)}<span>${esc(c.yr)}</span></button>`).join('') + `<button data-own>Dodaj własne: „${esc(q)}”</button>`;
  out.querySelectorAll('[data-i]').forEach(b => b.onclick = () => onCar(+b.dataset.i));
  out.querySelector('[data-own]').onclick = () => { const p = q.replace(/\|/g, ' ').split(/\s+/); onOwn(p[0] + '|' + p.slice(1).join(' ')); };
}
function detail(key) {
  const c = info(key), a = scans.filter(s => s.key === key).sort((x, y) => y.t - x.t);
  if (!a.length) { show(`<div class="in2">${head(c)}<p>Jeszcze nie złapane.</p><div class="row"><button data-x>Zamknij</button></div></div>`); return; }
  show(`<div class="in2">${head(c)}<div class="fine">Dotknij tablicy na zdjęciu, aby ją zamazać.</div></div>` + a.map(s => `<section data-id="${esc(s.id)}"><img class="pic" alt="${esc(c.mk + ' ' + c.md)}"><div class="in2"><div class="fine">Złapane ${new Date(s.t).toLocaleString('pl-PL', { dateStyle: 'long', timeStyle: 'short' })}</div><input class="in" value="${esc(s.note)}" placeholder="Notatka, np. gdzie stało" aria-label="Notatka"><div class="row"><button data-del>Usuń ten skan</button></div></div></section>`).join('') + `<div class="in2"><button data-x>Zamknij</button></div>`);
  a.forEach(s => {
    const el = [...sheet.querySelectorAll('section')].find(e => e.dataset.id === s.id), im = el.querySelector('img'); im.src = s.img;
    blurTap(im, async u => { s.img = u; await put(s); render(); });
    el.querySelector('.in').onchange = e => { s.note = e.target.value; put(s); };
    twice(el.querySelector('[data-del]'), async () => { await tx('readwrite', o => o.delete(s.id)); scans = scans.filter(x => x.id !== s.id); render(); scans.some(x => x.key === key) ? detail(key) : sheet.close(); });
  });
}
function twice(b, f) { const t = b.textContent; let armed = false; b.onclick = () => { if (armed) { armed = false; b.textContent = t; return f(); } armed = true; b.textContent = 'Na pewno? Dotknij jeszcze raz'; setTimeout(() => { armed = false; b.textContent = t; }, 3500); }; }

/* ---------- misje tygodnia ---------- */
const monday = () => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), d.getDate() - (d.getDay() + 6) % 7); };
function quests() {
  const m = monday(), wk = Math.round((Date.UTC(m.getFullYear(), m.getMonth(), m.getDate()) / 864e5 + 3) / 7);
  const end = new Date(m.getFullYear(), m.getMonth(), m.getDate() + 7), a = scans.filter(s => s.t >= +m && s.t < +end), uniq = f => new Set(a.filter(s => f(info(s.key))).map(s => s.key)).size;
  const old = c => +(c.yr || '').split('-')[1] <= 2005 && c.yr, mk = ['BMW', 'Skoda', 'Volkswagen', 'Toyota', 'Audi', 'Ford', 'Opel', 'Mercedes-Benz', 'Renault', 'Volvo'][wk % 10];
  const pool = [
    ['Klasyk na mieście', 'Złap 2 modele, których produkcję zakończono do 2005 roku', 2, uniq(old)],
    ['Polska szkoła', 'Złap auto marki FSO, FSC, Fiat lub Daewoo', 1, uniq(c => /FS[OC]|Fiat|Daewoo/.test(c.mk))],
    ['Moc na ulicy', 'Złap 2 modele powyżej 250 KM', 2, uniq(c => +c.hp > 250)],
    ['Objazd świata', 'Złap auta 6 różnych marek', 6, new Set(a.map(s => info(s.key).mk)).size],
    ['Perełka', 'Złap auto epickie lub legendarne', 1, uniq(c => c.r >= 4)],
    ['Robota wre', 'Złap 2 auta dostawcze', 2, uniq(c => /\bvan\b/.test(c.en || '') && !/minivan/.test(c.en))]
  ];
  return [[`Łowca: ${mk}`, `Złap 3 różne modele marki ${mk}`, 3, uniq(c => c.mk === mk)], pool[wk % 6], pool[(wk + 1 + (wk / 6 | 0) % 5) % 6]].map(([t, d, of, n]) => ({ t, d, of, n: Math.min(n, of) }));
}

/* ---------- ekrany ---------- */
let miss = false;
function render() {
  const g = new Map(); for (const s of scans) (g.get(s.key) || g.set(s.key, []).get(s.key)).push(s);
  const xp = scans.reduce((a, s) => a + XP[info(s.key).r], 0), L = Math.floor(Math.sqrt(xp / 50)) + 1, lo = 50 * (L - 1) ** 2, hi = 50 * L * L;
  const got = CARS.filter(c => g.has(c.key)).length;
  $('#gSum').textContent = `Poziom ${L}, ${xp} XP (następny: ${hi}). Modele: ${got} z ${CARS.length}, skany: ${scans.length}.`; $('#lvl').style.width = (xp - lo) / (hi - lo) * 100 + '%';
  const r = +$('#fRar').value, o = $('#fSort').value;
  let list = (miss ? CARS.filter(c => !g.has(c.key)) : [...g.keys()].map(info)).filter(c => !r || c.r === r);
  const last = c => Math.max(0, ...(g.get(c.key) || []).map(s => s.t)), nm = c => c.mk + ' ' + c.md;
  list.sort(o === 'rar' ? (a, b) => b.r - a.r || nm(a).localeCompare(nm(b), 'pl') : o === 'az' ? (a, b) => nm(a).localeCompare(nm(b), 'pl') : o === 'hp' ? (a, b) => (+b.hp || 0) - (+a.hp || 0) : (a, b) => last(b) - last(a));
  $('#grid').innerHTML = list.map(c => { const a = g.get(c.key), s = a?.reduce((x, y) => y.t > x.t ? y : x); return `<button class="car" style="${col(c.r)}" data-k="${esc(c.key)}">${s ? `<img loading="lazy" alt="" src="${esc(s.img)}">` : '<div class="q">?</div>'}<div><b>${esc(nm(c))}</b><small>${RAR[c.r]}${a?.length > 1 ? `, skany: ${a.length}` : ''}</small></div></button>`; }).join('') || `<p class="empty">${scans.length ? 'Nic nie pasuje do filtra.' : 'Garaż jest pusty. Zeskanuj pierwsze auto, a pojawi się tutaj ze zdjęciem i danymi.'}</p>`;
  $('#grid').querySelectorAll('.car').forEach(b => b.onclick = () => detail(b.dataset.k));
  const m = monday(), end = new Date(m.getFullYear(), m.getMonth(), m.getDate() + 6);
  $('#qEnd').textContent = 'Kończą się: ' + end.toLocaleDateString('pl-PL', { weekday: 'long', day: 'numeric', month: 'long' });
  $('#qList').innerHTML = quests().map(q => `<div class="quest${q.n >= q.of ? ' ok' : ''}"><h3>${esc(q.t)}</h3><p><span>${esc(q.d)}</span><b>${q.n}/${q.of}</b></p><div class="bar"><i style="width:${q.n / q.of * 100}%"></i></div></div>`).join('');
}
$('#fRar').innerHTML += RAR.slice(1).map((n, i) => `<option value="${i + 1}">${n}</option>`).join('');
$('#fRar').onchange = $('#fSort').onchange = render;
$('#missing').onclick = e => { miss = !miss; e.target.setAttribute('aria-pressed', miss); render(); };
document.querySelectorAll('nav button').forEach(b => b.onclick = () => {
  document.querySelectorAll('nav button').forEach(x => x === b ? x.setAttribute('aria-current', 'page') : x.removeAttribute('aria-current')); document.querySelectorAll('.view').forEach(v => v.classList.toggle('on', v.id === b.dataset.v));
  if (b.dataset.v !== 'garage') window.scrollTo(0, 0);
});
let tT; function toast(m) { const t = $('#toast'); t.textContent = m; t.classList.add('on'); clearTimeout(tT); tT = setTimeout(() => t.classList.remove('on'), 3200); }
$('#exp').onclick = () => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify({ app: 'lowca-aut', scans })], { type: 'application/json' })); a.download = `garaz-${new Date().toLocaleDateString('sv')}.json`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60000); };
$('#imp').onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  try {
    const j = JSON.parse(await f.text()); if (j.app !== 'lowca-aut') throw 0; let n = 0;
    for (const s of j.scans) if (typeof s.key === 'string' && /^data:image\/jpeg;base64,[\w+/=]+$/.test(s.img) && !scans.some(x => x.id === String(s.id))) { await put({ id: String(s.id), key: s.key, t: +s.t || Date.now(), img: s.img, note: String(s.note || '') }); n++; }
    render(); toast('Wczytane skany: ' + n);
  } catch { toast('To nie jest kopia garażu'); }
};
twice($('#wipe'), async () => { await tx('readwrite', o => o.clear()); scans = []; render(); toast('Garaż wyczyszczony'); });
addEventListener('resize', drawBox);
document.addEventListener('visibilitychange', () => { if (!document.hidden && stream && stream.getVideoTracks()[0].readyState === 'ended') { stopCam(); startCam(); } });
render();
