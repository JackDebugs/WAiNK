// Cała analiza obrazu dzieje się tutaj, w przeglądarce. Zdjęcia nigdy nie opuszczają urządzenia.
import { env, AutoModel, AutoTokenizer, CLIPTextModelWithProjection, CLIPVisionModelWithProjection, Tensor }
  from './lib/transformers.min.js';

env.allowLocalModels = false;
env.useBrowserCache = typeof caches !== 'undefined';
env.backends.onnx.wasm.wasmPaths = new URL('./lib/', import.meta.url).href;

const CLIP = 'Xenova/mobileclip_s2', YOLO = 'onnx-community/yolov10n';
const CLIP_SIZE = 256, DET = 640;
// Karta graficzna (WebGPU), a gdy jej brak: procesor.
// Tylko pełna precyzja (fp32): w testach fp16 trafiało wyraźnie rzadziej, a q8 prawie wcale.
let OPT = { device: 'wasm', dtype: 'fp32' };
async function pickDevice() {
  try { if (await navigator.gpu?.requestAdapter()) OPT = { device: 'webgpu', dtype: 'fp32' }; } catch {}
}
async function load(cls, id, label, warm = async () => {}) {
  const opt = { ...OPT, progress_callback: track(label) };
  try { const m = await cls.from_pretrained(id, opt); await warm(m); return m; } // próbny przebieg wykrywa karty, które się wykładają
  catch (e) { if (OPT.device === 'wasm') throw e; console.warn('WebGPU nie działa, przechodzę na procesor', e); OPT = { device: 'wasm', dtype: 'fp32' }; return cls.from_pretrained(id, { ...opt, ...OPT }); }
}
let det, vision, emb = [];

/* --- pamięć podręczna opisów aut (IndexedDB) --- */
const db = new Promise((res, rej) => {
  const r = indexedDB.open('lowca-ai', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('emb');
  r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
});
const idb = async (mode, fn) => { const d = await db; return new Promise((res, rej) => { const q = fn(d.transaction('emb', mode).objectStore('emb')); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); }); };

const unit = a => { let s = 0; for (const x of a) s += x * x; s = Math.sqrt(s) || 1; return Float32Array.from(a, x => x / s); };
const say = (text, p) => postMessage({ type: 'progress', text, p });
const track = label => { const f = {}; return e => {
  if (e.status !== 'progress' || !/onnx/.test(e.file || '')) return;
  f[e.file] = [e.loaded, e.total]; let l = 0, t = 0; for (const [a, b] of Object.values(f)) { l += a; t += b; }
  say(`${label} (${(l / 1e6).toFixed(0)} z ${(t / 1e6).toFixed(0)} MB)`, t ? l / t : 0);
}; };

const blank = n => new Tensor('float32', new Float32Array(3 * n * n), [1, 3, n, n]);
async function init(prompts) {
  say('Uruchamiam wykrywanie aut', 0);
  await pickDevice();
  det = await load(AutoModel, YOLO, 'Pobieram wykrywanie aut', m => m({ images: blank(DET) }));
  vision = await load(CLIPVisionModelWithProjection, CLIP, 'Pobieram rozpoznawanie modeli', m => m({ pixel_values: blank(CLIP_SIZE) }));
  postMessage({ type: 'detector' });
  const key = p => CLIP + '|' + p;
  emb = await Promise.all(prompts.map(p => idb('readonly', s => s.get(key(p)))));
  // słownik policzony wcześniej na komputerze (slownik.json) oszczędza telefonowi pobierania dużego modelu
  try {
    const r = await fetch('slownik.json'), j = r.ok ? await r.json() : null;
    if (j?.model === CLIP) prompts.forEach((p, i) => { if (!emb[i] && j.auta[p]) emb[i] = unit(new Int8Array(Uint8Array.from(atob(j.auta[p]), c => c.charCodeAt(0)).buffer)); });
  } catch {}
  const todo = prompts.map((p, i) => i).filter(i => !emb[i]);
  if (todo.length) {
    const tok = await AutoTokenizer.from_pretrained(CLIP);
    const tm = await load(CLIPTextModelWithProjection, CLIP, 'Pobieram słownik aut');
    for (let k = 0; k < todo.length; k += 4) {
      say(`Uczę się listy aut: ${k} z ${todo.length} (tylko za pierwszym razem)`, k / todo.length);
      const ids = todo.slice(k, k + 4);
      const { text_embeds } = await tm(tok(ids.map(i => `a photo of a ${prompts[i]}.`), { padding: 'max_length', truncation: true }));
      const n = text_embeds.dims[1];
      for (let j = 0; j < ids.length; j++) {
        emb[ids[j]] = unit(text_embeds.data.slice(j * n, j * n + n));
        await idb('readwrite', s => s.put(emb[ids[j]], key(prompts[ids[j]])));
      }
    }
    await tm.dispose();
    try { const c = await caches.open('transformers-cache'); for (const k of await c.keys()) if (/text_model/.test(k.url)) await c.delete(k); } catch {} // już niepotrzebny
    if (['localhost', '127.0.0.1'].includes(location.hostname)) { // zapis słownika do folderu aplikacji, na tym samym komputerze
      const auta = {}; prompts.forEach((p, i) => { const m = Math.max(...emb[i].map(Math.abs)); auta[p] = btoa(String.fromCharCode(...new Uint8Array(Int8Array.from(emb[i], x => Math.round(x / m * 127)).buffer))); });
      await fetch('slownik.json', { method: 'PUT', body: JSON.stringify({ model: CLIP, auta }) }).catch(() => {});
    }
  }
  postMessage({ type: 'ready' });
}

function toTensor(px, size) { // RGBA -> [1,3,H,W] 0..1
  const n = size * size, out = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { out[i] = px[i * 4] / 255; out[n + i] = px[i * 4 + 1] / 255; out[2 * n + i] = px[i * 4 + 2] / 255; }
  return new Tensor('float32', out, [1, 3, size, size]);
}
async function detect(px) {
  const r = await det({ images: toTensor(px, DET) });
  const t = r.logits ?? Object.values(r)[0], d = t.data, out = [];
  for (let i = 0; i + 5 < d.length; i += 6) if (d[i + 4] > 0.35 && [2, 5, 7].includes(d[i + 5])) out.push({ x: d[i] / DET, y: d[i + 1] / DET, x2: d[i + 2] / DET, y2: d[i + 3] / DET, s: d[i + 4] });
  return out;
}
async function identify(px) { // px: dwa ujęcia auta jedno po drugim (całe i zbliżenie środka), wynik to ich średnia
  const n = CLIP_SIZE * CLIP_SIZE * 4, see = async p => unit((await vision({ pixel_values: toTensor(p, CLIP_SIZE) })).image_embeds.data);
  const a = await see(px.subarray(0, n)), b = await see(px.subarray(n)), v = unit(a.map((x, i) => x + b[i]));
  const sims = emb.map((e, i) => { let s = 0; for (let j = 0; j < v.length; j++) s += e[j] * v[j]; return [i, s]; }).sort((a, b) => b[1] - a[1]);
  const m = sims[0][1]; let z = 0; for (const [, s] of sims) z += Math.exp((s - m) * 100);
  return sims.slice(0, 6).map(([i, s]) => ({ i, p: Math.exp((s - m) * 100) / z }));
}
let chain = Promise.resolve();
onmessage = ({ data }) => { chain = chain.then(async () => {
  try {
    if (data.type === 'init') await init(data.prompts);
    else postMessage({ type: 'reply', id: data.id, result: data.type === 'detect' ? await detect(data.px) : await identify(data.px) });
  } catch (e) { postMessage({ type: 'error', id: data.id, message: String(e?.message ?? e), fatal: data.type === 'init' }); }
}); };
