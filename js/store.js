/* =====================================================================
 * store.js  —  設定・入力状態の localStorage 永続化
 * ---------------------------------------------------------------------
 * 保存対象
 *   settings : 係数・しきい値など（設定画面で編集）
 *   inputs   : 直近の入力条件（次回起動時に復元）
 *   products : 製品プリセットDB（ユーザー追加分を含む）
 *   favorites: お気に入り製品ID
 * ===================================================================== */

import {
  STORAGE_KEY, SCHEMA_VERSION,
  COEFF_PRESETS, DEFAULT_COEFF_SET,
  DEFAULT_NOZZLE_TYPES, DEFAULT_CREW_THRESHOLDS,
  DEFAULT_FLOW_COEFF, DEFAULT_HOSE_LENGTH,
  DEFAULT_PROPORTIONERS, WATER_SOURCE_TYPES
} from "./config.js";

/** 深いコピー（構造化クローンが無い環境向けのフォールバック付き） */
function clone(obj) {
  return typeof structuredClone === "function"
    ? structuredClone(obj)
    : JSON.parse(JSON.stringify(obj));
}

/** 出荷時の設定を組み立てる */
export function defaultSettings() {
  return {
    schemaVersion: SCHEMA_VERSION,
    coeffSet: DEFAULT_COEFF_SET,
    frictionK: clone(COEFF_PRESETS[DEFAULT_COEFF_SET].K),
    nozzleTypes: clone(DEFAULT_NOZZLE_TYPES),
    crewThresholds: clone(DEFAULT_CREW_THRESHOLDS),
    flowCoeff: DEFAULT_FLOW_COEFF,
    hoseLength: DEFAULT_HOSE_LENGTH,
    proportioners: clone(DEFAULT_PROPORTIONERS),
    waterSourceTypes: clone(WATER_SOURCE_TYPES),
    /** 一度でも係数を編集したら false になる。結果画面の注意表示に使う */
    usingFactoryCoefficients: true
  };
}

const EMPTY = {
  settings: null,
  inputs: null,
  products: null,
  favorites: [],
  learning: null
};

let cache = null;

/** localStorage が使えない環境（プライベートブラウズ等）でも壊れないよう握りつぶす */
function readRaw() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch (e) {
    console.warn("localStorage の読み出しに失敗しました。既定値で起動します。", e);
    return null;
  }
}

function writeRaw(data) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
    return true;
  } catch (e) {
    console.warn("localStorage への保存に失敗しました。", e);
    return false;
  }
}

/** ストア全体を読み込む（初回はデフォルトを生成） */
export function load() {
  if (cache) return cache;
  const stored = readRaw() || {};
  cache = { ...EMPTY, ...stored };

  // スキーマ移行: 将来バージョンを上げたときはここで変換する
  if (!cache.settings || cache.settings.schemaVersion !== SCHEMA_VERSION) {
    cache.settings = { ...defaultSettings(), ...(cache.settings || {}) };
    cache.settings.schemaVersion = SCHEMA_VERSION;
  }
  // 後から追加した設定キーの穴埋め
  const d = defaultSettings();
  for (const key of Object.keys(d)) {
    if (cache.settings[key] === undefined) cache.settings[key] = d[key];
  }
  if (!Array.isArray(cache.favorites)) cache.favorites = [];
  return cache;
}

export function save() {
  if (!cache) return false;
  return writeRaw(cache);
}

export function getSettings() {
  return load().settings;
}

export function updateSettings(patch) {
  const s = load();
  s.settings = { ...s.settings, ...patch };
  save();
  return s.settings;
}

/** 係数セットのプリセットを適用する */
export function applyCoeffPreset(key) {
  const preset = COEFF_PRESETS[key];
  if (!preset) return getSettings();
  return updateSettings({
    coeffSet: key,
    frictionK: clone(preset.K),
    usingFactoryCoefficients: key === DEFAULT_COEFF_SET
  });
}

/** 設定を工場出荷状態に戻す（呼び出し側で確認ダイアログを出すこと） */
export function resetSettings() {
  const s = load();
  s.settings = defaultSettings();
  save();
  return s.settings;
}

/* ---------- 直近入力の保持 ---------- */

export function getInputs() {
  return load().inputs;
}

export function setInputs(inputs) {
  const s = load();
  s.inputs = inputs;
  save();
}

/* ---------- 製品プリセット ---------- */

export function getProducts() {
  return load().products;
}

export function setProducts(products) {
  const s = load();
  s.products = products;
  save();
}

export function getFavorites() {
  return load().favorites;
}

export function toggleFavorite(id) {
  const s = load();
  const i = s.favorites.indexOf(id);
  if (i >= 0) s.favorites.splice(i, 1);
  else s.favorites.push(id);
  save();
  return s.favorites;
}

/* ---------- 学習状況（間隔反復のスケジュール） ---------- */

export function getLearning() {
  return load().learning || null;
}

export function setLearning(progress) {
  const s = load();
  s.learning = progress;
  save();
}

/** 全消去（確認ダイアログ必須） */
export function clearAll() {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch (e) {
    console.warn("localStorage の削除に失敗しました。", e);
  }
  cache = null;
  return load();
}
