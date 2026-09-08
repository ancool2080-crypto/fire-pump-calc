/* =====================================================================
 * calc.js  —  純粋計算ロジック（DOM に一切触れない）
 * ---------------------------------------------------------------------
 * すべての関数は「入力オブジェクト + 設定オブジェクト」を受け取り、
 * 新しい結果オブジェクトを返す副作用なしの関数として実装する。
 * 単体でテストできることを優先している（tests.js から呼び出す）。
 * ===================================================================== */

import { M_TO_MPA, N_TO_KGF } from "./config.js";

/* ---------- 単位換算 ---------- */

/** 水頭 [m] -> 圧力 [MPa] */
export function headToPressure(h) {
  return h * M_TO_MPA;
}

/** 圧力 [MPa] -> 水頭 [m] */
export function pressureToHead(p) {
  return p / M_TO_MPA;
}

/** N -> kgf */
export function newtonToKgf(n) {
  return n * N_TO_KGF;
}

/* ---------- ノズル ---------- */

/**
 * ノズル放水量の理論値
 *   Q [L/min] = Cq * D^2 * sqrt(P)
 * @param {number} diameterMm ノズル口径 [mm]
 * @param {number} tipPressureMpa 先端圧力 [MPa]
 * @param {number} cq 流量係数（config.DEFAULT_FLOW_COEFF、既定 2.00）
 * @returns {number} 放水量 [L/min]
 */
export function nozzleFlow(diameterMm, tipPressureMpa, cq) {
  if (!(diameterMm > 0) || !(tipPressureMpa > 0)) return 0;
  return cq * diameterMm * diameterMm * Math.sqrt(tipPressureMpa);
}

/**
 * 放水員にかかる反動力（機能要件C）
 *   F [N] = coeff * D^2 * P
 * @returns {{newton:number, kgf:number}}
 */
export function reactionForce(diameterMm, tipPressureMpa, coeff) {
  if (!(diameterMm > 0) || !(tipPressureMpa > 0)) return { newton: 0, kgf: 0 };
  const newton = coeff * diameterMm * diameterMm * tipPressureMpa;
  return { newton, kgf: newtonToKgf(newton) };
}

/**
 * 定流量ノズル（ガンタイプ）の反動力
 *   F [N] = coeff * Q[L/min] * sqrt(P[MPa])
 *
 * 流量調整リングでオリフィス面積が変わるノズルは口径が一定でないため、
 * 口径ベースの式ではなく、確定している流量から運動量式で求める。
 * @param {number} flowLpm 放水量 [L/min]
 * @param {number} tipPressureMpa 先端圧力 [MPa]
 * @param {number} coeff 流量ベースの反動力係数（既定 0.7454）
 * @returns {{newton:number, kgf:number}}
 */
export function reactionForceFromFlow(flowLpm, tipPressureMpa, coeff) {
  if (!(flowLpm > 0) || !(tipPressureMpa > 0)) return { newton: 0, kgf: 0 };
  const newton = coeff * flowLpm * Math.sqrt(tipPressureMpa);
  return { newton, kgf: newtonToKgf(newton) };
}

/**
 * ノズル種別に応じて適切な反動力式を選ぶ
 * @returns {{newton:number, kgf:number, mode:string}}
 */
export function calcReaction(type, diameterMm, flowLpm, tipPressureMpa) {
  if (type.reactionMode === "flow") {
    const r = reactionForceFromFlow(flowLpm, tipPressureMpa, type.reactionFlowCoeff);
    return { ...r, mode: "flow" };
  }
  const r = reactionForce(diameterMm, tipPressureMpa, type.reactionCoeff);
  return { ...r, mode: "bore" };
}

/**
 * 反動力から必要保持人員の目安を求める
 * @param {number} newton 反動力 [N]
 * @param {Array<{maxN:number|null, crew:number, note:string}>} thresholds
 */
export function requiredCrew(newton, thresholds) {
  for (const t of thresholds) {
    if (t.maxN === null || t.maxN === undefined || newton <= t.maxN) return t;
  }
  return thresholds[thresholds.length - 1];
}

/* ---------- ホース摩擦損失 ---------- */

/**
 * 単一区間の摩擦損失
 *   h = K * Q^2 * (L / 100)      [m]
 * @param {number} k 摩擦損失係数 [m/100m/(m3/min)^2]
 * @param {number} flowLpm 流量 [L/min]
 * @param {number} lengthM ホース延長 [m]
 * @returns {{head:number, pressure:number}} 水頭[m] と 圧力[MPa]
 */
export function frictionLoss(k, flowLpm, lengthM) {
  const q = flowLpm / 1000;                   // L/min -> m3/min
  const head = k * q * q * (lengthM / 100);
  return { head, pressure: headToPressure(head) };
}

/**
 * 複数区間の摩擦損失を合算する
 * @param {Array<{diameter:number, count:number}>} segments
 * @param {number} flowLpm 流量 [L/min]（全区間共通）
 * @param {object} settings
 * @returns {{total:number, breakdown:Array}} total は [MPa]
 */
export function segmentsFrictionLoss(segments, flowLpm, settings) {
  const hoseLen = settings.hoseLength;
  let total = 0;
  const breakdown = [];
  for (const seg of segments) {
    const k = settings.frictionK[seg.diameter];
    const lengthM = seg.count * hoseLen;
    // 係数が未登録の口径は 0 扱いにせず、警告として拾えるよう null を返す
    if (k === undefined || k === null) {
      breakdown.push({ ...seg, lengthM, k: null, head: 0, pressure: 0, missingK: true });
      continue;
    }
    const { head, pressure } = frictionLoss(k, flowLpm, lengthM);
    total += pressure;
    breakdown.push({ ...seg, lengthM, k, head, pressure });
  }
  return { total, breakdown };
}

/* =====================================================================
 * 機能要件A：放水側構成からの送水圧力算出
 * ---------------------------------------------------------------------
 * 送水圧力 = ノズル先端必要圧力 + 摩擦損失（区間合算） + 高低差補正
 * ===================================================================== */

/**
 * 1本の放水線を計算する（機能要件A + C + D）
 * @param {object} line 放水線の入力
 * @param {object} settings 設定オブジェクト
 */
export function calcLine(line, settings) {
  const type = settings.nozzleTypes[line.nozzleType] || settings.nozzleTypes.straight;

  // --- 先端圧力: 手動上書きがあればそれを使う ---
  const tipPressure = (line.tipPressureOverride != null && line.tipPressureOverride !== "")
    ? Number(line.tipPressureOverride)
    : type.tipPressure;

  // --- 放水量の決定 ---
  //   auto   : 口径と先端圧力からの理論値（スムースボア想定）
  //   steps  : ガンタイプの流量調整で選んだ段階の値（定流量ノズル）
  //   manual : 直接入力
  const autoFlow = nozzleFlow(line.nozzleDiameter, tipPressure, settings.flowCoeff);
  let flowLpm;
  if (line.flowMode === "steps") {
    flowLpm = Number(line.flowStepLpm) || 0;
  } else if (line.flowMode === "manual" && line.flowManual > 0) {
    flowLpm = Number(line.flowManual);
  } else {
    flowLpm = autoFlow;
  }

  // 流量調整を絞り切った（0 L/min）状態＝締切。摩擦損失も反動力も発生しない
  const shutoff = !(flowLpm > 0);

  // --- 摩擦損失（区間合算） ---
  const friction = segmentsFrictionLoss(line.segments, flowLpm, settings);

  // --- 高低差補正（上り正・下り負） ---
  const elevationM = Number(line.elevation) || 0;
  const elevationPressure = headToPressure(elevationM);

  // --- 送水（ポンプ吐出）圧力 ---
  const pumpPressure = tipPressure + friction.total + elevationPressure;

  // --- 反動力（機能要件C）: 種別に応じて口径ベース／流量ベースを切り替える ---
  const reaction = calcReaction(type, line.nozzleDiameter, flowLpm, tipPressure);
  const crew = requiredCrew(reaction.newton, settings.crewThresholds);

  // --- 泡混合（機能要件D） ---
  const foam = line.foam && line.foam.enabled
    ? calcFoam(line.foam, flowLpm, pumpPressure, settings)
    : null;

  const totalHoseLength = line.segments.reduce(
    (sum, s) => sum + s.count * settings.hoseLength, 0);

  return {
    id: line.id,
    name: line.name,
    nozzleTypeLabel: type.label,
    nozzleDiameter: line.nozzleDiameter,
    tipPressure,
    tipPressureIsOverride: line.tipPressureOverride != null && line.tipPressureOverride !== "",
    flowLpm,
    flowMode: line.flowMode,
    flowIsManual: line.flowMode === "manual" && line.flowManual > 0,
    autoFlow,
    shutoff,
    constantFlow: !!type.constantFlow,
    friction,
    elevationM,
    elevationPressure,
    pumpPressure,
    totalHoseLength,
    reaction,
    crew,
    foam,
    /** 泡使用時はプロポーショナー差圧を加えた圧力が実際の送水圧力になる */
    effectivePumpPressure: foam ? foam.pumpPressureWithFoam : pumpPressure
  };
}

/**
 * 複数線を計算し、最も高い圧力を要する系統を主表示として返す
 */
export function calcDischarge(lines, settings) {
  const results = lines.map((l) => calcLine(l, settings));
  if (results.length === 0) {
    return { lines: [], governing: null, totalFlow: 0, requiredPumpPressure: 0 };
  }
  // 最大圧力を要する系統（=ポンプ吐出圧の基準となる系統）
  const governing = results.reduce(
    (a, b) => (b.effectivePumpPressure > a.effectivePumpPressure ? b : a));
  const totalFlow = results.reduce((s, r) => s + r.flowLpm, 0);
  return {
    lines: results,
    governing,
    totalFlow,
    requiredPumpPressure: governing.effectivePumpPressure
  };
}

/* =====================================================================
 * 機能要件D：泡消火薬剤混合率を考慮した計算
 * ===================================================================== */

/**
 * @param {object} foam 泡設定 {mixRate, proportioner, durationMin, stockL, agentLabel}
 * @param {number} totalFlowLpm 総放水量 [L/min]
 * @param {number} basePumpPressure 泡なしの送水圧力 [MPa]
 */
export function calcFoam(foam, totalFlowLpm, basePumpPressure, settings) {
  const rate = Number(foam.mixRate) || 0;                 // [%]
  const concentrateLpm = totalFlowLpm * rate / 100;       // 原液 [L/min]
  const waterLpm = totalFlowLpm * (1 - rate / 100);       // 水 [L/min]
  const durationMin = Number(foam.durationMin) || 0;
  const totalConcentrateL = concentrateLpm * durationMin;

  const stockL = Number(foam.stockL) || 0;
  const sustainableMin = (stockL > 0 && concentrateLpm > 0)
    ? stockL / concentrateLpm
    : null;

  const prop = settings.proportioners[foam.proportioner] || { label: "-", dP: 0 };
  const dP = (foam.dPOverride != null && foam.dPOverride !== "")
    ? Number(foam.dPOverride)
    : prop.dP;

  return {
    mixRate: rate,
    agentLabel: foam.agentLabel || "",
    concentrateLpm,
    waterLpm,
    durationMin,
    totalConcentrateL,
    stockL,
    sustainableMin,
    proportionerLabel: prop.label,
    proportionerDp: dP,
    pumpPressureWithFoam: basePumpPressure + dP
  };
}

/* =====================================================================
 * 機能要件B：水利側条件からの送水／中継圧力算出
 * ===================================================================== */

/**
 * @param {object} src 水利入力
 *   {sourceType, volumeM3, unlimited, hydrantDiameter, hydrantPressure,
 *    distanceM, relayDiameter, relayCount, flowLpm, requiredInletPressure,
 *    elevationM}
 */
export function calcWaterSource(src, settings) {
  const flowLpm = Number(src.flowLpm) || 0;
  const segments = [{ diameter: src.relayDiameter, count: Number(src.relayCount) || 0 }];
  const friction = segmentsFrictionLoss(segments, flowLpm, settings);

  const elevationM = Number(src.elevationM) || 0;
  const elevationPressure = headToPressure(elevationM);

  // 中継先ポンプの吸込側に残しておきたい圧力（既定 0.15MPa）
  const requiredInlet = Number(src.requiredInletPressure);
  const inlet = Number.isFinite(requiredInlet) ? requiredInlet : 0.15;

  // (1) 中継送水に必要な圧力
  const requiredRelayPressure = inlet + friction.total + elevationPressure;

  // (2) 消火栓圧力を起点とした到達可能圧力
  const hydrantPressure = Number(src.hydrantPressure) || 0;
  const isHydrant = src.sourceType === "hydrant";
  const reachablePressure = isHydrant
    ? hydrantPressure - friction.total - elevationPressure
    : null;
  const shortfall = (reachablePressure != null && reachablePressure < inlet)
    ? inlet - reachablePressure
    : 0;

  // (3) 水量制限のある水利の持続可能放水時間
  const typeDef = settings.waterSourceTypes[src.sourceType] || {};
  const limited = typeDef.limited && !src.unlimited;
  const volumeM3 = Number(src.volumeM3) || 0;
  const sustainableMin = (limited && volumeM3 > 0 && flowLpm > 0)
    ? (volumeM3 * 1000) / flowLpm
    : null;

  return {
    sourceType: src.sourceType,
    sourceLabel: typeDef.label || src.sourceType,
    flowLpm,
    friction,
    elevationM,
    elevationPressure,
    requiredInletPressure: inlet,
    requiredRelayPressure,
    isHydrant,
    hydrantPressure,
    reachablePressure,
    shortfall,
    limited,
    volumeM3,
    sustainableMin
  };
}

/** 距離 [m] からホース本数を自動算出（四捨五入、最低1本） */
export function hoseCountFromDistance(distanceM, hoseLength) {
  if (!(distanceM > 0)) return 0;
  return Math.max(1, Math.round(distanceM / hoseLength));
}

/* =====================================================================
 * 機能要件E：複数隊同時運用時の水量按分
 * ===================================================================== */

/**
 * @param {Array<{id,name,flowLpm,pressureMpa,priority,throttleLpm}>} teams
 * @param {object} supply {capacityLpm, volumeM3, unlimitedVolume}
 */
export function calcMultiTeam(teams, supply) {
  const active = teams.map((t) => ({
    ...t,
    // 絞り込み後の流量（未設定なら本来の必要流量）
    effectiveFlow: (t.throttleLpm != null && t.throttleLpm !== "" && Number(t.throttleLpm) > 0)
      ? Number(t.throttleLpm)
      : Number(t.flowLpm) || 0
  }));

  const totalDemand = active.reduce((s, t) => s + t.effectiveFlow, 0);
  const nominalDemand = active.reduce((s, t) => s + (Number(t.flowLpm) || 0), 0);
  const capacity = Number(supply.capacityLpm) || 0;

  const overCapacity = capacity > 0 && totalDemand > capacity;
  const surplus = capacity > 0 ? capacity - totalDemand : null;

  // ポンプ吐出圧は最も高い圧力を要求する系統に合わせる
  const governing = active.length
    ? active.reduce((a, b) =>
        ((Number(b.pressureMpa) || 0) > (Number(a.pressureMpa) || 0) ? b : a))
    : null;

  const volumeM3 = Number(supply.volumeM3) || 0;
  const depletionMin = (!supply.unlimitedVolume && volumeM3 > 0 && totalDemand > 0)
    ? (volumeM3 * 1000) / totalDemand
    : null;

  // 優先順位の低い隊から絞り込む場合の推奨削減量
  const byPriority = [...active].sort((a, b) => (b.priority || 0) - (a.priority || 0));
  let remainingCut = overCapacity ? totalDemand - capacity : 0;
  const suggestions = [];
  for (const t of byPriority) {
    if (remainingCut <= 0) break;
    const cut = Math.min(remainingCut, t.effectiveFlow);
    suggestions.push({ id: t.id, name: t.name, cutLpm: cut,
                       afterLpm: t.effectiveFlow - cut });
    remainingCut -= cut;
  }

  return {
    teams: active,
    totalDemand,
    nominalDemand,
    capacity,
    overCapacity,
    surplus,
    governing,
    pumpDischargePressure: governing ? Number(governing.pressureMpa) || 0 : 0,
    depletionMin,
    suggestions
  };
}

/* =====================================================================
 * 表示用ヘルパ
 * ===================================================================== */

export function fmt(value, digits = 2) {
  if (value == null || !Number.isFinite(value)) return "-";
  return value.toFixed(digits);
}

/** 分 -> 「○時間○分」 */
export function fmtMinutes(min) {
  if (min == null || !Number.isFinite(min)) return "-";
  if (min < 60) return `${min.toFixed(1)} 分`;
  const h = Math.floor(min / 60);
  const m = Math.round(min - h * 60);
  return `${h} 時間 ${m} 分`;
}
