import arenaMapImgUrl from '../assets/images/monster_brawl_arena_map_1795860971828.jpg';
import slimeGruntImgUrl from '../assets/images/monster_slime_king_1795860971610.jpg';
import frostGolemImgUrl from '../assets/images/monster_frost_golem_1795860971592.jpg';
import shadowImpImgUrl from '../assets/images/monster_shadow_bat_1795860972184.jpg';
import magmaDrakeImgUrl from '../assets/images/monster_magma_drake_1795860972656.jpg';
import arcaneTitanImgUrl from '../assets/images/monster_arcane_lich_1795860972939.jpg';

export type MonsterArchetypeId =
  | 'slime'
  | 'imp'
  | 'swarmer'
  | 'golem'
  | 'stalker'
  | 'drake'
  | 'juggernaut'
  | 'titan';

export type MonsterTacticalRole = 'grunt' | 'flanker' | 'swarmer' | 'tank' | 'artillery' | 'boss';

export interface MonsterArchetype {
  id: MonsterArchetypeId;
  name: string;
  role: MonsterTacticalRole;
  imageUrl: string;
  baseHp: number;
  baseSpeed: number;
  radius: number;
  damage: number;
  xpValue: number;
  scoreValue: number;
  auraColor: string;
  accentColor: string;
  minWave: number;
  isBoss?: boolean;
  rangedFire?: boolean;
  tintColor?: string;
}

export const ARENA_MAP_URL = arenaMapImgUrl;

export const MONSTER_ARCHETYPES: Record<MonsterArchetypeId, MonsterArchetype> = {
  slime: {
    id: 'slime',
    name: 'Emerald Slime',
    role: 'grunt',
    imageUrl: slimeGruntImgUrl,
    baseHp: 34,
    baseSpeed: 88,
    radius: 26,
    damage: 10,
    xpValue: 18,
    scoreValue: 25,
    auraColor: '#10b981',
    accentColor: '#fde047',
    minWave: 1,
  },
  imp: {
    id: 'imp',
    name: 'Shadow Imp',
    role: 'flanker',
    imageUrl: shadowImpImgUrl,
    baseHp: 28,
    baseSpeed: 138,
    radius: 25,
    damage: 12,
    xpValue: 24,
    scoreValue: 35,
    auraColor: '#a855f7',
    accentColor: '#f59e0b',
    minWave: 2,
  },
  swarmer: {
    id: 'swarmer',
    name: 'Razor Mite',
    role: 'swarmer',
    imageUrl: shadowImpImgUrl,
    baseHp: 14,
    baseSpeed: 158,
    radius: 17,
    damage: 8,
    xpValue: 11,
    scoreValue: 16,
    auraColor: '#fb7185',
    accentColor: '#fda4af',
    minWave: 2,
    tintColor: '#f43f5e',
  },
  golem: {
    id: 'golem',
    name: 'Frost Golem',
    role: 'tank',
    imageUrl: frostGolemImgUrl,
    baseHp: 108,
    baseSpeed: 62,
    radius: 34,
    damage: 18,
    xpValue: 48,
    scoreValue: 68,
    auraColor: '#06b6d4',
    accentColor: '#bae6fd',
    minWave: 3,
  },
  stalker: {
    id: 'stalker',
    name: 'Rift Stalker',
    role: 'flanker',
    imageUrl: shadowImpImgUrl,
    baseHp: 56,
    baseSpeed: 148,
    radius: 24,
    damage: 17,
    xpValue: 42,
    scoreValue: 65,
    auraColor: '#ec4899',
    accentColor: '#f472b6',
    minWave: 3,
    tintColor: '#db2777',
  },
  drake: {
    id: 'drake',
    name: 'Magma Drake',
    role: 'artillery',
    imageUrl: magmaDrakeImgUrl,
    baseHp: 132,
    baseSpeed: 96,
    radius: 36,
    damage: 20,
    xpValue: 75,
    scoreValue: 110,
    auraColor: '#ef4444',
    accentColor: '#fb923c',
    minWave: 4,
    rangedFire: true,
  },
  juggernaut: {
    id: 'juggernaut',
    name: 'Iron Juggernaut',
    role: 'tank',
    imageUrl: frostGolemImgUrl,
    baseHp: 225,
    baseSpeed: 54,
    radius: 40,
    damage: 24,
    xpValue: 86,
    scoreValue: 135,
    auraColor: '#f59e0b',
    accentColor: '#fef08a',
    minWave: 4,
    tintColor: '#d97706',
  },
  titan: {
    id: 'titan',
    name: 'Arcane Overlord',
    role: 'boss',
    imageUrl: arcaneTitanImgUrl,
    baseHp: 460,
    baseSpeed: 74,
    radius: 50,
    damage: 28,
    xpValue: 260,
    scoreValue: 400,
    auraColor: '#f59e0b',
    accentColor: '#34d399',
    minWave: 3,
    isBoss: true,
    rangedFire: true,
  },
};

export interface ProcessedMonsterSprite {
  normal: HTMLCanvasElement;
  flash: HTMLCanvasElement;
}

export interface LoadedMonsterAssetPack {
  mapImage: HTMLImageElement | null;
  mapCanvas: HTMLCanvasElement | null;
  sprites: Partial<Record<MonsterArchetypeId, ProcessedMonsterSprite>>;
}

function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Failed to load ${src}`));
    img.src = src;
  });
}

function nextFrameYield(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(() => resolve());
    } else {
      setTimeout(resolve, 0);
    }
  });
}

/**
 * Flood-fills from the 4 borders of the generated monster artwork to strip the
 * uniform dark slate studio backdrop (#0f172a) into clean transparent alpha.
 */
function buildTransparentBaseCanvas(
  img: HTMLImageElement,
  targetSize: number
): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = targetSize;
  canvas.height = targetSize;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return canvas;

  ctx.drawImage(img, 0, 0, targetSize, targetSize);
  const imgData = ctx.getImageData(0, 0, targetSize, targetSize);
  const data = imgData.data;

  // Sample average border background color from top-left, top-right, bottom-left pixels
  const sampleOffsets = [0, (targetSize - 1) * 4, (targetSize - 1) * targetSize * 4];
  let refR = 0;
  let refG = 0;
  let refB = 0;
  for (const off of sampleOffsets) {
    refR += data[off];
    refG += data[off + 1];
    refB += data[off + 2];
  }
  refR /= sampleOffsets.length;
  refG /= sampleOffsets.length;
  refB /= sampleOffsets.length;

  const total = targetSize * targetSize;
  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;
  const backdropDistSq = 44 * 44;
  const featherDistSq = 62 * 62;

  const isBackdrop = (idx: number): boolean => {
    const p = idx * 4;
    const r = data[p];
    const g = data[p + 1];
    const b = data[p + 2];
    const dr = r - refR;
    const dg = g - refG;
    const db = b - refB;
    const distSq = dr * dr + dg * dg + db * db;
    if (distSq >= backdropDistSq) return false;
    // Keep very saturated pixels safe even near borders
    const maxCh = r > g ? (r > b ? r : b) : g > b ? g : b;
    const minCh = r < g ? (r < b ? r : b) : g < b ? g : b;
    return maxCh - minCh < 45;
  };

  const enqueue = (idx: number) => {
    if (idx < 0 || idx >= total || visited[idx]) return;
    if (isBackdrop(idx)) {
      visited[idx] = 1;
      queue[tail++] = idx;
    }
  };

  for (let x = 0; x < targetSize; x++) {
    enqueue(x);
    enqueue((targetSize - 1) * targetSize + x);
  }
  for (let y = 0; y < targetSize; y++) {
    enqueue(y * targetSize);
    enqueue(y * targetSize + (targetSize - 1));
  }

  while (head < tail) {
    const cur = queue[head++];
    data[cur * 4 + 3] = 0;

    const x = cur % targetSize;
    const y = (cur - x) / targetSize;
    if (x > 0) enqueue(cur - 1);
    if (x < targetSize - 1) enqueue(cur + 1);
    if (y > 0) enqueue(cur - targetSize);
    if (y < targetSize - 1) enqueue(cur + targetSize);
  }

  // Soft 1px feather on pixels bordering removed backdrop for anti-aliased edges
  for (let y = 1; y < targetSize - 1; y++) {
    const rowOff = y * targetSize;
    for (let x = 1; x < targetSize - 1; x++) {
      const idx = rowOff + x;
      if (visited[idx]) continue;
      if (
        visited[idx - 1] ||
        visited[idx + 1] ||
        visited[idx - targetSize] ||
        visited[idx + targetSize]
      ) {
        const p = idx * 4;
        const dr = data[p] - refR;
        const dg = data[p + 1] - refG;
        const db = data[p + 2] - refB;
        if (dr * dr + dg * dg + db * db < featherDistSq && data[p + 3] > 150) {
          data[p + 3] = 150;
        }
      }
    }
  }

  ctx.putImageData(imgData, 0, 0);
  return canvas;
}

function finalizeSpriteVariant(
  baseCanvas: HTMLCanvasElement,
  tintColor?: string
): ProcessedMonsterSprite {
  const size = baseCanvas.width;
  let normal: HTMLCanvasElement;

  if (tintColor) {
    normal = document.createElement('canvas');
    normal.width = size;
    normal.height = size;
    const nCtx = normal.getContext('2d');
    if (nCtx) {
      nCtx.drawImage(baseCanvas, 0, 0);
      nCtx.globalCompositeOperation = 'source-atop';
      nCtx.fillStyle = tintColor;
      nCtx.globalAlpha = 0.44;
      nCtx.fillRect(0, 0, size, size);
      nCtx.globalCompositeOperation = 'source-over';
      nCtx.globalAlpha = 1;
    }
  } else {
    normal = baseCanvas;
  }

  // Build crisp white hit-flash silhouette canvas
  const flash = document.createElement('canvas');
  flash.width = size;
  flash.height = size;
  const fCtx = flash.getContext('2d');
  if (fCtx) {
    fCtx.drawImage(normal, 0, 0);
    fCtx.globalCompositeOperation = 'source-atop';
    fCtx.fillStyle = 'rgba(255, 255, 255, 0.85)';
    fCtx.fillRect(0, 0, size, size);
    fCtx.globalCompositeOperation = 'source-over';
  }

  return { normal, flash };
}

function buildMapOffscreenCanvas(img: HTMLImageElement): HTMLCanvasElement {
  // 1200x850 matches 2400x1700 world aspect cleanly with 4x lower GPU texture overhead
  const canvas = document.createElement('canvas');
  canvas.width = 1200;
  canvas.height = 850;
  const ctx = canvas.getContext('2d', { alpha: false });
  if (ctx) {
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  }
  return canvas;
}

let cachedAssetPromise: Promise<LoadedMonsterAssetPack> | null = null;
let resolvedAssetPack: LoadedMonsterAssetPack | null = null;

export function getLoadedMonsterAssetPack(): LoadedMonsterAssetPack | null {
  return resolvedAssetPack;
}

export function loadMonsterAssetPack(): Promise<LoadedMonsterAssetPack> {
  if (resolvedAssetPack) return Promise.resolve(resolvedAssetPack);
  if (cachedAssetPromise) return cachedAssetPromise;

  cachedAssetPromise = (async () => {
    const pack: LoadedMonsterAssetPack = { mapImage: null, mapCanvas: null, sprites: {} };
    const entries = Object.values(MONSTER_ARCHETYPES);

    // Deduplicate unique image URLs so shared artworks download/decode only once
    const uniqueUrls = Array.from(new Set(entries.map((m) => m.imageUrl)));
    const imageMap = new Map<string, HTMLImageElement>();

    const [mapRes, ...uniqueImgResults] = await Promise.allSettled([
      loadImageElement(arenaMapImgUrl),
      ...uniqueUrls.map((url) => loadImageElement(url)),
    ]);

    if (mapRes.status === 'fulfilled') {
      pack.mapImage = mapRes.value;
      pack.mapCanvas = buildMapOffscreenCanvas(mapRes.value);
    }

    uniqueImgResults.forEach((res, idx) => {
      if (res.status === 'fulfilled') {
        imageMap.set(uniqueUrls[idx], res.value);
      }
    });

    // Cache flood-filled transparent base per (imageUrl, targetSize) to eliminate duplicate BFS work
    const baseCanvasCache = new Map<string, HTMLCanvasElement>();

    for (const archetype of entries) {
      const img = imageMap.get(archetype.imageUrl);
      if (!img) continue;

      const targetSize = archetype.isBoss ? 168 : 128;
      const cacheKey = `${archetype.imageUrl}::${targetSize}`;
      let baseCanvas = baseCanvasCache.get(cacheKey);
      if (!baseCanvas) {
        await nextFrameYield();
        baseCanvas = buildTransparentBaseCanvas(img, targetSize);
        baseCanvasCache.set(cacheKey, baseCanvas);
      }
      pack.sprites[archetype.id] = finalizeSpriteVariant(baseCanvas, archetype.tintColor);
    }

    resolvedAssetPack = pack;
    return pack;
  })();

  return cachedAssetPromise;
}

export function preloadMonsterAssets(): Promise<LoadedMonsterAssetPack> {
  return loadMonsterAssetPack();
}

