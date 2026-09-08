/* =====================================================================
 * products.js  —  製品プリセットDB の読み込み・管理
 * ---------------------------------------------------------------------
 * data/products.json（同梱・Service Worker がキャッシュ）を初期データとし、
 * ユーザーが追加・編集した内容は localStorage 側に保存する。
 * 収録しているのは口径・流量・圧力・質量などの「数値仕様」のみ。
 * ===================================================================== */

import * as store from "./store.js";

let db = null;

/** 空の雛形（オフライン初回起動でJSONが読めなかった場合のフォールバック） */
function emptyDb() {
  return {
    schemaVersion: 1,
    notice: "製品データを読み込めなかったため空の雛形で起動しています。設定画面から手元のカタログを見て追記してください。",
    manufacturers: [
      { id: "generic", name: "汎用（メーカー指定なし）", site: "", note: "" }
    ],
    nozzles: [],
    hoses: [],
    proportioners: []
  };
}

/**
 * 製品DBを取得する。
 * localStorage に保存済みの版があればそれを、無ければ同梱JSONを読む。
 */
export async function loadProducts() {
  if (db) return db;

  const saved = store.getProducts();
  if (saved && saved.nozzles) {
    db = saved;
    return db;
  }

  try {
    const res = await fetch("./data/products.json", { cache: "no-cache" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    db = await res.json();
  } catch (e) {
    console.warn("products.json の読み込みに失敗しました。空の雛形で起動します。", e);
    db = emptyDb();
  }
  store.setProducts(db);
  return db;
}

export function getDb() {
  return db || emptyDb();
}

function persist() {
  store.setProducts(db);
}

/* ---------- 参照 ---------- */

export function manufacturerName(id) {
  const m = getDb().manufacturers.find((x) => x.id === id);
  return m ? m.name : id;
}

/**
 * ノズル一覧を取得する
 * @param {object} opts {favoritesOnly:boolean, mfr:string|null, type:string|null}
 */
export function listNozzles(opts = {}) {
  const favs = store.getFavorites();
  let list = getDb().nozzles.slice();
  if (opts.favoritesOnly) list = list.filter((n) => favs.includes(n.id));
  if (opts.mfr) list = list.filter((n) => n.mfr === opts.mfr);
  if (opts.type) list = list.filter((n) => n.type === opts.type);
  return list;
}

export function listHoses() {
  return getDb().hoses.slice();
}

export function listProportioners() {
  return getDb().proportioners.slice();
}

export function findNozzle(id) {
  return getDb().nozzles.find((n) => n.id === id) || null;
}

export function findProportioner(id) {
  return getDb().proportioners.find((p) => p.id === id) || null;
}

/* ---------- 編集 ---------- */

function nextId(prefix) {
  return `${prefix}-${Date.now().toString(36)}`;
}

export function addNozzle(data) {
  const item = {
    id: nextId("user"),
    mfr: data.mfr || "generic",
    name: data.name || "（無題）",
    model: data.model || "",
    type: data.type || "straight",
    nozzleDiameterMm: numOrNull(data.nozzleDiameterMm),
    nominalMm: numOrNull(data.nominalMm),
    ratedPressureMpa: numOrNull(data.ratedPressureMpa),
    ratedFlowLpm: numOrNull(data.ratedFlowLpm),
    massKg: numOrNull(data.massKg),
    url: data.url || "",
    verified: false,
    userAdded: true,
    specNote: data.specNote || ""
  };
  getDb().nozzles.push(item);
  persist();
  return item;
}

export function updateNozzle(id, patch) {
  const n = findNozzle(id);
  if (!n) return null;
  Object.assign(n, patch);
  ["nozzleDiameterMm", "nominalMm", "ratedPressureMpa", "ratedFlowLpm", "massKg"]
    .forEach((k) => { if (k in patch) n[k] = numOrNull(patch[k]); });
  persist();
  return n;
}

export function deleteNozzle(id) {
  const list = getDb().nozzles;
  const i = list.findIndex((n) => n.id === id);
  if (i < 0) return false;
  list.splice(i, 1);
  persist();
  return true;
}

export function addProportioner(data) {
  const item = {
    id: nextId("userprop"),
    mfr: data.mfr || "generic",
    name: data.name || "（無題）",
    model: data.model || "",
    mixRatesPct: data.mixRatesPct || [],
    flowLpm: data.flowLpm || [],
    inletPressureMpa: numOrNull(data.inletPressureMpa),
    outletPressureMpa: numOrNull(data.outletPressureMpa),
    pressureDropMpa: numOrNull(data.pressureDropMpa),
    portMm: data.portMm || [],
    massKg: numOrNull(data.massKg),
    url: data.url || "",
    verified: false,
    userAdded: true,
    specNote: data.specNote || ""
  };
  getDb().proportioners.push(item);
  persist();
  return item;
}

export function deleteProportioner(id) {
  const list = getDb().proportioners;
  const i = list.findIndex((p) => p.id === id);
  if (i < 0) return false;
  list.splice(i, 1);
  persist();
  return true;
}

/** 同梱の初期データへ戻す（確認ダイアログ必須） */
export async function resetProducts() {
  db = null;
  store.setProducts(null);
  return loadProducts();
}

function numOrNull(v) {
  if (v === "" || v === null || v === undefined) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}
