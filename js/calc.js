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
/* =====================================================================
 * 放水量からの逆算
 * ---------------------------------------------------------------------
 * 順算  Q = Cq · D² · √P   を P について解くと
 *       P = ( Q / (Cq · D²) )²
 * 「この放水量を出すには先端圧力がいくら必要か」を求める。
 * ===================================================================== */

/**
 * 目標放水量に必要なノズル先端圧力 [MPa]
 * @param {number} flowLpm 目標放水量 [L/min]
 * @param {number} diameterMm ノズル口径 [mm]
 * @param {number} cq 流量係数
 */
export function requiredTipPressure(flowLpm, diameterMm, cq) {
  const d = Number(diameterMm);
  const q = Number(flowLpm);
  if (!(d > 0) || !(q > 0)) return 0;
  const denom = cq * d * d;
  return Math.pow(q / denom, 2);
}

/**
 * 目標放水量を所定の先端圧力で出すために必要なノズル口径 [mm]
 *   Q = Cq·D²·√P を D について解く： D = √( Q / (Cq·√P) )
 */
export function requiredDiameter(flowLpm, tipPressureMpa, cq) {
  const q = Number(flowLpm);
  const p = Number(tipPressureMpa);
  if (!(q > 0) || !(p > 0)) return 0;
  return Math.sqrt(q / (cq * Math.sqrt(p)));
}

/* =====================================================================
 * 抵抗係数による配管網の計算（二股分岐・集水）
 * ---------------------------------------------------------------------
 * 摩擦損失を ΔP[MPa] = a · Q[L/min]² と書いたときの係数 a を「抵抗」と呼ぶ。
 *   ΔP = K · (Q/1000)² · (L/100) · 0.00980665
 *   ⇒ a = K · (L/100) · 0.00980665 / 1e6
 * 抵抗で表すと、直列は単純な和、並列（集水）は合成則で扱えるため、
 * 分岐・集水を含む系統をひとつの枠組みで計算できる。
 * ===================================================================== */

/** 区間列の抵抗係数 a（ΔP[MPa] = a · Q[L/min]²） */
export function segmentsResistance(segments, settings) {
  let a = 0;
  for (const s of segments || []) {
    const k = settings.frictionK[s.diameter];
    if (k == null) continue;
    const lengthM = s.count * settings.hoseLength;
    a += k * (lengthM / 100) * M_TO_MPA / 1e6;
  }
  return a;
}

/**
 * 並列（集水／複数線送水）の合成抵抗。
 *
 * 各経路で圧力降下が等しいことから Q_i = √(ΔP / a_i)。
 * 総流量 Q = Σ Q_i = √ΔP · Σ(1/√a_i) なので、
 *   ΔP = a_eq · Q²　ただし　a_eq = 1 / ( Σ 1/√a_i )²
 *
 * 同じ経路を2本並べると a_eq = a/4 となり、
 * 摩擦損失が 1/4 に下がる（実務でよく言われる効果と一致する）。
 *
 * @returns {{resistance:number, share:number[]}} 合成抵抗と各経路の流量比
 */
export function parallelResistance(pathResistances) {
  const valid = pathResistances.filter((a) => a > 0);
  if (!valid.length) return { resistance: 0, share: pathResistances.map(() => 0) };

  const invSqrt = pathResistances.map((a) => (a > 0 ? 1 / Math.sqrt(a) : 0));
  const sum = invSqrt.reduce((s, v) => s + v, 0);
  if (!(sum > 0)) return { resistance: 0, share: pathResistances.map(() => 0) };

  return {
    resistance: 1 / (sum * sum),
    share: invSqrt.map((v) => v / sum)     // 各経路が受け持つ流量の割合
  };
}

/**
 * 二股分岐（ホースを分けて複数のノズルへ送る）の計算。
 *
 * 分岐点の圧力は各枝で共通になる。したがって
 *   1) 各枝が要求する分岐点圧力を求め、その最大値を分岐点圧力とする
 *   2) その共通圧力のもとで各枝に実際に流れる量を解き直す
 * という2段階で求める。
 *
 * スムースボアの枝は、分岐点圧力 Pw に対して
 *   Pw = 先端圧力 + 摩擦損失 = b·Q² + a·Q²
 *   ⇒ Q = √( Pw / (a + b) )　　b = 1/(Cq·D²)²
 * と解析的に解ける。定流量ノズルの枝は流量が固定なので、
 * 余った圧力は絞り分（過剰圧）として扱う。
 *
 * @param {Array} branches 枝ごとの計算済み情報
 * @returns {{wyePressure:number, branches:Array, totalFlow:number}}
 */
export function solveWye(branches) {
  // 1) 各枝が必要とする分岐点圧力（公称流量での要求値）
  const required = branches.map((b) => b.tipPressure + b.friction + b.elevationPressure);
  const wyePressure = required.length ? Math.max(...required) : 0;

  // 2) 共通圧力のもとで実際の流量を解き直す
  const solved = branches.map((b, i) => {
    const avail = wyePressure - b.elevationPressure;

    if (b.fixedFlow) {
      // 定流量ノズル・手動指定：流量は変わらず、余剰は絞りで捨てる
      const actualTip = avail - b.resistance * b.flowLpm * b.flowLpm;
      return {
        ...b,
        actualFlowLpm: b.flowLpm,
        actualTipPressure: actualTip,
        excessPressure: Math.max(0, actualTip - b.tipPressure),
        starved: actualTip < b.tipPressure - 1e-9,
        requiredWyePressure: required[i]
      };
    }

    // スムースボア：分岐点圧力に応じて流量が決まる
    const denom = b.resistance + b.orifice;
    const q = (avail > 0 && denom > 0) ? Math.sqrt(avail / denom) : 0;
    const actualTip = b.orifice * q * q;
    return {
      ...b,
      actualFlowLpm: q,
      actualTipPressure: actualTip,
      excessPressure: Math.max(0, actualTip - b.tipPressure),
      starved: false,
      requiredWyePressure: required[i]
    };
  });

  return {
    wyePressure,
    branches: solved,
    totalFlow: solved.reduce((s, b) => s + b.actualFlowLpm, 0)
  };
}

/**
 * ノズル条件（先端圧力と放水量）を決める。
 * 単線・二股分岐の枝の双方から使う共通処理。
 *
 *   auto   : 口径と先端圧力から放水量を算出（スムースボア想定）
 *   steps  : ガンタイプの流量調整で選んだ段階の値（定流量ノズル）
 *   manual : 放水量を直接入力（先端圧力は種別の既定値のまま）
 *   target : 目標放水量から必要な先端圧力を逆算する
 */
/**
 * 送水側（ポンプから分岐点／ノズルまで）の摩擦損失。
 *   single   : 従来どおり区間を直列合算
 *   parallel : 集水（複数線で送り、集水金具で合流）。並列合成抵抗で求める
 */
export function supplyFriction(line, flowLpm, settings) {
  if (line.supplyMode !== "parallel" ||
      !Array.isArray(line.parallelPaths) || line.parallelPaths.length < 2) {
    return { ...segmentsFrictionLoss(line.segments, flowLpm, settings), parallel: null };
  }

  const resistances = line.parallelPaths.map((p) => segmentsResistance(p.segments, settings));
  const { resistance, share } = parallelResistance(resistances);
  const total = resistance * flowLpm * flowLpm;

  // 単線で送った場合との比較（集水の効果を示すため）
  const singleResistance = resistances[0] || 0;
  const singleTotal = singleResistance * flowLpm * flowLpm;

  const paths = line.parallelPaths.map((p, i) => {
    const pathFlow = flowLpm * (share[i] || 0);
    return {
      index: i,
      segments: p.segments,
      resistance: resistances[i],
      flowLpm: pathFlow,
      pressure: resistances[i] * pathFlow * pathFlow,
      lengthM: (p.segments || []).reduce((s, g) => s + g.count * settings.hoseLength, 0)
    };
  });

  const fittingLoss = Number(settings.fittingLoss?.siamese) || 0;

  // 内訳表は単線と同じ形（breakdown）で返す。
  // 集水では「区間」の代わりに「送水線ごと」の1行にまとめる。
  const breakdown = paths.map((p) => {
    const first = (p.segments || [])[0] || {};
    return {
      diameter: first.diameter ?? null,
      count: (p.segments || []).reduce((s, g) => s + g.count, 0),
      lengthM: p.lengthM,
      k: first.diameter != null ? settings.frictionK[first.diameter] ?? null : null,
      head: pressureToHead(p.pressure),
      pressure: p.pressure
    };
  });

  return {
    total: total + fittingLoss,
    breakdown,
    parallel: {
      paths,
      resistance,
      frictionOnly: total,
      fittingLoss,
      singleTotal,
      /** 単線で送った場合と比べた低減率（0.25 なら 1/4 に下がる） */
      ratio: singleTotal > 0 ? total / singleTotal : 1
    }
  };
}

export function resolveNozzle(spec, settings) {
  const type = settings.nozzleTypes[spec.nozzleType] || settings.nozzleTypes.straight;
  const hasOverride = spec.tipPressureOverride != null && spec.tipPressureOverride !== "";
  const baseTip = hasOverride ? Number(spec.tipPressureOverride) : type.tipPressure;

  const autoFlow = nozzleFlow(spec.nozzleDiameter, baseTip, settings.flowCoeff);

  let tipPressure = baseTip;
  let flowLpm;
  let backCalculated = false;

  if (spec.flowMode === "target" && Number(spec.flowTargetLpm) > 0) {
    // 放水量からの逆算：目標流量を出すのに必要な先端圧力を求める
    flowLpm = Number(spec.flowTargetLpm);
    tipPressure = requiredTipPressure(flowLpm, spec.nozzleDiameter, settings.flowCoeff);
    backCalculated = true;
  } else if (spec.flowMode === "steps") {
    flowLpm = Number(spec.flowStepLpm) || 0;
  } else if (spec.flowMode === "manual" && spec.flowManual > 0) {
    flowLpm = Number(spec.flowManual);
  } else {
    flowLpm = autoFlow;
  }

  return {
    type,
    tipPressure,
    flowLpm,
    autoFlow,
    backCalculated,
    shutoff: !(flowLpm > 0),
    /** 逆算時に必要な口径の目安（既定の先端圧力で出す場合） */
    suggestedDiameter: backCalculated
      ? requiredDiameter(flowLpm, type.tipPressure, settings.flowCoeff)
      : 0
  };
}

export function calcLine(line, settings) {
  // 二股分岐は別系統で計算する
  if (line.branchMode === "wye" && Array.isArray(line.branches) && line.branches.length) {
    return calcWyeLine(line, settings);
  }

  const resolved = resolveNozzle(line, settings);
  const { type, tipPressure, flowLpm, autoFlow, shutoff, backCalculated } = resolved;

  // --- 摩擦損失（単線なら区間合算、集水なら並列合成） ---
  const friction = supplyFriction(line, flowLpm, settings);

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
    backCalculated,
    suggestedDiameter: resolved.suggestedDiameter,
    shutoff,
    branchMode: "single",
    supplyMode: line.supplyMode === "parallel" ? "parallel" : "single",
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
/**
 * 二股分岐を用いた放水線の計算。
 *
 *   ポンプ ──[幹線]── 分岐金具 ┬─[枝1]─ ノズル1
 *                              └─[枝2]─ ノズル2
 *
 * 分岐点の圧力は各枝に共通なので、最も高い圧力を要求する枝に合わせる。
 * 他の枝はその圧力で流量が増える（スムースボア）か、
 * 絞りで余剰圧を捨てる（定流量ノズル）ことになる。
 */
export function calcWyeLine(line, settings) {
  // --- 各枝のノズル条件と抵抗 ---
  const prepared = line.branches.map((br) => {
    const r = resolveNozzle(br, settings);
    const resistance = segmentsResistance(br.segments, settings);
    const elevationM = Number(br.elevation) || 0;
    // 定流量ノズル・手動指定・逆算指定は流量が固定
    const fixedFlow = br.flowMode === "steps" || br.flowMode === "manual" || br.flowMode === "target";
    return {
      id: br.id,
      name: br.name,
      nozzleType: br.nozzleType,
      nozzleTypeLabel: r.type.label,
      nozzleDiameter: br.nozzleDiameter,
      type: r.type,
      tipPressure: r.tipPressure,
      flowLpm: r.flowLpm,
      flowMode: br.flowMode,
      backCalculated: r.backCalculated,
      resistance,
      friction: resistance * r.flowLpm * r.flowLpm,
      elevationM,
      elevationPressure: headToPressure(elevationM),
      fixedFlow,
      // スムースボアの開口抵抗 b（P = b·Q²）
      orifice: br.nozzleDiameter > 0
        ? 1 / Math.pow(settings.flowCoeff * br.nozzleDiameter * br.nozzleDiameter, 2)
        : 0,
      segments: br.segments,
      totalHoseLength: (br.segments || []).reduce((s, g) => s + g.count * settings.hoseLength, 0)
    };
  });

  const solved = solveWye(prepared);

  // --- 各枝の反動力は「実際に流れた条件」で評価する ---
  const branches = solved.branches.map((b) => {
    const reaction = calcReaction(b.type, b.nozzleDiameter, b.actualFlowLpm, b.actualTipPressure);
    return {
      ...b,
      reaction,
      crew: requiredCrew(reaction.newton, settings.crewThresholds),
      actualFriction: b.resistance * b.actualFlowLpm * b.actualFlowLpm
    };
  });

  const totalFlow = solved.totalFlow;

  // --- 幹線（ポンプ〜分岐金具）。集水にも対応する ---
  const friction = supplyFriction(line, totalFlow, settings);
  const wyeLoss = Number(settings.fittingLoss?.wye) || 0;

  const elevationM = Number(line.elevation) || 0;
  const elevationPressure = headToPressure(elevationM);

  const pumpPressure = solved.wyePressure + friction.total + wyeLoss + elevationPressure;

  // 主表示は最も反動力の大きい枝（現場の負担が大きい側）
  const governingBranch = branches.reduce(
    (a, b) => (b.reaction.newton > a.reaction.newton ? b : a), branches[0]);

  const foam = line.foam && line.foam.enabled
    ? calcFoam(line.foam, totalFlow, pumpPressure, settings)
    : null;

  return {
    id: line.id,
    name: line.name,
    branchMode: "wye",
    supplyMode: line.supplyMode === "parallel" ? "parallel" : "single",
    branches,
    wyePressure: solved.wyePressure,
    wyeLoss,
    // 単線表示と互換を保つためのフィールド
    nozzleTypeLabel: `二股分岐（${branches.length}線）`,
    nozzleDiameter: governingBranch.nozzleDiameter,
    tipPressure: governingBranch.actualTipPressure,
    tipPressureIsOverride: false,
    flowLpm: totalFlow,
    flowMode: "wye",
    flowIsManual: false,
    autoFlow: totalFlow,
    backCalculated: branches.some((b) => b.backCalculated),
    suggestedDiameter: 0,
    shutoff: !(totalFlow > 0),
    friction,
    elevationM,
    elevationPressure,
    pumpPressure,
    totalHoseLength: (line.segments || []).reduce(
      (s, g) => s + g.count * settings.hoseLength, 0),
    reaction: governingBranch.reaction,
    crew: governingBranch.crew,
    governingBranchId: governingBranch.id,
    /** 供給不足の枝があるか（定流量ノズルで先端圧力が定格に届かない） */
    starvedBranches: branches.filter((b) => b.starved).map((b) => b.name),
    foam,
    effectivePumpPressure: foam ? foam.pumpPressureWithFoam : pumpPressure
  };
}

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
/**
 * 水利側・中継側の送水管の摩擦損失。
 *
 * 集水（同じ口径・長さの線を n 本並べて集水金具で合流）は、
 * 摩擦損失を下げて流量を確保するための水利側の手法。
 * 同一経路 n 本なら合成抵抗は 1/n² になる。
 *
 * @returns {{friction:object, resistance:number, lineCount:number, parallel:object|null}}
 */
export function relayFriction(src, flowLpm, settings) {
  const perLine = [{ diameter: src.relayDiameter, count: Number(src.relayCount) || 0 }];
  const aSingle = segmentsResistance(perLine, settings);
  const lineCount = src.supplyMode === "parallel"
    ? Math.max(2, Math.min(6, Number(src.parallelLines) || 2))
    : 1;

  if (lineCount < 2) {
    return {
      friction: { ...segmentsFrictionLoss(perLine, flowLpm, settings), parallel: null },
      resistance: aSingle,
      lineCount: 1,
      parallel: null
    };
  }

  const { resistance, share } = parallelResistance(Array(lineCount).fill(aSingle));
  const hoseLoss = resistance * flowLpm * flowLpm;
  const fittingLoss = Number(settings.fittingLoss?.siamese) || 0;
  const singleTotal = aSingle * flowLpm * flowLpm;

  const lengthM = perLine[0].count * settings.hoseLength;
  const breakdown = share.map((s, i) => {
    const q = flowLpm * s;
    return {
      diameter: src.relayDiameter,
      count: perLine[0].count,
      lengthM,
      k: settings.frictionK[src.relayDiameter] ?? null,
      head: pressureToHead(aSingle * q * q),
      pressure: aSingle * q * q,
      lineIndex: i,
      lineFlowLpm: q
    };
  });

  return {
    friction: { total: hoseLoss + fittingLoss, breakdown, parallel: true },
    resistance,
    lineCount,
    parallel: {
      lineCount,
      perLineFlowLpm: flowLpm / lineCount,
      hoseLoss,
      fittingLoss,
      singleTotal,
      ratio: singleTotal > 0 ? hoseLoss / singleTotal : 1,
      lengthM
    }
  };
}

export function calcWaterSource(src, settings) {
  const flowLpm = Number(src.flowLpm) || 0;
  const relay = relayFriction(src, flowLpm, settings);
  const friction = relay.friction;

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

  /* (4) 確保できる最大流量
   *
   * 集水の目的は「摩擦損失を下げて流量を確保すること」なので、
   * 同じ元圧・同じ必要残圧のもとで何 L/min まで送れるかを求める。
   *
   *   元圧 − 残圧 − 高低差 − 金具損失 = 摩擦損失 = a・Q²
   *   ⇒ Q_max = √( 使える圧力 / a )
   *
   * 1線の場合と並べた場合を両方求め、集水の効果を流量で示す。
   */
  const fittingLoss = relay.parallel ? relay.parallel.fittingLoss : 0;
  const usable = isHydrant
    ? hydrantPressure - inlet - elevationPressure - fittingLoss
    : null;

  const aSingle = segmentsResistance(
    [{ diameter: src.relayDiameter, count: Number(src.relayCount) || 0 }], settings);

  const maxFlow = (usable != null && usable > 0 && relay.resistance > 0)
    ? Math.sqrt(usable / relay.resistance) : null;
  const maxFlowSingle = (isHydrant && aSingle > 0)
    ? (() => {
        const u = hydrantPressure - inlet - elevationPressure;
        return u > 0 ? Math.sqrt(u / aSingle) : 0;
      })() : null;

  return {
    sourceType: src.sourceType,
    sourceLabel: typeDef.label || src.sourceType,
    flowLpm,
    friction,
    relayResistance: relay.resistance,
    lineCount: relay.lineCount,
    parallel: relay.parallel,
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
    sustainableMin,
    maxFlow,
    maxFlowSingle,
    /** 設定流量が確保できる上限を超えていないか */
    flowExceedsCapacity: maxFlow != null && flowLpm > maxFlow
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
