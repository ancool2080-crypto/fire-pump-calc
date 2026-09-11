/* =====================================================================
 * standards.js  —  法令・公的基準に基づく参照値と検証
 * ---------------------------------------------------------------------
 * 本ファイルの値は、他の設定値（config.js の係数など）と異なり
 * 法令または公的機関の公表資料に根拠がある。したがって
 * 「所属基準へ差し替える前提の暫定値」ではない。
 *
 * ただし注意：
 *   法令が定めているのは「消防用設備等が満たすべき性能」であって、
 *   消防ポンプ車の送水圧力の求め方やホース摩擦損失係数そのものではない。
 *   ここでは主に
 *     (1) 計算結果の妥当性を検証するアンカー
 *     (2) 設備に送水するときの目標値
 *   として用いる。
 * ===================================================================== */

/* =====================================================================
 * 1. 動力消防ポンプの級別性能
 * ---------------------------------------------------------------------
 * 出典: 動力消防ポンプの技術上の規格を定める省令
 *       （昭和61年10月15日 自治省令第24号）
 *       設置基準は消防法施行令第20条
 *
 * 二次資料2件で同一の値であることを相互確認した:
 *   - 日本消防検定協会 消防機器早わかり講座「動力消防ポンプ」
 *     https://www.jfeii.or.jp/pdf/lecture/14.pdf
 *   - 仙台市消防局 第11 動力消防ポンプ設備（令第20条）
 *     https://www.city.sendai.jp/yobo-shido/documents/11_doryoku.pdf
 *
 * 消防ポンプ自動車はB-1級以上、可搬消防ポンプはB-2級以下が主。
 * ===================================================================== */

export const PUMP_CLASSES = {
  "A-1": { label: "A-1級", ratedPressure: 0.85, ratedFlow: 2.8,
           highPressure: 1.4, highFlow: 2.0,
           note: "直列並列切換型は高圧 1.7MPa / 1.4m³/min以上" },
  "A-2": { label: "A-2級", ratedPressure: 0.85, ratedFlow: 2.0,
           highPressure: 1.4, highFlow: 1.4,
           note: "直列並列切換型は高圧 1.7MPa / 1.0m³/min以上" },
  "B-1": { label: "B-1級", ratedPressure: 0.85, ratedFlow: 1.5,
           highPressure: 1.4, highFlow: 0.9, note: "消防ポンプ自動車の下限級" },
  "B-2": { label: "B-2級", ratedPressure: 0.70, ratedFlow: 1.0,
           highPressure: 1.0, highFlow: 0.6, note: "可搬消防ポンプの主力" },
  "B-3": { label: "B-3級", ratedPressure: 0.55, ratedFlow: 0.5,
           highPressure: 0.8, highFlow: 0.25, note: "" },
  "C-1": { label: "C-1級", ratedPressure: 0.50, ratedFlow: 0.35,
           highPressure: 0.7, highFlow: 0.18, note: "" },
  "C-2": { label: "C-2級", ratedPressure: 0.40, ratedFlow: 0.2,
           highPressure: 0.55, highFlow: 0.1, note: "" },
  "D-1": { label: "D-1級", ratedPressure: 0.30, ratedFlow: 0.13,
           highPressure: null, highFlow: null, note: "" },
  "D-2": { label: "D-2級", ratedPressure: 0.25, ratedFlow: 0.05,
           highPressure: null, highFlow: null, note: "" }
};

export const DEFAULT_PUMP_CLASS = "A-2";

/* =====================================================================
 * 2. 消防用設備等の法定性能（送水の目標値）
 * ---------------------------------------------------------------------
 * 連結送水管へ送水するとき、屋内・屋外消火栓の性能を確認するときの
 * 基準値。いずれも「ノズル先端において」満たすべき値。
 * ===================================================================== */

export const FACILITY_STANDARDS = [
  {
    id: "hydrant1",
    label: "屋内消火栓（1号）",
    article: "消防法施行令第11条第3項第1号",
    minPressure: 0.17, maxPressure: 0.7, minFlow: 130,
    note: "水平距離25m以下。水源は設置個数（最大2）×2.6m³以上。",
    url: "https://lawzilla.jp/law/336CO0000000037?n=ln11&mode=only"
  },
  {
    id: "hydrant2",
    label: "屋内消火栓（2号）",
    article: "消防法施行令第11条第3項第2号",
    minPressure: 0.25, maxPressure: 0.7, minFlow: 60,
    note: "水平距離15m以下。1人で操作できるもの。",
    url: "https://lawzilla.jp/law/336CO0000000037?n=ln11&mode=only"
  },
  {
    id: "outdoor",
    label: "屋外消火栓",
    article: "消防法施行令第19条第3項",
    minPressure: 0.25, maxPressure: 0.6, minFlow: 350,
    note: "水源は設置個数（最大2）×7m³以上。",
    url: "https://kenchiku-shiken.com/消防法施行令19条/"
  },
  {
    id: "renketsu",
    label: "連結送水管（放水口）",
    article: "消防法施行令第29条／消防法施行規則第31条",
    minPressure: 0.6, maxPressure: null, minFlow: 600,
    note: "設計送水圧力の上限は1.6MPa。フォグガン使用時は先端1.0MPa・800L/min以上。",
    url: "https://www.city.chiba.jp/shobo/yobo/shido/documents/renketusousuikan.pdf"
  }
];

/* =====================================================================
 * 3. 消防用ホースの使用圧力
 * ---------------------------------------------------------------------
 * 出典: 東京消防庁 消防技術安全所報告 第44号（平成19年）
 *   「ガンタイプノズル保持者に作用する力及び
 *     最大流量を確保できる消火用ホースの延長本数に関する検証」
 *   https://www.tfd.metro.tokyo.lg.jp/content/safetyreport/000006081.pdf
 *
 * 同報告の検証で、ポンプ圧力の上限として
 *   40mm ホース : 2.0 MPa（使用圧力）
 *   65mm ホース : 1.6 MPa（使用圧力）
 * が用いられている。送水圧力がこれを超える計算結果になった場合は
 * 構成そのものを見直す必要がある。
 * ===================================================================== */

export const HOSE_WORKING_PRESSURE = {
  40: 2.0,
  50: 1.6,   // 公表値が確認できていないため 65mm と同等として扱う（要確認）
  65: 1.6,
  75: 1.6    // 同上
};

export const HOSE_PRESSURE_VERIFIED = { 40: true, 50: false, 65: true, 75: false };

/* =====================================================================
 * 4. 東京消防庁の検証データ（ガンタイプノズル／フォグガン）
 * ---------------------------------------------------------------------
 * 出典: 東京消防庁 消防技術安全所報告 第44号（平成19年）
 *   「ガンタイプノズルとフォグガンの消火特性の検証」
 *   https://www.tfd.metro.tokyo.lg.jp/content/safetyreport/000006077.pdf
 *
 * ガンタイプノズルは流量切替ダイヤルにより4段階。ノズル元圧 0.7MPa。
 * 到達距離はカタログ値（ノズル仰角32度）。
 * ===================================================================== */

export const TFD_GUN_NOZZLE = {
  label: "ガンタイプノズル（東京消防庁 検証機）",
  ratedPressureMpa: 0.7,
  steps: [
    { flowLpm: 115, reachM: 30 },
    { flowLpm: 230, reachM: 40 },
    { flowLpm: 360, reachM: 48 },
    { flowLpm: 475, reachM: 50 }
  ],
  elevationDeg: 32
};

export const TFD_FOG_GUN = {
  label: "フォグガン（東京消防庁 検証機）",
  ratedPressureMpa: 1.5,
  steps: [
    { lever: 1, flowLpm: 55,  reachM: 18 },
    { lever: 2, flowLpm: 95,  reachM: 20 },
    { lever: 3, flowLpm: 164, reachM: 21 },
    { lever: 4, flowLpm: 192, reachM: 24 },
    { lever: 5, flowLpm: 211, reachM: 34 }
  ]
};

/* ---------------------------------------------------------------------
 * ノズル保持力に関する東京消防庁の知見（重要）
 * ---------------------------------------------------------------------
 * 同報告は、筒先員が実際に受ける力を「ノズル保持力」と定義し、
 * これが噴射反力だけではないことを実測で示している。
 *
 *   「従来はノズル保持者に作用する力として噴射による反動のみを
 *     考えていたが、実際にはホースが曲がることで引き戻される力と、
 *     ホースが伸びることで押し出される力が複雑に作用している」
 *
 * すなわち本アプリが算出する理論反動力は、筒先員が受ける力の
 * 一成分にすぎない。特に次の2点は理論式では表現できない。
 *
 *   - ダイヤル切替時の保持力の変化量は概ね 100N 以下
 *   - シャット／オープン時の変化量は瞬間値（絶対値）で
 *     最大 400N 以上に達することがある（急閉止による水撃）
 *
 * 結論として「静定状態の反動力」で人員を判断すると、
 * 操作の瞬間に生じる力を見落とす。
 * ------------------------------------------------------------------- */

export const TFD_NOZZLE_HOLD_FINDINGS = {
  dialChangeMaxN: 100,
  shutOpenTransientN: 400,
  source: "東京消防庁 消防技術安全所報告 第44号（平成19年）",
  url: "https://www.tfd.metro.tokyo.lg.jp/content/safetyreport/000006081.pdf"
};

/* ---------------------------------------------------------------------
 * 分岐金具を用いた延長本数の実測（同報告）
 * ---------------------------------------------------------------------
 * 65mm ホース1本 ＋ 分岐金具 ＋ 40mm ホース2線の構成で、
 * 65mm の使用圧力 1.6MPa を超えない範囲で規定のノズル圧力 0.7MPa を
 * 得られるのは、各線 3本まで（そのとき流量491L/min・ノズル圧0.68MPa）。
 * ポンプ圧力1.6MPaのまま4本に延長すると
 * ノズル圧力0.59MPa・流量457L/min まで低下する。
 *
 * 本アプリの二股分岐の計算が、この実測と整合するかを
 * tests/run.mjs で確認している。
 * ------------------------------------------------------------------- */

export const TFD_WYE_EXTENSION = {
  trunk: { diameter: 65, count: 1 },
  branches: 2,
  branchDiameter: 40,
  maxBranchHoses: 3,
  atMax: { flowLpm: 491, nozzlePressureMpa: 0.68 },
  atOver: { hoses: 4, flowLpm: 457, nozzlePressureMpa: 0.59, pumpPressureMpa: 1.6 },
  pumpLimitMpa: 1.6
};

/* =====================================================================
 * 検証関数
 * ===================================================================== */

/**
 * 算出した送水圧力が、使用するホースの使用圧力を超えていないか。
 * @param {number} pumpPressureMpa 送水圧力 [MPa]
 * @param {Array} segments 区間（口径を見る）
 * @returns {{ok:boolean, limit:number, diameter:number, verified:boolean}|null}
 */
export function checkHosePressure(pumpPressureMpa, segments) {
  const diameters = (segments || []).map((s) => Number(s.diameter)).filter((d) => d > 0);
  if (!diameters.length) return null;

  // 最も低い使用圧力の口径が全体の制約になる
  let limit = Infinity;
  let diameter = null;
  for (const d of diameters) {
    const p = HOSE_WORKING_PRESSURE[d];
    if (p != null && p < limit) { limit = p; diameter = d; }
  }
  if (diameter == null) return null;

  return {
    ok: pumpPressureMpa <= limit,
    limit,
    diameter,
    verified: !!HOSE_PRESSURE_VERIFIED[diameter],
    excess: Math.max(0, pumpPressureMpa - limit)
  };
}

/**
 * 算出結果がポンプの規格性能の範囲内か。
 * @param {number} pumpPressureMpa 送水圧力 [MPa]
 * @param {number} totalFlowLpm 総放水量 [L/min]
 * @param {string} classKey 級別
 */
export function checkPumpClass(pumpPressureMpa, totalFlowLpm, classKey) {
  const c = PUMP_CLASSES[classKey];
  if (!c) return null;

  const flowM3 = totalFlowLpm / 1000;

  // 規格放水（低圧側）と高圧放水のどちらの領域で見るか
  const withinRated = pumpPressureMpa <= c.ratedPressure && flowM3 <= c.ratedFlow;
  const withinHigh = c.highPressure != null &&
    pumpPressureMpa <= c.highPressure && flowM3 <= c.highFlow;

  return {
    class: classKey,
    label: c.label,
    ratedPressure: c.ratedPressure,
    ratedFlow: c.ratedFlow,
    highPressure: c.highPressure,
    highFlow: c.highFlow,
    note: c.note,
    withinRated,
    withinHigh,
    ok: withinRated || withinHigh,
    pressureOver: c.highPressure != null
      ? pumpPressureMpa > c.highPressure
      : pumpPressureMpa > c.ratedPressure,
    flowOver: c.highFlow != null
      ? flowM3 > Math.max(c.ratedFlow, c.highFlow)
      : flowM3 > c.ratedFlow
  };
}

/**
 * ノズル先端圧力・放水量が、対象設備の法定性能を満たすか。
 */
export function checkFacility(tipPressureMpa, flowLpm, facilityId) {
  const f = FACILITY_STANDARDS.find((x) => x.id === facilityId);
  if (!f) return null;
  return {
    ...f,
    pressureOk: tipPressureMpa >= f.minPressure &&
      (f.maxPressure == null || tipPressureMpa <= f.maxPressure),
    flowOk: flowLpm >= f.minFlow,
    pressureTooLow: tipPressureMpa < f.minPressure,
    pressureTooHigh: f.maxPressure != null && tipPressureMpa > f.maxPressure
  };
}

/**
 * 連結送水管の設計送水圧力（規則第31条の算定式）
 *
 *   設計送水圧力 = (配管等の摩擦損失水頭 + 落差 + ノズル先端水頭) × 0.0098
 *
 * 本アプリの送水圧力の式
 *   送水圧力 = 先端圧力 + 摩擦損失 + 高低差補正
 * と構造が同一であることの確認に用いる（単位が水頭かMPaかの違いのみ）。
 *
 * @param {number} frictionHeadM 摩擦損失水頭 [m]
 * @param {number} elevationM 落差 [m]
 * @param {number} nozzleHeadM ノズル先端水頭 [m]
 * @returns {number} 設計送水圧力 [MPa]
 */
export function designSupplyPressure(frictionHeadM, elevationM, nozzleHeadM) {
  return (frictionHeadM + elevationM + nozzleHeadM) * 0.0098;
}

export const DESIGN_SUPPLY_PRESSURE_MAX = 1.6;
