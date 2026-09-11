/* =====================================================================
 * tests/run.mjs — 計算ロジックの検算
 *   実行: node tests/run.mjs
 *   ブラウザを立ち上げずに calc.js の数値が妥当か確認するための最小テスト。
 * ===================================================================== */

import * as calc from "../js/calc.js";
import {
  COEFF_PRESETS, DEFAULT_NOZZLE_TYPES, DEFAULT_CREW_THRESHOLDS,
  DEFAULT_FLOW_COEFF, DEFAULT_HOSE_LENGTH, DEFAULT_PROPORTIONERS, DEFAULT_REACTION_FLOW_COEFF,
  WATER_SOURCE_TYPES, M_TO_MPA, DEFAULT_FITTING_LOSS
} from "../js/config.js";
import * as std from "../js/standards.js";

let pass = 0, fail = 0;

function near(actual, expected, tol, label) {
  const ok = Math.abs(actual - expected) <= tol;
  if (ok) { pass++; console.log(`  ok   ${label}  (${actual.toFixed(4)})`); }
  else { fail++; console.log(`  FAIL ${label}  期待 ${expected} ± ${tol}、実際 ${actual}`); }
}

function is(actual, expected, label) {
  const ok = actual === expected;
  if (ok) { pass++; console.log(`  ok   ${label}`); }
  else { fail++; console.log(`  FAIL ${label}  期待 ${expected}、実際 ${actual}`); }
}

const settings = {
  coeffSet: "calibrated",
  frictionK: { ...COEFF_PRESETS.calibrated.K },
  nozzleTypes: structuredClone(DEFAULT_NOZZLE_TYPES),
  crewThresholds: structuredClone(DEFAULT_CREW_THRESHOLDS),
  flowCoeff: DEFAULT_FLOW_COEFF,
  hoseLength: DEFAULT_HOSE_LENGTH,
  proportioners: structuredClone(DEFAULT_PROPORTIONERS),
  waterSourceTypes: structuredClone(WATER_SOURCE_TYPES),
  fittingLoss: structuredClone(DEFAULT_FITTING_LOSS)
};

console.log("\n■ 単位換算");
near(calc.headToPressure(10), 0.0980665, 1e-6, "水頭10m = 0.0981MPa");
near(calc.pressureToHead(1), 101.972, 0.01, "1MPa = 101.97m");

console.log("\n■ ノズル放水量  Q = 2.00 · D² · √P");
// 消防教育の定番: 21mm・0.3MPa で毎分約480L
near(calc.nozzleFlow(21, 0.30, 2.00), 483, 5, "21mm・0.30MPa → 約480 L/min");
// ヨネ クアドラフォグ 17mm の公表値 470 L/min (0.7MPa)
near(calc.nozzleFlow(17, 0.70, 2.00), 470, 20, "17mm・0.70MPa → 約470 L/min");

console.log("\n■ 反動力  F = 1.5708 · D² · P");
{
  const r = calc.reactionForce(21, 0.30, 1.5708);
  near(r.newton, 207.8, 1, "21mm・0.30MPa → 約208 N");
  near(r.kgf, 21.2, 0.2, "同上 → 約21 kgf");
}

console.log("\n■ 摩擦損失  65mm ホースのアンカー値との整合");
{
  // 実務簡易式 dP = 0.0713 × 本数(20m) × Q² と一致するか
  // Q = 1 m3/min、20m 1本
  const { pressure } = calc.frictionLoss(settings.frictionK[65], 1000, 20);
  near(pressure, 0.0713, 0.0005, "65mm・20m・1m³/min → 0.0713 MPa");
}
{
  // 50mm の 0.207 MPa/20m と一致するか
  const { pressure } = calc.frictionLoss(settings.frictionK[50], 1000, 20);
  near(pressure, 0.207, 0.002, "50mm・20m・1m³/min → 0.207 MPa");
}
{
  // 実用ケース: 65mm × 5本(100m)、480 L/min
  const { pressure } = calc.frictionLoss(settings.frictionK[65], 480, 100);
  near(pressure, 0.0821, 0.002, "65mm・100m・480L/min → 約0.082 MPa");
}

console.log("\n■ 機能要件A：放水線の総合計算");
{
  const line = {
    id: "t1", name: "第1線",
    nozzleType: "straight", nozzleDiameter: 21,
    tipPressureOverride: "", flowMode: "auto", flowManual: "",
    segments: [{ diameter: 65, count: 5 }],
    elevation: 10,
    foam: { enabled: false }
  };
  const r = calc.calcLine(line, settings);
  near(r.tipPressure, 0.30, 1e-9, "先端圧力 = 種別既定 0.30MPa");
  near(r.flowLpm, 483, 5, "放水量 約483 L/min");
  near(r.elevationPressure, 0.0981, 1e-3, "高低差10m → 0.098MPa");
  // 0.30 + 摩擦 + 0.098
  near(r.pumpPressure, 0.30 + r.friction.total + 0.0981, 1e-3, "送水圧力 = 先端+摩擦+高低差");
  is(r.crew.crew, 2, "反動力 208N → 目安2名（200N超）");
}

console.log("\n■ 複数線：最大圧力の系統が基準になる");
{
  const mk = (id, count) => ({
    id, name: id, nozzleType: "straight", nozzleDiameter: 21,
    tipPressureOverride: "", flowMode: "auto", flowManual: "",
    segments: [{ diameter: 65, count }], elevation: 0, foam: { enabled: false }
  });
  const r = calc.calcDischarge([mk("A", 2), mk("B", 10)], settings);
  is(r.governing.id, "B", "本数の多いB線が基準系統");
  near(r.totalFlow, 966, 12, "総放水量 = 2線合計");
}

console.log("\n■ ガンタイプの流量調整（定流量ノズル）");
{
  // 流量ベースの反動力式  F = 0.7454 * Q * sqrt(P)
  const r = calc.reactionForceFromFlow(550, 0.5, 0.7454);
  near(r.newton, 289.9, 1, "550L/min・0.5MPa → 約290 N");
  near(r.kgf, 29.6, 0.2, "同上 → 約29.6 kgf");
}
{
  // 口径ベースと流量ベースの相互検算（Cd=0.95 を掛けると一致するはず）
  const q = calc.nozzleFlow(21, 0.30, 2.00);
  const byFlow = calc.reactionForceFromFlow(q, 0.30, 0.7454).newton;
  const byBore = calc.reactionForce(21, 0.30, 1.5708).newton;
  near(byFlow, byBore * 0.95, 0.5, "流量ベース = 口径ベース × Cd(0.95)");
}
{
  // 段階を変えると 流量・摩擦損失・送水圧力・反動力・人員 が連動する
  const mk = (step) => ({
    id: "g", name: "ガン線", nozzleType: "variable", nozzleDiameter: 21,
    tipPressureOverride: 0.5, flowMode: "steps", flowStepLpm: step, flowManual: "",
    segments: [{ diameter: 65, count: 5 }], elevation: 0, foam: { enabled: false }
  });
  const lo = calc.calcLine(mk(200), settings);
  const hi = calc.calcLine(mk(550), settings);

  near(lo.flowLpm, 200, 1e-9, "段階200を選ぶと放水量は200 L/min");
  is(lo.reaction.mode, "flow", "ガンタイプは流量ベースの式が選ばれる");
  near(lo.reaction.newton, 105.4, 1, "200L/min・0.5MPa → 約105 N");
  is(lo.crew.crew, 1, "105N は1名で保持可能");
  near(hi.reaction.newton, 289.9, 1, "550L/min・0.5MPa → 約290 N");
  is(hi.crew.crew, 2, "290N は2名推奨");

  // 摩擦損失は流量の2乗で効くので (550/200)^2 = 7.5625 倍
  near(hi.friction.total / lo.friction.total, 7.5625, 0.01, "摩擦損失は流量の2乗に比例");
  is(hi.effectivePumpPressure > lo.effectivePumpPressure, true, "段階を上げると送水圧力も上がる");

  // 口径を変えても流量ベースなら反動力は変わらない
  const other = calc.calcLine({ ...mk(550), nozzleDiameter: 13 }, settings);
  near(other.reaction.newton, hi.reaction.newton, 1e-9, "流量ベースでは口径を変えても反動力は不変");
}
{
  // 停止段（0 L/min）＝締切
  const line = {
    id: "s", name: "停止", nozzleType: "variable", nozzleDiameter: 21,
    tipPressureOverride: 0.5, flowMode: "steps", flowStepLpm: 0, flowManual: "",
    segments: [{ diameter: 65, count: 5 }], elevation: 0, foam: { enabled: false }
  };
  const r = calc.calcLine(line, settings);
  is(r.shutoff, true, "流量0は締切として判定される");
  near(r.friction.total, 0, 1e-9, "締切では摩擦損失が0");
  near(r.reaction.newton, 0, 1e-9, "締切では反動力が0");
}
{
  // ストレートは従来どおり口径ベースのまま
  const line = {
    id: "b", name: "管そう", nozzleType: "straight", nozzleDiameter: 21,
    tipPressureOverride: "", flowMode: "auto", flowManual: "",
    segments: [{ diameter: 65, count: 5 }], elevation: 0, foam: { enabled: false }
  };
  const r = calc.calcLine(line, settings);
  is(r.reaction.mode, "bore", "ストレートは口径ベースを維持");
  near(r.reaction.newton, 207.8, 1, "21mm・0.3MPa → 208 N（従来値のまま）");
}

console.log("\n■ 放水量からの逆算");
{
  // 逆算が順算の逆になっているか（往復で元に戻る）
  const q = calc.nozzleFlow(21, 0.30, 2.00);
  near(calc.requiredTipPressure(q, 21, 2.00), 0.30, 1e-9, "逆算→順算で元の圧力に戻る");
  near(calc.requiredTipPressure(483, 21, 2.00), 0.2999, 0.002, "21mmで483L/min には約0.30MPa");
  near(calc.requiredTipPressure(966, 21, 2.00), 1.1996, 0.01, "流量2倍には圧力4倍が必要");

  // 必要口径の逆算
  near(calc.requiredDiameter(483, 0.30, 2.00), 21, 0.1, "483L/minを0.30MPaで出すなら21mm");
  near(calc.requiredDiameter(966, 0.30, 2.00), 29.7, 0.2, "流量2倍なら口径は√2倍");

  // 異常値
  near(calc.requiredTipPressure(0, 21, 2.00), 0, 1e-9, "流量0なら0");
  near(calc.requiredDiameter(500, 0, 2.00), 0, 1e-9, "圧力0なら0");
}
{
  // 逆算モードの放水線：目標流量から先端圧力が決まり、送水圧力に反映される
  const line = {
    id: "t", name: "逆算線", nozzleType: "straight", nozzleDiameter: 21,
    tipPressureOverride: "", flowMode: "target", flowTargetLpm: 600, flowManual: "",
    segments: [{ diameter: 65, count: 5 }], elevation: 0, foam: { enabled: false }
  };
  const r = calc.calcLine(line, settings);
  near(r.flowLpm, 600, 1e-9, "放水量は目標どおり600 L/min");
  near(r.tipPressure, calc.requiredTipPressure(600, 21, 2.00), 1e-9, "先端圧力が逆算される");
  near(r.tipPressure, 0.4628, 0.002, "600L/min には約0.46MPa が必要");
  is(r.backCalculated, true, "逆算フラグが立つ");
  near(r.pumpPressure, r.tipPressure + r.friction.total, 1e-9, "送水圧力に逆算値が反映される");
}

console.log("\n■ 集水（並列送水）");
{
  // 同一経路を n 本並べると摩擦損失は 1/n²
  const seg = [{ diameter: 65, count: 5 }];
  const a = calc.segmentsResistance(seg, settings);
  near(a * 480 * 480, calc.frictionLoss(settings.frictionK[65], 480, 100).pressure, 1e-9,
       "抵抗係数からの損失が従来式と一致");

  near(calc.parallelResistance([a, a]).resistance, a / 4, 1e-12, "同一経路2本で抵抗は1/4");
  near(calc.parallelResistance([a, a, a]).resistance, a / 9, 1e-12, "同一経路3本で抵抗は1/9");

  const two = calc.parallelResistance([a, a]);
  near(two.share[0], 0.5, 1e-12, "同一経路なら流量は均等に分かれる");

  // 経路が違うと、抵抗の小さいほうに多く流れる
  const b = calc.segmentsResistance([{ diameter: 65, count: 10 }], settings); // 2倍の長さ
  const mixed = calc.parallelResistance([a, b]);
  is(mixed.share[0] > mixed.share[1], true, "短い経路のほうが多く流れる");
  near(mixed.share[0] / mixed.share[1], Math.sqrt(2), 0.001, "流量比は抵抗比の平方根の逆数");
  near(a * Math.pow(1000 * mixed.share[0], 2), b * Math.pow(1000 * mixed.share[1], 2), 1e-9,
       "各経路の圧力降下が等しい");
}
{
  // 集水した放水線：摩擦損失が単線の1/4に下がる
  const base = {
    id: "p", name: "集水線", nozzleType: "straight", nozzleDiameter: 21,
    tipPressureOverride: "", flowMode: "manual", flowManual: 500, flowTargetLpm: "",
    segments: [{ diameter: 65, count: 5 }], elevation: 0, foam: { enabled: false }
  };
  const single = calc.calcLine({ ...base, supplyMode: "single" }, settings);
  const dual = calc.calcLine({
    ...base, supplyMode: "parallel",
    parallelPaths: [
      { segments: [{ diameter: 65, count: 5 }] },
      { segments: [{ diameter: 65, count: 5 }] }
    ]
  }, settings);

  const fitting = settings.fittingLoss.siamese;
  near(dual.friction.total - fitting, single.friction.total / 4, 1e-9,
       "集水2線で摩擦損失が1/4になる（金具損失を除く）");
  is(dual.friction.parallel.paths.length, 2, "経路が2本として記録される");
  near(dual.friction.parallel.paths[0].flowLpm, 250, 1e-9, "各線が250 L/minずつ受け持つ");
  is(dual.effectivePumpPressure < single.effectivePumpPressure, true, "送水圧力が下がる");

  // 表示側との契約：単線・集水・分岐のいずれでも breakdown 配列を返すこと
  // （集水で breakdown を返し忘れ、結果表示が描画されない不具合があったため）
  for (const [label, res] of [["単線", single], ["集水", dual]]) {
    is(Array.isArray(res.friction.breakdown), true, `${label}：friction.breakdown が配列`);
    is(res.friction.breakdown.every((b) => "pressure" in b && "lengthM" in b), true,
       `${label}：breakdown の各行に必要な項目がある`);
  }
}

console.log("\n■ 二股分岐");
{
  const mkBranch = (id, name, d, count) => ({
    id, name, nozzleType: "straight", nozzleDiameter: d,
    tipPressureOverride: "", flowMode: "auto", flowManual: "", flowTargetLpm: "",
    segments: [{ diameter: 50, count }], elevation: 0
  });
  const line = {
    id: "w", name: "分岐線", branchMode: "wye", supplyMode: "single",
    segments: [{ diameter: 65, count: 5 }], elevation: 0, foam: { enabled: false },
    branches: [mkBranch("b1", "枝1", 19, 2), mkBranch("b2", "枝2", 19, 6)]
  };
  const r = calc.calcLine(line, settings);

  is(r.branchMode, "wye", "二股分岐として計算される");
  is(r.branches.length, 2, "枝が2本");

  // 分岐点圧力は「より多くの圧力を要する枝」に一致する
  const reqs = r.branches.map((b) => b.requiredWyePressure);
  near(r.wyePressure, Math.max(...reqs), 1e-9, "分岐点圧力は最大要求値に一致");
  is(reqs[1] > reqs[0], true, "ホースの長い枝2のほうが高い圧力を要求する");

  // 共通圧力なので、抵抗の小さい枝1のほうが多く流れる
  is(r.branches[0].actualFlowLpm > r.branches[1].actualFlowLpm, true,
     "短い枝のほうが多く放水する");
  near(r.flowLpm, r.branches[0].actualFlowLpm + r.branches[1].actualFlowLpm, 1e-9,
       "総放水量は各枝の合計");

  // 各枝で「先端圧力＋枝の摩擦損失＝分岐点圧力」が成立する
  for (const b of r.branches) {
    near(b.actualTipPressure + b.actualFriction, r.wyePressure, 1e-9,
         `${b.name}：先端圧力＋摩擦＝分岐点圧力`);
  }

  // 送水圧力 = 分岐点圧力 + 幹線損失 + 金具損失
  near(r.pumpPressure, r.wyePressure + r.friction.total + r.wyeLoss, 1e-9,
       "送水圧力＝分岐点圧力＋幹線損失＋分岐金具損失");

  // 幹線の摩擦は合計流量で計算されている
  near(r.friction.total,
       calc.frictionLoss(settings.frictionK[65], r.flowLpm, 100).pressure, 1e-9,
       "幹線の損失は総流量で計算される");
}
{
  // 定流量ノズルの枝は流量が変わらず、余剰圧は絞りで捨てる
  const line = {
    id: "w2", name: "分岐線", branchMode: "wye", supplyMode: "single",
    segments: [{ diameter: 65, count: 2 }], elevation: 0, foam: { enabled: false },
    branches: [
      { id: "b1", name: "定流量", nozzleType: "variable", nozzleDiameter: 21,
        tipPressureOverride: 0.5, flowMode: "steps", flowStepLpm: 200, flowManual: "",
        segments: [{ diameter: 50, count: 2 }], elevation: 0 },
      { id: "b2", name: "長い枝", nozzleType: "straight", nozzleDiameter: 21,
        tipPressureOverride: "", flowMode: "auto", flowManual: "",
        segments: [{ diameter: 50, count: 10 }], elevation: 0 }
    ]
  };
  const r = calc.calcLine(line, settings);
  near(r.branches[0].actualFlowLpm, 200, 1e-9, "定流量の枝は流量が変わらない");
  is(r.branches[0].excessPressure > 0, true, "余剰圧が生じる（絞りで捨てる）");
}
{
  // 高低差のある枝：分岐点圧力から高低差分が差し引かれる
  const mk = (elev) => ({
    id: "w3", name: "分岐線", branchMode: "wye", supplyMode: "single",
    segments: [{ diameter: 65, count: 2 }], elevation: 0, foam: { enabled: false },
    branches: [
      { id: "b1", name: "平地", nozzleType: "straight", nozzleDiameter: 19,
        tipPressureOverride: "", flowMode: "auto", flowManual: "",
        segments: [{ diameter: 50, count: 2 }], elevation: 0 },
      { id: "b2", name: "上階", nozzleType: "straight", nozzleDiameter: 19,
        tipPressureOverride: "", flowMode: "auto", flowManual: "",
        segments: [{ diameter: 50, count: 2 }], elevation: elev }
    ]
  });
  const flat = calc.calcLine(mk(0), settings);
  const up = calc.calcLine(mk(20), settings);
  is(up.wyePressure > flat.wyePressure, true, "上階へ送る枝があると分岐点圧力が上がる");
  is(up.branches[0].actualFlowLpm > up.branches[1].actualFlowLpm, true,
     "高い位置の枝のほうが放水量は少なくなる");
}

console.log("\n■ 法令・公的基準との照合");
{
  // 連結送水管の設計送水圧力（規則第31条）の算定式と、本アプリの式が同型か
  //   規則: 設計送水圧力 = (摩擦損失水頭 + 落差 + ノズル先端水頭) × 0.0098
  //   本器: 送水圧力     = 先端圧力 + 摩擦損失 + 高低差補正
  const frictionHead = 20, elevHead = 30, nozzleHead = 61.2;  // 0.6MPa ≒ 61.2m
  const byRule = std.designSupplyPressure(frictionHead, elevHead, nozzleHead);
  const byApp = calc.headToPressure(frictionHead) + calc.headToPressure(elevHead)
              + calc.headToPressure(nozzleHead);
  near(byApp, byRule, 0.002, "本アプリの送水圧力式が規則第31条の算定式と一致する");
  near(calc.headToPressure(61.2), 0.60, 0.002, "0.6MPa はノズル先端水頭 61.2m に相当");
}
{
  // 法定性能の判定
  const a = std.checkFacility(0.20, 150, "hydrant1");
  is(a.pressureOk && a.flowOk, true, "屋内消火栓1号：0.20MPa・150L/min は基準を満たす");
  const b = std.checkFacility(0.15, 150, "hydrant1");
  is(b.pressureTooLow, true, "0.17MPa未満は不足と判定される");
  const c = std.checkFacility(0.8, 150, "hydrant1");
  is(c.pressureTooHigh, true, "0.7MPa超は過大と判定される");
  const d = std.checkFacility(0.3, 300, "outdoor");
  is(d.flowOk, false, "屋外消火栓：350L/min未満は不足");
  const e = std.checkFacility(0.6, 600, "renketsu");
  is(e.pressureOk && e.flowOk, true, "連結送水管：0.6MPa・600L/min で基準を満たす");
}
{
  // ホース使用圧力（東京消防庁報告で用いられた上限）
  const over = std.checkHosePressure(1.8, [{ diameter: 65, count: 5 }]);
  is(over.ok, false, "65mm で1.8MPa は使用圧力1.6MPaを超過");
  near(over.excess, 0.2, 1e-9, "超過分が算出される");
  const ok40 = std.checkHosePressure(1.9, [{ diameter: 40, count: 3 }]);
  is(ok40.ok, true, "40mm の使用圧力は2.0MPaなので1.9MPaは範囲内");
  // 混在時は低いほうが制約になる
  const mix = std.checkHosePressure(1.8, [{ diameter: 40, count: 2 }, { diameter: 65, count: 5 }]);
  is(mix.diameter, 65, "口径が混在する場合は使用圧力の低い65mmが制約になる");
}
{
  // ポンプ級別（規格省令）との照合
  const a2 = std.checkPumpClass(0.85, 2000, "A-2");
  is(a2.ok, true, "A-2級：0.85MPa・2.0m³/min は規格放水性能の範囲内");
  const over = std.checkPumpClass(1.6, 2000, "A-2");
  is(over.pressureOver, true, "A-2級：1.6MPa は高圧放水圧力1.4MPaを超える");
  const b2 = std.checkPumpClass(0.85, 1000, "B-2");
  is(b2.pressureOver, false, "B-2級：0.85MPa は高圧1.0MPa以内");
  is(std.PUMP_CLASSES["B-1"].ratedFlow, 1.5, "B-1級の規格放水量は1.5m³/min以上");
}
{
  // 東京消防庁の実測（65mm1本＋分岐金具＋40mm2線）を本アプリで再現できるか
  //   報告値: 各線3本延長で 流量491L/min（2線合計）・ノズル圧力0.68MPa
  //   ここでは「分岐点圧力が共通」「枝は40mm3本」という構成が
  //   本アプリの二股分岐で破綻なく計算できることを確認する。
  const t = std.TFD_WYE_EXTENSION;
  const mkBranch = (id) => ({
    id, name: id, nozzleType: "variable", nozzleDiameter: 21,
    tipPressureOverride: 0.7, flowMode: "steps",
    flowStepLpm: t.atMax.flowLpm / 2, flowManual: "", flowTargetLpm: "",
    segments: [{ diameter: t.branchDiameter, count: t.maxBranchHoses }], elevation: 0
  });
  const line = {
    id: "tfd", name: "TFD構成", branchMode: "wye", supplyMode: "single",
    segments: [{ diameter: t.trunk.diameter, count: t.trunk.count }],
    elevation: 0, foam: { enabled: false },
    branches: [mkBranch("b1"), mkBranch("b2")]
  };
  const r = calc.calcLine(line, settings);
  near(r.flowLpm, t.atMax.flowLpm, 1, "2線合計流量が報告値491L/minと一致する構成");
  is(r.wyePressure > 0.7, true, "分岐点圧力はノズル規定圧0.7MPaより高い");
  is(r.pumpPressure > r.wyePressure, true, "送水圧力は分岐点圧力より高い");

  // この構成でポンプ圧力が65mmの使用圧力を超えていないか
  const hose = std.checkHosePressure(r.pumpPressure, line.segments);
  is(hose.limit, t.pumpLimitMpa, "65mm の使用圧力上限1.6MPaが適用される");
}
{
  // 東京消防庁のガンタイプノズル段階（115/230/360/475 @0.7MPa）での反動力
  const g = std.TFD_GUN_NOZZLE;
  is(g.steps.length, 4, "ガンタイプノズルは4段階");
  const forces = g.steps.map((s) =>
    calc.reactionForceFromFlow(s.flowLpm, g.ratedPressureMpa, 0.7454).newton);
  is(forces.every((f, i) => i === 0 || f > forces[i - 1]), true,
     "段階が上がるほど反動力が大きくなる");
  // 最大段（475L/min・0.7MPa）の理論反動力
  near(forces[3], 0.7454 * 475 * Math.sqrt(0.7), 1e-9, "475L/min時の理論反動力");
  // 東京消防庁の知見：シャット／オープン時の瞬間変化はこれをさらに上回りうる
  is(std.TFD_NOZZLE_HOLD_FINDINGS.shutOpenTransientN > forces[3], true,
     "シャット/オープン時の瞬間値(400N)は静定時の理論反動力を上回る");
}

console.log("\n■ 機能要件D：泡混合");
{
  const line = {
    id: "f1", name: "泡線", nozzleType: "foam", nozzleDiameter: 21,
    tipPressureOverride: "", flowMode: "manual", flowManual: 400,
    segments: [{ diameter: 65, count: 5 }], elevation: 0,
    foam: { enabled: true, mixRate: 3, proportioner: "line_035",
            dPOverride: "", durationMin: 10, stockL: 200, agentLabel: "水成膜3%" }
  };
  const r = calc.calcLine(line, settings);
  near(r.foam.concentrateLpm, 12, 1e-9, "400L/min の3% = 12 L/min");
  near(r.foam.waterLpm, 388, 1e-9, "水は 388 L/min");
  near(r.foam.totalConcentrateL, 120, 1e-9, "10分で原液120L");
  near(r.foam.sustainableMin, 200 / 12, 1e-9, "保有200L → 約16.7分");
  near(r.effectivePumpPressure - r.pumpPressure, 0.35, 1e-9, "混合器差圧0.35MPaが加算される");
}

console.log("\n■ 機能要件B：水利側");
{
  const src = {
    sourceType: "hydrant", hydrantDiameter: 65, hydrantPressure: 0.5,
    volumeM3: 0, unlimited: false,
    distanceM: 100, relayDiameter: 65, relayCount: 5,
    flowLpm: 500, requiredInletPressure: 0.15, elevationM: 0
  };
  const r = calc.calcWaterSource(src, settings);
  near(r.friction.total, 0.0891, 0.002, "65mm・100m・500L/min → 約0.089MPa");
  near(r.reachablePressure, 0.5 - r.friction.total, 1e-9, "到達可能圧力 = 元圧 − 摩擦");
  is(r.shortfall, 0, "残圧0.15MPa は確保できている");
}
{
  const src = {
    sourceType: "cistern", volumeM3: 40, unlimited: false,
    distanceM: 100, relayDiameter: 65, relayCount: 5,
    flowLpm: 500, requiredInletPressure: 0.15, elevationM: 0
  };
  const r = calc.calcWaterSource(src, settings);
  near(r.sustainableMin, 80, 1e-9, "防火水槽40m³ ÷ 500L/min = 80分");
}

console.log("\n■ 水利側の集水（摩擦損失を下げて流量を確保する）");
{
  const base = {
    sourceType: "hydrant", hydrantDiameter: 150, hydrantPressure: 0.8,
    volumeM3: 0, unlimited: false,
    distanceM: 300, relayDiameter: 65, relayCount: 15,
    flowLpm: 500, requiredInletPressure: 0.15, elevationM: 0
  };
  const single = calc.calcWaterSource({ ...base, supplyMode: "single" }, settings);
  const dual   = calc.calcWaterSource({ ...base, supplyMode: "parallel", parallelLines: 2 }, settings);
  const triple = calc.calcWaterSource({ ...base, supplyMode: "parallel", parallelLines: 3 }, settings);

  const fitting = settings.fittingLoss.siamese;
  near(dual.friction.total - fitting, single.friction.total / 4, 1e-9,
       "2線集水で摩擦損失が1/4（金具損失を除く）");
  near(triple.friction.total - fitting, single.friction.total / 9, 1e-9,
       "3線集水で摩擦損失が1/9");
  is(dual.lineCount, 2, "線数が記録される");
  near(dual.parallel.perLineFlowLpm, 250, 1e-9, "1線あたり250 L/minを分担");

  // 到達可能圧力が上がり、必要中継送水圧力が下がる
  is(dual.reachablePressure > single.reachablePressure, true, "到達可能圧力が上がる");
  is(dual.requiredRelayPressure < single.requiredRelayPressure, true,
     "必要な中継送水圧力が下がる");

  // 本題：確保できる最大流量が増える
  is(dual.maxFlow > single.maxFlow, true, "確保できる最大流量が増える");
  // 金具損失がなければ理論上ちょうど n 倍になるはず
  const noFit = { ...settings, fittingLoss: { wye: 0, siamese: 0 } };
  const d0 = calc.calcWaterSource({ ...base, supplyMode: "parallel", parallelLines: 2 }, noFit);
  const s0 = calc.calcWaterSource({ ...base, supplyMode: "single" }, noFit);
  near(d0.maxFlow / s0.maxFlow, 2, 1e-6, "金具損失なしなら最大流量はちょうど2倍");
  const t0 = calc.calcWaterSource({ ...base, supplyMode: "parallel", parallelLines: 3 }, noFit);
  near(t0.maxFlow / s0.maxFlow, 3, 1e-6, "3線なら3倍");

  // 金具損失を見込むと理論値をわずかに下回る
  is(dual.maxFlow / single.maxFlow < 2, true, "金具損失のぶん理論値をわずかに下回る");

  // 最大流量の定義そのものの検算：その流量なら残圧がちょうど必要値になる
  const atMax = calc.calcWaterSource(
    { ...base, supplyMode: "parallel", parallelLines: 2, flowLpm: dual.maxFlow }, settings);
  near(atMax.reachablePressure, atMax.requiredInletPressure, 1e-6,
       "最大流量では到達可能圧力が必要残圧にちょうど一致する");
}
{
  // 流量が上限を超えていれば警告フラグが立つ
  const src = {
    sourceType: "hydrant", hydrantDiameter: 150, hydrantPressure: 0.5,
    volumeM3: 0, unlimited: false,
    distanceM: 400, relayDiameter: 65, relayCount: 20,
    flowLpm: 900, requiredInletPressure: 0.15, elevationM: 0,
    supplyMode: "single"
  };
  const r = calc.calcWaterSource(src, settings);
  is(r.flowExceedsCapacity, true, "上限を超える流量設定は検出される");
  is(r.shortfall > 0, true, "同時に残圧不足としても検出される");

  // 集水にすると解消するか
  const fixed = calc.calcWaterSource({ ...src, supplyMode: "parallel", parallelLines: 3 }, settings);
  is(fixed.flowExceedsCapacity, false, "3線集水にすれば同じ流量を確保できる");
  is(fixed.shortfall, 0, "残圧不足も解消する");
}
{
  // 非加圧水利（防火水槽）では最大流量は算出しない
  const r = calc.calcWaterSource({
    sourceType: "cistern", hydrantPressure: 0, volumeM3: 40, unlimited: false,
    distanceM: 100, relayDiameter: 65, relayCount: 5,
    flowLpm: 500, requiredInletPressure: 0.15, elevationM: 0, supplyMode: "single"
  }, settings);
  is(r.maxFlow, null, "元圧のない水利では最大流量を出さない");
  near(r.sustainableMin, 80, 1e-9, "持続可能時間は従来どおり算出される");
}

console.log("\n■ ホース本数の自動算出");
is(calc.hoseCountFromDistance(100, 20), 5, "100m ÷ 20m = 5本");
is(calc.hoseCountFromDistance(90, 20), 5, "90m → 4.5 → 四捨五入で5本");
is(calc.hoseCountFromDistance(10, 20), 1, "10m でも最低1本");

console.log("\n■ 機能要件E：複数隊の按分");
{
  const teams = [
    { id: "a", name: "第1", flowLpm: 500, pressureMpa: 0.8, priority: 1, throttleLpm: 0 },
    { id: "b", name: "第2", flowLpm: 500, pressureMpa: 0.6, priority: 2, throttleLpm: 0 },
    { id: "c", name: "第3", flowLpm: 500, pressureMpa: 0.5, priority: 3, throttleLpm: 0 }
  ];
  const r = calc.calcMultiTeam(teams, { capacityLpm: 1200, volumeM3: 40, unlimitedVolume: false });
  near(r.totalDemand, 1500, 1e-9, "合計必要流量 1500 L/min");
  is(r.overCapacity, true, "供給1200を超過と判定");
  is(r.governing.id, "a", "最高圧力を要求する第1隊が基準");
  near(r.pumpDischargePressure, 0.8, 1e-9, "ポンプ吐出圧 0.8MPa");
  near(r.depletionMin, 40000 / 1500, 1e-9, "水源が持つ時間 約26.7分");
  is(r.suggestions[0].name, "第3", "優先順位の低い第3隊から絞る");
  near(r.suggestions[0].cutLpm, 300, 1e-9, "300 L/min の削減提案");
}

console.log("\n■ 指示書の参考値セット（過小評価の確認）");
{
  const meta = { ...settings, frictionK: { ...COEFF_PRESETS.metaprompt.K } };
  const a = calc.frictionLoss(settings.frictionK[65], 1000, 20).pressure;
  const b = calc.frictionLoss(meta.frictionK[65], 1000, 20).pressure;
  const ratio = a / b;
  near(ratio, 18.2, 0.5, "K=2 は推奨値の約1/18（警告表示の根拠）");
}

console.log(`\n===== 結果: ${pass} 件成功 / ${fail} 件失敗 =====\n`);
process.exit(fail === 0 ? 0 : 1);
