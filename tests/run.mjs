/* =====================================================================
 * tests/run.mjs — 計算ロジックの検算
 *   実行: node tests/run.mjs
 *   ブラウザを立ち上げずに calc.js の数値が妥当か確認するための最小テスト。
 * ===================================================================== */

import * as calc from "../js/calc.js";
import {
  COEFF_PRESETS, DEFAULT_NOZZLE_TYPES, DEFAULT_CREW_THRESHOLDS,
  DEFAULT_FLOW_COEFF, DEFAULT_HOSE_LENGTH, DEFAULT_PROPORTIONERS,
  WATER_SOURCE_TYPES, M_TO_MPA
} from "../js/config.js";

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
  waterSourceTypes: structuredClone(WATER_SOURCE_TYPES)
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
